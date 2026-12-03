import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  looksLikeNormalMap,
  processPbrTexture,
  upscalePixelated,
} from "./image.ts";
import { localExtension, readLocalCopy } from "./localCopy.ts";
import { DEFAULT_MESH_OPTIONS } from "./mesh.ts";

const PBR_OPTIONS = { mesh: DEFAULT_MESH_OPTIONS, fixLocalPbrTextures: true };
const PLAIN_OPTIONS = {
  mesh: DEFAULT_MESH_OPTIONS,
  fixLocalPbrTextures: false,
};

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
  const output = await processPbrTexture(
    "nor.png",
    await solidPng([100, 140, 250], 3),
  );
  assert.deepEqual(await firstPixel(output), [100, 140, 250, 100]);
});

test("RGB color maps get an opaque alpha channel", async () => {
  const output = await processPbrTexture(
    "tex.png",
    await solidPng([152, 98, 52], 3),
  );
  assert.deepEqual(await firstPixel(output), [152, 98, 52, 255]);
});

test("grayscale and RGBA PNGs pass through unchanged", async () => {
  const gray = await solidPng([165], 1);
  assert.equal(await processPbrTexture("rough.png", gray), gray);

  const rgba = await solidPng([1, 2, 3, 40], 4);
  assert.equal(await processPbrTexture("logo.png", rgba), rgba);
});

test("audio copies are untouched and JPEG copies become PNG", async () => {
  const directory = await mkdtemp(join(tmpdir(), "assetman-"));
  const audioPath = join(directory, "door.ogg");
  await writeFile(audioPath, "OggS");
  const copy = await readLocalCopy("door.ogg", audioPath, PBR_OPTIONS);
  assert.equal(copy.toString(), "OggS");
  await rm(directory, { recursive: true });

  assert.equal(localExtension("photo.JPG"), ".png");
  assert.equal(localExtension("door.ogg"), ".ogg");
  assert.equal(localExtension("house.fbx"), ".mesh");
});

test("without fixLocalPbrTextures, PNGs pass through and JPEGs only become PNG", async () => {
  const directory = await mkdtemp(join(tmpdir(), "assetman-"));
  const pngPath = join(directory, "tex.png");
  const rgb = await solidPng([152, 98, 52], 3);
  await writeFile(pngPath, rgb);
  assert.deepEqual(await readLocalCopy("tex.png", pngPath, PLAIN_OPTIONS), rgb);

  const jpegPath = join(directory, "photo.jpg");
  await writeFile(jpegPath, await sharp(rgb).jpeg().toBuffer());
  const copy = await readLocalCopy("photo.jpg", jpegPath, PLAIN_OPTIONS);
  const { format, channels } = await sharp(copy).metadata();
  assert.equal(format, "png");
  assert.equal(channels, 3);

  await rm(directory, { recursive: true });
});

test("pixel art upscales by a whole factor to at most 1024 px, keeping exact pixels", async () => {
  const raw = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255]);
  const source = await sharp(raw, { raw: { width: 3, height: 1, channels: 4 } })
    .png()
    .toBuffer();

  const output = await upscalePixelated(source);
  const { data, info } = await sharp(output)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1023, 341]);
  const pixelAt = (x: number) => [...data.subarray(x * 4, x * 4 + 4)];
  assert.deepEqual(pixelAt(340), [255, 0, 0, 255]);
  assert.deepEqual(pixelAt(341), [0, 0, 255, 255]);
  assert.deepEqual(pixelAt(1022), [0, 255, 0, 255]);
});
