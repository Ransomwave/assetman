import { posix } from "node:path";
import {
  type CloudState,
  currentValue,
  type LockEntry,
  type Lockfile,
} from "./lockfile.ts";
import { localExtension } from "../convert/localCopy.ts";

export const LOCAL_PREFIX = "assetman";
const LOCAL_HASH_LENGTH = 8;
export const LOCAL_SCHEME = "rbxasset://";
const LOCAL_VALUE_PREFIX = `${LOCAL_SCHEME}${LOCAL_PREFIX}/`;

export type ScannedAsset = {
  /** Relative to the assets folder, with `/` separators. */
  path: string;
  hash: string;
};

export type Change =
  | { kind: "added"; path: string }
  | { kind: "modified"; path: string }
  | { kind: "moved"; from: string; path: string }
  | { kind: "deleted"; path: string };

/** Path of an asset's local copy, relative to Studio's content folder. */
export function localCopyPath(assetPath: string, hash: string): string {
  const { dir, name } = posix.parse(assetPath);
  const fileName = `${name}.${hash.slice(0, LOCAL_HASH_LENGTH)}${localExtension(assetPath)}`;
  return posix.join(LOCAL_PREFIX, dir, fileName);
}

/** Path of the upscaled copy Pixelated SurfaceAppearances use in place of a local copy. */
export function pixelatedCopyPath(copyPath: string): string {
  const { dir, name, ext } = posix.parse(copyPath);
  return posix.join(dir, `${name}.pixelated${ext}`);
}

export function localValue(assetPath: string, hash: string): string {
  return LOCAL_SCHEME + localCopyPath(assetPath, hash);
}

/**
 * Brings the lockfile in line with the files on disk.
 *
 * A new path whose hash matches an entry whose file is gone counts as a move,
 * so the entry keeps its cloud ID and history.
 */
export function reconcile(
  assets: ScannedAsset[],
  lockfile: Lockfile,
): { lockfile: Lockfile; changes: Change[] } {
  const next: Lockfile = structuredClone(lockfile);
  const changes: Change[] = [];
  const pathsOnDisk = new Set(assets.map((asset) => asset.path));

  const vanishedPathByHash = new Map<string, string>();
  for (const [path, entry] of Object.entries(lockfile)) {
    if (!pathsOnDisk.has(path) && entry.hash) {
      vanishedPathByHash.set(entry.hash, path);
    }
  }

  for (const asset of assets) {
    const existing = next[asset.path];

    if (existing && !existing.deleted) {
      if (existing.hash !== asset.hash) {
        changes.push({ kind: "modified", path: asset.path });
      }
      updateEntry(existing, asset, currentValue(lockfile[asset.path]));
      continue;
    }

    const movedFrom = vanishedPathByHash.get(asset.hash);
    if (movedFrom !== undefined) {
      vanishedPathByHash.delete(asset.hash);
      const entry = next[movedFrom];
      delete next[movedFrom];
      next[asset.path] = entry;
      changes.push({ kind: "moved", from: movedFrom, path: asset.path });
      updateEntry(entry, asset, currentValue(lockfile[movedFrom]));
      continue;
    }

    const entry = existing ?? { history: [] };
    next[asset.path] = entry;
    changes.push({ kind: "added", path: asset.path });
    updateEntry(entry, asset, undefined);
  }

  for (const [path, entry] of Object.entries(next)) {
    if (pathsOnDisk.has(path) || entry.deleted) continue;
    addToHistory(entry, currentValue(entry));
    entry.deleted = true;
    changes.push({ kind: "deleted", path });
  }

  return { lockfile: next, changes };
}

function updateEntry(
  entry: LockEntry,
  asset: ScannedAsset,
  previousValue: string | undefined,
): void {
  delete entry.deleted;
  entry.hash = asset.hash;
  entry.local = localValue(asset.path, asset.hash);

  const current = currentValue(entry);
  if (previousValue !== current) addToHistory(entry, previousValue);
  entry.history = entry.history.filter((value) => value !== current);
}

/**
 * Local copies this project made that no asset uses anymore, relative to Studio's content folder.
 * Only paths from this lockfile are listed, so other projects' copies are never touched.
 */
export function staleLocalCopies(lockfile: Lockfile): string[] {
  const entries = Object.values(lockfile);
  // Live assets keep their local copy even when the cloud ID is current, so sync doesn't rewrite it every run.
  // Lowercased: on case-insensitive file systems, a renamed asset's old copy is the same file as its new one.
  const inUse = new Set(
    entries
      .filter((entry) => !entry.deleted)
      .map((entry) => entry.local?.toLowerCase()),
  );
  const stale = new Set<string>();

  for (const entry of entries) {
    const candidates = entry.deleted
      ? [...entry.history, entry.local]
      : entry.history;
    for (const value of candidates) {
      if (
        value?.startsWith(LOCAL_VALUE_PREFIX) &&
        !inUse.has(value.toLowerCase())
      ) {
        stale.add(value.slice(LOCAL_SCHEME.length));
      }
    }
  }
  return [...stale];
}

/** Records an upload of the entry's current content; the previous value goes into history. */
export function setCloudId(
  entry: LockEntry,
  id: number,
  status: CloudState["status"] = "pending",
): void {
  if (!entry.hash) throw new Error("Can't upload a deleted asset.");
  const previousValue = currentValue(entry);
  entry.cloud = { id, hash: entry.hash, status };

  const current = currentValue(entry);
  if (previousValue !== current) addToHistory(entry, previousValue);
  entry.history = entry.history.filter((value) => value !== current);
}

/** An upload that already has this exact content, by any entry. */
export function findCloudByHash(
  lockfile: Lockfile,
  hash: string,
): CloudState | undefined {
  return Object.values(lockfile).find((entry) => entry.cloud?.hash === hash)
    ?.cloud;
}

export function needsUpload(entry: LockEntry): boolean {
  return !entry.deleted && entry.cloud?.hash !== entry.hash;
}

function addToHistory(entry: LockEntry, value: string | undefined): void {
  if (value && !entry.history.includes(value)) entry.history.push(value);
}

/**
 * Maps every historical value to the asset's current value, for the rewrite pass.
 * Values still current for some asset (e.g. a shared cloud ID) are never rewritten.
 */
export function rewriteMap(lockfile: Lockfile): Map<string, string> {
  const entries = Object.values(lockfile);
  const liveValues = new Set(entries.map(currentValue));
  const map = new Map<string, string>();

  for (const entry of entries) {
    const current = currentValue(entry);
    if (!current) continue;
    for (const oldValue of entry.history) {
      if (!liveValues.has(oldValue)) map.set(oldValue, current);
    }
  }
  return map;
}
