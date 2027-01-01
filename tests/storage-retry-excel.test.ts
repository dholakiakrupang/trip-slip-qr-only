import fs from "fs/promises";
import os from "os";
import path from "path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionToken, isPasswordValid, verifySessionToken } from "../src/lib/auth";
import { computeFrameLumaMetrics, evaluateFrameQuality } from "../src/lib/camera-quality";
import { buildTripsExcelBuffer } from "../src/lib/excel";
import { LocalJsonLedgerBackend } from "../src/lib/sheets";
import { SHEET_COLUMNS, type TripSubmissionPayload } from "../src/lib/types";

function makePayload(
  clientSubmissionId: string,
  passNo = "QP21000931305500000036",
  overrideReason?: string
): TripSubmissionPayload {
  return {
    clientSubmissionId,
    royalty: {
      passNo,
      vehicleNo: "GJ13TA1177",
      weightMt: 22,
    },
    weighbridge: {
      rstNo: "1475",
      date: "10/12/2026",
      tareKg: 15260,
      netKg: 23720,
      grossKg: 38980,
    },
    qrSource: "geomine_qr",
    overrideReason,
  };
}

describe("idempotent retry, duplicate highlighting, Excel export, auth & camera quality", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tripslip-qr-test-"));
    process.env.APP_PASSWORD = "gate-password-2027";
    process.env.AUTH_SECRET = "super-secret-hmac-key-for-vitest-1234";
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("never creates duplicate rows when the same clientSubmissionId is retried", async () => {
    const ledger = new LocalJsonLedgerBackend(path.join(tmpDir, "trips.json"));
    const payload = makePayload("retry-uuid-0001");

    const first = await ledger.saveTrip(payload);
    const retry1 = await ledger.saveTrip(payload);

    expect(first.alreadySaved).toBe(false);
    expect(retry1.alreadySaved).toBe(true);
    expect(retry1.entryNo).toBe(first.entryNo);

    const rows = await ledger.listTrips();
    expect(rows).toHaveLength(1);
    expect(rows[0].royaltyNo).toBe("QP21000931305500000036");
    expect(rows[0].vehicleNo).toBe("GJ13TA1177");
  });

  it("supports blank optional fields (only QR + 3 weights) and formats Excel correctly", async () => {
    const ledger = new LocalJsonLedgerBackend(path.join(tmpDir, "minimal.json"));
    await ledger.saveTrip({
      clientSubmissionId: "min-qr-01",
      royalty: { passNo: "QP21000931305500000036" },
      weighbridge: { date: "10/12/2026", tareKg: 13500, netKg: 28680, grossKg: 42180 },
    });

    const rows = await ledger.listTrips();
    expect(rows[0].tons).toBeNull();
    expect(rows[0].vehicleNo).toBe("");
    const buf = await buildTripsExcelBuffer(rows);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Trip Slips");
    expect(ws!.getRow(2).getCell(3).numFmt).toBe("@");
    expect(ws!.getRow(2).getCell(4).value ?? "").toBe("");
    expect(ws!.getRow(2).getCell(6).value).toBe(28680);
  });

  it("blocks un-overridden duplicate Royalty Pass and highlights repeats in Excel when overridden", async () => {
    const ledger = new LocalJsonLedgerBackend(path.join(tmpDir, "trips.json"));
    await ledger.saveTrip(makePayload("trip-1", "QP21000931305500000036"));

    await expect(
      ledger.saveTrip(makePayload("trip-2", "QP21000931305500000036"))
    ).rejects.toThrow(/Duplicate Royalty Pass No/i);

    const dupSaved = await ledger.saveTrip(
      makePayload("trip-2", "QP21000931305500000036", "Re-weighed after reload check")
    );
    expect(dupSaved.isDuplicateRoyalty).toBe(true);

    const rows = await ledger.listTrips();
    expect(rows).toHaveLength(2);
    const xlsxBuf = await buildTripsExcelBuffer(rows);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Trip Slips");

    const headers = ws!.getRow(1).values as Array<string | undefined>;
    expect(headers.slice(1)).toEqual([...SHEET_COLUMNS]);
    expect(ws!.getRow(2).getCell(3).numFmt).toBe("@");
    expect(ws!.getRow(2).getCell(8).numFmt).toBe("@");
    expect((ws!.getRow(3).getCell(3).fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFFEE2E2");
    expect((ws!.getRow(1 + 2).getCell(1).fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFFEF3C7");
  });

  it("verifies timing-safe password, HMAC tokens, and camera luma quality", () => {
    expect(isPasswordValid("gate-password-2027")).toBe(true);
    expect(isPasswordValid("wrong")).toBe(false);

    const token = createSessionToken(1_000_000);
    expect(verifySessionToken(token, 1_000_010)).toBe(true);
    expect(verifySessionToken(`${token}x`, 1_000_010)).toBe(false);

    const w = 120;
    const h = 90;
    const dark = new Uint8ClampedArray(w * h * 4).fill(20);
    expect(evaluateFrameQuality(computeFrameLumaMetrics(dark, w, h), null).hintCode).toBe("more_light");
  });
});
