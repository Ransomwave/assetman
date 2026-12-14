import { consola } from "consola";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Config } from "../project/config.ts";
import {
  currentValue,
  type LockEntry,
  type Lockfile,
} from "../project/lockfile.ts";
import { canUpload, OpenCloud, uploadsAsModel } from "./openCloud.ts";
import {
  findCloudByHash,
  needsUpload,
  setCloudId,
} from "../project/reconcile.ts";

/** Paths to upload: `true` means every asset, a list means those files or folders. */
export type UploadSelection = boolean | string[];

/**
 * Splits upload candidates by whether the place references any of their values
 * (current, local copy, or history).
 */
export function splitByUse(
  lockfile: Lockfile,
  paths: string[],
  referencedValues: Set<string>,
): { used: string[]; unused: string[] } {
  const isUsed = (path: string) =>
    assetValues(lockfile[path]).some((value) => referencedValues.has(value));
  return {
    used: paths.filter(isUsed),
    unused: paths.filter((path) => !isUsed(path)),
  };
}

/** Every value a reference to this asset could have: current, local copy, or old. */
export function assetValues(entry: LockEntry): string[] {
  const values = [currentValue(entry), entry.local, ...entry.history];
  return values.filter((value): value is string => value !== undefined);
}

export function openCloudFromEnv(config: Config): OpenCloud | undefined {
  const apiKey = config.apiKeyEnv && process.env[config.apiKeyEnv];
  return apiKey ? new OpenCloud(apiKey) : undefined;
}

/**
 * Asset paths whose cloud copy is out of date and that the selection covers.
 * Selected paths can be relative to the current folder or to the assets folder.
 */
export function pathsToUpload(
  lockfile: Lockfile,
  selection: UploadSelection,
  assetsDir: string,
): string[] {
  if (!selection) return [];
  const outOfDate = Object.keys(lockfile).filter((path) =>
    needsUpload(lockfile[path]),
  );

  let selected = outOfDate;
  if (selection !== true) {
    const prefixes = selection.map((path) => toAssetPath(path, assetsDir));
    for (const [index, prefix] of prefixes.entries()) {
      const matchesAny = Object.keys(lockfile).some((path) =>
        isWithin(path, prefix),
      );
      if (!matchesAny) consola.warn(`No asset matches "${selection[index]}".`);
    }
    selected = outOfDate.filter((path) =>
      prefixes.some((prefix) => isWithin(path, prefix)),
    );
  }

  // shortcut: glTF meshes stay local; Roblox's glTF importer may not match the local conversion.
  const unsupported = selected.filter((path) => !canUpload(path));
  if (unsupported.length > 0) {
    consola.warn(
      `Skipping ${unsupported.length} assets that can't be uploaded (export meshes as FBX to upload them):\n` +
        unsupported.map((path) => `  ${path}`).join("\n"),
    );
  }
  return selected.filter(canUpload);
}

/** A selected path as a path inside the assets folder (`""` for the folder itself). */
export function toAssetPath(selectedPath: string, assetsDir: string): string {
  const fromCurrentFolder = relative(assetsDir, resolve(selectedPath));
  const isInsideAssets =
    !fromCurrentFolder.startsWith("..") && !isAbsolute(fromCurrentFolder);
  const assetPath = isInsideAssets ? fromCurrentFolder : selectedPath;
  return assetPath
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

function isWithin(path: string, prefix: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(prefix + "/");
}

/**
 * Uploads each path's source file and records it in the lockfile, saving after every upload.
 * Stops at the first failure: most errors (moderation, quota, bad key) would repeat for every file.
 */
// ponytail: sequential uploads; parallelize with a shared rate limiter if big batches get slow.
export async function uploadAssets(
  cloud: OpenCloud,
  config: Config,
  assetsDir: string,
  lockfile: Lockfile,
  paths: string[],
  saveLockfile: () => Promise<void>,
  /** Finds the MeshId inside an uploaded Model (meshes upload as Models). */
  resolveMeshId: (modelId: number) => Promise<number>,
): Promise<string[]> {
  const creator = config.creator;
  if (!creator) throw new Error('Set "creator" in assetman.json to upload.');

  const uploaded: string[] = [];
  for (const path of paths) {
    const entry = lockfile[path];
    const existing = entry.hash && findCloudByHash(lockfile, entry.hash);

    try {
      if (existing) {
        setCloudId(entry, existing.id, existing.status);
        consola.success(`Reused rbxassetid://${existing.id} for ${path}`);
      } else {
        const source = await readFile(join(assetsDir, path));
        const uploadedId = await cloud.uploadAsset(path, source, creator);
        const id = uploadsAsModel(path)
          ? await resolveMeshId(uploadedId)
          : uploadedId;
        setCloudId(entry, id);
        const model = id === uploadedId ? "" : ` (Model ${uploadedId})`;
        consola.success(`Uploaded ${path} as rbxassetid://${id}${model}`);
        await saveLockfile();
        await grantAccess(cloud, config, path, id);
      }
      uploaded.push(path);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      consola.error(`Uploading ${path} failed: ${reason}`);
      const skipped = paths.length - uploaded.length - 1;
      if (skipped > 0)
        consola.warn(`Skipped the remaining ${skipped} uploads.`);
      process.exitCode = 1;
      break;
    }
  }

  await saveLockfile();
  return uploaded;
}

async function grantAccess(
  cloud: OpenCloud,
  config: Config,
  path: string,
  assetId: number,
): Promise<void> {
  if (!config.universeId) {
    consola.warn(
      `No "universeId" in assetman.json, so ${path} may not load in your game.`,
    );
    return;
  }

  try {
    await cloud.grantUniverseAccess(config.universeId, assetId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    consola.warn(`Couldn't give your universe access to ${path}: ${reason}`);
  }
}

/** Updates the moderation status of pending uploads. Returns whether anything changed. */
export async function refreshModeration(
  cloud: OpenCloud,
  lockfile: Lockfile,
): Promise<boolean> {
  let hasChanged = false;

  for (const [path, entry] of Object.entries(lockfile)) {
    if (entry.cloud?.status !== "pending") continue;

    const status = await cloud.getModerationStatus(entry.cloud.id);
    if (status === "pending") continue;

    entry.cloud.status = status;
    hasChanged = true;
    if (status === "rejected") {
      consola.warn(
        `Roblox rejected ${path} (rbxassetid://${entry.cloud.id}). References still use it; change the file and upload again.`,
      );
    } else {
      consola.success(`Roblox approved ${path}.`);
    }
  }

  return hasChanged;
}
