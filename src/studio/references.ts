import { consola } from "consola";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { upscalePixelated } from "../convert/image.ts";
import type { Lockfile } from "../project/lockfile.ts";
import {
  LOCAL_SCHEME,
  pixelatedCopyPath,
  rewriteMap,
} from "../project/reconcile.ts";
import { runScanScript, type StudioConnection, withStudio } from "./mcp.ts";

type Problem = {
  path: string;
  property: string;
  value: string;
  reason: string;
};
type RewriteReport = {
  changed: number;
  scriptsChanged: number;
  problems: Problem[];
  /** SurfaceAppearances/MaterialVariants using local textures. */
  pbrLocal: string[];
};

/** Which of `values` the open place references (instance properties and script strings). */
export async function findReferencedValues(
  projectDir: string,
  values: string[],
): Promise<Set<string>> {
  const wanted = Object.fromEntries(values.map((value) => [value, true]));
  const { used } = await withStudio(projectDir, (connection) =>
    runScanScript<{ used: string[] }>(connection, {
      mode: "findUsed",
      values: wanted,
    }),
  );
  return new Set(used);
}

/**
 * Rewrites every old asset value in the open place to its current value.
 * Pixelated SurfaceAppearances with local maps get upscaled copies and Default sampling instead.
 */
export async function rewriteReferences(
  projectDir: string,
  contentDir: string,
  lockfile: Lockfile,
  hasStudioFlags: boolean,
): Promise<void> {
  const rewrites = Object.fromEntries(rewriteMap(lockfile));
  const report = await withStudio(projectDir, async (connection) => {
    await writePixelatedCopies(connection, contentDir, lockfile, rewrites);
    return runScanScript<RewriteReport>(connection, {
      mode: "rewrite",
      rewrites,
    });
  });

  if (report.changed > 0) {
    consola.success(
      `Rewrote ${report.changed} references in Studio (${report.scriptsChanged} scripts).`,
    );
  }
  for (const problem of report.problems) {
    consola.warn(
      `Couldn't rewrite ${problem.path}.${problem.property} (${problem.value}): ${problem.reason}`,
    );
  }

  if (report.pbrLocal.length > 0 && !hasStudioFlags) {
    consola.warn(
      'Local textures on SurfaceAppearance/MaterialVariant only render with "studioFlags": true in assetman.json:\n' +
        report.pbrLocal.map((path) => `  ${path}`).join("\n"),
    );
  }
}

/** Writes upscaled copies of the local maps Pixelated SurfaceAppearances use, before the rewrite points at them. */
async function writePixelatedCopies(
  connection: StudioConnection,
  contentDir: string,
  lockfile: Lockfile,
  rewrites: Record<string, string>,
): Promise<void> {
  const { values } = await runScanScript<{ values: string[] }>(connection, {
    mode: "findPixelated",
    rewrites,
  });

  // Only this project's own copies, so a value from the place can't point the write elsewhere.
  const ownLocalValues = new Set(
    Object.values(lockfile).map((entry) => entry.local),
  );
  for (const value of values) {
    if (!ownLocalValues.has(value)) continue;

    const relativeCopyPath = value.slice(LOCAL_SCHEME.length);
    const copyPath = join(contentDir, relativeCopyPath);
    const upscaledPath = join(contentDir, pixelatedCopyPath(relativeCopyPath));
    const alreadyWritten = await access(upscaledPath).then(
      () => true,
      () => false,
    );
    if (alreadyWritten) continue;

    await writeFile(
      upscaledPath,
      await upscalePixelated(await readFile(copyPath)),
    );
  }
}

/** Loads an uploaded Model in Studio and returns the ID of the single mesh inside it. */
export async function findMeshIdInModel(
  projectDir: string,
  modelId: number,
): Promise<number> {
  const { meshIds } = await withStudio(projectDir, (connection) =>
    runScanScript<{ meshIds: string[] }>(connection, {
      mode: "findMeshIds",
      modelId,
    }),
  );

  if (meshIds.length !== 1) {
    throw new Error(
      `Model ${modelId} has ${meshIds.length} MeshParts; assetman needs exactly one per file.`,
    );
  }
  const meshId = Number(meshIds[0].match(/\d+$/)?.[0]);
  if (!meshId)
    throw new Error(`Unexpected MeshId in Model ${modelId}: ${meshIds[0]}`);
  return meshId;
}
