import ExcelJS from "exceljs";
import { normalizePassNo } from "./parsing";
import { SHEET_COLUMNS, type TripLedgerRow } from "./types";

/**
 * Generates an .xlsx workbook with the 12 TripSlip columns:
 * - Forces Royalty No (col 3) and Vehicle No (col 8) strictly as TEXT (`numFmt = '@'`).
 * - Highlights duplicate Royalty Pass rows visibly in red/amber.
 */
export async function buildTripsExcelBuffer(rows: TripLedgerRow[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TripSlip QR Fast PWA";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Trip Slips", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  const colWidths = [13, 14, 28, 10, 11, 11, 11, 16, 12, 42, 34, 22];
  sheet.columns = SHEET_COLUMNS.map((header, idx) => ({
    header,
    key: `col_${idx}`,
    width: colWidths[idx] ?? 16,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF0F172A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FF334155" } },
    };
  });

  const passCounts = new Map<string, number>();
  for (const r of rows) {
    const p = normalizePassNo(r.royaltyNo);
    if (p) passCounts.set(p, (passCounts.get(p) ?? 0) + 1);
  }

  sheet.getColumn(3).numFmt = "@";
  sheet.getColumn(8).numFmt = "@";

  rows.forEach((r) => {
    const normalizedPass = normalizePassNo(r.royaltyNo) || "";
    const isRepeat =
      Boolean(r.isDuplicateRoyalty) ||
      (normalizedPass ? (passCounts.get(normalizedPass) ?? 0) > 1 : false) ||
      r.remarks.includes("[DUPLICATE ROYALTY PASS]");

    const excelRow = sheet.addRow([
      String(r.entryNo),
      String(r.date),
      String(r.royaltyNo), // Strictly text
      r.tons !== null && Number.isFinite(r.tons) ? Number(r.tons) : "",
      Number(r.wbTare),
      Number(r.wbNet),
      Number(r.wbGross),
      String(r.vehicleNo), // Strictly text
      String(r.rstNo),
      String(r.warnings),
      String(r.remarks),
      String(r.savedAt),
    ]);

    excelRow.getCell(3).numFmt = "@";
    excelRow.getCell(8).numFmt = "@";

    if (isRepeat) {
      excelRow.eachCell((cell, colNumber) => {
        if (colNumber === 3) {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFEE2E2" },
          };
          cell.font = { bold: true, color: { argb: "FF991B1B" } };
        } else {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFEF3C7" },
          };
          cell.font = { color: { argb: "FF78350F" } };
        }
      });
    }
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
