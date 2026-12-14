import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Returns the closest folder at or above `startDir` that contains `fileName`. */
export function findUp(startDir: string, fileName: string): string | undefined {
  let dir = startDir;
  while (true) {
    if (existsSync(join(dir, fileName))) return dir;

    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
