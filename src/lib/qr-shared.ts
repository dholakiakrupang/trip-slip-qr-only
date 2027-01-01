import { normalizePassNo } from "./parsing";
import type { QrDecodedItem, QrInspectionResult } from "./types";

export const GEOMINE_PASS_REGEX = /^QP\d{14,24}$/i;

/**
 * Inspects decoded QR payload(s) BEFORE relying on them.
 * - Gujarat CGM large QR encodes an encrypted URL (`cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=...`)
 *   which CANNOT be decrypted offline; marked `encryptedVerificationOnly = true`.
 * - GeoMine Officer small QR at bottom-right encodes the raw Royalty Pass number (`QP21000931305500000036`),
 *   which IS reliable for populating `passNo`.
 */
export function inspectQrPayload(items: QrDecodedItem[]): QrInspectionResult {
  if (!items || items.length === 0) {
    return {
      rawCodes: [],
      primaryKind: "none",
      verifiedPassNo: null,
      verificationUrl: null,
      encryptedVerificationOnly: false,
      reliableFields: {},
      inspectionNotes: ["No QR code could be decoded from this frame."],
    };
  }

  const classified: QrDecodedItem[] = items.map((item) => {
    const trimmed = item.raw.trim();
    if (GEOMINE_PASS_REGEX.test(trimmed)) {
      return { ...item, raw: trimmed.toUpperCase(), kind: "geomine_pass_no" };
    }
    if (/^https?:\/\/.*(cgmatr\.ncode\.in|royaltypass|passdetail)/i.test(trimmed)) {
      return { ...item, raw: trimmed, kind: "cgm_verification_url" };
    }
    if (trimmed.startsWith("{") || /(pass\s*no|vehicle\s*no|weight)/i.test(trimmed)) {
      return { ...item, raw: trimmed, kind: "structured_text" };
    }
    return { ...item, raw: trimmed, kind: "unknown" };
  });

  const notes: string[] = [];
  let verifiedPassNo: string | null = null;
  let verificationUrl: string | null = null;
  let encryptedVerificationOnly = false;
  const reliableFields: { passNo?: string } = {};

  for (const c of classified) {
    if (c.kind === "geomine_pass_no") {
      const normalized = normalizePassNo(c.raw);
      if (normalized) {
        verifiedPassNo = normalized;
        reliableFields.passNo = normalized;
        notes.push(`GeoMine QR decoded exact Pass No: ${normalized}`);
      }
    } else if (c.kind === "cgm_verification_url") {
      verificationUrl = c.raw;
      try {
        const parsed = new URL(c.raw);
        const hasEncryptedParams =
          parsed.searchParams.has("strId") ||
          parsed.searchParams.has("tab") ||
          parsed.searchParams.has("year");
        if (hasEncryptedParams) {
          encryptedVerificationOnly = true;
          notes.push(
            "Main CGM QR is an encrypted verification link (strId/tab/year); do not fabricate fields from URL."
          );
        } else {
          notes.push("Main CGM verification URL decoded.");
        }
      } catch {
        encryptedVerificationOnly = true;
        notes.push("Main CGM verification URL detected (opaque link).");
      }
    } else if (c.kind === "structured_text") {
      try {
        const obj = JSON.parse(c.raw) as Record<string, unknown>;
        const candidatePass =
          obj.passNo ?? obj.pass_no ?? obj.PassNo ?? obj.royaltyNo ?? obj.royalty_no;
        if (typeof candidatePass === "string" && GEOMINE_PASS_REGEX.test(candidatePass.trim())) {
          verifiedPassNo = normalizePassNo(candidatePass);
          if (verifiedPassNo) reliableFields.passNo = verifiedPassNo;
        }
        notes.push("Structured QR payload inspected.");
      } catch {
        const m = c.raw.match(/pass\s*no\s*[:=]\s*(QP\d{14,24})/i);
        if (m) {
          verifiedPassNo = normalizePassNo(m[1]);
          if (verifiedPassNo) reliableFields.passNo = verifiedPassNo;
        }
        notes.push("Key-value QR payload inspected.");
      }
    } else {
      notes.push(`Unrecognized QR content (${c.raw.slice(0, 48)}) — ignored for field extraction.`);
    }
  }

  let primaryKind: QrInspectionResult["primaryKind"] = "unknown";
  if (verifiedPassNo) primaryKind = "geomine_pass_no";
  else if (verificationUrl) primaryKind = "cgm_verification_url";
  else if (classified[0]) primaryKind = classified[0].kind;

  return {
    rawCodes: classified,
    primaryKind,
    verifiedPassNo,
    verificationUrl,
    encryptedVerificationOnly,
    reliableFields,
    inspectionNotes: notes,
  };
}

export function cropBilinearContrast(
  srcData: Uint8ClampedArray | Buffer,
  srcW: number,
  srcH: number,
  region: { x: number; y: number; w: number; h: number },
  scale: number
): { data: Uint8ClampedArray; width: number; height: number } | null {
  const x0 = Math.max(0, Math.floor(srcW * region.x));
  const y0 = Math.max(0, Math.floor(srcH * region.y));
  const cw = Math.min(srcW - x0, Math.floor(srcW * region.w));
  const ch = Math.min(srcH - y0, Math.floor(srcH * region.h));
  if (cw < 24 || ch < 24) return null;

  const outW = Math.min(960, Math.round(cw * scale));
  const outH = Math.min(960, Math.round(ch * scale));

  let minY = 255;
  let maxY = 0;
  for (let y = y0; y < y0 + ch; y += 2) {
    for (let x = x0; x < x0 + cw; x += 2) {
      const p = (y * srcW + x) * 4;
      const lum = (srcData[p] * 77 + srcData[p + 1] * 150 + srcData[p + 2] * 29) >> 8;
      if (lum < minY) minY = lum;
      if (lum > maxY) maxY = lum;
    }
  }

  const span = Math.max(16, maxY - minY);
  const out = new Uint8ClampedArray(outW * outH * 4);

  for (let oy = 0; oy < outH; oy++) {
    const gy = (oy / outH) * (ch - 1);
    const sy0 = y0 + Math.floor(gy);
    const sy1 = Math.min(srcH - 1, sy0 + 1);
    const fy = gy - Math.floor(gy);
    const wy0 = 1 - fy;

    for (let ox = 0; ox < outW; ox++) {
      const gx = (ox / outW) * (cw - 1);
      const sx0 = x0 + Math.floor(gx);
      const sx1 = Math.min(srcW - 1, sx0 + 1);
      const fx = gx - Math.floor(gx);
      const wx0 = 1 - fx;

      const p00 = (sy0 * srcW + sx0) * 4;
      const p10 = (sy0 * srcW + sx1) * 4;
      const p01 = (sy1 * srcW + sx0) * 4;
      const p11 = (sy1 * srcW + sx1) * 4;
      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const dp = (oy * outW + ox) * 4;
      for (let c = 0; c < 3; c++) {
        const v =
          srcData[p00 + c] * w00 +
          srcData[p10 + c] * w10 +
          srcData[p01 + c] * w01 +
          srcData[p11 + c] * w11;
        out[dp + c] = Math.min(255, Math.max(0, ((v - minY) * 255) / span));
      }
      out[dp + 3] = 255;
    }
  }

  return { data: out, width: outW, height: outH };
}
