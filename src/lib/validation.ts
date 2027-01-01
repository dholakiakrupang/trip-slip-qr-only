import {
  normalizePassNo,
  parseIndianDate,
  parseNumberStrict,
  cleanString,
} from "./parsing";
import type { TripSubmissionPayload, ValidationIssue, ValidationResult } from "./types";

export interface ValidateTripOptions {
  existingPassNos?: Iterable<string>;
}

/**
 * Deterministic validation engine for Zero-API QR + 3-Value Manual Entry:
 * - Blocks:
 *   1) Tare + Net != Gross
 *   2) Required fields missing (Royalty No, WB Tare, WB Net, WB Gross, Date)
 *   3) Duplicate Royalty Pass No
 * - Warnings:
 *   1) Optional Tons (MT) entered and WB Net > Tons * 1000
 */
export function validateTrip(
  payload: TripSubmissionPayload,
  options: ValidateTripOptions = {}
): ValidationResult {
  const blocks: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const passNo = normalizePassNo(payload.royalty.passNo);

  // Quick QR-only mode: bypass weighbridge math, duplicate, and tons checks
  if (payload.skipChecks) {
    if (!passNo) {
      return {
        blocks: [
          {
            code: "MISSING_REQUIRED_FIELD",
            severity: "block",
            message: "Royalty Pass No is required.",
            fields: ["royalty.passNo"],
          },
        ],
        warnings: [],
        hasBlocks: true,
        canSave: false,
        requiresOverrideReason: false,
        isDuplicateRoyalty: false,
        formattedWarnings: "",
        formattedRemarks: "",
      };
    }
    return {
      blocks: [],
      warnings: [],
      hasBlocks: false,
      canSave: true,
      requiresOverrideReason: false,
      isDuplicateRoyalty: false,
      formattedWarnings: "",
      formattedRemarks: cleanString(payload.userRemarks) || "",
    };
  }

  const weightMt =
    payload.royalty.weightMt === undefined || payload.royalty.weightMt === null
      ? null
      : parseNumberStrict(payload.royalty.weightMt);

  const wbDate = parseIndianDate(payload.weighbridge.date);
  const tareKg = parseNumberStrict(payload.weighbridge.tareKg);
  const netKg = parseNumberStrict(payload.weighbridge.netKg);
  const grossKg = parseNumberStrict(payload.weighbridge.grossKg);

  // 1. Required fields check (QR Royalty No + 3 Weighbridge weights + Date)
  const missingFields: string[] = [];
  if (!passNo) missingFields.push("Royalty Pass No");
  if (!wbDate) missingFields.push("Date (DD/MM/YYYY)");
  if (tareKg === null) missingFields.push("WB Tare (kg)");
  if (netKg === null) missingFields.push("WB Net (kg)");
  if (grossKg === null) missingFields.push("WB Gross (kg)");

  if (missingFields.length > 0) {
    blocks.push({
      code: "MISSING_REQUIRED_FIELD",
      severity: "block",
      message: `Missing or invalid required field(s): ${missingFields.join(", ")}.`,
      fields: missingFields,
    });
  }

  // 2. Weighbridge arithmetic check: Tare + Net === Gross
  if (tareKg !== null && netKg !== null && grossKg !== null) {
    if (Math.round(tareKg + netKg) !== Math.round(grossKg)) {
      blocks.push({
        code: "WEIGHBRIDGE_ARITHMETIC_MISMATCH",
        severity: "block",
        message: `Weight mismatch: Tare (${tareKg}) + Net (${netKg}) = ${tareKg + netKg} ≠ Gross (${grossKg}).`,
        fields: ["weighbridge.tareKg", "weighbridge.netKg", "weighbridge.grossKg"],
      });
    }
  }

  // 3. Duplicate Royalty Pass No check
  let isDuplicateRoyalty = false;
  if (passNo && options.existingPassNos) {
    const existingSet = new Set(
      Array.from(options.existingPassNos, (p) => normalizePassNo(p)).filter(
        (p): p is string => p !== null
      )
    );
    if (existingSet.has(passNo)) {
      isDuplicateRoyalty = true;
      blocks.push({
        code: "DUPLICATE_ROYALTY_PASS",
        severity: "block",
        message: `Duplicate Royalty Pass No "${passNo}" already exists in ledger.`,
        fields: ["royalty.passNo"],
      });
    }
  }

  // --- WARNINGS ---
  if (weightMt !== null && weightMt > 0 && netKg !== null) {
    const royaltyLimitKg = weightMt * 1000;
    if (netKg > royaltyLimitKg) {
      warnings.push({
        code: "WB_NET_ABOVE_ROYALTY_MT",
        severity: "warn",
        message: `WB Net (${netKg} kg) exceeds Royalty Pass (${weightMt} MT = ${royaltyLimitKg} kg) by ${netKg - royaltyLimitKg} kg.`,
        fields: ["weighbridge.netKg", "royalty.weightMt"],
      });
    }
  }

  const hasBlocks = blocks.length > 0;
  const overrideReason = cleanString(payload.overrideReason);
  const userRemarks = cleanString(payload.userRemarks);
  const overrideValid = Boolean(overrideReason && overrideReason.length >= 5);
  const canSave = !hasBlocks || overrideValid;

  const remarkParts: string[] = [];
  if (isDuplicateRoyalty) {
    remarkParts.push("[DUPLICATE ROYALTY PASS]");
  }
  if (hasBlocks && overrideReason) {
    remarkParts.push(`[OVERRIDE (${blocks.map((b) => b.code).join(", ")}): ${overrideReason}]`);
  }
  if (userRemarks) {
    remarkParts.push(userRemarks);
  }

  return {
    blocks,
    warnings,
    hasBlocks,
    canSave,
    requiresOverrideReason: hasBlocks,
    isDuplicateRoyalty,
    formattedWarnings: warnings.map((w) => w.message).join(" | "),
    formattedRemarks: remarkParts.join(" "),
  };
}
