"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  Flashlight,
  Keyboard,
  Loader2,
  QrCode,
  VideoOff,
} from "lucide-react";
import { detectQrCodesFast } from "@/lib/browser-qr";
import {
  computeFrameLumaMetrics,
  evaluateFrameQuality,
  type FrameQualityMetrics,
} from "@/lib/camera-quality";
import { triggerSuccessFeedback, triggerWarningFeedback } from "@/lib/feedback";
import { GEOMINE_PASS_REGEX, inspectQrPayload } from "@/lib/qr-shared";
import type { QrInspectionResult } from "@/lib/types";

interface QrScannerViewProps {
  onQrLocked: (result: {
    passNo: string | null;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
    source: "geomine_qr" | "manual";
  }) => void;
  onUnauthorized: () => void;
  quickMode?: boolean;
  onQuickAdd?: (result: {
    passNo: string;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
  }) => Promise<void>;
  quickAdding?: boolean;
  quickStatusMessage?: string | null;
}

export function QrScannerView({
  onQrLocked,
  onUnauthorized,
  quickMode = false,
  onQuickAdd,
  quickAdding = false,
  quickStatusMessage = null,
}: QrScannerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const lockedRef = useRef(false);
  const seenHintsRef = useRef<Set<string>>(new Set());
  const cgmAttemptedUrlsRef = useRef<Set<string>>(new Set());
  const cooldownUntilRef = useRef(0);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [isFallbackDecoding, setIsFallbackDecoding] = useState(false);
  const [cgmLinkDetected, setCgmLinkDetected] = useState(false);
  const [isFetchingCgm, setIsFetchingCgm] = useState(false);
  const [cgmError, setCgmError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [quickDetected, setQuickDetected] = useState<{
    passNo: string;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
  } | null>(null);
  const [quality, setQuality] = useState<FrameQualityMetrics>({
    brightness: 120,
    glareRatio: 0,
    sharpness: 0,
    edgeCoverage: 0,
    motionMad: 99,
    isReadyToCapture: false,
    hintCode: "hold_steady",
    hintMessage: "Starting live rear camera QR scanner...",
  });

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const grabSnapshotDataUrl = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;
    const maxEdge = 1024;
    const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.78);
  }, []);

  const lockWithInspection = useCallback(
    (inspection: QrInspectionResult, snapshotDataUrl: string | null) => {
      if (lockedRef.current) return;
      lockedRef.current = true;
      triggerSuccessFeedback();

      if (quickMode && inspection.verifiedPassNo && onQuickAdd) {
        // Keep camera running and show Detect + Add card right inside scanner
        setQuickDetected({
          passNo: inspection.verifiedPassNo,
          qrInspection: inspection,
          snapshotDataUrl,
        });
        return;
      }

      stopStream();
      onQrLocked({
        passNo: inspection.verifiedPassNo,
        qrInspection: inspection,
        snapshotDataUrl,
        source: inspection.verifiedPassNo ? "geomine_qr" : "manual",
      });
    },
    [onQrLocked, onQuickAdd, quickMode, stopStream]
  );

  const resetQuickScan = useCallback(() => {
    setQuickDetected(null);
    setCgmLinkDetected(false);
    setCgmError(null);
    setScanError(null);
    seenHintsRef.current.clear();
    cgmAttemptedUrlsRef.current.clear();
    cooldownUntilRef.current = Date.now() + 1500;
    lockedRef.current = false;
  }, []);

  const handleConfirmQuickAdd = useCallback(async () => {
    if (!quickDetected || !onQuickAdd || quickAdding) return;
    await onQuickAdd(quickDetected);
    resetQuickScan();
  }, [onQuickAdd, quickAdding, quickDetected, resetQuickScan]);

  const lookupCgmUrl = useCallback(
    async (url: string, baseInspection: QrInspectionResult) => {
      if (cgmAttemptedUrlsRef.current.has(url) || lockedRef.current) return;
      cgmAttemptedUrlsRef.current.add(url);
      setCgmLinkDetected(true);
      setIsFetchingCgm(true);
      setCgmError(null);
      try {
        const res = await fetch("/api/cgm-lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          details?: {
            passNo: string | null;
            vehicleNo: string | null;
            weightMt: number | null;
            issuedDate: string | null;
            mineral?: string | null;
            purchaser?: string | null;
          };
        };
        if (res.ok && data.ok && data.details && !lockedRef.current) {
          const d = data.details;
          const mergedPass = d.passNo || baseInspection.verifiedPassNo;
          if (mergedPass) {
            const notes = [...baseInspection.inspectionNotes];
            notes.push(
              `CGM live fetch: ${mergedPass}${d.vehicleNo ? ` · ${d.vehicleNo}` : ""}${d.weightMt !== null ? ` · ${d.weightMt} MT` : ""}`
            );
            const enriched: QrInspectionResult = {
              ...baseInspection,
              primaryKind: "cgm_verification_url",
              verifiedPassNo: mergedPass,
              verificationUrl: url,
              reliableFields: {
                passNo: mergedPass,
                ...(d.vehicleNo ? { vehicleNo: d.vehicleNo } : {}),
                ...(d.weightMt !== null ? { weightMt: d.weightMt } : {}),
                ...(d.issuedDate ? { issuedDate: d.issuedDate } : {}),
              },
              inspectionNotes: notes,
            };
            const snap = grabSnapshotDataUrl();
            lockWithInspection(enriched, snap);
            return;
          }
        }
        if (!lockedRef.current) {
          setCgmError(
            `${data.error || `CGM HTTP ${res.status}`} — aim lower-right for GeoMine QR (QP...)`
          );
        }
      } catch (err) {
        if (!lockedRef.current) {
          const msg = err instanceof Error ? err.message : "Network error";
          setCgmError(`CGM unreachable (${msg}) — aim lower-right for GeoMine QR (QP...)`);
        }
      } finally {
        setIsFetchingCgm(false);
      }
    },
    [grabSnapshotDataUrl, lockWithInspection, onUnauthorized]
  );

  const initCameraStream = useCallback(async () => {
    stopStream();
    lockedRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Live rear camera requires HTTPS and Android Chrome.");
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { exact: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
      }

      streamRef.current = stream;
      setCameraError(null);
      const track = stream.getVideoTracks()[0];
      if (track) {
        const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & {
          torch?: boolean;
          focusMode?: string[];
        };
        setTorchSupported(Boolean(caps.torch));
        if (caps.focusMode?.includes("continuous")) {
          track
            .applyConstraints({
              advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
            })
            .catch(() => {});
        }
      }

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Camera permission denied or rear camera unavailable.";
      setCameraError(msg);
    }
  }, [stopStream]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void initCameraStream();
    }, 0);
    return () => {
      window.clearTimeout(t);
      stopStream();
    };
  }, [initCameraStream, stopStream]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  // Continuous ultra-fast QR scan loop (~90ms cadence, zero AI API)
  useEffect(() => {
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy || lockedRef.current || isFallbackDecoding || cameraError) return;
      if (Date.now() < cooldownUntilRef.current) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      busy = true;
      try {
        let canvas = analysisCanvasRef.current;
        if (!canvas) {
          canvas = document.createElement("canvas");
          analysisCanvasRef.current = canvas;
        }
        const targetW = 480;
        const targetH = Math.max(270, Math.round((video.videoHeight / video.videoWidth) * targetW));
        canvas.width = targetW;
        canvas.height = targetH;

        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, targetW, targetH);

        const imgData = ctx.getImageData(0, 0, targetW, targetH);
        const lumaMetrics = computeFrameLumaMetrics(imgData.data, targetW, targetH);
        const evaluated = evaluateFrameQuality(lumaMetrics, prevLumaRef.current);
        prevLumaRef.current = lumaMetrics.luma;
        setQuality(evaluated);

        const codes = await detectQrCodesFast(canvas, video, false);
        for (const c of codes) {
          seenHintsRef.current.add(c);
        }

        const allSeen = [...seenHintsRef.current];
        if (allSeen.length > 0) {
          const inspection = inspectQrPayload(
            allSeen.map((raw) => ({ raw, kind: "unknown" as const, roi: "live_qr" }))
          );
          if (inspection.verifiedPassNo) {
            const snap = grabSnapshotDataUrl();
            lockWithInspection(inspection, snap);
            return;
          }
          if (inspection.verificationUrl) {
            setCgmLinkDetected(true);
            void lookupCgmUrl(inspection.verificationUrl, inspection);
          }
        }
      } finally {
        busy = false;
      }
    }, 95);

    return () => window.clearInterval(timer);
  }, [cameraError, grabSnapshotDataUrl, isFallbackDecoding, lockWithInspection, lookupCgmUrl]);

  // Manual full-resolution scan button: deep in-browser ROIs + local sharp fallback
  const handleManualSnapScan = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || isFallbackDecoding) return;

    setIsFallbackDecoding(true);
    setScanError(null);
    try {
      const maxEdge = 1280;
      const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
      const outW = Math.max(1, Math.round(video.videoWidth * scale));
      const outH = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable.");
      ctx.drawImage(video, 0, 0, outW, outH);

      const snapshotDataUrl = canvas.toDataURL("image/jpeg", 0.85);
      const localCodes = await detectQrCodesFast(canvas, video, true);
      for (const c of localCodes) seenHintsRef.current.add(c);

      const allLocal = [...seenHintsRef.current];
      if (allLocal.some((c) => GEOMINE_PASS_REGEX.test(c))) {
        const inspection = inspectQrPayload(
          allLocal.map((raw) => ({ raw, kind: "unknown" as const, roi: "snapshot_local" }))
        );
        lockWithInspection(inspection, snapshotDataUrl);
        return;
      }

      // Fallback to local server sharp multi-ROI jsQR decoder (zero AI API)
      const res = await fetch("/api/qr-fallback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: snapshotDataUrl,
          clientQrHints: allLocal,
        }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        qrInspection?: QrInspectionResult;
        error?: string;
      };
      if (res.ok && data.ok && data.qrInspection) {
        if (data.qrInspection.verifiedPassNo) {
          lockWithInspection(data.qrInspection, snapshotDataUrl);
          return;
        }
        if (data.qrInspection.verificationUrl) {
          setCgmLinkDetected(true);
          await lookupCgmUrl(data.qrInspection.verificationUrl, data.qrInspection);
          if (lockedRef.current) return;
        }
      }

      triggerWarningFeedback();
      setScanError(
        "No GeoMine Pass QR (QP...) found in frame. Move closer to the small bottom-right QR or tap Manual Pass."
      );
    } catch (err) {
      triggerWarningFeedback();
      setScanError(err instanceof Error ? err.message : "Could not scan QR frame.");
    } finally {
      setIsFallbackDecoding(false);
    }
  };

  const handleManualPassEntry = () => {
    const allSeen = [...seenHintsRef.current];
    const inspection = inspectQrPayload(
      allSeen.map((raw) => ({ raw, kind: "unknown" as const, roi: "live_hint" }))
    );
    const snap = grabSnapshotDataUrl();
    stopStream();
    onQrLocked({
      passNo: inspection.verifiedPassNo,
      qrInspection: inspection,
      snapshotDataUrl: snap,
      source: "manual",
    });
  };

  const bannerText = scanError
    ? scanError
    : isFetchingCgm
      ? "CGM QR detected — fetching Pass No, Truck No & Tons..."
      : cgmError
        ? cgmError
        : cgmLinkDetected
          ? "CGM URL detected — aim slightly lower-right for GeoMine QR (QP...)"
          : quality.hintCode === "ready"
            ? "QR zone clear — auto-scanning Royalty Pass..."
            : quality.hintMessage;

  const bannerMode = scanError
    ? "error"
    : isFetchingCgm
      ? "ready"
      : cgmError || cgmLinkDetected
        ? "warn"
        : quality.isReadyToCapture
          ? "ready"
          : "";

  return (
    <div className="camera-stage">
      <div className="viewfinder-box">
        {cameraError ? (
          <div style={{ padding: 24, textAlign: "center", maxWidth: 360 }}>
            <VideoOff size={42} style={{ margin: "0 auto 12px", color: "#fbbf24" }} />
            <h2 style={{ fontSize: "1.05rem", marginBottom: 8 }}>Rear Camera Unavailable</h2>
            <p style={{ fontSize: "0.85rem", color: "#cbd5e1", marginBottom: 16 }}>
              {cameraError}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <button type="button" className="btn btn-amber" onClick={() => void initCameraStream()}>
                <Camera size={17} />
                Retry Rear Camera
              </button>
              <button type="button" className="btn btn-outline" onClick={handleManualPassEntry}>
                <Keyboard size={17} />
                Enter Royalty Pass Manually
              </button>
            </div>
          </div>
        ) : (
          <video ref={videoRef} className="viewfinder-video" playsInline muted autoPlay />
        )}

        {!cameraError && (
          <div className="guide-overlay">
            <div className={`hint-banner ${bannerMode}`} role="status" aria-live="polite">
              {scanError ? <AlertTriangle size={15} /> : <QrCode size={15} />}
              <span>{bannerText}</span>
            </div>

            <div className={`guide-frame ${quality.isReadyToCapture ? "ready" : ""}`}>
              <span className="guide-corner tl" />
              <span className="guide-corner tr" />
              <span className="guide-corner bl" />
              <span className="guide-corner br" />
              <span className="guide-subtag">
                Gujarat Royalty Pass QR · Auto-locks instantaneously (0 AI API)
              </span>
            </div>

            <span
              style={{
                fontSize: "0.75rem",
                color: "#e2e8f0",
                background: "rgba(11,17,32,0.78)",
                padding: "4px 10px",
                borderRadius: 6,
                textAlign: "center",
              }}
            >
              Hold near QR · Auto-jumps to 3 weight boxes as soon as QP pass locks
            </span>
          </div>
        )}

        {isFallbackDecoding && (
          <div className="extracting-overlay">
            <Loader2 size={36} className="spin" color="#34D399" />
            <div style={{ fontWeight: 700, fontSize: "1rem" }}>Decoding QR ROIs...</div>
          </div>
        )}
      </div>

      <div className="camera-controls" style={{ flexDirection: "column", gap: 10 }}>
        {quickStatusMessage && !quickDetected && (
          <div
            style={{
              width: "100%",
              background: "rgba(5, 150, 105, 0.92)",
              color: "#fff",
              borderRadius: 10,
              padding: "8px 12px",
              fontSize: "0.84rem",
              fontWeight: 700,
              textAlign: "center",
            }}
          >
            {quickStatusMessage}
          </div>
        )}

        {quickMode && quickDetected ? (
          <div
            style={{
              width: "100%",
              background: "#0F172A",
              border: "1px solid rgba(52, 211, 153, 0.55)",
              borderRadius: 14,
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              color: "#F8FAFC",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "#34D399" }}>
                QR DETECTED
              </span>
              {quickDetected.qrInspection.reliableFields.issuedDate && (
                <span style={{ fontSize: "0.75rem", color: "#CBD5E1" }}>
                  {quickDetected.qrInspection.reliableFields.issuedDate}
                </span>
              )}
            </div>
            <div className="mono" style={{ fontSize: "1.02rem", fontWeight: 800, wordBreak: "break-all" }}>
              {quickDetected.passNo}
            </div>
            {(quickDetected.qrInspection.reliableFields.vehicleNo ||
              quickDetected.qrInspection.reliableFields.weightMt !== undefined) && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {quickDetected.qrInspection.reliableFields.vehicleNo && (
                  <span
                    className="mono"
                    style={{
                      background: "rgba(255,255,255,0.1)",
                      padding: "4px 9px",
                      borderRadius: 8,
                      fontSize: "0.85rem",
                      fontWeight: 700,
                    }}
                  >
                    Truck: {quickDetected.qrInspection.reliableFields.vehicleNo}
                  </span>
                )}
                {quickDetected.qrInspection.reliableFields.weightMt !== undefined && (
                  <span
                    className="mono"
                    style={{
                      background: "rgba(255,255,255,0.1)",
                      padding: "4px 9px",
                      borderRadius: 8,
                      fontSize: "0.85rem",
                      fontWeight: 700,
                    }}
                  >
                    Tons: {quickDetected.qrInspection.reliableFields.weightMt} MT
                  </span>
                )}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 8 }}>
              <button
                type="button"
                className="btn btn-outline"
                disabled={quickAdding}
                onClick={resetQuickScan}
              >
                Rescan
              </button>
              <button
                type="button"
                className="btn btn-emerald"
                disabled={quickAdding}
                onClick={() => void handleConfirmQuickAdd()}
              >
                {quickAdding ? "Adding..." : "Add to Sheet"}
              </button>
            </div>
          </div>
        ) : (
          <div
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <button
              type="button"
              className={`ctrl-pill ${torchOn ? "active" : ""}`}
              disabled={!torchSupported || isFallbackDecoding}
              onClick={toggleTorch}
              title={torchSupported ? "Toggle camera flash" : "Torch unavailable"}
            >
              <Flashlight size={16} />
              <span>{torchOn ? "Torch ON" : "Torch"}</span>
            </button>

            <button
              type="button"
              className="shutter-btn"
              disabled={Boolean(cameraError) || isFallbackDecoding}
              onClick={handleManualSnapScan}
              aria-label="Scan QR snapshot now"
              title="Scan QR snapshot now"
            >
              <span className="shutter-inner" />
            </button>

            {quickMode ? (
              <span
                style={{
                  fontSize: "0.72rem",
                  color: "#94A3B8",
                  fontWeight: 600,
                  minWidth: 84,
                  textAlign: "right",
                }}
              >
                Detect &amp; Add
              </span>
            ) : (
              <button
                type="button"
                className="ctrl-pill"
                disabled={isFallbackDecoding}
                onClick={handleManualPassEntry}
              >
                <Keyboard size={16} />
                <span>Manual Pass</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
