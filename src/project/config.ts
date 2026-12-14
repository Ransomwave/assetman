import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MESH_OPTIONS, type MeshOptions } from "../convert/mesh.ts";
import { findUp } from "./findUp.ts";

export const CONFIG_FILE_NAME = "assetman.json";

/** The closest folder at or above `startDir` with an assetman.json. */
export function findProjectDir(startDir: string): string {
  const projectDir = findUp(startDir, CONFIG_FILE_NAME);
  if (!projectDir) {
    throw new Error(
      `No ${CONFIG_FILE_NAME} in ${startDir} or above. Run \`assetman init\` first.`,
    );
  }
  return projectDir;
}

export type Creator = { type: "user" | "group"; id: number };

export type Config = {
  /** Folder holding the source assets, relative to the project root. */
  assets: string;
  creator?: Creator;
  universeId?: number;
  /** Picks this place's Studio window when several are open. */
  placeId?: number;
  /** Lets `sync` write Studio FFlags (e.g. local PBR textures) into the Studio install. */
  studioFlags?: boolean;
  /** Name of the environment variable that holds the Open Cloud API key. */
  apiKeyEnv?: string;
  /** Rewrites local copies of PBR textures so Studio renders them right. */
  fixLocalPbrTextures?: boolean;
  /** How .glb/.gltf files are converted into local meshes. */
  mesh: MeshOptions;
  /** Globs (relative to the assets folder) for files `sync` skips. */
  ignore?: string[];
};

export const DEFAULT_CONFIG: Config = {
  assets: "assets",
  apiKeyEnv: "ASSETMAN_API_KEY",
  mesh: DEFAULT_MESH_OPTIONS,
};

export async function loadConfig(projectDir: string): Promise<Config> {
  const configPath = join(projectDir, CONFIG_FILE_NAME);

  let text: string;
  try {
    text = await readFile(configPath, "utf8");
  } catch {
    throw new Error(
      `No ${CONFIG_FILE_NAME} in ${projectDir}. Run \`assetman init\` first.`,
    );
  }

  const config = JSON.parse(text) as Omit<Partial<Config>, "mesh"> & {
    mesh?: Partial<MeshOptions>;
  };
  if (typeof config.assets !== "string" || config.assets === "") {
    throw new Error(`${CONFIG_FILE_NAME}: "assets" must be a folder path.`);
  }

  const mesh = { ...DEFAULT_MESH_OPTIONS, ...config.mesh };
  if (typeof mesh.scale !== "number" || mesh.scale <= 0) {
    throw new Error(
      `${CONFIG_FILE_NAME}: "mesh.scale" must be a positive number.`,
    );
  }
  if (typeof mesh.center !== "boolean") {
    throw new Error(
      `${CONFIG_FILE_NAME}: "mesh.center" must be true or false.`,
    );
  }

  if (
    config.fixLocalPbrTextures !== undefined &&
    typeof config.fixLocalPbrTextures !== "boolean"
  ) {
    throw new Error(
      `${CONFIG_FILE_NAME}: "fixLocalPbrTextures" must be true or false.`,
    );
  }

  const isValidIgnore =
    config.ignore === undefined ||
    (Array.isArray(config.ignore) &&
      config.ignore.every((pattern) => typeof pattern === "string"));
  if (!isValidIgnore) {
    throw new Error(`${CONFIG_FILE_NAME}: "ignore" must be a list of globs.`);
  }

  return { ...DEFAULT_CONFIG, ...config, assets: config.assets, mesh };
}

export async function writeConfig(
  projectDir: string,
  config: Config,
): Promise<void> {
  const configPath = join(projectDir, CONFIG_FILE_NAME);
  await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
}
