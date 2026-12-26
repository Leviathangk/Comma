/**
 * Canvas rasterization helpers for non-destructive UV crops:
 * - Exports cropped PNG bytes/Blob for Download, Send to Chat, and cropped AI edits
 * - Generates 48x48 rounded-pill thumbnail data URLs for the Chat Composer
 */

import { isFullCrop, normalizeCrop, type WhiteboardCrop } from "./engine/schema";
import type { DecodedImageSource } from "./engine/lodCache";

export interface RasterizedCropResult {
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
}

function sourceDimensions(src: DecodedImageSource): { width: number; height: number } {
  if (typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement) {
    return {
      width: src.naturalWidth || src.width || 1,
      height: src.naturalHeight || src.height || 1,
    };
  }
  return { width: src.width || 1, height: src.height || 1 };
}

export async function decodeBlobToImage(
  blob: Blob
): Promise<DecodedImageSource | null> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* Fallback below */
    }
  }
  if (
    typeof Image !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    const url = URL.createObjectURL(blob);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.addEventListener("load", () => resolve(img), { once: true });
        img.addEventListener("error", () => reject(new Error("Image decode failed")), {
          once: true,
        });
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return null;
}

/**
 * Rasterizes the normalized UV `crop` region of `source` into PNG bytes.
 */
export async function rasterizeCropToPng(
  source: DecodedImageSource,
  rawCrop: WhiteboardCrop | null | undefined
): Promise<RasterizedCropResult> {
  const crop = normalizeCrop(rawCrop);
  const { width: imgW, height: imgH } = sourceDimensions(source);
  const sx = Math.round(crop.u0 * imgW);
  const sy = Math.round(crop.v0 * imgH);
  const sw = Math.max(1, Math.round((crop.u1 - crop.u0) * imgW));
  const sh = Math.max(1, Math.round((crop.v1 - crop.v0) * imgH));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable for crop export.");
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Failed to encode cropped PNG."))),
      "image/png"
    );
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { blob, bytes, width: sw, height: sh };
}

/**
 * Generates a small PNG `data:` URL thumbnail of the (optionally cropped) node
 * for the composer pill chip `[24x24 thumb] title ×`.
 */
export function createThumbnailDataUrl(
  source: DecodedImageSource | null,
  rawCrop: WhiteboardCrop | null | undefined,
  size = 48
): string | undefined {
  if (!source || typeof document === "undefined") return undefined;
  const crop = normalizeCrop(rawCrop);
  const { width: imgW, height: imgH } = sourceDimensions(source);
  const sx = isFullCrop(crop) ? 0 : Math.round(crop.u0 * imgW);
  const sy = isFullCrop(crop) ? 0 : Math.round(crop.v0 * imgH);
  const sw = isFullCrop(crop)
    ? imgW
    : Math.max(1, Math.round((crop.u1 - crop.u0) * imgW));
  const sh = isFullCrop(crop)
    ? imgH
    : Math.max(1, Math.round((crop.v1 - crop.v0) * imgH));

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;

  // Cover-fit into square thumbnail
  const scale = Math.max(size / sw, size / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (size - dw) * 0.5;
  const dy = (size - dh) * 0.5;
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
  try {
    return canvas.toDataURL("image/png");
  } catch {
    return undefined;
  }
}

export async function measureImageBlobDimensions(
  blob: Blob
): Promise<{ width: number; height: number }> {
  const decoded = await decodeBlobToImage(blob);
  if (!decoded) return { width: 512, height: 512 };
  const dims = sourceDimensions(decoded);
  if (typeof ImageBitmap !== "undefined" && decoded instanceof ImageBitmap) {
    decoded.close();
  }
  return dims;
}
