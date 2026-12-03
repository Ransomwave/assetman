import { confirm } from "@inquirer/prompts";
import { consola } from "consola";
import { createHash } from "node:crypto";
import { access, glob, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import { styleText } from "node:util";
import ora from "ora";
import {
  openCloudFromEnv,
  pathsToUpload,
  refreshModeration,
  assetValues,
  splitByUse,
  type UploadSelection,
  uploadAssets,
} from "../cloud/upload.ts";
import {
  type ConvertOptions,
  readLocalCopy,
  SUPPORTED_EXTENSIONS,
} from "../convert/localCopy.ts";
import { loadConfig } from "../project/config.ts";
import {
  currentValue,
  type Lockfile,
  readLockfile,
  writeLockfile,
} from "../project/lockfile.ts";
import {
  type Change,
  localCopyPath,
  pixelatedCopyPath,
  reconcile,
  type ScannedAsset,
  staleLocalCopies,
} from "../project/reconcile.ts";
import { ensureStudioFlags, findStudioContentDir } from "../studio/install.ts";
import {
  findMeshIdInModel,
  findReferencedValues,
  rewriteReferences,
} from "../studio/references.ts";

export type SyncOptions = {
  dryRun?: boolean;
  yes?: boolean;
  upload?: UploadSelection;
  /** Uploads assets even when the open place doesn't reference them. */
  includeUnused?: boolean;
};

export async function sync(
  projectDir: string,
  options: SyncOptions,
): Promise<void> {
  const config = await loadConfig(projectDir);
  const assetsDir = join(projectDir, config.assets);
  const contentDir = await findStudioContentDir();
  consola.debug(`Studio content folder: ${contentDir}`);

  if (config.studioFlags && !options.dryRun) {
    const flagsChanged = await ensureStudioFlags(contentDir);
    if (flagsChanged) {
      consola.info("Updated Studio's FFlags. Restart Studio to apply them.");
    }
  }

  const cloud = openCloudFromEnv(config);
  if (options.upload && !cloud) {
    throw new Error(
      `Set ${config.apiKeyEnv} (in the environment or a .env file) to upload.`,
    );
  }

  const previousLockfile = await readLockfile(projectDir);
  const moderationChanged =
    cloud && !options.dryRun
      ? await withSpinner("Checking moderation status", () =>
          refreshModeration(cloud, previousLockfile),
        )
      : false;

  const assets = await withSpinner("Scanning assets", () =>
    scanAssets(
      assetsDir,
      {
        mesh: config.mesh,
        fixLocalPbrTextures: config.fixLocalPbrTextures ?? false,
      },
      config.ignore,
    ),
  );
  const { lockfile, changes } = reconcile(assets, previousLockfile);
  let uploads = pathsToUpload(lockfile, options.upload ?? false, assetsDir);
  if (uploads.length > 0 && !options.includeUnused) {
    uploads = await withSpinner("Checking which assets the place uses", () =>
      keepUsedUploads(projectDir, lockfile, uploads),
    );
  }

  const missingCopies: ProcessedAsset[] = [];
  for (const asset of assets) {
    const copyPath = join(contentDir, localCopyPath(asset.path, asset.hash));
    if (!(await exists(copyPath))) missingCopies.push(asset);
  }

  const isUpToDate =
    changes.length === 0 && missingCopies.length === 0 && uploads.length === 0;
  if (isUpToDate) {
    if (moderationChanged) await writeLockfile(projectDir, lockfile);
    consola.success(`Everything is up to date (${assets.length} assets).`);
  } else {
    reportChanges(changes, missingCopies.length, uploads);

    if (options.dryRun) {
      process.exitCode = 1;
      return;
    }

    const isConfirmed =
      options.yes || (await confirm({ message: "Apply these changes?" }));
    if (!isConfirmed) {
      consola.info("Cancelled.");
      return;
    }

    for (const asset of missingCopies) {
      const copyPath = join(contentDir, localCopyPath(asset.path, asset.hash));
      await mkdir(dirname(copyPath), { recursive: true });
      await writeFile(copyPath, asset.data);
    }
    await writeLockfile(projectDir, lockfile);
    consola.success(
      `Synced ${changes.length} changes, copied ${missingCopies.length} files.`,
    );

    const uploaded =
      cloud && uploads.length > 0
        ? await uploadAssets(
            cloud,
            config,
            assetsDir,
            lockfile,
            uploads,
            () => writeLockfile(projectDir, lockfile),
            (modelId) => findMeshIdInModel(projectDir, modelId),
          )
        : [];
    printCurrentValues(changes, uploaded, lockfile);
  }

  if (options.dryRun) return;

  try {
    await withSpinner("Rewriting references in Studio", () =>
      rewriteReferences(
        projectDir,
        contentDir,
        lockfile,
        config.studioFlags ?? false,
      ),
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    consola.warn(
      `References in Studio weren't rewritten (${reason}). Open Studio and run sync again.`,
    );
  }

  await removeStaleCopies(contentDir, lockfile);
}

/**
 * Drops uploads the open place doesn't reference, so unused files never get uploaded
 * (and moderated) by accident. Refuses to guess when Studio can't be reached.
 */
async function keepUsedUploads(
  projectDir: string,
  lockfile: Lockfile,
  uploads: string[],
): Promise<string[]> {
  let referencedValues: Set<string>;
  try {
    const candidates = uploads.flatMap((path) => assetValues(lockfile[path]));
    referencedValues = await findReferencedValues(projectDir, candidates);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Couldn't check which assets the place uses (${reason}). Open Studio, or pass --include-unused to upload anyway.`,
    );
  }

  const { used, unused } = splitByUse(lockfile, uploads, referencedValues);
  if (unused.length > 0) {
    consola.warn(
      `Not uploading ${unused.length} assets the open place doesn't use (pass --include-unused to upload them):\n` +
        unused.map((path) => `  ${path}`).join("\n"),
    );
  }
  return used;
}

/** Deletes local copies no asset uses anymore. Places still pointing at one get fixed by their next sync. */
async function removeStaleCopies(
  contentDir: string,
  lockfile: Lockfile,
): Promise<void> {
  const stale = staleLocalCopies(lockfile);
  for (const path of stale) {
    await rm(join(contentDir, path), { force: true });
    await rm(join(contentDir, pixelatedCopyPath(path)), { force: true });
  }
  if (stale.length > 0) {
    consola.debug(`Removed ${stale.length} old local copies.`);
  }
}

function printCurrentValues(
  changes: Change[],
  uploaded: string[],
  lockfile: Lockfile,
): void {
  const changedPaths = changes
    .filter((change) => change.kind !== "deleted")
    .map((change) => change.path);
  for (const path of new Set([...changedPaths, ...uploaded])) {
    consola.log(`  ${path}  ${currentValue(lockfile[path])}`);
  }
}

/** A scanned asset plus the bytes its local copy should contain. */
type ProcessedAsset = ScannedAsset & { data: Buffer };

// ponytail: reconverts every asset on each sync; cache by source hash if it gets slow.
export async function scanAssets(
  assetsDir: string,
  convertOptions: ConvertOptions,
  ignore: string[] = [],
): Promise<ProcessedAsset[]> {
  const assets: ProcessedAsset[] = [];

  const files = glob("**/*", { cwd: assetsDir, exclude: ignore });
  for await (const relativePath of files) {
    if (!SUPPORTED_EXTENSIONS.has(extname(relativePath).toLowerCase()))
      continue;

    const path = relativePath.split(sep).join("/");
    const sourcePath = join(assetsDir, relativePath);
    const data = await readLocalCopy(path, sourcePath, convertOptions);
    const hash = createHash("sha256").update(data).digest("hex");
    assets.push({ path, hash, data });
  }

  return assets.sort((a, b) => a.path.localeCompare(b.path));
}

/** Shows a spinner while `task` runs, holding back logs so they print after it instead of over it. */
async function withSpinner<T>(
  text: string,
  task: () => Promise<T>,
): Promise<T> {
  const spinner = ora(text).start();
  consola.pauseLogs();
  try {
    return await task();
  } finally {
    spinner.stop();
    consola.resumeLogs();
  }
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

const CHANGE_LABELS: Record<Change["kind"], string> = {
  added: styleText("green", "+ added"),
  modified: styleText("yellow", "~ modified"),
  moved: styleText("blue", "> moved"),
  deleted: styleText("red", "- deleted"),
};
const UPLOAD_LABEL = styleText("cyan", "^ upload");

function reportChanges(
  changes: Change[],
  missingCopyCount: number,
  uploads: string[],
): void {
  for (const change of changes) {
    const target =
      change.kind === "moved"
        ? `${change.from} -> ${change.path}`
        : change.path;
    consola.log(`  ${CHANGE_LABELS[change.kind]}  ${target}`);
  }

  if (missingCopyCount > 0) {
    consola.info(`${missingCopyCount} local copies missing from Studio.`);
  }
  for (const path of uploads) consola.log(`  ${UPLOAD_LABEL}  ${path}`);
}
