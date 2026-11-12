import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Loads the closest `.env` at or above `startDir` into `process.env`.
 * Variables already set in the environment win.
 */
export function loadNearestEnvFile(startDir: string): void {
  let dir = startDir;
  while (true) {
    const envPath = join(dir, ".env");
    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
      return;
    }

    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
