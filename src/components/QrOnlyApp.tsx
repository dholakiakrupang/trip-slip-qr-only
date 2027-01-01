"use client";

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  CheckCircle2,
  Download,
  ListChecks,
  LogOut,
  PlusCircle,
  QrCode,
  Wifi,
  WifiOff,
} from "lucide-react";
import { FastEntryScreen } from "./FastEntryScreen";
import { LoginGate } from "./LoginGate";
import { QrScannerView } from "./QrScannerView";
import { TripsLedger } from "./TripsLedger";
import {
  cacheServerLedgerRows,
  getCachedLedgerRows,
  getPendingTrips,
  saveTripWithOfflineFallback,
  syncPendingTrips,
} from "@/lib/idb";
import {
  normalizeCodeString,
  normalizePassNo,
  normalizeVehicleNo,
  parseIndianDate,
  parseNumberStrict,
} from "@/lib/parsing";
import type { QrInspectionResult, TripLedgerRow, TripSubmissionPayload } from "@/lib/types";
import { validateTrip } from "@/lib/validation";

type AppView = "scan" | "entry" | "saved" | "ledger";

interface LockedQrDraft {
  clientSubmissionId: string;
  passNo: string | null;
  qrInspection: QrInspectionResult;
  snapshotDataUrl: string | null;
  source: "geomine_qr" | "manual";
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `qrf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function subscribeOnlineStatus(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function getOnlineSnapshot() {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

function getOnlineServerSnapshot() {
  return true;
}

export function QrOnlyApp() {
  const [authLoading, setAuthLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineSnapshot,
    getOnlineServerSnapshot
  );

  const [view, setView] = useState<AppView>("scan");
  const [lockedDraft, setLockedDraft] = useState<LockedQrDraft | null>(null);
  const [fullMode, setFullMode] = useState(false);
  const [quickAdding, setQuickAdding] = useState(false);
  const [quickStatusMessage, setQuickStatusMessage] = useState<string | null>(null);

  const [ledgerRows, setLedgerRows] = useState<TripLedgerRow[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedResult, setLastSavedResult] = useState<{
    entryNo: string;
    mode: "synced" | "queued_offline";
    isDuplicateRoyalty: boolean;
  } | null>(null);

  const refreshLocalAndServerLedger = useCallback(async () => {
    const pending = await getPendingTrips();
    setPendingCount(pending.length);

    if (typeof navigator !== "undefined" && navigator.onLine) {
      try {
        const res = await fetch("/api/trips", { cache: "no-store" });
        if (res.status === 401) {
          setAuthenticated(false);
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as { ok: boolean; rows?: TripLedgerRow[] };
          if (data.ok && Array.isArray(data.rows)) {
            await cacheServerLedgerRows(data.rows);
          }
        }
      } catch {
        // Offline or transient failure — keep local cache cleanly
      }
    }

    const cached = await getCachedLedgerRows();
    setLedgerRows(cached);
  }, []);

  const runPendingSync = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    setSyncing(true);
    try {
      const report = await syncPendingTrips();
      if (report.unauthorized) {
        setAuthenticated(false);
      }
      await refreshLocalAndServerLedger();
    } finally {
      setSyncing(false);
    }
  }, [refreshLocalAndServerLedger]);

  useEffect(() => {
    const onOnline = () => {
      void runPendingSync();
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
    };
  }, [runPendingSync]);

  useEffect(() => {
    fetch("/api/auth/session", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { authenticated?: boolean }) => {
        const ok = Boolean(data.authenticated);
        setAuthenticated(ok);
        if (ok) {
          runPendingSync();
        }
      })
      .catch(async () => {
        const cached = await getCachedLedgerRows();
        if (cached.length > 0) {
          setLedgerRows(cached);
        }
      })
      .finally(() => setAuthLoading(false));
  }, [runPendingSync]);

  const existingPassNos = useMemo(
    () =>
      ledgerRows
        .map((r) => normalizePassNo(r.royaltyNo))
        .filter((p): p is string => p !== null),
    [ledgerRows]
  );

  const recentVehicles = useMemo(() => {
    const seen = new Set<string>();
    for (let i = ledgerRows.length - 1; i >= 0; i--) {
      const v = normalizeVehicleNo(ledgerRows[i].vehicleNo);
      if (v) seen.add(v);
      if (seen.size >= 4) break;
    }
    return [...seen];
  }, [ledgerRows]);

  const recentTons = useMemo(() => {
    const seen = new Set<number>();
    for (let i = ledgerRows.length - 1; i >= 0; i--) {
      const t = ledgerRows[i].tons;
      if (t !== null && t > 0) seen.add(t);
      if (seen.size >= 4) break;
    }
    return [...seen];
  }, [ledgerRows]);

  const handleQrLocked = (res: {
    passNo: string | null;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
    source: "geomine_qr" | "manual";
  }) => {
    setLockedDraft({
      clientSubmissionId: makeUuid(),
      passNo: res.passNo,
      qrInspection: res.qrInspection,
      snapshotDataUrl: res.snapshotDataUrl,
      source: res.source,
    });
    setSaveError(null);
    setView("entry");
  };

  const handleQuickAdd = async (res: {
    passNo: string;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
  }) => {
    setQuickAdding(true);
    setQuickStatusMessage(null);
    const id = makeUuid();
    const todayIst = (() => {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date());
      const d = parts.find((p) => p.type === "day")?.value ?? "01";
      const m = parts.find((p) => p.type === "month")?.value ?? "01";
      const y = parts.find((p) => p.type === "year")?.value ?? "2027";
      return `${d}/${m}/${y}`;
    })();
    const f = res.qrInspection.reliableFields;
    const tripDate = f.issuedDate || todayIst;
    const payload: TripSubmissionPayload = {
      clientSubmissionId: id,
      royalty: {
        passNo: res.passNo,
        vehicleNo: f.vehicleNo ?? null,
        weightMt: f.weightMt ?? null,
      },
      weighbridge: {
        rstNo: null,
        date: tripDate,
        tareKg: 0,
        netKg: 0,
        grossKg: 0,
      },
      qrSource: "geomine_qr",
      skipChecks: true,
      savedAtClient: new Date().toISOString(),
    };
    const previewRow: TripLedgerRow = {
      entryNo: `PENDING-${id.slice(0, 6).toUpperCase()}`,
      date: tripDate,
      royaltyNo: normalizePassNo(res.passNo) || res.passNo,
      tons: f.weightMt ?? null,
      wbTare: 0,
      wbNet: 0,
      wbGross: 0,
      vehicleNo: normalizeVehicleNo(f.vehicleNo ?? "") || "",
      rstNo: "",
      warnings: "",
      remarks: "",
      savedAt: new Date().toISOString(),
      isDuplicateRoyalty: false,
      clientSubmissionId: id,
    };

    try {
      const saved = await saveTripWithOfflineFallback(payload, previewRow);
      await refreshLocalAndServerLedger();
      setQuickStatusMessage(
        saved.mode === "synced"
          ? `Added ${saved.entryNo} (${res.passNo})`
          : `Queued offline (${res.passNo})`
      );
      window.setTimeout(() => {
        setQuickStatusMessage(null);
      }, 3500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save trip.";
      if (msg === "AUTH_EXPIRED") {
        setAuthenticated(false);
      } else {
        setQuickStatusMessage(`Error: ${msg}`);
      }
    } finally {
      setQuickAdding(false);
    }
  };

  const handleConfirmSave = async (payload: TripSubmissionPayload) => {
    setSaving(true);
    setSaveError(null);
    try {
      const validation = validateTrip(payload, { existingPassNos });
      if (!validation.canSave) {
        setSaveError(validation.blocks.map((b) => b.message).join(" "));
        return;
      }

      const parsedMt =
        payload.royalty.weightMt !== undefined && payload.royalty.weightMt !== null
          ? parseNumberStrict(payload.royalty.weightMt)
          : null;

      const previewRow: TripLedgerRow = {
        entryNo: `PENDING-${payload.clientSubmissionId.slice(0, 6).toUpperCase()}`,
        date:
          parseIndianDate(payload.weighbridge.date)?.displayDate ||
          payload.weighbridge.date ||
          "",
        royaltyNo: normalizePassNo(payload.royalty.passNo) || "",
        tons: parsedMt !== null && parsedMt > 0 ? parsedMt : null,
        wbTare: parseNumberStrict(payload.weighbridge.tareKg) ?? 0,
        wbNet: parseNumberStrict(payload.weighbridge.netKg) ?? 0,
        wbGross: parseNumberStrict(payload.weighbridge.grossKg) ?? 0,
        vehicleNo: normalizeVehicleNo(payload.royalty.vehicleNo) || "",
        rstNo: normalizeCodeString(payload.weighbridge.rstNo) || "",
        warnings: validation.formattedWarnings,
        remarks: validation.formattedRemarks,
        savedAt: new Date().toISOString(),
        isDuplicateRoyalty: validation.isDuplicateRoyalty,
        clientSubmissionId: payload.clientSubmissionId,
      };

      const saved = await saveTripWithOfflineFallback(payload, previewRow);
      setLastSavedResult({
        entryNo: saved.entryNo,
        mode: saved.mode,
        isDuplicateRoyalty: saved.isDuplicateRoyalty,
      });
      await refreshLocalAndServerLedger();
      setView("saved");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save trip.";
      if (msg === "AUTH_EXPIRED") {
        setAuthenticated(false);
      } else {
        setSaveError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const resetForNextScan = () => {
    setLockedDraft(null);
    setSaveError(null);
    setLastSavedResult(null);
    setView("scan");
  };

  const handleDownloadDirectExcel = async () => {
    const res = await fetch("/api/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localRows: ledgerRows }),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tripslip-qr-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setAuthenticated(false);
  };

  if (authLoading) {
    return (
      <div className="app-shell" style={{ alignItems: "center", justifyContent: "center" }}>
        <p style={{ color: "var(--text-secondary)", fontWeight: 600 }}>Loading TripSlip QR Fast...</p>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="app-shell">
        <LoginGate
          onSuccess={() => {
            setAuthenticated(true);
            runPendingSync();
          }}
        />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">QR</span>
          <span>TripSlip Fast</span>
        </div>

        <div className="topbar-right">
          {pendingCount > 0 && (
            <button
              type="button"
              className="status-pill pending"
              onClick={runPendingSync}
              disabled={!isOnline || syncing}
            >
              {syncing ? "Syncing..." : `Sync (${pendingCount})`}
            </button>
          )}
          <span className={`status-pill ${isOnline ? "online" : "offline"}`}>
            {isOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
            {isOnline ? "Online" : "Offline"}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={handleLogout}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut size={14} />
          </button>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Primary navigation">
        <button
          type="button"
          className={`nav-tab ${view === "scan" || view === "entry" || view === "saved" ? "active" : ""}`}
          onClick={() => {
            if (lockedDraft && view !== "saved") {
              setView("entry");
            } else if (view === "ledger") {
              setView("scan");
            }
          }}
        >
          <QrCode size={16} />
          <span>{view === "entry" ? "Weight Entry" : "QR Scanner"}</span>
        </button>

        <button
          type="button"
          className={`nav-tab ${view === "ledger" ? "active" : ""}`}
          onClick={() => {
            refreshLocalAndServerLedger();
            setView("ledger");
          }}
        >
          <ListChecks size={16} />
          <span>Ledger ({ledgerRows.length})</span>
        </button>
      </nav>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 14px",
          background: "#FFFFFF",
          borderBottom: "1px solid #E2E8F0",
          gap: 10,
        }}
      >
        <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#0F172A" }}>
          Weights &amp; Checks:{" "}
          <span style={{ color: fullMode ? "#059669" : "#64748B" }}>
            {fullMode ? "ON" : "OFF (Quick QR)"}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={fullMode}
          onClick={() => {
            setFullMode((prev) => {
              const next = !prev;
              if (!next && view === "entry") {
                setLockedDraft(null);
                setView("scan");
              }
              return next;
            });
          }}
          style={{
            width: 48,
            height: 26,
            borderRadius: 999,
            border: "none",
            background: fullMode ? "#059669" : "#CBD5E1",
            position: "relative",
            cursor: "pointer",
            transition: "background 150ms ease",
            padding: 0,
            flexShrink: 0,
          }}
          aria-label="Toggle weights and validation checks"
        >
          <span
            style={{
              position: "absolute",
              top: 3,
              left: fullMode ? 25 : 3,
              width: 20,
              height: 20,
              borderRadius: "50%",
              background: "#FFFFFF",
              boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
              transition: "left 150ms ease",
            }}
          />
        </button>
      </div>

      {view === "scan" && (
        <QrScannerView
          onQrLocked={handleQrLocked}
          onUnauthorized={() => setAuthenticated(false)}
          quickMode={!fullMode}
          onQuickAdd={handleQuickAdd}
          quickAdding={quickAdding}
          quickStatusMessage={quickStatusMessage}
        />
      )}

      {view === "entry" && lockedDraft && (
        <FastEntryScreen
          key={lockedDraft.clientSubmissionId}
          initialPassNo={lockedDraft.passNo}
          qrInspection={lockedDraft.qrInspection}
          snapshotDataUrl={lockedDraft.snapshotDataUrl}
          qrSource={lockedDraft.source}
          existingPassNos={existingPassNos}
          recentVehicles={recentVehicles}
          recentTons={recentTons}
          clientSubmissionId={lockedDraft.clientSubmissionId}
          onRescanQr={() => setView("scan")}
          onConfirmSave={handleConfirmSave}
          saving={saving}
          saveError={saveError}
        />
      )}

      {view === "saved" && lastSavedResult && (
        <div className="page-wrap">
          <div className="card" style={{ textAlign: "center", padding: "26px 18px" }}>
            <CheckCircle2
              size={48}
              color={lastSavedResult.mode === "synced" ? "#059669" : "#D97706"}
              style={{ margin: "0 auto" }}
            />
            <h1 style={{ fontSize: "1.25rem", fontWeight: 800 }}>
              {lastSavedResult.mode === "synced"
                ? "Trip Saved to Google Sheets"
                : "Trip Queued Offline (IndexedDB)"}
            </h1>
            <p className="mono" style={{ fontWeight: 700, fontSize: "1rem" }}>
              {lastSavedResult.entryNo}
            </p>
            {lastSavedResult.isDuplicateRoyalty && (
              <div className="alert-box block" style={{ textAlign: "left" }}>
                <strong>Repeated Royalty Pass Highlighted:</strong> This entry was recorded and
                highlighted in the Sheet &amp; Excel ledger.
              </div>
            )}
            <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>
              {lastSavedResult.mode === "synced"
                ? "Row appended with Royalty & Vehicle numbers formatted as text."
                : "Will auto-sync without duplicates as soon as mobile data reconnects."}
            </p>

            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleDownloadDirectExcel}
              >
                <Download size={17} />
                Download Excel (.xlsx)
              </button>
              <button
                type="button"
                className="btn btn-emerald"
                onClick={resetForNextScan}
              >
                <PlusCircle size={17} />
                Scan Next Royalty QR
              </button>
            </div>
          </div>
        </div>
      )}

      {view === "ledger" && (
        <TripsLedger
          rows={ledgerRows}
          pendingCount={pendingCount}
          isOnline={isOnline}
          syncing={syncing}
          onSyncPending={runPendingSync}
          onStartNewScan={resetForNextScan}
          onRefreshLedger={refreshLocalAndServerLedger}
        />
      )}
    </div>
  );
}
