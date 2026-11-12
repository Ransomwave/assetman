import { consola } from "consola";
import type { Lockfile } from "../project/lockfile.ts";
import { rewriteMap } from "../project/reconcile.ts";
import { runScanScript, withStudio } from "./mcp.ts";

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

/** Rewrites every old asset value in the open place to its current value. */
export async function rewriteReferences(
  projectDir: string,
  lockfile: Lockfile,
  hasStudioFlags: boolean,
): Promise<void> {
  const rewrites = Object.fromEntries(rewriteMap(lockfile));
  const report = await withStudio(projectDir, (connection) =>
    runScanScript<RewriteReport>(connection, { mode: "rewrite", rewrites }),
  );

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
