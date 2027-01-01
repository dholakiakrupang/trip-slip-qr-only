import { JWT } from "google-auth-library";
import fs from "fs/promises";
import path from "path";
import {
  cleanString,
  normalizeCodeString,
  normalizePassNo,
  normalizeVehicleNo,
  parseIndianDate,
  parseNumberStrict,
} from "./parsing";
import { SHEET_COLUMNS, type TripLedgerRow, type TripSubmissionPayload } from "./types";
import { validateTrip } from "./validation";

const SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const SYNC_META_TAB = "_sync_meta";

function formatSavedAtIst(isoOrClient?: string): string {
  const d = isoOrClient ? new Date(isoOrClient) : new Date();
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(safeDate);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

export function isGoogleSheetsConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() &&
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() &&
      process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim()
  );
}

export function isAppsScriptConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_APPS_SCRIPT_URL?.trim() &&
      process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim()
  );
}

export function isLocalLedgerAllowed(): boolean {
  return process.env.ALLOW_LOCAL_LEDGER === "true";
}

function getLocalLedgerPath(): string {
  return (
    process.env.LOCAL_LEDGER_PATH?.trim() ||
    path.join(process.cwd(), ".local-ledger", "trips.json")
  );
}

export interface SaveTripResult {
  ok: true;
  entryNo: string;
  alreadySaved: boolean;
  isDuplicateRoyalty: boolean;
  row: TripLedgerRow;
  storageMode: "google_sheets" | "apps_script" | "local_ledger";
}

export interface TripStorageBackend {
  listTrips(): Promise<TripLedgerRow[]>;
  saveTrip(payload: TripSubmissionPayload): Promise<SaveTripResult>;
}

function buildRowFromPayload(
  entryNo: string,
  payload: TripSubmissionPayload,
  warnings: string,
  remarks: string,
  isDuplicateRoyalty: boolean
): TripLedgerRow {
  const tripDate =
    parseIndianDate(payload.weighbridge.date)?.displayDate ||
    cleanString(payload.weighbridge.date) ||
    "";
  const royaltyNo = normalizePassNo(payload.royalty.passNo) || "";
  const vehicleNo = normalizeVehicleNo(payload.royalty.vehicleNo) || "";
  const parsedMt =
    payload.royalty.weightMt !== undefined && payload.royalty.weightMt !== null
      ? parseNumberStrict(payload.royalty.weightMt)
      : null;

  return {
    entryNo,
    date: tripDate,
    royaltyNo,
    tons: parsedMt !== null && parsedMt > 0 ? parsedMt : null,
    wbTare: parseNumberStrict(payload.weighbridge.tareKg) ?? 0,
    wbNet: parseNumberStrict(payload.weighbridge.netKg) ?? 0,
    wbGross: parseNumberStrict(payload.weighbridge.grossKg) ?? 0,
    vehicleNo,
    rstNo: normalizeCodeString(payload.weighbridge.rstNo) || "",
    warnings,
    remarks,
    savedAt: formatSavedAtIst(payload.savedAtClient),
    isDuplicateRoyalty,
    clientSubmissionId: payload.clientSubmissionId,
    syncStatus: "synced",
  };
}

function rowToSheetValues(row: TripLedgerRow): Array<string | number> {
  return [
    String(row.entryNo),
    String(row.date),
    String(row.royaltyNo), // Text
    row.tons !== null && Number.isFinite(row.tons) ? Number(row.tons) : "",
    Number(row.wbTare),
    Number(row.wbNet),
    Number(row.wbGross),
    String(row.vehicleNo), // Text
    String(row.rstNo),
    String(row.warnings),
    String(row.remarks),
    String(row.savedAt),
  ];
}

function parseSheetRow(cells: unknown[], duplicatePassSet: Set<string>): TripLedgerRow | null {
  if (!Array.isArray(cells) || cells.length === 0) return null;
  const entryNo = String(cells[0] ?? "").trim();
  if (!entryNo || entryNo === "Entry No") return null;
  const royaltyNo = normalizePassNo(String(cells[2] ?? "")) || String(cells[2] ?? "");
  const remarks = String(cells[10] ?? "");
  const isDup =
    remarks.includes("[DUPLICATE ROYALTY PASS]") || duplicatePassSet.has(royaltyNo);

  const rawTons = String(cells[3] ?? "").trim();
  const parsedTons = rawTons ? Number(rawTons) : NaN;

  return {
    entryNo,
    date: String(cells[1] ?? ""),
    royaltyNo,
    tons: Number.isFinite(parsedTons) && parsedTons > 0 ? parsedTons : null,
    wbTare: Number(cells[4] ?? 0) || 0,
    wbNet: Number(cells[5] ?? 0) || 0,
    wbGross: Number(cells[6] ?? 0) || 0,
    vehicleNo: normalizeVehicleNo(String(cells[7] ?? "")) || String(cells[7] ?? ""),
    rstNo: String(cells[8] ?? ""),
    warnings: String(cells[9] ?? ""),
    remarks,
    savedAt: String(cells[11] ?? ""),
    isDuplicateRoyalty: isDup,
    syncStatus: "synced",
  };
}

function computeNextEntryNo(rows: TripLedgerRow[]): string {
  let maxNum = 0;
  for (const r of rows) {
    const m = r.entryNo.match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  const next = Math.max(rows.length + 1, maxNum + 1);
  return `TRP-${String(next).padStart(4, "0")}`;
}

export class GoogleSheetsBackend implements TripStorageBackend {
  private static initCache = new Map<string, { mainSheetId: number; metaSheetId: number }>();

  static clearInitCache(): void {
    GoogleSheetsBackend.initCache.clear();
  }

  private spreadsheetId: string;
  private tabName: string;
  private jwtClient: JWT;

  constructor() {
    this.spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID!.trim();
    this.tabName = process.env.GOOGLE_SHEETS_TAB_NAME?.trim() || "Trips";
    const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL!.trim();
    const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY!.trim();
    const privateKey = rawKey.replace(/\\n/g, "\n");

    this.jwtClient = new JWT({
      email,
      key: privateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
  }

  private get cacheKey(): string {
    return `${this.spreadsheetId}:${this.tabName}`;
  }

  private async getAccessToken(): Promise<string> {
    const tokenRes = await this.jwtClient.getAccessToken();
    const token = typeof tokenRes === "string" ? tokenRes : tokenRes?.token;
    if (!token) {
      throw new Error("Failed to obtain Google Service Account access token.");
    }
    return token;
  }

  private async sheetsFetch<T>(pathSuffix: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getAccessToken();
    const res = await fetch(`${SHEETS_API_BASE}/${this.spreadsheetId}${pathSuffix}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });

    if (!res.ok) {
      GoogleSheetsBackend.initCache.delete(this.cacheKey);
      const body = await res.text().catch(() => "");
      throw new Error(`Google Sheets API error (${res.status}): ${body.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }

  private async ensureSheetsInitialized(): Promise<{ mainSheetId: number; metaSheetId: number }> {
    const cached = GoogleSheetsBackend.initCache.get(this.cacheKey);
    if (cached) {
      return cached;
    }

    const meta = await this.sheetsFetch<{
      sheets: Array<{ properties: { sheetId: number; title: string } }>;
    }>("?fields=sheets.properties(sheetId,title)");

    let mainSheet = meta.sheets.find((s) => s.properties.title === this.tabName);
    let metaSheet = meta.sheets.find((s) => s.properties.title === SYNC_META_TAB);

    const requests: Array<Record<string, unknown>> = [];
    if (!mainSheet) {
      requests.push({ addSheet: { properties: { title: this.tabName } } });
    }
    if (!metaSheet) {
      requests.push({ addSheet: { properties: { title: SYNC_META_TAB, hidden: true } } });
    }

    if (requests.length > 0) {
      const batchRes = await this.sheetsFetch<{
        replies: Array<{ addSheet?: { properties: { sheetId: number; title: string } } }>;
      }>(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({ requests }),
      });
      for (const reply of batchRes.replies) {
        if (reply.addSheet?.properties.title === this.tabName) {
          mainSheet = { properties: reply.addSheet.properties };
        }
        if (reply.addSheet?.properties.title === SYNC_META_TAB) {
          metaSheet = { properties: reply.addSheet.properties };
        }
      }
    }

    const mainSheetId = mainSheet!.properties.sheetId;
    const metaSheetId = metaSheet!.properties.sheetId;

    const headerRange = encodeURIComponent(`${this.tabName}!A1:L1`);
    const existingHeader = await this.sheetsFetch<{ values?: unknown[][] }>(
      `/values/${headerRange}`
    );
    if (!existingHeader.values || existingHeader.values.length === 0) {
      await this.sheetsFetch(`/values/${headerRange}?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [[...SHEET_COLUMNS]] }),
      });

      await this.sheetsFetch(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({
          requests: [
            {
              repeatCell: {
                range: { sheetId: mainSheetId, startColumnIndex: 2, endColumnIndex: 3 },
                cell: { userEnteredFormat: { numberFormat: { type: "TEXT", pattern: "@" } } },
                fields: "userEnteredFormat.numberFormat",
              },
            },
            {
              repeatCell: {
                range: { sheetId: mainSheetId, startColumnIndex: 7, endColumnIndex: 8 },
                cell: { userEnteredFormat: { numberFormat: { type: "TEXT", pattern: "@" } } },
                fields: "userEnteredFormat.numberFormat",
              },
            },
            {
              repeatCell: {
                range: {
                  sheetId: mainSheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 12,
                },
                cell: {
                  userEnteredFormat: {
                    backgroundColor: { red: 0.06, green: 0.09, blue: 0.16 },
                    textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
                  },
                },
                fields: "userEnteredFormat(backgroundColor,textFormat)",
              },
            },
          ],
        }),
      });
    }

    const metaRange = encodeURIComponent(`${SYNC_META_TAB}!A1:C1`);
    const existingMetaHeader = await this.sheetsFetch<{ values?: unknown[][] }>(
      `/values/${metaRange}`
    );
    if (!existingMetaHeader.values || existingMetaHeader.values.length === 0) {
      await this.sheetsFetch(`/values/${metaRange}?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [["clientSubmissionId", "entryNo", "royaltyNo"]] }),
      });
    }

    const initResult = { mainSheetId, metaSheetId };
    GoogleSheetsBackend.initCache.set(this.cacheKey, initResult);
    return initResult;
  }

  private parseTripsFromSheetValues(values: unknown[][]): TripLedgerRow[] {
    const passCounts = new Map<string, number>();
    for (const cells of values) {
      const pass = normalizePassNo(String(cells[2] ?? ""));
      if (pass) passCounts.set(pass, (passCounts.get(pass) ?? 0) + 1);
    }
    const duplicatePassSet = new Set<string>(
      [...passCounts.entries()].filter(([, c]) => c > 1).map(([k]) => k)
    );

    const rows: TripLedgerRow[] = [];
    for (const cells of values) {
      const parsed = parseSheetRow(cells, duplicatePassSet);
      if (parsed) rows.push(parsed);
    }
    return rows;
  }

  async listTrips(): Promise<TripLedgerRow[]> {
    await this.ensureSheetsInitialized();
    const range = encodeURIComponent(`${this.tabName}!A2:L`);
    const res = await this.sheetsFetch<{ values?: unknown[][] }>(`/values/${range}`);
    return this.parseTripsFromSheetValues(res.values ?? []);
  }

  async saveTrip(payload: TripSubmissionPayload): Promise<SaveTripResult> {
    const { mainSheetId } = await this.ensureSheetsInitialized();

    const rangesQuery = [
      `ranges=${encodeURIComponent(`${SYNC_META_TAB}!A2:C`)}`,
      `ranges=${encodeURIComponent(`${this.tabName}!A2:L`)}`,
    ].join("&");
    const batchRes = await this.sheetsFetch<{
      valueRanges?: Array<{ values?: unknown[][] }>;
    }>(`/values:batchGet?${rangesQuery}`);

    const metaRows = batchRes.valueRanges?.[0]?.values ?? [];
    const existingRows = this.parseTripsFromSheetValues(batchRes.valueRanges?.[1]?.values ?? []);
    const existingSync = metaRows.find((r) => String(r[0] ?? "") === payload.clientSubmissionId);

    if (existingSync) {
      const matchedEntryNo = String(existingSync[1] ?? "");
      const matchedRow =
        existingRows.find((r) => r.entryNo === matchedEntryNo) ||
        buildRowFromPayload(matchedEntryNo || "TRP-0001", payload, "", "", false);
      return {
        ok: true,
        entryNo: matchedRow.entryNo,
        alreadySaved: true,
        isDuplicateRoyalty: Boolean(matchedRow.isDuplicateRoyalty),
        row: matchedRow,
        storageMode: "google_sheets",
      };
    }

    const existingPassNos = existingRows.map((r) => r.royaltyNo);
    const validation = validateTrip(payload, { existingPassNos });
    if (!validation.canSave) {
      throw new Error(
        `Validation blocked save: ${validation.blocks.map((b) => b.message).join("; ")}`
      );
    }

    const entryNo = computeNextEntryNo(existingRows);
    const row = buildRowFromPayload(
      entryNo,
      payload,
      validation.formattedWarnings,
      validation.formattedRemarks,
      validation.isDuplicateRoyalty
    );

    const appendRange = encodeURIComponent(`${this.tabName}!A:L`);
    const metaAppendRange = encodeURIComponent(`${SYNC_META_TAB}!A:C`);

    const [appendRes] = await Promise.all([
      this.sheetsFetch<{
        updates?: { updatedRange?: string };
      }>(`/values/${appendRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
        method: "POST",
        body: JSON.stringify({ values: [rowToSheetValues(row)] }),
      }),
      this.sheetsFetch(`/values/${metaAppendRange}:append?valueInputOption=RAW`, {
        method: "POST",
        body: JSON.stringify({
          values: [[payload.clientSubmissionId, entryNo, row.royaltyNo]],
        }),
      }),
    ]);

    if (validation.isDuplicateRoyalty) {
      const updatedRange = appendRes.updates?.updatedRange || "";
      const rowMatch = updatedRange.match(/!A(\d+):/);
      const rowIndex1Based = rowMatch ? Number(rowMatch[1]) : existingRows.length + 2;
      if (rowIndex1Based >= 2) {
        const startRow = rowIndex1Based - 1;
        await this.sheetsFetch(":batchUpdate", {
          method: "POST",
          body: JSON.stringify({
            requests: [
              {
                repeatCell: {
                  range: {
                    sheetId: mainSheetId,
                    startRowIndex: startRow,
                    endRowIndex: startRow + 1,
                    startColumnIndex: 0,
                    endColumnIndex: 12,
                  },
                  cell: {
                    userEnteredFormat: {
                      backgroundColor: { red: 1.0, green: 0.95, blue: 0.78 },
                    },
                  },
                  fields: "userEnteredFormat.backgroundColor",
                },
              },
              {
                repeatCell: {
                  range: {
                    sheetId: mainSheetId,
                    startRowIndex: startRow,
                    endRowIndex: startRow + 1,
                    startColumnIndex: 2,
                    endColumnIndex: 3,
                  },
                  cell: {
                    userEnteredFormat: {
                      backgroundColor: { red: 0.99, green: 0.85, blue: 0.85 },
                      textFormat: { bold: true, foregroundColor: { red: 0.72, green: 0.11, blue: 0.11 } },
                    },
                  },
                  fields: "userEnteredFormat(backgroundColor,textFormat)",
                },
              },
            ],
          }),
        });
      }
    }

    return {
      ok: true,
      entryNo,
      alreadySaved: false,
      isDuplicateRoyalty: validation.isDuplicateRoyalty,
      row,
      storageMode: "google_sheets",
    };
  }
}

interface LocalLedgerStore {
  rows: TripLedgerRow[];
  submissionIds: Record<string, string>;
}

export class LocalJsonLedgerBackend implements TripStorageBackend {
  private filePath: string;

  constructor(filePath = getLocalLedgerPath()) {
    this.filePath = filePath;
  }

  private async readStore(): Promise<LocalLedgerStore> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as LocalLedgerStore;
      return {
        rows: Array.isArray(parsed.rows) ? parsed.rows : [],
        submissionIds: parsed.submissionIds || {},
      };
    } catch {
      return { rows: [], submissionIds: {} };
    }
  }

  private async writeStore(store: LocalLedgerStore): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(store, null, 2), "utf8");
  }

  async listTrips(): Promise<TripLedgerRow[]> {
    const store = await this.readStore();
    const passCounts = new Map<string, number>();
    for (const r of store.rows) {
      const p = normalizePassNo(r.royaltyNo);
      if (p) passCounts.set(p, (passCounts.get(p) ?? 0) + 1);
    }
    return store.rows.map((r) => {
      const p = normalizePassNo(r.royaltyNo);
      return {
        ...r,
        isDuplicateRoyalty:
          Boolean(r.isDuplicateRoyalty) ||
          Boolean(p && (passCounts.get(p) ?? 0) > 1) ||
          r.remarks.includes("[DUPLICATE ROYALTY PASS]"),
        syncStatus: "synced",
      };
    });
  }

  async saveTrip(payload: TripSubmissionPayload): Promise<SaveTripResult> {
    const store = await this.readStore();
    const existingEntryNo = store.submissionIds[payload.clientSubmissionId];
    if (existingEntryNo) {
      const existingRow = store.rows.find((r) => r.entryNo === existingEntryNo);
      if (existingRow) {
        return {
          ok: true,
          entryNo: existingRow.entryNo,
          alreadySaved: true,
          isDuplicateRoyalty: Boolean(existingRow.isDuplicateRoyalty),
          row: existingRow,
          storageMode: "local_ledger",
        };
      }
    }

    const existingPassNos = store.rows.map((r) => r.royaltyNo);
    const validation = validateTrip(payload, { existingPassNos });
    if (!validation.canSave) {
      throw new Error(
        `Validation blocked save: ${validation.blocks.map((b) => b.message).join("; ")}`
      );
    }

    const entryNo = computeNextEntryNo(store.rows);
    const row = buildRowFromPayload(
      entryNo,
      payload,
      validation.formattedWarnings,
      validation.formattedRemarks,
      validation.isDuplicateRoyalty
    );

    store.rows.push(row);
    store.submissionIds[payload.clientSubmissionId] = entryNo;
    await this.writeStore(store);

    return {
      ok: true,
      entryNo,
      alreadySaved: false,
      isDuplicateRoyalty: validation.isDuplicateRoyalty,
      row,
      storageMode: "local_ledger",
    };
  }
}

function parseTripsFromSheetValues(values: unknown[][]): TripLedgerRow[] {
  const passCounts = new Map<string, number>();
  for (const cells of values) {
    const pass = normalizePassNo(String(cells[2] ?? ""));
    if (pass) passCounts.set(pass, (passCounts.get(pass) ?? 0) + 1);
  }
  const duplicatePassSet = new Set<string>(
    [...passCounts.entries()].filter(([, c]) => c > 1).map(([k]) => k)
  );

  const rows: TripLedgerRow[] = [];
  for (const cells of values) {
    const parsed = parseSheetRow(cells, duplicatePassSet);
    if (parsed) rows.push(parsed);
  }
  return rows;
}

export class AppsScriptSheetsBackend implements TripStorageBackend {
  private url: string;
  private secret: string;
  private tabName: string;

  constructor(
    url = process.env.GOOGLE_APPS_SCRIPT_URL?.trim() || "",
    secret = process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim() || "",
    tabName = process.env.GOOGLE_SHEETS_TAB_NAME?.trim() || "Trips"
  ) {
    this.url = url;
    this.secret = secret;
    this.tabName = tabName;
  }

  private async callScript<T>(payload: Record<string, unknown>): Promise<T> {
    if (!this.url || !this.secret) {
      throw new Error(
        "Google Apps Script storage is not configured (set GOOGLE_APPS_SCRIPT_URL and GOOGLE_APPS_SCRIPT_SECRET)."
      );
    }

    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        secret: this.secret,
        tabName: this.tabName,
      }),
      redirect: "follow",
      cache: "no-store",
    });

    const rawText = await res.text().catch(() => "");
    let data: (T & { ok?: boolean; error?: string }) | null = null;
    try {
      data = JSON.parse(rawText) as T & { ok?: boolean; error?: string };
    } catch {
      throw new Error(
        `Google Apps Script returned non-JSON (HTTP ${res.status}). Check that the Web App is deployed with 'Who has access: Anyone' and GOOGLE_APPS_SCRIPT_URL ends with /exec.`
      );
    }

    if (!res.ok || data.ok === false) {
      throw new Error(
        `Google Apps Script error (${res.status}): ${data.error || rawText.slice(0, 200)}`
      );
    }
    return data;
  }

  private async listWithMeta(): Promise<{ rows: TripLedgerRow[]; metaRows: unknown[][] }> {
    const res = await this.callScript<{ values?: unknown[][]; metaRows?: unknown[][] }>({
      action: "list",
    });
    return {
      rows: parseTripsFromSheetValues(res.values ?? []),
      metaRows: Array.isArray(res.metaRows) ? res.metaRows : [],
    };
  }

  async listTrips(): Promise<TripLedgerRow[]> {
    const { rows } = await this.listWithMeta();
    return rows;
  }

  async saveTrip(payload: TripSubmissionPayload): Promise<SaveTripResult> {
    const { rows: existingRows, metaRows } = await this.listWithMeta();
    const existingSync = metaRows.find((r) => String(r?.[0] ?? "") === payload.clientSubmissionId);

    if (existingSync) {
      const matchedEntryNo = String(existingSync[1] ?? "");
      const matchedRow =
        existingRows.find((r) => r.entryNo === matchedEntryNo) ||
        buildRowFromPayload(matchedEntryNo || "TRP-0001", payload, "", "", false);
      return {
        ok: true,
        entryNo: matchedRow.entryNo,
        alreadySaved: true,
        isDuplicateRoyalty: Boolean(matchedRow.isDuplicateRoyalty),
        row: matchedRow,
        storageMode: "apps_script",
      };
    }

    const existingPassNos = existingRows.map((r) => r.royaltyNo);
    const validation = validateTrip(payload, { existingPassNos });
    if (!validation.canSave) {
      throw new Error(
        `Validation blocked save: ${validation.blocks.map((b) => b.message).join("; ")}`
      );
    }

    const provisionalEntryNo = computeNextEntryNo(existingRows);
    const row = buildRowFromPayload(
      provisionalEntryNo,
      payload,
      validation.formattedWarnings,
      validation.formattedRemarks,
      validation.isDuplicateRoyalty
    );

    const appendRes = await this.callScript<{
      alreadySaved?: boolean;
      entryNo?: string;
      values?: unknown[];
    }>({
      action: "append",
      clientSubmissionId: payload.clientSubmissionId,
      royaltyNo: row.royaltyNo,
      isDuplicateRoyalty: validation.isDuplicateRoyalty,
      values: rowToSheetValues(row),
    });

    const finalEntryNo = appendRes.entryNo || provisionalEntryNo;
    const finalRow: TripLedgerRow = appendRes.alreadySaved && Array.isArray(appendRes.values)
      ? parseSheetRow(
          appendRes.values,
          validation.isDuplicateRoyalty ? new Set([row.royaltyNo]) : new Set()
        ) || { ...row, entryNo: finalEntryNo }
      : { ...row, entryNo: finalEntryNo };

    return {
      ok: true,
      entryNo: finalRow.entryNo,
      alreadySaved: Boolean(appendRes.alreadySaved),
      isDuplicateRoyalty: Boolean(finalRow.isDuplicateRoyalty || validation.isDuplicateRoyalty),
      row: finalRow,
      storageMode: "apps_script",
    };
  }
}

export function getTripStorageBackend(): TripStorageBackend {
  if (isAppsScriptConfigured()) {
    return new AppsScriptSheetsBackend();
  }
  if (isGoogleSheetsConfigured()) {
    return new GoogleSheetsBackend();
  }
  if (isLocalLedgerAllowed()) {
    return new LocalJsonLedgerBackend();
  }
  throw new Error(
    "Google Sheets storage is not configured (set GOOGLE_APPS_SCRIPT_URL + GOOGLE_APPS_SCRIPT_SECRET, or Service Account GOOGLE_SHEETS_* variables)."
  );
}
