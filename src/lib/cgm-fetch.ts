import { normalizePassNo, normalizeVehicleNo, parseIndianDate, parseNumberStrict } from "./parsing";

export interface CgmPassDetails {
  passNo: string | null;
  vehicleNo: string | null;
  weightMt: number | null;
  issuedDate: string | null;
  mineral: string | null;
  purchaser: string | null;
}

/**
 * Validates that a QR URL is strictly an official Gujarat CGM RoyaltyPass HTTPS link
 * (prevents SSRF against arbitrary hosts).
 */
export function isAllowedCgmUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    if (parsed.hostname.toLowerCase() !== "cgmatr.ncode.in") return null;
    if (!parsed.pathname.toLowerCase().startsWith("/royaltypass/")) return null;
    return parsed;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x2B;/gi, "+")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
}

export function parseCgmCopiedText(
  rawText: string,
  expectedPassNo?: string | null
): { ok: true; details: CgmPassDetails } | { ok: false; error: string } {
  const text = rawText.replace(/\s+/g, " ").trim();
  if (!text) {
    return { ok: false, error: "Clipboard is empty. Open Pass, Select All & Copy first." };
  }

  const get = (label: string, value: string) =>
    text.match(new RegExp(`${label}[\\s:.-]*(?:\\([^)]*\\)[\\s:.-]*)?(${value})`, "i"))?.[1];

  const passMatch = get("Royalty Pass No\\.?", "QP\\d{14,24}") || text.match(/\b(QP\d{14,24})\b/i)?.[1];
  const passNo = passMatch ? normalizePassNo(passMatch) : null;

  const vehicleRaw =
    text.match(
      /Vehicle No\.?\/?\s*\(?Carrier\)?\s*Type[\s:.-]*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{0,3}\s*\d{3,4})/i
    )?.[1] || get("Vehicle No\\.?", "[A-Z]{2}\\s?\\d{1,2}\\s?[A-Z]{0,3}\\s?\\d{4}");
  const vehicleNo = vehicleRaw ? normalizeVehicleNo(vehicleRaw) : null;

  const tonsRaw = get("Net Weight in MT", "\\d+(?:\\.\\d+)?");
  const weightMt = tonsRaw ? parseNumberStrict(tonsRaw) : null;

  const dateRaw = get("Royalty Issued on", "\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}");
  const issuedDate = dateRaw ? parseIndianDate(dateRaw)?.displayDate ?? null : null;

  if (!passNo) {
    return { ok: false, error: "No Royalty Pass No (QP...) found in pasted text." };
  }

  const expected = expectedPassNo ? normalizePassNo(expectedPassNo) : null;
  if (expected && passNo !== expected) {
    return {
      ok: false,
      error: `Clipboard pass (${passNo}) does not match scanned pass (${expected}). Copy the right pass.`,
    };
  }

  return {
    ok: true,
    details: {
      passNo,
      vehicleNo,
      weightMt: weightMt !== null && weightMt > 0 ? weightMt : null,
      issuedDate,
      mineral: null,
      purchaser: null,
    },
  };
}

/**
 * Parses Royalty Pass details from official `cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail` HTML.
 * Pure deterministic parser (zero AI API).
 */
export function parseCgmPassDetailHtml(html: string): CgmPassDetails {
  const text = stripTags(html);

  const passMatch = text.match(/Royalty Pass No\.?\s*(QP\d{14,24})/i) || text.match(/\b(QP\d{14,24})\b/i);
  const passNo = passMatch ? normalizePassNo(passMatch[1]) : null;

  const vehicleMatch = text.match(
    /Vehicle No\.?\/?\s*\(?Carrier\)?\s*Type:\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{0,3}\s*\d{3,4})/i
  );
  const vehicleNo = vehicleMatch ? normalizeVehicleNo(vehicleMatch[1]) : null;

  const weightMatch = text.match(/Net Weight in MT:\s*([0-9]+(?:\.[0-9]+)?)/i);
  const weightMt = weightMatch ? parseNumberStrict(weightMatch[1]) : null;

  const issuedMatch = text.match(/Royalty Issued on:\s*(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i);
  const issuedDate = issuedMatch ? parseIndianDate(issuedMatch[1])?.displayDate ?? null : null;

  const mineralMatch = html.match(
    /Mineral Name\s*\(Grade\):<\/strong>\s*([^<]+)/i
  );
  const mineral = mineralMatch ? decodeHtmlEntities(mineralMatch[1]) : null;

  const purchaserMatch = html.match(
    /Name of Purchaser:<\/strong>\s*([^<]+)/i
  );
  const purchaser = purchaserMatch ? decodeHtmlEntities(purchaserMatch[1]) : null;

  return {
    passNo,
    vehicleNo,
    weightMt: weightMt !== null && weightMt > 0 ? weightMt : null,
    issuedDate,
    mineral,
    purchaser,
  };
}

function parseHtmlResult(html: string): { ok: true; details: CgmPassDetails } | { ok: false; error: string } {
  if (/captcha|recaptcha|turnstile|verify you are human/i.test(html)) {
    return { ok: false, error: "CGM portal requested CAPTCHA verification." };
  }
  const details = parseCgmPassDetailHtml(html);
  if (!details.passNo && !details.vehicleNo && details.weightMt === null) {
    return { ok: false, error: "Could not find pass details on the CGM page." };
  }
  return { ok: true, details };
}

async function fetchCgmViaAppsScript(
  targetUrl: string,
  fetchImpl: typeof fetch
): Promise<{ ok: true; details: CgmPassDetails } | { ok: false; error: string }> {
  const scriptUrl = process.env.GOOGLE_APPS_SCRIPT_URL?.trim();
  const scriptSecret = process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim();
  if (!scriptUrl || !scriptSecret) {
    return { ok: false, error: "Apps Script proxy not configured." };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchImpl(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "cgm_fetch",
        secret: scriptSecret,
        url: targetUrl,
      }),
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text().catch(() => "");
    let json: { ok?: boolean; html?: string; error?: string } | null = null;
    try {
      json = JSON.parse(text) as { ok?: boolean; html?: string; error?: string };
    } catch {
      return { ok: false, error: "Apps Script proxy returned non-JSON (redeploy latest Code.gs)." };
    }
    if (!res.ok || !json.ok || !json.html) {
      return { ok: false, error: json.error || `Apps Script CGM proxy HTTP ${res.status}.` };
    }
    return parseHtmlResult(json.html);
  } catch (err) {
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? "Apps Script CGM proxy timed out."
        : err instanceof Error
          ? err.message
          : "Apps Script CGM proxy failed.";
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchCgmPassDetails(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; details: CgmPassDetails } | { ok: false; error: string }> {
  const validUrl = isAllowedCgmUrl(rawUrl);
  if (!validUrl) {
    return { ok: false, error: "Only official https://cgmatr.ncode.in/RoyaltyPass/ URLs are supported." };
  }

  let directError = "fetch failed";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchImpl(validUrl.toString(), {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
    });

    if (res.ok) {
      const html = await res.text();
      return parseHtmlResult(html);
    }
    directError = `CGM portal returned HTTP ${res.status}.`;
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
    console.error("CGM_DIRECT_FETCH_ERROR", {
      name: err instanceof Error ? err.name : undefined,
      message: err instanceof Error ? err.message : String(err),
      causeCode: cause?.code,
      causeMessage: cause?.message,
    });
    const causeDetail = [cause?.code, cause?.message].filter(Boolean).join(": ");
    directError =
      err instanceof Error && err.name === "AbortError"
        ? "CGM portal timed out."
        : causeDetail
          ? `CGM fetch failed (${causeDetail})`
          : err instanceof Error
            ? err.message
            : "Failed to fetch CGM pass details.";
  } finally {
    clearTimeout(timeout);
  }

  // Fallback via Google Apps Script UrlFetchApp (bypasses Vercel/AWS egress blocks to Indian govt sites)
  if (process.env.GOOGLE_APPS_SCRIPT_URL?.trim() && process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim()) {
    const proxyRes = await fetchCgmViaAppsScript(validUrl.toString(), fetchImpl);
    if (proxyRes.ok) return proxyRes;
    return { ok: false, error: `${directError} (proxy: ${proxyRes.error})` };
  }

  return { ok: false, error: directError };
}
