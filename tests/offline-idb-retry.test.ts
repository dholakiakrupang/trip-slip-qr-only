import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCachedLedgerRows,
  getPendingTrips,
  saveTripWithOfflineFallback,
  syncPendingTrips,
} from "../src/lib/idb";
import type { TripLedgerRow, TripSubmissionPayload } from "../src/lib/types";

function installMockIndexedDb() {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  const makeRequest = <T>(executor: () => T) => {
    const req: {
      result?: T;
      error?: Error;
      onsuccess: null | (() => void);
      onerror: null | (() => void);
    } = { onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (e) {
        req.error = e as Error;
        req.onerror?.();
      }
    });
    return req;
  };

  const mockIdb = {
    open(name: string) {
      let stores = databases.get(name);
      const isNew = !stores;
      if (!stores) {
        stores = new Map();
        databases.set(name, stores);
      }

      const dbObj = {
        objectStoreNames: { contains: (sName: string) => stores!.has(sName) },
        createObjectStore: (sName: string) => {
          if (!stores!.has(sName)) stores!.set(sName, new Map());
          return {};
        },
        transaction: (storeName: string) => {
          const storeMap = stores!.get(storeName)!;
          const tx: {
            oncomplete: null | (() => void);
            onerror: null | (() => void);
            objectStore: () => unknown;
          } = {
            oncomplete: null,
            onerror: null,
            objectStore: () => ({
              getAll: () =>
                makeRequest(() => {
                  queueMicrotask(() => tx.oncomplete?.());
                  return [...storeMap.values()];
                }),
              put: (val: Record<string, unknown>) =>
                makeRequest(() => {
                  const key = String(val.clientSubmissionId ?? val.id);
                  storeMap.set(key, structuredClone(val));
                  queueMicrotask(() => tx.oncomplete?.());
                  return key;
                }),
              delete: (key: string) =>
                makeRequest(() => {
                  storeMap.delete(key);
                  queueMicrotask(() => tx.oncomplete?.());
                  return undefined;
                }),
              clear: () =>
                makeRequest(() => {
                  storeMap.clear();
                  queueMicrotask(() => tx.oncomplete?.());
                  return undefined;
                }),
            }),
          };
          return tx;
        },
        close: () => {},
      };

      const openReq: {
        result: typeof dbObj;
        onsuccess: null | (() => void);
        onerror: null | (() => void);
        onupgradeneeded: null | (() => void);
      } = { result: dbObj, onsuccess: null, onerror: null, onupgradeneeded: null };

      queueMicrotask(() => {
        if (isNew) openReq.onupgradeneeded?.();
        openReq.onsuccess?.();
      });
      return openReq;
    },
  };

  vi.stubGlobal("indexedDB", mockIdb);
}

const SAMPLE_PAYLOAD: TripSubmissionPayload = {
  clientSubmissionId: "qr-offline-uuid-999",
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
};

const PREVIEW_ROW: TripLedgerRow = {
  entryNo: "PENDING-OFFLINE",
  date: "10/12/2026",
  royaltyNo: "QP21000931305500000036",
  tons: 22,
  wbTare: 15260,
  wbNet: 23720,
  wbGross: 38980,
  vehicleNo: "GJ13TA1177",
  rstNo: "1475",
  warnings: "",
  remarks: "",
  savedAt: "2027-01-01T10:00:00Z",
  clientSubmissionId: "qr-offline-uuid-999",
};

describe("IndexedDB offline queue and retry deduplication", () => {
  beforeEach(() => installMockIndexedDb());
  afterEach(() => vi.unstubAllGlobals());

  it("queues offline, deduplicates concurrent retries, and updates cache cleanly", async () => {
    vi.stubGlobal("navigator", { onLine: true });

    const failFetch = vi.fn(async () => new Response(JSON.stringify({ error: "Down" }), { status: 503 }));
    const res1 = await saveTripWithOfflineFallback(SAMPLE_PAYLOAD, PREVIEW_ROW, failFetch as unknown as typeof fetch);
    expect(res1.mode).toBe("queued_offline");
    expect(await getPendingTrips()).toHaveLength(1);

    const sentIds: string[] = [];
    const okFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as TripSubmissionPayload;
      sentIds.push(body.clientSubmissionId);
      return new Response(
        JSON.stringify({
          ok: true,
          entryNo: "TRP-0001",
          alreadySaved: false,
          isDuplicateRoyalty: false,
          row: { ...PREVIEW_ROW, entryNo: "TRP-0001", syncStatus: "synced" },
        }),
        { status: 200 }
      );
    });

    const [syncA, syncB] = await Promise.all([
      syncPendingTrips(okFetch as unknown as typeof fetch),
      syncPendingTrips(okFetch as unknown as typeof fetch),
    ]);

    expect(sentIds).toEqual(["qr-offline-uuid-999"]);
    expect(syncA.syncedCount).toBe(1);
    expect(syncB.syncedCount).toBe(1);
    expect(await getPendingTrips()).toHaveLength(0);
    expect((await getCachedLedgerRows())[0].syncStatus).toBe("synced");
  });
});
