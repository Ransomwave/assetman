#!/usr/bin/env node
import { Command } from "commander";
import { consola } from "consola";
import { findProjectDir } from "./project/config.ts";
import { loadNearestEnvFile } from "./project/env.ts";
import { printAssetId } from "./commands/id.ts";
import { init } from "./commands/init.ts";
import { listUnmanaged } from "./commands/unmanaged.ts";
import { sync } from "./commands/sync.ts";

loadNearestEnvFile(process.cwd());

const program = new Command("assetman")
  .description("Local files manager for Roblox assets.")
  .option("-v, --verbose", "show debug output")
  .hook("preAction", (command) => {
    if (command.opts().verbose) consola.level = 4;
  });

program
  .command("init")
  .description("create assetman.json and the assets folder")
  .action(() => init(process.cwd()));

program
  .command("sync")
  .description("copy changed assets into Studio and update the lockfile")
  .option("--dry-run", "only show changes; exit 1 if anything is out of date")
  .option("-y, --yes", "apply without asking")
  .option(
    "--upload [paths...]",
    "upload out-of-date assets the open place uses (all, or only these files/folders)",
  )
  .option(
    "--include-unused",
    "with --upload, also upload assets the open place doesn't reference",
  )
  .action((options) => sync(findProjectDir(process.cwd()), options));

program
  .command("unmanaged")
  .description(
    "list asset references in the open place that assetman doesn't manage",
  )
  .action(() => listUnmanaged(findProjectDir(process.cwd())));

program
  .command("id")
  .description("print the asset ID references to a file should use")
  .argument("<path>", "the asset file")
  .action((path) => printAssetId(findProjectDir(process.cwd()), path));

try {
  await program.parseAsync();
} catch (error) {
  const isPromptCancelled =
    error instanceof Error && error.name === "ExitPromptError";
  if (!isPromptCancelled) {
    consola.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
