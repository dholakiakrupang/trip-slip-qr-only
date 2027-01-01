import { describe, expect, it } from "vitest";
import {
  doHandwrittenReadsDisagree,
  normalizePassNo,
  normalizeVehicleNo,
  parseIndianDate,
  parseIndianDateTime,
  parseNumberStrict,
  sanitizeForbiddenFields,
} from "../src/lib/parsing";

describe("parsing and normalization", () => {
  it("normalizes vehicle numbers across spacing, hyphens, and carrier suffixes", () => {
    expect(normalizeVehicleNo("GJ13TA 1177")).toBe("GJ13TA1177");
    expect(normalizeVehicleNo("gj-13-ax-5121")).toBe("GJ13AX5121");
    expect(normalizeVehicleNo("GJ13TA1177 / Goods Carrier")).toBe("GJ13TA1177");
    expect(normalizeVehicleNo("  ")).toBeNull();
  });

  it("normalizes Gujarat royalty pass numbers", () => {
    expect(normalizePassNo(" qp21000931305500000036 ")).toBe("QP21000931305500000036");
    expect(normalizePassNo("")).toBeNull();
  });

  it("strictly parses numeric weights and rejects dates or ambiguous strings", () => {
    expect(parseNumberStrict("22 (Twenty Two ) MT")).toBe(22);
    expect(parseNumberStrict("42,180 Kg")).toBe(42180);
    expect(parseNumberStrict(15260)).toBe(15260);
    expect(parseNumberStrict("10/12/2026")).toBeNull();
    expect(parseNumberStrict("15260 / 15280")).toBeNull();
    expect(parseNumberStrict(null)).toBeNull();
  });

  it("parses Indian DD/MM/YYYY and DD/MM/YY dates accurately", () => {
    const d1 = parseIndianDate("10/12/2026");
    expect(d1).toMatchObject({ day: 10, month: 12, year: 2026, displayDate: "10/12/2026", isoDate: "2026-12-10" });

    const d2 = parseIndianDate("10/12/26");
    expect(d2).toMatchObject({ day: 10, month: 12, year: 2026, displayDate: "10/12/2026" });

    const d3 = parseIndianDate("23/12/2026");
    expect(d3).toMatchObject({ day: 23, month: 12, year: 2026, displayDate: "23/12/2026" });

    expect(parseIndianDate("31/02/2026")).toBeNull();
  });

  it("parses Indian date-times with AM/PM and 24-hour formats for chronological checks", () => {
    const journeyEnd = parseIndianDateTime("10/12/2026 09:29 AM");
    const gateEntry = parseIndianDateTime("10/12/26 10:57");
    const gateEntryCompact = parseIndianDateTime("10/12/26 Time 1057");

    expect(journeyEnd?.hour24).toBe(9);
    expect(journeyEnd?.minute).toBe(29);
    expect(gateEntry?.hour24).toBe(10);
    expect(gateEntry?.minute).toBe(57);
    expect(gateEntryCompact?.comparableMs).toBe(gateEntry?.comparableMs);
    expect(gateEntry!.comparableMs).toBeGreaterThan(journeyEnd!.comparableMs);
  });

  it("flags disagreements on handwritten double-read while allowing format equivalence", () => {
    expect(doHandwrittenReadsDisagree("twKg", 15260, 15260)).toBe(false);
    expect(doHandwrittenReadsDisagree("twKg", 15260, 15280)).toBe(true);
    expect(doHandwrittenReadsDisagree("date", "10/12/2026", "10/12/26")).toBe(false);
    expect(doHandwrittenReadsDisagree("date", "10/12/2026", "18/12/2026")).toBe(true);
    expect(doHandwrittenReadsDisagree("vehicleNo", "GJ13TA 1177", "GJ13TA1177")).toBe(false);
    expect(doHandwrittenReadsDisagree("challanNo", "47", "41")).toBe(true);
  });

  it("strips driver phone and licence fields recursively", () => {
    const cleaned = sanitizeForbiddenFields({
      passNo: "QP21000931305500000036",
      driverMobileNumber: "9998685708",
      driverLicenceNo: "GJ1320240008053",
      nested: {
        buyerPhone: "1234567890",
        vehicleNo: "GJ13TA1177",
      },
    });
    expect(cleaned).toEqual({
      passNo: "QP21000931305500000036",
      nested: { vehicleNo: "GJ13TA1177" },
    });
  });
});
