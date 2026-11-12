import { confirm } from "@inquirer/prompts";
import { consola } from "consola";
import { createHash } from "node:crypto";
import { access, glob, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import {
  openCloudFromEnv,
  pathsToUpload,
  refreshModeration,
  type UploadSelection,
  uploadAssets,
} from "../cloud/upload.ts";
import { readLocalCopy, SUPPORTED_EXTENSIONS } from "../convert/localCopy.ts";
import type { MeshOptions } from "../convert/mesh.ts";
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
  reconcile,
  type ScannedAsset,
  staleLocalCopies,
} from "../project/reconcile.ts";
import { ensureStudioFlags, findStudioContentDir } from "../studio/install.ts";
import { findMeshIdInModel, rewriteReferences } from "../studio/references.ts";

export type SyncOptions = {
  dryRun?: boolean;
  yes?: boolean;
  upload?: UploadSelection;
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
      ? await refreshModeration(cloud, previousLockfile)
      : false;

  const assets = await scanAssets(assetsDir, config.mesh, config.ignore);
  const { lockfile, changes } = reconcile(assets, previousLockfile);
  const uploads = pathsToUpload(lockfile, options.upload ?? false, assetsDir);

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
    await rewriteReferences(projectDir, lockfile, config.studioFlags ?? false);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    consola.warn(
      `References in Studio weren't rewritten (${reason}). Open Studio and run sync again.`,
    );
  }

  await removeStaleCopies(contentDir, lockfile);
}

/** Deletes local copies no asset uses anymore. Places still pointing at one get fixed by their next sync. */
async function removeStaleCopies(
  contentDir: string,
  lockfile: Lockfile,
): Promise<void> {
  const stale = staleLocalCopies(lockfile);
  for (const path of stale) {
    await rm(join(contentDir, path), { force: true });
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

// ponytail: reprocesses every image on each sync; cache by source hash if it gets slow.
export async function scanAssets(
  assetsDir: string,
  meshOptions: MeshOptions,
  ignore: string[] = [],
): Promise<ProcessedAsset[]> {
  const assets: ProcessedAsset[] = [];

  const files = glob("**/*", { cwd: assetsDir, exclude: ignore });
  for await (const relativePath of files) {
    if (!SUPPORTED_EXTENSIONS.has(extname(relativePath).toLowerCase()))
      continue;

    const path = relativePath.split(sep).join("/");
    const sourcePath = join(assetsDir, relativePath);
    const data = await readLocalCopy(path, sourcePath, meshOptions);
    const hash = createHash("sha256").update(data).digest("hex");
    assets.push({ path, hash, data });
  }

  return assets.sort((a, b) => a.path.localeCompare(b.path));
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

const CHANGE_LABELS: Record<Change["kind"], string> = {
  added: "+ added",
  modified: "~ modified",
  moved: "> moved",
  deleted: "- deleted",
};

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
  for (const path of uploads) consola.log(`  ^ upload  ${path}`);
}
