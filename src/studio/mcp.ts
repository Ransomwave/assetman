import { select } from "@inquirer/prompts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { consola } from "consola";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../project/config.ts";
import { findStudioContentDir } from "./install.ts";

const SCAN_SCRIPT_URL = new URL("../../luau/scan.luau", import.meta.url);
const LUAU_STRING_LEVEL = "==========";

export type StudioInfo = {
  id: string;
  name: string;
  mode: string;
  placeId?: number;
  universeId?: number;
  file?: string;
};

export type StudioConnection = {
  studio: StudioInfo;
  runLuau(code: string): Promise<string>;
  close(): Promise<void>;
};

type ToolResult = {
  content?: { type: string; text?: string }[];
  isError?: boolean;
};

/**
 * Starts Studio's MCP server and picks the Studio window to talk to: the one
 * matching `placeId` if given, the only one open, or the user's choice.
 */
export async function connectStudio(
  contentDir: string,
  placeId?: number,
): Promise<StudioConnection> {
  // ponytail: Windows layout (StudioMCP.exe beside content/); Mac location unverified.
  const serverPath = join(contentDir, "..", "StudioMCP.exe");

  const client = new Client({ name: "assetman", version: "0.1.0" });
  await client.connect(
    new StdioClientTransport({ command: serverPath, stderr: "ignore" }),
  );

  const callTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> => {
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as ToolResult;
    const text = (result.content ?? []).map((part) => part.text ?? "").join("");
    if (result.isError) throw new Error(`Studio MCP ${name} failed: ${text}`);
    return text;
  };

  try {
    const { studios } = JSON.parse(
      await callTool("list_roblox_studios", {}),
    ) as { studios: StudioInfo[] };
    const studio = await pickStudio(studios, placeId);

    return {
      studio,
      runLuau: (code) =>
        callTool("execute_luau", {
          code,
          datamodel_type: "Edit",
          studio_id: studio.id,
        }),
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

/** Connects to the project's Studio, runs `action`, and closes the connection. */
export async function withStudio<T>(
  projectDir: string,
  action: (connection: StudioConnection) => Promise<T>,
): Promise<T> {
  const config = await loadConfig(projectDir);
  const connection = await connectStudio(
    await findStudioContentDir(),
    config.placeId,
  );
  consola.debug(`Using Studio: ${connection.studio.name}`);

  try {
    return await action(connection);
  } finally {
    await connection.close();
  }
}

async function pickStudio(
  studios: StudioInfo[],
  placeId: number | undefined,
): Promise<StudioInfo> {
  const editStudios = studios.filter((studio) => studio.mode === "Edit");
  if (editStudios.length === 0) {
    throw new Error("No Roblox Studio in Edit mode is connected to MCP.");
  }

  if (placeId !== undefined) {
    const matching = editStudios.find((studio) => studio.placeId === placeId);
    if (matching) return matching;
    const open = editStudios.map((studio) => studio.name).join(", ");
    throw new Error(
      `Place ${placeId} from assetman.json isn't open in Studio (open: ${open}).`,
    );
  }
  if (editStudios.length === 1) return editStudios[0];

  return select({
    message: "Which Studio?",
    choices: editStudios.map((studio) => ({
      name: studio.name,
      value: studio,
    })),
  });
}

/** Runs `luau/scan.luau` with the given input and returns its decoded result. */
export async function runScanScript<Result>(
  connection: StudioConnection,
  input: unknown,
): Promise<Result> {
  const json = JSON.stringify(input);
  const closing = `]${LUAU_STRING_LEVEL}]`;
  if (json.includes(closing))
    throw new Error("Input can't be embedded in Luau.");

  const script = await readFile(SCAN_SCRIPT_URL, "utf8");
  const decodeCall = `game:GetService("HttpService"):JSONDecode([${LUAU_STRING_LEVEL}[${json}${closing})`;
  const output = await connection.runLuau(
    `${script}\nreturn main(${decodeCall})\n`,
  );

  try {
    return JSON.parse(output) as Result;
  } catch {
    throw new Error(`Studio returned an unexpected result: ${output}`);
  }
}
