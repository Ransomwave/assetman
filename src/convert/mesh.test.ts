import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { collectTriangles, gltfToMesh } from "./gltf.ts";
import { boundingBoxCenter, computeTangents, encodeMesh } from "./mesh.ts";

function triangleDocument(scale: [number, number, number]): Document {
  const document = new Document();
  const buffer = document.createBuffer();
  const position = document
    .createAccessor()
    .setType("VEC3")
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
    .setBuffer(buffer);
  const primitive = document
    .createPrimitive()
    .setAttribute("POSITION", position);
  const mesh = document.createMesh().addPrimitive(primitive);
  const node = document
    .createNode()
    .setMesh(mesh)
    .setTranslation([10, 0, 0])
    .setScale(scale);
  document.createScene().addChild(node);
  return document;
}

test("applies node transforms and computes normals", () => {
  const mesh = collectTriangles(triangleDocument([1, 1, 1]));

  assert.deepEqual(mesh.positions, [10, 0, 0, 11, 0, 0, 10, 1, 0]);
  assert.deepEqual(mesh.indices, [0, 1, 2]);
  assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(mesh.uvs, [0, 0, 0, 0, 0, 0]);
});

test("mirrored nodes keep their faces pointing outwards", () => {
  const mesh = collectTriangles(triangleDocument([-1, 1, 1]));

  assert.deepEqual(mesh.indices, [0, 2, 1]);
  assert.deepEqual(mesh.normals.slice(0, 3), [0, 0, 1]);
});

test("encodes the v2.00 layout", () => {
  const mesh = collectTriangles(triangleDocument([1, 1, 1]));
  const data = encodeMesh(mesh);
  const headerStart = "version 2.00\n".length;

  assert.equal(data.subarray(0, headerStart).toString(), "version 2.00\n");
  assert.equal(data.readUInt16LE(headerStart), 12);
  assert.equal(data.readUInt8(headerStart + 2), 40);
  assert.equal(data.readUInt8(headerStart + 3), 12);
  assert.equal(data.readUInt32LE(headerStart + 4), 3);
  assert.equal(data.readUInt32LE(headerStart + 8), 1);
  assert.equal(data.length, headerStart + 12 + 3 * 40 + 12);

  const secondVertex = headerStart + 12 + 40;
  assert.equal(data.readFloatLE(secondVertex), 11);
  assert.equal(data.readUInt32LE(data.length - 4), 2);
});

test("tangents follow the U direction", () => {
  const tangents = computeTangents({
    positions: [0, 0, 0, 2, 0, 0, 0, 2, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
  });

  assert.deepEqual(tangents.slice(0, 4), [1, 0, 0, 1]);
});

test("finds the bounding box center", () => {
  assert.deepEqual(
    boundingBoxCenter([10, 0, 0, 11, 0, 0, 10, 1, 4]),
    [10.5, 0.5, 2],
  );
  assert.deepEqual(boundingBoxCenter([]), [0, 0, 0]);
});

test("centers, scales and turns meshes to face Roblox's front", async () => {
  const directory = await mkdtemp(join(tmpdir(), "assetman-"));
  const sourcePath = join(directory, "triangle.glb");
  await new NodeIO().write(sourcePath, triangleDocument([1, 1, 1]));

  const data = await gltfToMesh(sourcePath, { scale: 2, center: true });
  const firstVertex = "version 2.00\n".length + 12;
  const readFloats = (offset: number) =>
    [0, 1, 2].map((axis) => data.readFloatLE(offset + axis * 4));

  // Triangle spans x 10..11 and y 0..1, so its center is (10.5, 0.5, 0).
  assert.deepEqual(readFloats(firstVertex), [1, -1, -0]);
  assert.deepEqual(readFloats(firstVertex + 12), [-0, 0, -1]);
  await rm(directory, { recursive: true });
});
