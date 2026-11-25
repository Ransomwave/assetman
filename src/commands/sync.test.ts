import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_MESH_OPTIONS } from "../convert/mesh.ts";
import { scanAssets } from "./sync.ts";

test("skips files matching the ignore globs", async () => {
  const assetsDir = await mkdtemp(join(tmpdir(), "assetman-"));
  await mkdir(join(assetsDir, "sfx", "wip"), { recursive: true });
  for (const path of ["sfx/door.ogg", "sfx/door_old.ogg", "sfx/wip/test.ogg"]) {
    await writeFile(join(assetsDir, path), "OggS");
  }

  const ignore = ["**/*_old.*", "sfx/wip/**"];
  const assets = await scanAssets(
    assetsDir,
    { mesh: DEFAULT_MESH_OPTIONS, fixLocalPbrTextures: false },
    ignore,
  );
  assert.deepEqual(
    assets.map((asset) => asset.path),
    ["sfx/door.ogg"],
  );
  await rm(assetsDir, { recursive: true });
});
