import { normalizePassNo } from "./parsing";
import type { TripLedgerRow, TripSubmissionPayload } from "./types";

const DB_NAME = "tripslip-qr-fast-v1";
const DB_VERSION = 1;
const STORE_PENDING = "pending_trips";
const STORE_LEDGER = "saved_trips";

export interface PendingTripItem {
  clientSubmissionId: string;
  payload: TripSubmissionPayload;
  previewRow: TripLedgerRow;
  createdAt: string;
  retryCount: number;
  lastError: string | null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable in this environment."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PENDING)) {
        db.createObjectStore(STORE_PENDING, { keyPath: "clientSubmissionId" });
      }
      if (!db.objectStoreNames.contains(STORE_LEDGER)) {
        db.createObjectStore(STORE_LEDGER, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB."));
  });
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = action(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error("IndexedDB request failed."));
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      })
  );
}

interface StoredLedgerRecord {
  id: string;
  row: TripLedgerRow;
}

export async function getPendingTrips(): Promise<PendingTripItem[]> {
  try {
    const items = await runTx<PendingTripItem[]>(STORE_PENDING, "readonly", (s) => s.getAll());
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function getCachedLedgerRows(): Promise<TripLedgerRow[]> {
  try {
    const items = await runTx<StoredLedgerRecord[]>(STORE_LEDGER, "readonly", (s) => s.getAll());
    const rows = items.map((i) => i.row);
    const counts = new Map<string, number>();
    for (const r of rows) {
      const p = normalizePassNo(r.royaltyNo);
      if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    return rows.map((r) => {
      const p = normalizePassNo(r.royaltyNo);
      return {
        ...r,
        isDuplicateRoyalty:
          Boolean(r.isDuplicateRoyalty) ||
          Boolean(p && (counts.get(p) ?? 0) > 1) ||
          r.remarks.includes("[DUPLICATE ROYALTY PASS]"),
      };
    });
  } catch {
    return [];
  }
}

export async function cacheServerLedgerRows(rows: TripLedgerRow[]): Promise<void> {
  const db = await openDb();
  const pending = await getPendingTrips();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LEDGER, "readwrite");
    const store = tx.objectStore(STORE_LEDGER);
    store.clear();
    for (const r of rows) {
      store.put({
        id: r.clientSubmissionId || `srv_${r.entryNo}`,
        row: { ...r, syncStatus: "synced" },
      });
    }
    for (const p of pending) {
      store.put({
        id: p.clientSubmissionId,
        row: { ...p.previewRow, syncStatus: "pending" },
      });
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("Failed caching ledger rows."));
    };
  });
}

export async function enqueuePendingTrip(
  payload: TripSubmissionPayload,
  previewRow: TripLedgerRow
): Promise<void> {
  const item: PendingTripItem = {
    clientSubmissionId: payload.clientSubmissionId,
    payload,
    previewRow: { ...previewRow, syncStatus: "pending" },
    createdAt: new Date().toISOString(),
    retryCount: 0,
    lastError: null,
  };
  await runTx(STORE_PENDING, "readwrite", (s) => s.put(item));
  await runTx(STORE_LEDGER, "readwrite", (s) =>
    s.put({ id: payload.clientSubmissionId, row: { ...previewRow, syncStatus: "pending" } })
  );
}

export async function markTripSynced(
  clientSubmissionId: string,
  syncedRow: TripLedgerRow
): Promise<void> {
  await runTx(STORE_PENDING, "readwrite", (s) => s.delete(clientSubmissionId));
  await runTx(STORE_LEDGER, "readwrite", (s) =>
    s.put({ id: clientSubmissionId, row: { ...syncedRow, syncStatus: "synced" } })
  );
}

export async function updatePendingRetryError(
  item: PendingTripItem,
  errorMessage: string
): Promise<void> {
  const updated: PendingTripItem = {
    ...item,
    retryCount: item.retryCount + 1,
    lastError: errorMessage,
  };
  await runTx(STORE_PENDING, "readwrite", (s) => s.put(updated));
}

export interface SyncReport {
  syncedCount: number;
  failedCount: number;
  unauthorized: boolean;
  errors: string[];
}

let activeSyncPromise: Promise<SyncReport> | null = null;

export function syncPendingTrips(fetchImpl: typeof fetch = fetch): Promise<SyncReport> {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async (): Promise<SyncReport> => {
    const report: SyncReport = {
      syncedCount: 0,
      failedCount: 0,
      unauthorized: false,
      errors: [],
    };

    const queue = await getPendingTrips();
    for (const item of queue) {
      try {
        const res = await fetchImpl("/api/trips", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload),
        });

        if (res.status === 401) {
          report.unauthorized = true;
          report.failedCount += 1;
          report.errors.push("Session expired; log in to sync.");
          break;
        }

        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          row?: TripLedgerRow;
          error?: string;
        };

        if (!res.ok || !data.ok || !data.row) {
          const msg = data.error || `HTTP ${res.status}`;
          await updatePendingRetryError(item, msg);
          report.failedCount += 1;
          report.errors.push(msg);
          continue;
        }

        await markTripSynced(item.clientSubmissionId, data.row);
        report.syncedCount += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        await updatePendingRetryError(item, msg);
        report.failedCount += 1;
        report.errors.push(msg);
      }
    }

    return report;
  })().finally(() => {
    activeSyncPromise = null;
  });

  return activeSyncPromise;
}

export interface SaveWithOfflineResult {
  mode: "synced" | "queued_offline";
  entryNo: string;
  alreadySaved: boolean;
  isDuplicateRoyalty: boolean;
  row: TripLedgerRow;
  errorNote?: string;
}

export async function saveTripWithOfflineFallback(
  payload: TripSubmissionPayload,
  previewRow: TripLedgerRow,
  fetchImpl: typeof fetch = fetch
): Promise<SaveWithOfflineResult> {
  const isOnline = typeof navigator === "undefined" ? true : navigator.onLine;
  if (!isOnline) {
    await enqueuePendingTrip(payload, previewRow);
    return {
      mode: "queued_offline",
      entryNo: previewRow.entryNo,
      alreadySaved: false,
      isDuplicateRoyalty: Boolean(previewRow.isDuplicateRoyalty),
      row: { ...previewRow, syncStatus: "pending" },
    };
  }

  try {
    const res = await fetchImpl("/api/trips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      throw new Error("AUTH_EXPIRED");
    }
    if (res.status === 422 || res.status === 400) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || "Validation rejected save.");
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(`TRANSIENT:${errBody.error || res.statusText}`);
    }

    const data = (await res.json()) as {
      ok: boolean;
      entryNo: string;
      alreadySaved: boolean;
      isDuplicateRoyalty: boolean;
      row: TripLedgerRow;
    };

    await markTripSynced(payload.clientSubmissionId, data.row);
    return {
      mode: "synced",
      entryNo: data.entryNo,
      alreadySaved: data.alreadySaved,
      isDuplicateRoyalty: data.isDuplicateRoyalty,
      row: { ...data.row, syncStatus: "synced" },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error";
    if (msg === "AUTH_EXPIRED" || msg.includes("Validation")) {
      throw err;
    }
    await enqueuePendingTrip(payload, previewRow);
    return {
      mode: "queued_offline",
      entryNo: previewRow.entryNo,
      alreadySaved: false,
      isDuplicateRoyalty: Boolean(previewRow.isDuplicateRoyalty),
      row: { ...previewRow, syncStatus: "pending" },
      errorNote: msg.replace(/^TRANSIENT:/, ""),
    };
  }
}
