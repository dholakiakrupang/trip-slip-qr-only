import jsQR from "jsqr";
import { cropBilinearContrast, GEOMINE_PASS_REGEX } from "./qr-shared";

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorLike;
  }
}

let cachedDetector: BarcodeDetectorLike | null = null;

function getBarcodeDetector(): BarcodeDetectorLike | null {
  if (typeof window === "undefined" || typeof window.BarcodeDetector !== "function") {
    return null;
  }
  if (!cachedDetector) {
    cachedDetector = new window.BarcodeDetector({ formats: ["qr_code"] });
  }
  return cachedDetector;
}

/**
 * High-speed QR detector for live Android Chrome video frames and high-res snapshot canvases.
 * 1) Tries native hardware-accelerated BarcodeDetector directly (<15ms).
 * 2) If a GeoMine QP pass no was not yet decoded, runs fast pure-JS contrast-stretched ROI jsQR
 *    so tiny bottom-right QP codes or non-BarcodeDetector browsers still lock rapidly without AI/network.
 */
export async function detectQrCodesFast(
  canvas: HTMLCanvasElement,
  video?: HTMLVideoElement | null,
  deepRoiScan = false
): Promise<string[]> {
  const found = new Set<string>();

  try {
    const detector = getBarcodeDetector();
    if (detector) {
      // Scanning the raw <video> uses native sensor stream directly when available
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const videoResults = await detector.detect(video);
        for (const r of videoResults) {
          const val = r.rawValue?.trim();
          if (val) found.add(val);
        }
      }
      if (![...found].some((v) => GEOMINE_PASS_REGEX.test(v))) {
        const canvasResults = await detector.detect(canvas);
        for (const r of canvasResults) {
          const val = r.rawValue?.trim();
          if (val) found.add(val);
        }
      }
      if ([...found].some((v) => GEOMINE_PASS_REGEX.test(v))) {
        return [...found];
      }
    }
  } catch {
    // Fall back cleanly to jsQR
  }

  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [...found];
    const { width, height } = canvas;
    if (width < 40 || height < 40) return [...found];

    const imgData = ctx.getImageData(0, 0, width, height);
    const fullRes = jsQR(imgData.data, width, height, { inversionAttempts: "dontInvert" });
    if (fullRes?.data?.trim()) {
      found.add(fullRes.data.trim());
    }
    if ([...found].some((v) => GEOMINE_PASS_REGEX.test(v))) {
      return [...found];
    }

    const rois = deepRoiScan
      ? [
          { region: { x: 0.54, y: 0.65, w: 0.30, h: 0.27 }, scale: 2.5 },
          { region: { x: 0.46, y: 0.56, w: 0.46, h: 0.38 }, scale: 2.0 },
          { region: { x: 0.22, y: 0.12, w: 0.50, h: 0.36 }, scale: 1.8 },
          { region: { x: 0.04, y: 0.04, w: 0.46, h: 0.46 }, scale: 2.0 },
          { region: { x: 0.50, y: 0.04, w: 0.46, h: 0.46 }, scale: 2.0 },
          { region: { x: 0.04, y: 0.50, w: 0.46, h: 0.46 }, scale: 2.0 },
        ]
      : [
          { region: { x: 0.52, y: 0.60, w: 0.38, h: 0.32 }, scale: 2.0 },
          { region: { x: 0.24, y: 0.14, w: 0.48, h: 0.34 }, scale: 1.5 },
        ];

    for (const r of rois) {
      const cropped = cropBilinearContrast(imgData.data, width, height, r.region, r.scale);
      if (!cropped) continue;
      const res = jsQR(cropped.data, cropped.width, cropped.height, {
        inversionAttempts: deepRoiScan ? "attemptBoth" : "dontInvert",
      });
      if (res?.data?.trim()) {
        found.add(res.data.trim());
        if (GEOMINE_PASS_REGEX.test(res.data.trim())) {
          return [...found];
        }
      }
    }
  } catch {
    // Ignore transient decode failure
  }

  return [...found];
}
