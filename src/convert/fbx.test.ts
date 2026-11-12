import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fbxToMesh } from "./fbx.ts";
import { gltfToMesh } from "./gltf.ts";

const PLUGIN_EXPORT_SCALE = 6.4;
const HEADER_END = "version 2.00\n".length + 12;
const VERTEX_SIZE = 40;

const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

/** Vertex positions and face count of an encoded `.mesh`. */
function decodeMesh(data: Buffer) {
  const vertexCount = data.readUInt32LE(HEADER_END - 8);
  const faceCount = data.readUInt32LE(HEADER_END - 4);
  const positions: number[][] = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = HEADER_END + vertex * VERTEX_SIZE;
    positions.push([0, 4, 8].map((at) => data.readFloatLE(offset + at)));
  }
  return { positions, faceCount };
}

const roundedKey = (position: number[]) =>
  position.map((value) => Math.round(value * 100)).join(",");

// teapot.fbx is teapot.glb exported by Blender with the Roblox Blender plugin's FBX settings.
test("FBX from the Blender plugin matches its glTF source at the plugin's scale", async () => {
  const fromFbx = decodeMesh(await fbxToMesh(fixture("teapot.fbx"), true));
  const fromGltf = decodeMesh(
    await gltfToMesh(fixture("teapot.glb"), {
      scale: PLUGIN_EXPORT_SCALE,
      center: true,
    }),
  );

  assert.equal(fromFbx.faceCount, fromGltf.faceCount);
  const gltfPositions = new Set(fromGltf.positions.map(roundedKey));
  const unmatched = fromFbx.positions.filter(
    (position) => !gltfPositions.has(roundedKey(position)),
  );
  assert.equal(unmatched.length, 0, `unmatched: ${unmatched.slice(0, 3)}`);
});
