import { readFile } from "node:fs/promises";
import { Loader, LoadingManager, type Mesh, Texture } from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import {
  encodeForRoblox,
  type MeshData,
  TURN_TO_ROBLOX_FRONT,
} from "./mesh.ts";

// FBXLoader reads window.innerWidth/innerHeight as the default aspect of cameras in the file.
(globalThis as { window?: object }).window ??= {
  innerWidth: 1,
  innerHeight: 1,
};

// Texture images need a DOM to load, and only the geometry is converted.
class SkippedTextureLoader extends Loader<Texture> {
  override load(): Texture {
    return new Texture();
  }
}
const geometryOnlyManager = new LoadingManager().addHandler(
  /./,
  new SkippedTextureLoader(),
);

/**
 * Converts an .fbx file into Roblox's binary `.mesh` format, merging every mesh in it.
 * The file's units are studs, like Roblox's FBX importer, so `mesh.scale` doesn't apply.
 * Uses three.js's FBXLoader, which applies the file's node transforms (including the
 * Blender plugin's export scale and Z-up rotation).
 */
export async function fbxToMesh(
  sourcePath: string,
  center: boolean,
): Promise<Buffer> {
  const file = await readFile(sourcePath);
  const buffer = file.buffer.slice(
    file.byteOffset,
    file.byteOffset + file.byteLength,
  );
  const scene = new FBXLoader(geometryOnlyManager).parse(buffer, "");
  scene.updateMatrixWorld(true);

  const mesh: MeshData = { positions: [], normals: [], uvs: [], indices: [] };
  scene.traverse((object) => {
    if ((object as Mesh).isMesh) appendMesh(mesh, object as Mesh);
  });
  return encodeForRoblox(mesh, center, TURN_TO_ROBLOX_FRONT);
}

function appendMesh(mesh: MeshData, object: Mesh): void {
  const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
  if (!geometry.attributes.normal) geometry.computeVertexNormals();

  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const uv = geometry.attributes.uv;
  const firstVertex = mesh.positions.length / 3;

  for (let vertex = 0; vertex < position.count; vertex++) {
    mesh.positions.push(
      position.getX(vertex),
      position.getY(vertex),
      position.getZ(vertex),
    );
    mesh.normals.push(
      normal.getX(vertex),
      normal.getY(vertex),
      normal.getZ(vertex),
    );
    // FBX UVs start at the bottom left, Roblox's at the top left.
    mesh.uvs.push(uv ? uv.getX(vertex) : 0, uv ? 1 - uv.getY(vertex) : 0);
  }

  const index = geometry.index;
  const indexCount = index ? index.count : position.count;
  const isMirrored = object.matrixWorld.determinant() < 0;
  for (let i = 0; i + 2 < indexCount; i += 3) {
    const [a, b, c] = [i, i + 1, i + 2].map((at) =>
      index ? index.getX(at) : at,
    );
    const face = isMirrored ? [a, c, b] : [a, b, c];
    mesh.indices.push(...face.map((vertex) => vertex + firstVertex));
  }
}
