import { join, matchesGlob } from "node:path";
import { toAssetPath } from "../cloud/upload.ts";
import { loadConfig } from "../project/config.ts";
import { currentValue, readLockfile } from "../project/lockfile.ts";

/** Prints the value references to an asset should use: its cloud ID if it's up to date, else its local copy. */
export async function printAssetId(
  projectDir: string,
  filePath: string,
): Promise<void> {
  const config = await loadConfig(projectDir);
  const assetPath = toAssetPath(filePath, join(projectDir, config.assets));

  const isIgnored = (config.ignore ?? []).some((pattern) =>
    matchesGlob(assetPath, pattern),
  );
  if (isIgnored) throw new Error(`${assetPath} is ignored in assetman.json.`);

  const lockfile = await readLockfile(projectDir);
  const entry = lockfile[assetPath];
  if (!entry || entry.deleted) {
    throw new Error(`${assetPath} isn't managed. Run \`assetman sync\` first.`);
  }

  const value = currentValue(entry);
  if (!value) {
    throw new Error(
      `${assetPath} hasn't been synced yet. Run \`assetman sync\`.`,
    );
  }
  console.log(value);
}
