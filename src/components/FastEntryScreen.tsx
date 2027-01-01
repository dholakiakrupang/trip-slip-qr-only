"use client";

import Image from "next/image";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  QrCode,
  RefreshCw,
  Save,
} from "lucide-react";
import { normalizePassNo, parseNumberStrict } from "@/lib/parsing";
import type { QrInspectionResult, TripSubmissionPayload } from "@/lib/types";
import { validateTrip } from "@/lib/validation";

interface FastEntryScreenProps {
  initialPassNo: string | null;
  qrInspection: QrInspectionResult;
  snapshotDataUrl: string | null;
  qrSource: "geomine_qr" | "manual";
  existingPassNos: string[];
  recentVehicles: string[];
  recentTons: number[];
  clientSubmissionId: string;
  onRescanQr: () => void;
  onConfirmSave: (payload: TripSubmissionPayload) => Promise<void>;
  saving: boolean;
  saveError: string | null;
}

function getTodayIstDdMmYyyy(): string {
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
}

export function FastEntryScreen({
  initialPassNo,
  qrInspection,
  snapshotDataUrl,
  qrSource,
  existingPassNos,
  recentVehicles,
  recentTons,
  clientSubmissionId,
  onRescanQr,
  onConfirmSave,
  saving,
  saveError,
}: FastEntryScreenProps) {
  const [passNo, setPassNo] = useState(initialPassNo ?? "");
  const [editingPass, setEditingPass] = useState(!initialPassNo);
  const [wbTare, setWbTare] = useState("");
  const [wbNet, setWbNet] = useState("");
  const [wbGross, setWbGross] = useState("");

  const [vehicleNo, setVehicleNo] = useState(qrInspection.reliableFields.vehicleNo ?? "");
  const [tonsMt, setTonsMt] = useState(
    qrInspection.reliableFields.weightMt !== undefined &&
      qrInspection.reliableFields.weightMt !== null
      ? String(qrInspection.reliableFields.weightMt)
      : ""
  );
  const [rstNo, setRstNo] = useState("");
  const [wbDate, setWbDate] = useState(
    () => qrInspection.reliableFields.issuedDate || getTodayIstDdMmYyyy()
  );
  const [userRemarks, setUserRemarks] = useState("");

  const [overrideChecked, setOverrideChecked] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [snapOpen, setSnapOpen] = useState(false);

  const [serverDupResult, setServerDupResult] = useState<{ passNo: string; isDup: boolean }>({
    passNo: "",
    isDup: false,
  });

  const passRef = useRef<HTMLInputElement | null>(null);
  const tareRef = useRef<HTMLInputElement | null>(null);
  const netRef = useRef<HTMLInputElement | null>(null);
  const grossRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (initialPassNo) {
        tareRef.current?.focus();
      } else {
        passRef.current?.focus();
      }
    }, 60);
    return () => window.clearTimeout(t);
  }, [initialPassNo]);

  const normalizedPass = normalizePassNo(passNo) ?? "";
  const serverDupMatch =
    normalizedPass &&
    serverDupResult.passNo === normalizedPass &&
    serverDupResult.isDup
      ? normalizedPass
      : null;

  useEffect(() => {
    if (!normalizedPass) return;
    let active = true;
    fetch(`/api/trips/check-duplicate?passNo=${encodeURIComponent(normalizedPass)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { isDuplicate?: boolean } | null) => {
        if (!active || !json) return;
        setServerDupResult({
          passNo: normalizedPass,
          isDup: Boolean(json.isDuplicate),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [normalizedPass]);

  const combinedExistingPasses = useMemo(() => {
    const set = new Set(existingPassNos);
    if (serverDupMatch) set.add(serverDupMatch);
    return [...set];
  }, [existingPassNos, serverDupMatch]);

  const parsedTare = parseNumberStrict(wbTare);
  const parsedNet = parseNumberStrict(wbNet);
  const parsedGross = parseNumberStrict(wbGross);

  const payload: TripSubmissionPayload = useMemo(
    () => ({
      clientSubmissionId,
      royalty: {
        passNo: passNo.trim() || null,
        vehicleNo: vehicleNo.trim() || null,
        weightMt: tonsMt.trim() ? parseNumberStrict(tonsMt) : null,
      },
      weighbridge: {
        rstNo: rstNo.trim() || null,
        date: wbDate.trim() || null,
        tareKg: parsedTare,
        netKg: parsedNet,
        grossKg: parsedGross,
      },
      qrSource: qrSource === "geomine_qr" && passNo.trim() === (initialPassNo ?? "") ? "geomine_qr" : "manual",
      overrideReason: overrideChecked ? overrideReason.trim() : undefined,
      userRemarks: userRemarks.trim() || undefined,
      savedAtClient: new Date().toISOString(),
    }),
    [
      clientSubmissionId,
      initialPassNo,
      overrideChecked,
      overrideReason,
      parsedGross,
      parsedNet,
      parsedTare,
      passNo,
      qrSource,
      rstNo,
      tonsMt,
      userRemarks,
      vehicleNo,
      wbDate,
    ]
  );

  const validation = useMemo(
    () => validateTrip(payload, { existingPassNos: combinedExistingPasses }),
    [payload, combinedExistingPasses]
  );

  const mathExact =
    parsedTare !== null &&
    parsedNet !== null &&
    parsedGross !== null &&
    Math.round(parsedTare + parsedNet) === Math.round(parsedGross);

  const mathMismatch =
    parsedTare !== null &&
    parsedNet !== null &&
    parsedGross !== null &&
    Math.round(parsedTare + parsedNet) !== Math.round(parsedGross);

  const isPassQrLocked = Boolean(initialPassNo) && qrSource === "geomine_qr";

  return (
    <div className="page-wrap">
      {/* Top QR-Locked Royalty Card */}
      <section className={`qr-hero-card ${isPassQrLocked ? "" : "manual"}`}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <QrCode size={18} color={isPassQrLocked ? "#059669" : "#4b5563"} />
            <strong style={{ fontSize: "0.94rem" }}>Royalty Pass No</strong>
            <span className={`conf-badge ${isPassQrLocked ? "high" : ""}`}>
              {isPassQrLocked ? "QR Verified" : "Manual"}
            </span>
          </div>

          <div style={{ display: "flex", gap: 6 }}>
            {snapshotDataUrl && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setSnapOpen((v) => !v)}
              >
                <Eye size={14} />
                {snapOpen ? "Hide" : "Photo"}
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={onRescanQr}>
              <RefreshCw size={14} />
              Rescan
            </button>
          </div>
        </div>

        {!editingPass && passNo ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span className="mono" style={{ fontSize: "1.08rem", fontWeight: 800, wordBreak: "break-all" }}>
              {passNo}
            </span>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setEditingPass(true)}
            >
              Edit
            </button>
          </div>
        ) : (
          <input
            ref={passRef}
            id="r-pass"
            type="text"
            className={`field-input mono ${!passNo.trim() ? "low-conf" : ""}`}
            value={passNo}
            onChange={(e) => setPassNo(e.target.value.toUpperCase())}
            placeholder="e.g. QP21000931305500000036"
          />
        )}

        {snapOpen && snapshotDataUrl && (
          <div style={{ marginTop: 4 }}>
            <Image
              src={snapshotDataUrl}
              alt="Scanned Royalty Pass snapshot"
              width={480}
              height={320}
              unoptimized
              style={{ width: "100%", height: "auto", maxHeight: 240, objectFit: "contain", borderRadius: 8, background: "#0f172a" }}
            />
          </div>
        )}

        {qrInspection.rawCodes.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setQrOpen((v) => !v)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                background: "transparent",
                border: "none",
                fontSize: "0.75rem",
                fontWeight: 700,
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <span>QR Inspection ({qrInspection.rawCodes.length} code decoded)</span>
              {qrOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            {qrOpen && (
              <div style={{ marginTop: 5, fontSize: "0.72rem", color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 3 }}>
                {qrInspection.inspectionNotes.map((n, idx) => (
                  <div key={idx}>• {n}</div>
                ))}
                {qrInspection.rawCodes.map((c, idx) => (
                  <div key={idx} className="mono" style={{ wordBreak: "break-all" }}>
                    [{c.roi} / {c.kind}]: {c.raw}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Primary 3 Weight Inputs */}
      <section className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h1 style={{ fontSize: "1.02rem", fontWeight: 800 }}>Enter 3 Weighbridge Values (kg)</h1>
          <span className="conf-badge high">Required</span>
        </div>

        <div className="big-weight-grid">
          <div className="weight-col">
            <label htmlFor="w-tare" className="weight-label">
              WB Tare
            </label>
            <input
              ref={tareRef}
              id="w-tare"
              type="text"
              inputMode="numeric"
              enterKeyHint="next"
              className={`field-input weight-xl mono ${mathMismatch ? "low-conf" : ""}`}
              value={wbTare}
              onChange={(e) => setWbTare(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  netRef.current?.focus();
                }
              }}
              placeholder="15260"
            />
          </div>

          <div className="weight-col">
            <label htmlFor="w-net" className="weight-label">
              WB Net
            </label>
            <input
              ref={netRef}
              id="w-net"
              type="text"
              inputMode="numeric"
              enterKeyHint="next"
              className={`field-input weight-xl mono ${mathMismatch ? "low-conf" : ""}`}
              value={wbNet}
              onChange={(e) => setWbNet(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  grossRef.current?.focus();
                }
              }}
              placeholder="23720"
            />
          </div>

          <div className="weight-col">
            <label htmlFor="w-gross" className="weight-label">
              WB Gross
            </label>
            <input
              ref={grossRef}
              id="w-gross"
              type="text"
              inputMode="numeric"
              enterKeyHint="done"
              className={`field-input weight-xl mono ${mathMismatch ? "low-conf" : ""}`}
              value={wbGross}
              onChange={(e) => setWbGross(e.target.value)}
              placeholder="38980"
            />
          </div>
        </div>

        {mathExact && (
          <div className="alert-box ok" style={{ padding: "8px 12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.84rem", fontWeight: 700 }}>
              <CheckCircle2 size={16} />
              <span>
                Math verified: {parsedTare} + {parsedNet} = {parsedGross} kg
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Validation Status Panels */}
      {validation.blocks.length > 0 && (
        <div className="alert-box block" role="alert">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800 }}>
            <AlertOctagon size={18} />
            <span>Save Blocked ({validation.blocks.length})</span>
          </div>
          <ul className="alert-list">
            {validation.blocks.map((b, i) => (
              <li key={`${b.code}_${i}`}>{b.message}</li>
            ))}
          </ul>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginTop: 4,
              fontSize: "0.82rem",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={overrideChecked}
              onChange={(e) => setOverrideChecked(e.target.checked)}
              style={{ width: 18, height: 18 }}
            />
            Override block &amp; log entry (requires reason in Remarks)
          </label>

          {overrideChecked && (
            <textarea
              rows={2}
              className="field-input"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Type reason (min 5 characters)..."
              style={{ minHeight: 58, marginTop: 4 }}
            />
          )}
        </div>
      )}

      {validation.warnings.length > 0 && (
        <div className="alert-box warn">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800 }}>
            <AlertTriangle size={18} />
            <span>Warnings ({validation.warnings.length})</span>
          </div>
          <ul className="alert-list">
            {validation.warnings.map((w, i) => (
              <li key={`${w.code}_${i}`}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Quick Optional Details */}
      <section className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: "0.86rem", fontWeight: 800 }}>Optional Quick Details</span>
          <span className="conf-badge">1-tap chips</span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <div>
            <label htmlFor="r-veh" className="field-label">
              Vehicle No (Text)
            </label>
            <input
              id="r-veh"
              type="text"
              className="field-input mono"
              value={vehicleNo}
              onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
              placeholder="GJ13TA1177"
            />
            {recentVehicles.length > 0 && (
              <div className="chip-row">
                {recentVehicles.slice(0, 4).map((v) => (
                  <button
                    key={v}
                    type="button"
                    className="quick-chip mono"
                    onClick={() => setVehicleNo(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="r-mt" className="field-label">
              Royalty Tons (MT)
            </label>
            <input
              id="r-mt"
              type="text"
              inputMode="decimal"
              className="field-input mono"
              value={tonsMt}
              onChange={(e) => setTonsMt(e.target.value)}
              placeholder="22"
            />
            {recentTons.length > 0 && (
              <div className="chip-row">
                {recentTons.slice(0, 4).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="quick-chip mono"
                    onClick={() => setTonsMt(String(t))}
                  >
                    {t} MT
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <div>
            <label htmlFor="w-rst" className="field-label">
              RST No
            </label>
            <input
              id="w-rst"
              type="text"
              className="field-input mono"
              value={rstNo}
              onChange={(e) => setRstNo(e.target.value)}
              placeholder="Optional"
            />
          </div>
          <div>
            <label htmlFor="w-date" className="field-label">
              Date (DD/MM/YYYY)
            </label>
            <input
              id="w-date"
              type="text"
              className="field-input mono"
              value={wbDate}
              onChange={(e) => setWbDate(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label htmlFor="trip-remarks" className="field-label">
            Remarks
          </label>
          <input
            id="trip-remarks"
            type="text"
            className="field-input"
            value={userRemarks}
            onChange={(e) => setUserRemarks(e.target.value)}
            placeholder="Optional note..."
          />
        </div>
      </section>

      {saveError && (
        <div className="alert-box block" role="alert">
          <strong>Save Error:</strong> {saveError}
        </div>
      )}

      <div className="sticky-actions">
        <button
          type="button"
          className="btn btn-emerald"
          style={{ width: "100%" }}
          disabled={!validation.canSave || saving}
          onClick={() => onConfirmSave(payload)}
        >
          <Save size={18} />
          {saving
            ? "Saving Entry..."
            : validation.hasBlocks
              ? "Override & Confirm Save"
              : "Confirm & Save to Sheet"}
        </button>
      </div>
    </div>
  );
}
