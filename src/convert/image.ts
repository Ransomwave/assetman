import { extname } from "node:path";
import sharp from "sharp";

export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

// Tangent-space normal maps average to (128, 128, ~255): flat surfaces point straight out.
const NORMAL_MAP_MIN_BLUE_MEAN = 200;
const NORMAL_MAP_NEUTRAL = 128;
const NORMAL_MAP_MAX_RED_GREEN_DRIFT = 32;

// Roblox's maximum texture size.
const PIXELATED_MAX_SIZE = 1024;

/** Re-encodes an image as PNG, which Studio's local loader expects; PNGs are kept as is. */
export async function toPng(assetPath: string, data: Buffer): Promise<Buffer> {
  const isPng = extname(assetPath).toLowerCase() === ".png";
  return isPng ? data : sharp(data).png().toBuffer();
}

/**
 * Converts a PBR texture into what Studio's local loader expects, always as PNG.
 *
 * - RGB images get an opaque alpha channel (the loader treats RGB color maps as transparent).
 * - Normal maps get X copied into alpha (the loader reads normals swizzled: X from A, Y from G).
 * - Everything else is kept as is.
 */
export async function processPbrTexture(
  assetPath: string,
  data: Buffer,
): Promise<Buffer> {
  const { channels } = await sharp(data).stats();
  if (looksLikeNormalMap(channels.map((channel) => channel.mean))) {
    return swizzleNormalMap(data);
  }
  if (channels.length === 3) {
    return sharp(data).ensureAlpha().png().toBuffer();
  }

  return toPng(assetPath, data);
}

// ponytail: pixel-statistics heuristic; add a per-asset override if it misfires.
export function looksLikeNormalMap(channelMeans: number[]): boolean {
  if (channelMeans.length < 3) return false;
  const [red, green, blue] = channelMeans;
  const isNeutral = (mean: number) =>
    Math.abs(mean - NORMAL_MAP_NEUTRAL) <= NORMAL_MAP_MAX_RED_GREEN_DRIFT;
  return blue >= NORMAL_MAP_MIN_BLUE_MEAN && isNeutral(red) && isNeutral(green);
}

async function swizzleNormalMap(data: Buffer): Promise<Buffer> {
  const { data: rgb, info } = await sharp(data)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixelCount = info.width * info.height;
  const rgba = Buffer.alloc(pixelCount * 4);
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const red = rgb[pixel * 3];
    rgba[pixel * 4] = red;
    rgba[pixel * 4 + 1] = rgb[pixel * 3 + 1];
    rgba[pixel * 4 + 2] = rgb[pixel * 3 + 2];
    rgba[pixel * 4 + 3] = red;
  }

  return sharp(rgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

/**
 * Scales pixel art up by the largest whole factor that stays within 1024 px, keeping hard
 * pixel edges, so it looks crisp under Default (bilinear) sampling.
 */
export async function upscalePixelated(data: Buffer): Promise<Buffer> {
  const { width, height } = await sharp(data).metadata();
  const factor = Math.max(
    1,
    Math.floor(PIXELATED_MAX_SIZE / Math.max(width, height)),
  );
  return sharp(data)
    .resize(width * factor, height * factor, { kernel: "nearest" })
    .png()
    .toBuffer();
}
