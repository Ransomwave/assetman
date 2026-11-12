import { consola } from "consola";
import { currentValue, readLockfile } from "../project/lockfile.ts";
import { runScanScript, withStudio } from "../studio/mcp.ts";

type ScanReport = { unmanaged: Record<string, string[]> };

/** Lists asset references in the open place that assetman doesn't manage. */
export async function listUnmanaged(projectDir: string): Promise<void> {
  const lockfile = await readLockfile(projectDir);

  const known: Record<string, boolean> = {};
  for (const entry of Object.values(lockfile)) {
    const current = currentValue(entry);
    if (current) known[current] = true;
    for (const value of entry.history) known[value] = true;
  }

  const report = await withStudio(projectDir, (connection) =>
    runScanScript<ScanReport>(connection, { mode: "scan", known }),
  );

  const values = Object.keys(report.unmanaged).sort();
  if (values.length === 0) {
    consola.success("No unmanaged asset references found.");
    return;
  }

  consola.info(`${values.length} unmanaged asset references:`);
  for (const value of values) {
    consola.log(`  ${value}`);
    for (const path of report.unmanaged[value]) consola.log(`      ${path}`);
  }
}
