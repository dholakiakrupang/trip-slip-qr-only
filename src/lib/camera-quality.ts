export type CameraHintCode =
  | "more_light"
  | "reduce_glare"
  | "hold_steady"
  | "move_closer"
  | "focusing"
  | "ready";

export interface FrameQualityMetrics {
  brightness: number; // 0..255
  glareRatio: number; // 0..1
  sharpness: number; // Laplacian variance proxy
  edgeCoverage: number; // Fraction of strong gradient pixels inside ROI
  motionMad: number; // Frame-to-frame luma diff
  isReadyToCapture: boolean;
  hintCode: CameraHintCode;
  hintMessage: string;
}

export interface FrameLumaResult {
  luma: Uint8Array;
  width: number;
  height: number;
  brightness: number;
  glareRatio: number;
  sharpness: number;
  edgeCoverage: number;
}

/**
 * Extracts grayscale luma + lighting + sharpness + framing metrics inside the central guide ROI.
 */
export function computeFrameLumaMetrics(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): FrameLumaResult {
  const total = width * height;
  const luma = new Uint8Array(total);

  // Focus analysis on the central guide rectangle (x: 12%..88%, y: 12%..88%)
  const xStart = Math.max(1, Math.floor(width * 0.12));
  const xEnd = Math.min(width - 2, Math.floor(width * 0.88));
  const yStart = Math.max(1, Math.floor(height * 0.12));
  const yEnd = Math.min(height - 2, Math.floor(height * 0.88));

  let lumaSum = 0;
  let glareCount = 0;
  let roiCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const yVal = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
      luma[idx] = yVal;

      if (x >= xStart && x <= xEnd && y >= yStart && y <= yEnd) {
        lumaSum += yVal;
        if (yVal >= 246) glareCount += 1;
        roiCount += 1;
      }
    }
  }

  let lapSumSq = 0;
  let strongEdgeCount = 0;
  let gradSamples = 0;

  for (let y = yStart; y <= yEnd; y++) {
    const rowOff = y * width;
    for (let x = xStart; x <= xEnd; x++) {
      const idx = rowOff + x;
      const center = luma[idx];
      const lap =
        luma[idx - 1] + luma[idx + 1] + luma[idx - width] + luma[idx + width] - 4 * center;
      lapSumSq += lap * lap;

      const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
      const gy = Math.abs(luma[idx + width] - luma[idx - width]);
      if (gx + gy > 28) {
        strongEdgeCount += 1;
      }
      gradSamples += 1;
    }
  }

  const brightness = roiCount > 0 ? lumaSum / roiCount : 0;
  const glareRatio = roiCount > 0 ? glareCount / roiCount : 0;
  const sharpness = gradSamples > 0 ? Math.sqrt(lapSumSq / gradSamples) : 0;
  const edgeCoverage = gradSamples > 0 ? strongEdgeCount / gradSamples : 0;

  return {
    luma,
    width,
    height,
    brightness,
    glareRatio,
    sharpness,
    edgeCoverage,
  };
}

export function computeMotionMad(prev: Uint8Array | null, curr: Uint8Array): number {
  if (!prev || prev.length !== curr.length) return 999;
  let diffSum = 0;
  // Stride by 4 pixels for super-fast mobile CPU execution
  let count = 0;
  for (let i = 0; i < curr.length; i += 4) {
    diffSum += Math.abs(curr[i] - prev[i]);
    count += 1;
  }
  return count > 0 ? diffSum / count : 999;
}

export function evaluateFrameQuality(
  currMetrics: FrameLumaResult,
  prevLuma: Uint8Array | null
): FrameQualityMetrics {
  const motionMad = computeMotionMad(prevLuma, currMetrics.luma);

  let hintCode: CameraHintCode = "ready";
  let hintMessage = "Steady & sharp — holding for capture";

  if (currMetrics.brightness < 56) {
    hintCode = "more_light";
    hintMessage = "More light needed — turn on Torch";
  } else if (currMetrics.glareRatio > 0.38) {
    hintCode = "reduce_glare";
    hintMessage = "Too much glare — tilt slip slightly";
  } else if (motionMad > 10.5) {
    hintCode = "hold_steady";
    hintMessage = "Hold steady";
  } else if (currMetrics.edgeCoverage < 0.04) {
    hintCode = "move_closer";
    hintMessage = "Move closer — fill the guide frame";
  } else if (currMetrics.sharpness < 14) {
    hintCode = "focusing";
    hintMessage = "Hold steady — waiting for crisp focus";
  }

  return {
    brightness: Math.round(currMetrics.brightness),
    glareRatio: Math.round(currMetrics.glareRatio * 1000) / 1000,
    sharpness: Math.round(currMetrics.sharpness * 10) / 10,
    edgeCoverage: Math.round(currMetrics.edgeCoverage * 1000) / 1000,
    motionMad: Math.round(motionMad * 10) / 10,
    isReadyToCapture: hintCode === "ready",
    hintCode,
    hintMessage,
  };
}
