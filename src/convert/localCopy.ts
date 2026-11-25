import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { fbxToMesh } from "./fbx.ts";
import { gltfToMesh } from "./gltf.ts";
import { IMAGE_EXTENSIONS, processPbrTexture, toPng } from "./image.ts";
import type { MeshOptions } from "./mesh.ts";

export const MESH_EXTENSIONS = new Set([".glb", ".gltf", ".fbx"]);
// .flac is excluded: Studio rejects local FLAC ("unsupported file format").
const AUDIO_EXTENSIONS = new Set([".ogg", ".mp3", ".wav"]);

export const SUPPORTED_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...MESH_EXTENSIONS,
]);

export function isMesh(assetPath: string): boolean {
  return MESH_EXTENSIONS.has(extname(assetPath).toLowerCase());
}

/** Extension of an asset's local copy: images always become PNG, meshes `.mesh`. */
export function localExtension(assetPath: string): string {
  const ext = extname(assetPath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return ".png";
  if (MESH_EXTENSIONS.has(ext)) return ".mesh";
  return ext;
}

export type ConvertOptions = {
  mesh: MeshOptions;
  /** Rewrites RGB color maps and normal maps so Studio's local PBR loader reads them right. */
  fixLocalPbrTextures: boolean;
};

/** The bytes an asset's local copy should contain, converted for Studio's local loader. */
export async function readLocalCopy(
  assetPath: string,
  sourcePath: string,
  options: ConvertOptions,
): Promise<Buffer> {
  const ext = extname(assetPath).toLowerCase();
  if (ext === ".fbx") return fbxToMesh(sourcePath, options.mesh.center);
  if (MESH_EXTENSIONS.has(ext)) return gltfToMesh(sourcePath, options.mesh);

  const source = await readFile(sourcePath);
  if (!IMAGE_EXTENSIONS.has(ext)) return source;
  return options.fixLocalPbrTextures
    ? processPbrTexture(assetPath, source)
    : toPng(assetPath, source);
}
