"use client";

import React, { useState } from "react";
import {
  CloudOff,
  Download,
  FileSpreadsheet,
  PlusCircle,
  RefreshCw,
} from "lucide-react";
import type { TripLedgerRow } from "@/lib/types";

interface TripsLedgerProps {
  rows: TripLedgerRow[];
  pendingCount: number;
  isOnline: boolean;
  syncing: boolean;
  onSyncPending: () => Promise<void>;
  onStartNewScan: () => void;
  onRefreshLedger: () => Promise<void>;
}

export function TripsLedger({
  rows,
  pendingCount,
  isOnline,
  syncing,
  onSyncPending,
  onStartNewScan,
  onRefreshLedger,
}: TripsLedgerProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const duplicateCount = rows.filter((r) => r.isDuplicateRoyalty).length;

  async function handleDownloadExcel() {
    setDownloading(true);
    setDownloadError(null);
    try {
      const res = await fetch("/api/export-xlsx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ localRows: rows }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tripslip-qr-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(
        err instanceof Error
          ? err.message
          : "Download Excel requires network access to server."
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="page-wrap">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <div>
          <h1 style={{ fontSize: "1.2rem", fontWeight: 800 }}>Trip Ledger</h1>
          <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
            {rows.length} entries · {duplicateCount} repeated Royalty highlight
            {duplicateCount === 1 ? "" : "s"}
          </p>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={onRefreshLedger}>
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={downloading || rows.length === 0}
          onClick={handleDownloadExcel}
        >
          <Download size={17} />
          {downloading ? "Building..." : "Download Excel (.xlsx)"}
        </button>

        <button type="button" className="btn btn-emerald" onClick={onStartNewScan}>
          <PlusCircle size={17} />
          New QR Scan
        </button>
      </div>

      {pendingCount > 0 && (
        <div className="alert-box warn">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: "0.85rem" }}>
              <CloudOff size={16} />
              {pendingCount} trip{pendingCount === 1 ? "" : "s"} queued offline in IndexedDB
            </span>
            <button
              type="button"
              className="btn btn-amber btn-sm"
              disabled={!isOnline || syncing}
              onClick={onSyncPending}
            >
              {syncing ? "Syncing..." : "Sync Now"}
            </button>
          </div>
        </div>
      )}

      {downloadError && (
        <div className="alert-box block" role="alert">
          <span style={{ fontSize: "0.84rem", fontWeight: 700 }}>{downloadError}</span>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
          <FileSpreadsheet size={36} style={{ margin: "0 auto", color: "var(--text-muted)" }} />
          <div style={{ fontWeight: 700 }}>No saved trip entries yet</div>
          <p style={{ fontSize: "0.83rem", color: "var(--text-secondary)" }}>
            Scan a Royalty Pass QR and type the 3 weighbridge values to log your first trip.
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {[...rows].reverse().map((r) => (
            <article
              key={`${r.entryNo}_${r.clientSubmissionId || r.savedAt}`}
              className={`ledger-row-card ${r.isDuplicateRoyalty ? "duplicate-royalty" : ""}`}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="mono" style={{ fontWeight: 800, fontSize: "0.95rem" }}>
                    {r.entryNo}
                  </span>
                  <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)", fontWeight: 600 }}>
                    {r.date}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {r.isDuplicateRoyalty && <span className="dup-pill">DUPLICATE ROYALTY</span>}
                  {r.syncStatus === "pending" && (
                    <span
                      style={{
                        background: "#fef3c7",
                        color: "#92400e",
                        fontSize: "0.68rem",
                        fontWeight: 800,
                        padding: "2px 7px",
                        borderRadius: 999,
                      }}
                    >
                      OFFLINE QUEUED
                    </span>
                  )}
                </div>
              </div>

              <div className="kv-grid">
                <div className="kv-cell" style={{ gridColumn: "span 2" }}>
                  <div className="kv-key">Royalty No</div>
                  <div className="kv-val mono">{r.royaltyNo}</div>
                </div>
                <div className="kv-cell">
                  <div className="kv-key">Vehicle</div>
                  <div className="kv-val mono">{r.vehicleNo || "—"}</div>
                </div>
                <div className="kv-cell">
                  <div className="kv-key">Tons / RST</div>
                  <div className="kv-val mono">
                    {r.tons !== null ? `${r.tons} MT` : "—"} {r.rstNo ? `/ #${r.rstNo}` : ""}
                  </div>
                </div>
                <div className="kv-cell" style={{ gridColumn: "span 2" }}>
                  <div className="kv-key">WB Tare / Net / Gross (kg)</div>
                  <div className="kv-val mono">
                    {r.wbTare} / {r.wbNet} / {r.wbGross}
                  </div>
                </div>
              </div>

              {r.warnings && (
                <div style={{ fontSize: "0.75rem", color: "#92400e", fontWeight: 600 }}>
                  Warnings: {r.warnings}
                </div>
              )}
              {r.remarks && (
                <div style={{ fontSize: "0.75rem", color: "#991b1b", fontWeight: 700 }}>
                  Remarks: {r.remarks}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
