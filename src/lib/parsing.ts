/**
 * Strict deterministic parsers and normalizers for Indian truck trip slips.
 * Never guesses missing digits and enforces DD/MM/YYYY Indian calendar order.
 */

export interface ParsedIndianDate {
  day: number;
  month: number;
  year: number;
  isoDate: string; // YYYY-MM-DD
  displayDate: string; // DD/MM/YYYY
}

export interface ParsedIndianDateTime extends ParsedIndianDate {
  hour24: number;
  minute: number;
  /** Uniform UTC-mapped epoch ms for deterministic timezone-safe IST comparison */
  comparableMs: number;
  displayDateTime: string; // DD/MM/YYYY HH:mm
}

export function cleanString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeVehicleNo(raw: unknown): string | null {
  const s = cleanString(raw);
  if (!s) return null;
  // Strip Gujarat Royalty Pass carrier-type suffix like "GJ13TA1177 / Goods Carrier"
  const withoutCarrier = s.split("/")[0].replace(/\b(goods\s*carrier|carrier|truck|tipper)\b/gi, "");
  // Strip spaces, hyphens, dots; keep alphanumeric uppercase
  const normalized = withoutCarrier.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // Must look minimally plausible (>= 4 chars)
  if (normalized.length < 4) return null;
  return normalized;
}

export function normalizePassNo(raw: unknown): string | null {
  const s = cleanString(raw);
  if (!s) return null;
  const normalized = s.toUpperCase().replace(/\s+/g, "");
  return normalized.length > 0 ? normalized : null;
}

export function normalizeCodeString(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return String(raw);
  }
  const s = cleanString(raw);
  if (!s) return null;
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Strictly parses numeric weights/tonnage such as:
 * - 42180
 * - "42,180 Kg"
 * - "22 (Twenty Two ) MT"
 * - "22.5 MT"
 * Rejects dates like "10/12/2026" or ambiguous multi-number strings.
 */
export function parseNumberStrict(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject date-like strings
  if (/\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}/.test(trimmed)) return null;

  // Handle "22 (Twenty Two ) MT" or "42,180 Kg"
  const cleaned = trimmed
    .replace(/\([^)]*\)/g, " ")
    .replace(/,/g, "")
    .replace(/\b(kgs?|mt|metric\s*tons?|tons?)\b/gi, " ")
    .trim();

  const matches = cleaned.match(/^-?\d+(?:\.\d+)?$/);
  if (!matches) {
    // Allow trailing text only if a single clear number starts the string after cleanup
    const leadingMatch = cleaned.match(/^(\d+(?:\.\d+)?)$/);
    if (!leadingMatch) return null;
    const n = Number(leadingMatch[1]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const n = Number(matches[0]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isValidCalendarDate(day: number, month: number, year: number): boolean {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Parses DD/MM/YYYY, DD/MM/YY, DD-MM-YYYY, or YYYY-MM-DD strictly in Indian DMY order.
 */
export function parseIndianDate(raw: unknown): ParsedIndianDate | null {
  const s = cleanString(raw);
  if (!s) return null;

  // ISO YYYY-MM-DD prefix
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:\b|T|\s)/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(day, month, year)) return null;
    return {
      day,
      month,
      year,
      isoDate: `${year}-${pad2(month)}-${pad2(day)}`,
      displayDate: `${pad2(day)}/${pad2(month)}/${year}`,
    };
  }

  // Indian DD/MM/YYYY or DD/MM/YY (supports /, -, .)
  const dmyMatch = s.match(/(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{2,4})/);
  if (!dmyMatch) return null;

  const day = Number(dmyMatch[1]);
  const month = Number(dmyMatch[2]);
  let year = Number(dmyMatch[3]);
  if (dmyMatch[3].length === 2) {
    year += 2000;
  }
  if (!isValidCalendarDate(day, month, year)) return null;

  return {
    day,
    month,
    year,
    isoDate: `${year}-${pad2(month)}-${pad2(day)}`,
    displayDate: `${pad2(day)}/${pad2(month)}/${year}`,
  };
}

/**
 * Parses Indian date + time strings such as:
 * - "10/12/2026 09:29 AM"
 * - "10/12/2026 07:56 AM"
 * - "10/12/26 10:57"
 * - "10/12/26 Time 1057"
 * - "23/12/2026 12:37"
 */
export function parseIndianDateTime(raw: unknown): ParsedIndianDateTime | null {
  const s = cleanString(raw);
  if (!s) return null;

  const datePart = parseIndianDate(s);
  if (!datePart) return null;

  // Strip the matched date portion before scanning for time so day/year digits don't collide
  const afterDate = s
    .replace(/^\d{4}-\d{2}-\d{2}/, "")
    .replace(/\d{1,2}\s*[/\-.]\s*\d{1,2}\s*[/\-.]\s*\d{2,4}/, "")
    .trim();

  // Match HH:MM AM/PM, HH.MM AM/PM, HH:MM, or compact 4-digit 1057
  let hour24: number | null = null;
  let minute: number | null = null;

  const colonTime = afterDate.match(/(\d{1,2})\s*[:.]\s*(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
  if (colonTime) {
    const h = Number(colonTime[1]);
    const m = Number(colonTime[2]);
    const ampm = colonTime[3]?.toUpperCase();
    if (m >= 0 && m <= 59) {
      if (ampm === "AM") {
        if (h >= 1 && h <= 12) {
          hour24 = h === 12 ? 0 : h;
          minute = m;
        }
      } else if (ampm === "PM") {
        if (h >= 1 && h <= 12) {
          hour24 = h === 12 ? 12 : h + 12;
          minute = m;
        }
      } else if (h >= 0 && h <= 23) {
        hour24 = h;
        minute = m;
      }
    }
  } else {
    // Handle compact handwritten 4-digit military/gate time like "1057"
    const compactTime = afterDate.match(/\b(\d{2})(\d{2})\b\s*(AM|PM)?/i);
    if (compactTime) {
      const h = Number(compactTime[1]);
      const m = Number(compactTime[2]);
      const ampm = compactTime[3]?.toUpperCase();
      if (m >= 0 && m <= 59) {
        if (ampm === "AM" && h >= 1 && h <= 12) {
          hour24 = h === 12 ? 0 : h;
          minute = m;
        } else if (ampm === "PM" && h >= 1 && h <= 12) {
          hour24 = h === 12 ? 12 : h + 12;
          minute = m;
        } else if (!ampm && h >= 0 && h <= 23) {
          hour24 = h;
          minute = m;
        }
      }
    }
  }

  if (hour24 === null || minute === null) return null;

  const comparableMs = Date.UTC(
    datePart.year,
    datePart.month - 1,
    datePart.day,
    hour24,
    minute,
    0,
    0
  );

  return {
    ...datePart,
    hour24,
    minute,
    comparableMs,
    displayDateTime: `${datePart.displayDate} ${pad2(hour24)}:${pad2(minute)}`,
  };
}

/**
 * Compares two handwritten field reads semantically so harmless formatting differences
 * (e.g. "10/12/26" vs "10/12/2026" or "GJ13TA 1177" vs "GJ13TA1177") don't falsely flag,
 * while ANY digit/value difference DOES flag.
 */
export function doHandwrittenReadsDisagree(
  fieldName: string,
  val1: string | number | null,
  val2: string | number | null
): boolean {
  if (val1 === null && val2 === null) return false;
  if (val1 === null || val2 === null) return true;

  if (fieldName === "twKg" || fieldName === "nwKg" || fieldName === "gwKg") {
    return parseNumberStrict(val1) !== parseNumberStrict(val2);
  }
  if (fieldName === "vehicleNo") {
    return normalizeVehicleNo(String(val1)) !== normalizeVehicleNo(String(val2));
  }
  if (fieldName === "date") {
    const d1 = parseIndianDate(String(val1));
    const d2 = parseIndianDate(String(val2));
    if (d1 && d2) return d1.isoDate !== d2.isoDate;
    return String(val1).trim() !== String(val2).trim();
  }
  if (fieldName === "gateEntryDateTime") {
    const dt1 = parseIndianDateTime(String(val1));
    const dt2 = parseIndianDateTime(String(val2));
    if (dt1 && dt2) return dt1.comparableMs !== dt2.comparableMs;
    return String(val1).replace(/\s+/g, "") !== String(val2).replace(/\s+/g, "");
  }
  return (
    String(val1).trim().toUpperCase().replace(/\s+/g, "") !==
    String(val2).trim().toUpperCase().replace(/\s+/g, "")
  );
}

const FORBIDDEN_KEY_PATTERN = /(driver.*(phone|mobile|cell|contact|licen[cs]e)|phone|mobile|licen[cs]e)/i;

/**
 * Defense-in-depth scrubber ensuring driver phone or licence numbers
 * are never retained even if an upstream response included extra keys.
 */
export function sanitizeForbiddenFields<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForbiddenFields(item)) as unknown as T;
  }
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_PATTERN.test(k)) {
        continue;
      }
      out[k] = sanitizeForbiddenFields(v);
    }
    return out as T;
  }
  return input;
}
