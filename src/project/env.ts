import { join } from "node:path";
import { findUp } from "./findUp.ts";

/**
 * Loads the closest `.env` at or above `startDir` into `process.env`.
 * Variables already set in the environment win.
 */
export function loadNearestEnvFile(startDir: string): void {
  const envDir = findUp(startDir, ".env");
  if (envDir) process.loadEnvFile(join(envDir, ".env"));
}
