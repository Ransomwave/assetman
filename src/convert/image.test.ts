import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looksLikeNormalMap, processImage } from "./image.ts";
import { localExtension, readLocalCopy } from "./localCopy.ts";
import { DEFAULT_MESH_OPTIONS } from "./mesh.ts";

async function solidPng(pixel: number[], channels: 1 | 3 | 4): Promise<Buffer> {
  const size = 2;
  const raw = Buffer.from(
    Array.from({ length: size * size }, () => pixel).flat(),
  );
  const image = sharp(raw, { raw: { width: size, height: size, channels } });
  const encoded = channels === 1 ? image.toColourspace("b-w") : image;
  return encoded.png().toBuffer();
}

async function firstPixel(png: Buffer): Promise<number[]> {
  const { data, info } = await sharp(png)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data.subarray(0, info.channels)];
}

test("detects tangent-space normal maps by channel means", () => {
  assert.equal(looksLikeNormalMap([131, 133, 242]), true);
  assert.equal(looksLikeNormalMap([127, 126, 251]), true);
  assert.equal(looksLikeNormalMap([152, 98, 52]), false);
  assert.equal(looksLikeNormalMap([231, 150, 2, 255]), false);
  assert.equal(looksLikeNormalMap([165]), false);
});

test("normal maps get X copied into alpha", async () => {
  const output = await processImage(
    "nor.png",
    await solidPng([100, 140, 250], 3),
  );
  assert.deepEqual(await firstPixel(output), [100, 140, 250, 100]);
});

test("RGB color maps get an opaque alpha channel", async () => {
  const output = await processImage(
    "tex.png",
    await solidPng([152, 98, 52], 3),
  );
  assert.deepEqual(await firstPixel(output), [152, 98, 52, 255]);
});

test("grayscale and RGBA PNGs pass through unchanged", async () => {
  const gray = await solidPng([165], 1);
  assert.equal(await processImage("rough.png", gray), gray);

  const rgba = await solidPng([1, 2, 3, 40], 4);
  assert.equal(await processImage("logo.png", rgba), rgba);
});

test("audio copies are untouched and JPEG copies become PNG", async () => {
  const directory = await mkdtemp(join(tmpdir(), "assetman-"));
  const audioPath = join(directory, "door.ogg");
  await writeFile(audioPath, "OggS");
  const copy = await readLocalCopy("door.ogg", audioPath, DEFAULT_MESH_OPTIONS);
  assert.equal(copy.toString(), "OggS");
  await rm(directory, { recursive: true });

  assert.equal(localExtension("photo.JPG"), ".png");
  assert.equal(localExtension("door.ogg"), ".ogg");
  assert.equal(localExtension("house.fbx"), ".mesh");
});
