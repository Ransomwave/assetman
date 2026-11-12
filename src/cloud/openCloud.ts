import { consola } from "consola";
import { setTimeout as sleep } from "node:timers/promises";
import { extname, posix } from "node:path";
import type { Creator } from "../project/config.ts";
import type { CloudState } from "../project/lockfile.ts";

const API_BASE = "https://apis.roblox.com";
const MAX_DISPLAY_NAME_LENGTH = 50;
const OPERATION_POLL_START_MS = 1000;
const OPERATION_POLL_ATTEMPTS = 10;
const MAX_RATE_LIMIT_RETRIES = 5;
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;

type UploadKind = {
  assetType: "Image" | "Audio" | "Model";
  contentType: string;
};

const UPLOAD_KINDS: Record<string, UploadKind> = {
  ".png": { assetType: "Image", contentType: "image/png" },
  ".jpg": { assetType: "Image", contentType: "image/jpeg" },
  ".jpeg": { assetType: "Image", contentType: "image/jpeg" },
  ".ogg": { assetType: "Audio", contentType: "audio/ogg" },
  ".mp3": { assetType: "Audio", contentType: "audio/mpeg" },
  ".wav": { assetType: "Audio", contentType: "audio/wav" },
  // Uploaded like the Roblox Blender plugin does: a Model holding one MeshPart.
  ".fbx": { assetType: "Model", contentType: "model/fbx" },
};

export function canUpload(assetPath: string): boolean {
  return extname(assetPath).toLowerCase() in UPLOAD_KINDS;
}

/** Whether the upload returns a Model ID rather than the ID references use. */
export function uploadsAsModel(assetPath: string): boolean {
  return UPLOAD_KINDS[extname(assetPath).toLowerCase()]?.assetType === "Model";
}

const MODERATION_STATUSES: Record<string, CloudState["status"]> = {
  Approved: "approved",
  Rejected: "rejected",
};

type Operation = {
  path: string;
  done?: boolean;
  response?: { assetId: string };
  error?: { code?: number; message?: string };
};

export class OpenCloudError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class OpenCloud {
  readonly #apiKey: string;

  constructor(apiKey: string) {
    this.#apiKey = apiKey;
  }

  /** Uploads a file as a new asset and returns its ID once Roblox has processed it. */
  async uploadAsset(
    assetPath: string,
    data: Buffer,
    creator: Creator,
  ): Promise<number> {
    const kind = UPLOAD_KINDS[extname(assetPath).toLowerCase()];
    if (!kind) throw new Error(`Can't upload ${assetPath}: unsupported type.`);

    const creatorKey = creator.type === "user" ? "userId" : "groupId";
    const request = {
      assetType: kind.assetType,
      displayName: posix
        .parse(assetPath)
        .name.slice(0, MAX_DISPLAY_NAME_LENGTH),
      description: "",
      creationContext: { creator: { [creatorKey]: String(creator.id) } },
    };

    const form = new FormData();
    form.append("request", JSON.stringify(request));
    form.append(
      "fileContent",
      new Blob([new Uint8Array(data)], { type: kind.contentType }),
      posix.basename(assetPath),
    );

    const operation = await this.#request<Operation>(
      "POST",
      "/assets/v1/assets",
      form,
    );
    const assetId = await this.#waitForOperation(operation);
    return Number(assetId);
  }

  /** Lets places in the universe use the asset (required for audio, and for images and meshes since 2026). */
  async grantUniverseAccess(
    universeId: number,
    assetId: number,
  ): Promise<void> {
    await this.#request(
      "PATCH",
      "/asset-permissions-api/v1/assets/permissions",
      JSON.stringify({
        subjectType: "Universe",
        subjectId: String(universeId),
        action: "Use",
        requests: [{ assetId: String(assetId) }],
      }),
    );
  }

  async getModerationStatus(assetId: number): Promise<CloudState["status"]> {
    const asset = await this.#request<{
      moderationResult?: { moderationState?: string };
    }>("GET", `/assets/v1/assets/${assetId}?readMask=moderationResult`);
    const state = asset.moderationResult?.moderationState ?? "";
    consola.debug(`Asset ${assetId} moderation state: ${state}`);
    return MODERATION_STATUSES[state] ?? "pending";
  }

  async #waitForOperation(operation: Operation): Promise<string> {
    let current = operation;
    let delay = OPERATION_POLL_START_MS;

    for (let attempt = 0; !current.done; attempt++) {
      if (attempt === OPERATION_POLL_ATTEMPTS) {
        throw new Error(`Upload operation ${current.path} timed out.`);
      }
      await sleep(delay);
      delay *= 2;
      current = await this.#request<Operation>(
        "GET",
        `/assets/v1/${operation.path}`,
      );
    }

    if (!current.response) {
      const reason = current.error?.message ?? "no response";
      throw new Error(`Upload failed: ${reason}`);
    }
    return current.response.assetId;
  }

  async #request<Result>(
    method: string,
    path: string,
    body?: FormData | string,
  ): Promise<Result> {
    const headers: Record<string, string> = { "x-api-key": this.#apiKey };
    if (typeof body === "string") headers["content-type"] = "application/json";

    for (let retry = 0; ; retry++) {
      const response = await fetch(API_BASE + path, { method, headers, body });

      if (response.status === 429 && retry < MAX_RATE_LIMIT_RETRIES) {
        const resetHeader = response.headers.get("x-ratelimit-reset");
        const waitSeconds =
          Number(resetHeader) || DEFAULT_RATE_LIMIT_WAIT_SECONDS;
        consola.info(`Rate limited by Roblox, waiting ${waitSeconds}s...`);
        await sleep(waitSeconds * 1000);
        continue;
      }

      const text = await response.text();
      if (!response.ok) {
        throw new OpenCloudError(
          response.status,
          `${method} ${path} failed (${response.status}): ${text}`,
        );
      }
      return (text ? JSON.parse(text) : {}) as Result;
    }
  }
}
