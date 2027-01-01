import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppsScriptSheetsBackend,
  getTripStorageBackend,
  isAppsScriptConfigured,
} from "../src/lib/sheets";
import type { TripSubmissionPayload } from "../src/lib/types";

const SAMPLE_PAYLOAD: TripSubmissionPayload = {
  clientSubmissionId: "as-sub-0001",
  royalty: {
    passNo: "QP21000931305500000036",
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
};

describe("AppsScriptSheetsBackend", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it("prioritizes Apps Script backend when configured", () => {
    process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test/exec";
    process.env.GOOGLE_APPS_SCRIPT_SECRET = "super-secret-1234";
    expect(isAppsScriptConfigured()).toBe(true);
    expect(getTripStorageBackend()).toBeInstanceOf(AppsScriptSheetsBackend);
  });

  it("lists trips and flags duplicate Royalty passes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          values: [
            ["TRP-0001", "10/12/2026", "QP21000931305500000036", "22", "15260", "23720", "38980", "GJ13TA1177", "1475", "", "", "10/12/2026 10:00:00"],
            ["TRP-0002", "10/12/2026", "QP21000931305500000036", "22", "15260", "23720", "38980", "GJ13TA1177", "1476", "", "[DUPLICATE ROYALTY PASS] Override reason: retry", "10/12/2026 10:05:00"],
          ],
          metaRows: [],
        }),
        { status: 200 }
      )
    );

    const backend = new AppsScriptSheetsBackend(
      "https://script.google.com/macros/s/test/exec",
      "super-secret-1234",
      "Trips"
    );
    const rows = await backend.listTrips();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({ action: "list", secret: "super-secret-1234", tabName: "Trips" });
    expect(rows).toHaveLength(2);
    expect(rows[0].isDuplicateRoyalty).toBe(true);
    expect(rows[1].isDuplicateRoyalty).toBe(true);
  });

  it("saves a trip, handles idempotent retries, and blocks un-overridden duplicates", async () => {
    const backend = new AppsScriptSheetsBackend(
      "https://script.google.com/macros/s/test/exec",
      "super-secret-1234",
      "Trips"
    );

    // 1. Fresh save
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, values: [], metaRows: [] })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            alreadySaved: false,
            entryNo: "TRP-0001",
            values: ["TRP-0001", "10/12/2026", "QP21000931305500000036", 22, 15260, 23720, 38980, "GJ13TA1177", "1475", "", "", "10/12/2026 10:00:00"],
          })
        )
      );

    const saved = await backend.saveTrip(SAMPLE_PAYLOAD);
    expect(saved.storageMode).toBe("apps_script");
    expect(saved.entryNo).toBe("TRP-0001");
    expect(saved.alreadySaved).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 2. Idempotent retry returns alreadySaved without appending
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          values: [
            ["TRP-0001", "10/12/2026", "QP21000931305500000036", "22", "15260", "23720", "38980", "GJ13TA1177", "1475", "", "", "10/12/2026 10:00:00"],
          ],
          metaRows: [["as-sub-0001", "TRP-0001", "QP21000931305500000036"]],
        })
      )
    );
    const retry = await backend.saveTrip(SAMPLE_PAYLOAD);
    expect(retry.alreadySaved).toBe(true);
    expect(retry.entryNo).toBe("TRP-0001");

    // 3. New submission with same Royalty Pass without override is blocked
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          values: [
            ["TRP-0001", "10/12/2026", "QP21000931305500000036", "22", "15260", "23720", "38980", "GJ13TA1177", "1475", "", "", "10/12/2026 10:00:00"],
          ],
          metaRows: [["as-sub-0001", "TRP-0001", "QP21000931305500000036"]],
        })
      )
    );
    await expect(
      backend.saveTrip({ ...SAMPLE_PAYLOAD, clientSubmissionId: "as-sub-0002" })
    ).rejects.toThrow(/Validation blocked save/i);
  });

  it("returns a helpful error when Apps Script responds with non-JSON HTML", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>Sign in</body></html>", { status: 200 })
    );
    const backend = new AppsScriptSheetsBackend(
      "https://script.google.com/macros/s/test/exec",
      "super-secret-1234",
      "Trips"
    );
    await expect(backend.listTrips()).rejects.toThrow(/Who has access: Anyone/i);
  });
});
