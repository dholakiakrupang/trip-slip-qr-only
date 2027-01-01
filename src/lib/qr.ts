import sharp from "sharp";
import jsQR from "jsqr";
import { cropBilinearContrast, GEOMINE_PASS_REGEX, inspectQrPayload } from "./qr-shared";
import type { QrDecodedItem, QrInspectionResult } from "./types";

export { cropBilinearContrast, GEOMINE_PASS_REGEX, inspectQrPayload };

interface ScanRoi {
  label: string;
  region: { x: number; y: number; w: number; h: number } | null;
  scale: number;
  enhance: boolean;
}

const ROYALTY_SCAN_ROIS: ScanRoi[] = [
  { label: "full", region: null, scale: 1, enhance: false },
  { label: "bot_right_tight", region: { x: 0.56, y: 0.68, w: 0.25, h: 0.22 }, scale: 4.0, enhance: true },
  { label: "bot_right_wide", region: { x: 0.50, y: 0.62, w: 0.38, h: 0.30 }, scale: 3.0, enhance: true },
  { label: "center_top", region: { x: 0.25, y: 0.14, w: 0.45, h: 0.32 }, scale: 2.5, enhance: true },
  { label: "top_left", region: { x: 0.05, y: 0.05, w: 0.45, h: 0.45 }, scale: 2.5, enhance: true },
  { label: "top_right", region: { x: 0.50, y: 0.05, w: 0.45, h: 0.45 }, scale: 2.5, enhance: true },
  { label: "bot_left", region: { x: 0.05, y: 0.50, w: 0.45, h: 0.45 }, scale: 2.5, enhance: true },
];

/**
 * Decodes QR codes from a JPEG/PNG image buffer using fast single-pass sharp decode + multi-ROI jsQR.
 */
export async function decodeQrCodesFromImageBuffer(
  imageBuffer: Buffer,
  clientHints: string[] = []
): Promise<QrInspectionResult> {
  const seen = new Map<string, QrDecodedItem>();

  for (const raw of clientHints) {
    const trimmed = raw.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.set(trimmed, { raw: trimmed, kind: "unknown", roi: "client_detector" });
    }
  }

  if ([...seen.keys()].some((v) => GEOMINE_PASS_REGEX.test(v))) {
    return inspectQrPayload([...seen.values()]);
  }

  try {
    const base = await sharp(imageBuffer)
      .rotate()
      .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const width = base.info.width;
    const height = base.info.height;
    const channels = base.info.channels;

    if (width > 0 && height > 0 && channels === 4) {
      for (const roi of ROYALTY_SCAN_ROIS) {
        const values = [...seen.keys()];
        if (values.some((v) => GEOMINE_PASS_REGEX.test(v))) break;

        if (!roi.region) {
          const decoded = jsQR(
            new Uint8ClampedArray(base.data.buffer, base.data.byteOffset, base.data.byteLength),
            width,
            height,
            { inversionAttempts: "attemptBoth" }
          );
          if (decoded?.data?.trim() && !seen.has(decoded.data.trim())) {
            seen.set(decoded.data.trim(), {
              raw: decoded.data.trim(),
              kind: "unknown",
              roi: roi.label,
            });
          }
          continue;
        }

        const cropped = cropBilinearContrast(base.data, width, height, roi.region, roi.scale);
        if (!cropped) continue;
        const decoded = jsQR(cropped.data, cropped.width, cropped.height, {
          inversionAttempts: "attemptBoth",
        });
        if (decoded?.data?.trim() && !seen.has(decoded.data.trim())) {
          seen.set(decoded.data.trim(), {
            raw: decoded.data.trim(),
            kind: "unknown",
            roi: roi.label,
          });
        }
      }
    }
  } catch {
    // Preserve clean fallback even on malformed images
  }

  return inspectQrPayload([...seen.values()]);
}
