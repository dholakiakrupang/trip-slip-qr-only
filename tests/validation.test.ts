import { describe, expect, it } from "vitest";
import { validateTrip } from "../src/lib/validation";
import type { TripSubmissionPayload } from "../src/lib/types";

function makeMinimalValidPayload(): TripSubmissionPayload {
  return {
    clientSubmissionId: "qr-fast-test-001",
    royalty: {
      passNo: "QP21000931305500000036",
      vehicleNo: null,
      weightMt: null,
    },
    weighbridge: {
      rstNo: null,
      date: "10/12/2026",
      tareKg: 15260,
      netKg: 23720,
      grossKg: 38980,
    },
    qrSource: "geomine_qr",
  };
}

describe("QR-only + 3-value validation rules", () => {
  it("allows saving with ONLY QR Royalty No + 3 matching Weighbridge weights (optional fields blank)", () => {
    const res = validateTrip(makeMinimalValidPayload());
    expect(res.hasBlocks).toBe(false);
    expect(res.canSave).toBe(true);
    expect(res.warnings).toEqual([]);
  });

  it("blocks when Tare + Net != Gross", () => {
    const p = makeMinimalValidPayload();
    p.weighbridge.grossKg = 39050;
    const res = validateTrip(p);
    expect(res.blocks.map((b) => b.code)).toContain("WEIGHBRIDGE_ARITHMETIC_MISMATCH");
    expect(res.canSave).toBe(false);
  });

  it("blocks when Royalty Pass No or any of the 3 weight values is missing", () => {
    const missingPass = makeMinimalValidPayload();
    missingPass.royalty.passNo = null;
    expect(validateTrip(missingPass).blocks.map((b) => b.code)).toContain("MISSING_REQUIRED_FIELD");

    const missingNet = makeMinimalValidPayload();
    missingNet.weighbridge.netKg = null;
    expect(validateTrip(missingNet).blocks.map((b) => b.code)).toContain("MISSING_REQUIRED_FIELD");
  });

  it("warns cleanly if optional Tons (MT) is entered and WB Net exceeds Tons * 1000", () => {
    const p = makeMinimalValidPayload();
    p.royalty.weightMt = 22;
    const res = validateTrip(p);
    expect(res.canSave).toBe(true);
    expect(res.warnings.map((w) => w.code)).toContain("WB_NET_ABOVE_ROYALTY_MT");
  });

  it("blocks duplicate Royalty Pass unless overridden with >=5 char typed reason saved in Remarks", () => {
    const p = makeMinimalValidPayload();
    const blocked = validateTrip(p, { existingPassNos: ["QP21000931305500000036"] });
    expect(blocked.blocks.map((b) => b.code)).toContain("DUPLICATE_ROYALTY_PASS");
    expect(blocked.canSave).toBe(false);

    p.overrideReason = "Approved re-weighing at gate";
    const ok = validateTrip(p, { existingPassNos: ["QP21000931305500000036"] });
    expect(ok.canSave).toBe(true);
    expect(ok.isDuplicateRoyalty).toBe(true);
    expect(ok.formattedRemarks).toContain("[DUPLICATE ROYALTY PASS]");
    expect(ok.formattedRemarks).toContain("Approved re-weighing at gate");
  });
});
