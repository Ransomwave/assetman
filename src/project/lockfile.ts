import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const LOCKFILE_NAME = "assetman.lock.json";

export type CloudState = {
  id: number;
  /** Hash of the content that was uploaded under this ID. */
  hash: string;
  status: "pending" | "approved" | "rejected";
};

export type LockEntry = {
  hash?: string;
  local?: string;
  cloud?: CloudState;
  deleted?: true;
  /** Every value references to this asset used to have. */
  history: string[];
};

/** Lock entries keyed by asset path, relative to the assets folder, with `/` separators. */
export type Lockfile = Record<string, LockEntry>;

export async function readLockfile(projectDir: string): Promise<Lockfile> {
  try {
    return JSON.parse(await readFile(join(projectDir, LOCKFILE_NAME), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function writeLockfile(
  projectDir: string,
  lockfile: Lockfile,
): Promise<void> {
  const sortedPaths = Object.keys(lockfile).sort();
  const sorted: Lockfile = {};
  for (const path of sortedPaths) sorted[path] = lockfile[path];

  await writeFile(
    join(projectDir, LOCKFILE_NAME),
    JSON.stringify(sorted, null, 2) + "\n",
  );
}

/** The value references to this asset should currently have, or nothing if it's deleted. */
export function currentValue(entry: LockEntry | undefined): string | undefined {
  if (!entry || entry.deleted) return undefined;
  if (entry.cloud && entry.cloud.hash === entry.hash) {
    return `rbxassetid://${entry.cloud.id}`;
  }
  return entry.local;
}
