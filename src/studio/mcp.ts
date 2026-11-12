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
// Studio's MCP cuts replies off at 100,000 characters; stay well under it.
const CHUNK_BYTES = 90_000;
const OUTPUT_GLOBAL = "assetmanOutput";
const CHUNKED_MARKER = "assetman:chunked:";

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
  const reply = await connection.runLuau(
    `${script}
const output = main(${decodeCall})
if #output <= ${CHUNK_BYTES} then
\treturn output
end
_G.${OUTPUT_GLOBAL} = output
return "${CHUNKED_MARKER}" .. #output
`,
  );

  const output = reply.startsWith(CHUNKED_MARKER)
    ? await readChunkedOutput(
        connection,
        Number(reply.slice(CHUNKED_MARKER.length)),
      )
    : reply;

  try {
    return JSON.parse(output) as Result;
  } catch {
    throw new Error(
      `Studio returned an unexpected result: ${output.slice(0, 500)}`,
    );
  }
}

/**
 * Reads a result Studio parked in `_G` because it was too long for one MCP reply,
 * in pieces that never split a UTF-8 character.
 */
export async function readChunkedOutput(
  connection: StudioConnection,
  byteLength: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let start = 1;
  try {
    while (start <= byteLength) {
      const chunk = await connection.runLuau(`
const output: string = _G.${OUTPUT_GLOBAL}
local stop = math.min(${start} + ${CHUNK_BYTES} - 1, #output)
-- Back up past UTF-8 continuation bytes so the next chunk starts on a whole character.
while stop < #output and bit32.band(string.byte(output, stop + 1), 0xC0) == 0x80 do
\tstop -= 1
end
return string.sub(output, ${start}, stop)
`);
      const bytes = Buffer.from(chunk, "utf8");
      if (bytes.length === 0)
        throw new Error("Studio returned an empty chunk.");
      chunks.push(bytes);
      start += bytes.length;
    }
  } finally {
    await connection.runLuau(`_G.${OUTPUT_GLOBAL} = nil`);
  }
  return Buffer.concat(chunks).toString("utf8");
}
