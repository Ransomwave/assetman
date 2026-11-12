import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const STUDIO_REGISTRY_KEY = "HKCU\\Software\\Roblox\\RobloxStudio";

/** Lets local textures render on SurfaceAppearance/MaterialVariant. */
const STUDIO_FLAGS: Record<string, unknown> = {
  FFlagRenderSurfaceAppearanceLocalAssets: true,
};

/**
 * Adds assetman's flags to Studio's `ClientAppSettings.json`, keeping any other
 * flags already there. Returns true if the file changed (Studio needs a restart).
 */
export async function ensureStudioFlags(contentDir: string): Promise<boolean> {
  const settingsDir = join(contentDir, "..", "ClientSettings");
  const settingsPath = join(settingsDir, "ClientAppSettings.json");

  const existing: Record<string, unknown> = await readFile(settingsPath, "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => ({}));

  const missingFlags = Object.entries(STUDIO_FLAGS).filter(
    ([name, value]) => existing[name] !== value,
  );
  if (missingFlags.length === 0) return false;

  const updated = { ...existing, ...Object.fromEntries(missingFlags) };
  await mkdir(settingsDir, { recursive: true });
  await writeFile(settingsPath, JSON.stringify(updated, null, 2) + "\n");
  return true;
}
const WINDOWS_STUDIO_EXE = "RobloxStudioBeta.exe";
const MAC_CONTENT_SUFFIX = "RobloxStudio.app/Contents/Resources/content";

/**
 * Finds the `content` folder that `rbxasset://` resolves to for the installed Studio.
 *
 * On Windows this reads the folder Studio registers. If that fails, it picks the
 * version folder whose Studio executable is newest, since Studio leaves stale
 * version folders behind.
 */
export async function findStudioContentDir(): Promise<string> {
  if (process.platform === "win32") return findWindowsContentDir();
  if (process.platform === "darwin") return findMacContentDir();
  throw new Error(`Roblox Studio isn't supported on ${process.platform}.`);
}

async function findWindowsContentDir(): Promise<string> {
  return (await readRegistryContentDir()) ?? (await findNewestVersionDir());
}

/** Studio records its current content folder in the registry on install/update. */
async function readRegistryContentDir(): Promise<string | undefined> {
  const output = await execFileAsync("reg", [
    "query",
    STUDIO_REGISTRY_KEY,
    "/v",
    "ContentFolder",
  ]).then(
    (result) => result.stdout,
    () => "",
  );

  const match = output.match(/ContentFolder\s+REG_SZ\s+(.+)/);
  if (!match) return undefined;

  const contentDir = match[1].trim().replace(/[\\/]+$/, "");
  const isDir = await stat(contentDir)
    .then((stats) => stats.isDirectory())
    .catch(() => false);
  return isDir ? contentDir : undefined;
}

async function findNewestVersionDir(): Promise<string> {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error("LOCALAPPDATA isn't set.");

  const versionsDir = join(localAppData, "Roblox", "Versions");
  const entries = await readdir(versionsDir, { withFileTypes: true }).catch(
    () => [],
  );

  let newestDir: string | undefined;
  let newestTime = -Infinity;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const versionDir = join(versionsDir, entry.name);
    const exeStats = await stat(join(versionDir, WINDOWS_STUDIO_EXE)).catch(
      () => undefined,
    );

    if (exeStats && exeStats.mtimeMs > newestTime) {
      newestTime = exeStats.mtimeMs;
      newestDir = versionDir;
    }
  }

  if (!newestDir) {
    throw new Error(`No Roblox Studio install found in ${versionsDir}.`);
  }
  return join(newestDir, "content");
}

// ponytail: Mac path is untested; add a config override if it turns out wrong.
async function findMacContentDir(): Promise<string> {
  const candidates = [
    join("/Applications", MAC_CONTENT_SUFFIX),
    join(homedir(), "Applications", MAC_CONTENT_SUFFIX),
  ];

  for (const candidate of candidates) {
    const isDir = await stat(candidate)
      .then((stats) => stats.isDirectory())
      .catch(() => false);
    if (isDir) return candidate;
  }

  throw new Error(
    `No Roblox Studio install found in ${candidates.join(" or ")}.`,
  );
}
