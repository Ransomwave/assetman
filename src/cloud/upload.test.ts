import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { Lockfile } from "../project/lockfile.ts";
import { pathsToUpload } from "./upload.ts";

const HASH = "a".repeat(64);
const ASSETS_DIR = resolve("project", "assets");

const lockfile: Lockfile = {
  "sfx/door.ogg": { hash: HASH, history: [] },
  "sfx/uploaded.ogg": {
    hash: HASH,
    cloud: { id: 1, hash: HASH, status: "approved" },
    history: [],
  },
  "ui/logo.png": { hash: HASH, history: [] },
  "ui/old.png": { deleted: true, history: [] },
  "models/house.fbx": { hash: HASH, history: [] },
  "models/teapot.glb": { hash: HASH, history: [] },
};

const select = (selection: boolean | string[]) =>
  pathsToUpload(lockfile, selection, ASSETS_DIR);

test("selects out-of-date assets by file or folder, skipping glTF meshes", () => {
  assert.deepEqual(select(false), []);
  assert.deepEqual(select(true), [
    "sfx/door.ogg",
    "ui/logo.png",
    "models/house.fbx",
  ]);
  assert.deepEqual(select(["sfx/"]), ["sfx/door.ogg"]);
  assert.deepEqual(select([".\\ui\\logo.png"]), ["ui/logo.png"]);
  assert.deepEqual(select(["models/house.fbx"]), ["models/house.fbx"]);
  assert.deepEqual(select(["models/teapot.glb"]), []);
  assert.deepEqual(select(["sf"]), []);
});

test("accepts paths relative to the current folder", () => {
  assert.deepEqual(select([join("project", "assets", "ui", "logo.png")]), [
    "ui/logo.png",
  ]);
  assert.deepEqual(select([join(ASSETS_DIR, "sfx")]), ["sfx/door.ogg"]);
  assert.deepEqual(select([join("project", "assets")]), [
    "sfx/door.ogg",
    "ui/logo.png",
    "models/house.fbx",
  ]);
});
