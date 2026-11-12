import { consola } from "consola";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CONFIG_FILE_NAME,
  type Config,
  type Creator,
  DEFAULT_CONFIG,
  writeConfig,
} from "../project/config.ts";
import { findStudioContentDir } from "../studio/install.ts";
import { connectStudio } from "../studio/mcp.ts";

const CREATOR_QUERY = `return game.CreatorId .. " " .. game.CreatorType.Name`;

export async function init(projectDir: string): Promise<void> {
  const configPath = join(projectDir, CONFIG_FILE_NAME);
  const alreadyExists = await access(configPath).then(
    () => true,
    () => false,
  );
  if (alreadyExists) throw new Error(`${CONFIG_FILE_NAME} already exists.`);

  const config: Config = { ...DEFAULT_CONFIG, ...(await readStudioPlace()) };
  await writeConfig(projectDir, config);
  await mkdir(join(projectDir, config.assets), { recursive: true });

  consola.success(
    `Created ${CONFIG_FILE_NAME} and ${config.assets}/. Add files there and run \`assetman sync\`.`,
  );
}

/** Reads the open place's IDs and owner from Studio, or nothing if Studio isn't reachable. */
async function readStudioPlace(): Promise<Partial<Config>> {
  let connection;
  try {
    connection = await connectStudio(await findStudioContentDir());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    consola.warn(
      `Couldn't read the place from Studio (${reason}). Fill in creator and universeId by hand.`,
    );
    return {};
  }

  try {
    const { studio } = connection;
    consola.info(`Using Studio: ${studio.name}`);

    const [creatorId, creatorType] = (
      await connection.runLuau(CREATOR_QUERY)
    ).split(" ");
    const creator: Creator = {
      type: creatorType === "Group" ? "group" : "user",
      id: Number(creatorId),
    };

    const isPublished = Boolean(studio.universeId);
    if (!isPublished) {
      consola.warn(
        "This place isn't published, so universeId is blank. Cloud uploads need it.",
      );
    }
    if (creator.type === "group") {
      consola.info(
        "This place is group-owned: the Open Cloud API key must belong to the group.",
      );
    }

    return {
      creator,
      universeId: isPublished ? studio.universeId : undefined,
      placeId: isPublished ? studio.placeId : undefined,
    };
  } finally {
    await connection.close();
  }
}
