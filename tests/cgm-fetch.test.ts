import { describe, expect, it, vi } from "vitest";
import {
  fetchCgmPassDetails,
  isAllowedCgmUrl,
  parseCgmCopiedText,
  parseCgmPassDetailHtml,
} from "../src/lib/cgm-fetch";

const SAMPLE_HTML = `
<html>
  <body>
    <div class="row"><strong>Royalty Issued on:</strong> 10/12/2026 08:02:00 AM</div>
    <div class="col fw-bold">Royalty Pass No. <br> QP21000931305500000036</div>
    <div class="mb-2"><strong>Vehicle No./(Carrier) Type:</strong> GJ13TA1177 / Goods Carrier</div>
    <div class="mb-2"><strong>Mineral Name (Grade):</strong> Ordinary Clay (NORMAL)</div>
    <div class="mb-2"><strong>Net Weight in MT:</strong> 22 (Twenty Two  ) MT</div>
    <div class="mb-2"><strong>Name of Purchaser:</strong> AGRATAS ENERGY PVT LTD</div>
  </body>
</html>
`;

describe("CGM ATR Royalty Pass HTML parser & SSRF guard", () => {
  it("allows only official https://cgmatr.ncode.in/RoyaltyPass/ URLs", () => {
    expect(
      isAllowedCgmUrl(
        "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=abc&tab=def&year=ghi"
      )
    ).not.toBeNull();
    expect(isAllowedCgmUrl("http://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail")).toBeNull();
    expect(isAllowedCgmUrl("https://evil.example/RoyaltyPass/Dashboard/PassDetail")).toBeNull();
    expect(isAllowedCgmUrl("https://cgmatr.ncode.in/other/path")).toBeNull();
  });

  it("extracts Pass No, Vehicle No, Net Weight MT, Issued Date, Mineral, and Purchaser", () => {
    const d = parseCgmPassDetailHtml(SAMPLE_HTML);
    expect(d.passNo).toBe("QP21000931305500000036");
    expect(d.vehicleNo).toBe("GJ13TA1177");
    expect(d.weightMt).toBe(22);
    expect(d.issuedDate).toBe("10/12/2026");
    expect(d.mineral).toBe("Ordinary Clay (NORMAL)");
    expect(d.purchaser).toBe("AGRATAS ENERGY PVT LTD");
  });

  it("fetches and parses CGM HTML safely and stops if CAPTCHA is present", async () => {
    const okFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(SAMPLE_HTML, { status: 200 }))
      .mockResolvedValueOnce(new Response("<html>Please verify reCAPTCHA</html>", { status: 200 }));

    const url = "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=mock";
    const res1 = await fetchCgmPassDetails(url, okFetch);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.details.vehicleNo).toBe("GJ13TA1177");
      expect(res1.details.weightMt).toBe(22);
    }

    const res2 = await fetchCgmPassDetails(url, okFetch);
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.error).toMatch(/CAPTCHA/i);
    }
  });

  it("falls back to Google Apps Script cgm_fetch when direct fetch fails", async () => {
    const prevUrl = process.env.GOOGLE_APPS_SCRIPT_URL;
    const prevSec = process.env.GOOGLE_APPS_SCRIPT_SECRET;
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "secret-1234";
    try {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, status: 200, html: SAMPLE_HTML }), {
            status: 200,
          })
        );
      const res = await fetchCgmPassDetails(
        "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=mock",
        fetchMock
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.details.passNo).toBe("QP21000931305500000036");
        expect(res.details.vehicleNo).toBe("GJ13TA1177");
        expect(res.details.weightMt).toBe(22);
      }
    } finally {
      if (prevUrl === undefined) delete process.env.GOOGLE_APPS_SCRIPT_URL;
      else process.env.GOOGLE_APPS_SCRIPT_URL = prevUrl;
      if (prevSec === undefined) delete process.env.GOOGLE_APPS_SCRIPT_SECRET;
      else process.env.GOOGLE_APPS_SCRIPT_SECRET = prevSec;
    }
  });

  it("parses copied CGM pass page text and rejects stale clipboard mismatch", () => {
    const copied = `
      Royalty Issued on: 10/12/2026 08:02:00 AM
      Royalty Pass No.
      QP21000931305500000036
      Vehicle No./(Carrier) Type: GJ13TA1177 / Goods Carrier
      Net Weight in MT: 22 (Twenty Two ) MT
    `;
    const ok = parseCgmCopiedText(copied, "QP21000931305500000036");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.details.passNo).toBe("QP21000931305500000036");
      expect(ok.details.vehicleNo).toBe("GJ13TA1177");
      expect(ok.details.weightMt).toBe(22);
      expect(ok.details.issuedDate).toBe("10/12/2026");
    }

    const mismatch = parseCgmCopiedText(copied, "QP99999999999999999999");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error).toMatch(/does not match/i);
    }
  });
});
