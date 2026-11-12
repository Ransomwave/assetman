import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureStudioFlags } from "./install.ts";

test("ensureStudioFlags keeps existing flags and only writes when needed", async () => {
  const versionDir = await mkdtemp(join(tmpdir(), "assetman-"));
  const contentDir = join(versionDir, "content");
  const settingsDir = join(versionDir, "ClientSettings");
  const settingsPath = join(settingsDir, "ClientAppSettings.json");

  await mkdir(settingsDir);
  await writeFile(settingsPath, JSON.stringify({ DFIntSomethingElse: 5 }));

  assert.equal(await ensureStudioFlags(contentDir), true);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
    DFIntSomethingElse: 5,
    FFlagRenderSurfaceAppearanceLocalAssets: true,
  });

  assert.equal(await ensureStudioFlags(contentDir), false);
});
