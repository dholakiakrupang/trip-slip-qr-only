"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  Flashlight,
  Keyboard,
  Loader2,
  QrCode,
  RotateCcw,
  SlidersHorizontal,
  VideoOff,
  X,
} from "lucide-react";
import { detectQrCodesFast } from "@/lib/browser-qr";
import { parseCgmCopiedText } from "@/lib/cgm-fetch";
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
  fullMode?: boolean;
  onToggleFullMode?: () => void;
  onQuickAdd?: (result: {
    passNo: string;
    qrInspection: QrInspectionResult;
    snapshotDataUrl: string | null;
  }) => Promise<boolean>;
  quickAdding?: boolean;
  quickStatusMessage?: string | null;
}

export function QrScannerView({
  onQrLocked,
  onUnauthorized,
  quickMode = false,
  fullMode = false,
  onToggleFullMode,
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
  const [detectedCgmUrl, setDetectedCgmUrl] = useState<string | null>(null);
  const [isFetchingCgm, setIsFetchingCgm] = useState(false);
  const [cgmError, setCgmError] = useState<string | null>(null);
  const [showPasteFallback, setShowPasteFallback] = useState(false);
  const [pasteText, setPasteText] = useState("");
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
    setDetectedCgmUrl(null);
    setCgmError(null);
    setShowPasteFallback(false);
    setPasteText("");
    setScanError(null);
    seenHintsRef.current.clear();
    cgmAttemptedUrlsRef.current.clear();
    cooldownUntilRef.current = Date.now() + 1500;
    lockedRef.current = false;
  }, []);

  const submitPastedCgmText = useCallback(
    async (rawText: string) => {
      const parsed = parseCgmCopiedText(rawText, quickDetected?.passNo ?? null);
      if (!parsed.ok) {
        setCgmError(parsed.error);
        return;
      }
      const d = parsed.details;
      const inspection: QrInspectionResult = {
        rawCodes: detectedCgmUrl
          ? [{ raw: detectedCgmUrl, kind: "cgm_verification_url", roi: "live_qr" }]
          : [],
        primaryKind: "cgm_verification_url",
        verifiedPassNo: d.passNo,
        verificationUrl: detectedCgmUrl,
        encryptedVerificationOnly: false,
        reliableFields: {
          ...(d.passNo ? { passNo: d.passNo } : {}),
          ...(d.vehicleNo ? { vehicleNo: d.vehicleNo } : {}),
          ...(d.weightMt !== null ? { weightMt: d.weightMt } : {}),
          ...(d.issuedDate ? { issuedDate: d.issuedDate } : {}),
        },
        inspectionNotes: [
          `Pasted from CGM pass page: ${d.passNo}${d.vehicleNo ? ` · ${d.vehicleNo}` : ""}${d.weightMt !== null ? ` · ${d.weightMt} MT` : ""}`,
        ],
      };

      if (quickMode && d.passNo && onQuickAdd) {
        const ok = await onQuickAdd({
          passNo: d.passNo,
          qrInspection: inspection,
          snapshotDataUrl: grabSnapshotDataUrl(),
        });
        if (ok) {
          resetQuickScan();
        }
      } else {
        stopStream();
        onQrLocked({
          passNo: d.passNo,
          qrInspection: inspection,
          snapshotDataUrl: grabSnapshotDataUrl(),
          source: "geomine_qr",
        });
      }
    },
    [
      detectedCgmUrl,
      grabSnapshotDataUrl,
      onQrLocked,
      onQuickAdd,
      quickDetected?.passNo,
      quickMode,
      resetQuickScan,
      stopStream,
    ]
  );

  const handlePasteFromClipboard = useCallback(async () => {
    setCgmError(null);
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
      setShowPasteFallback(true);
      return;
    }
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        setShowPasteFallback(true);
        setCgmError("Clipboard empty — Open Pass, Select All & Copy first.");
        return;
      }
      await submitPastedCgmText(clipText);
    } catch {
      setShowPasteFallback(true);
      setCgmError("Clipboard blocked — paste copied CGM page text below.");
    }
  }, [submitPastedCgmText]);

  const handleConfirmQuickAdd = useCallback(async () => {
    if (!quickDetected || !onQuickAdd || quickAdding) return;
    const ok = await onQuickAdd(quickDetected);
    if (ok) {
      resetQuickScan();
    }
  }, [onQuickAdd, quickAdding, quickDetected, resetQuickScan]);

  const lookupCgmUrl = useCallback(
    async (url: string, baseInspection: QrInspectionResult) => {
      if (cgmAttemptedUrlsRef.current.has(url) || lockedRef.current) return;
      cgmAttemptedUrlsRef.current.add(url);
      setCgmLinkDetected(true);
      setDetectedCgmUrl(url);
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
        if (!res.ok || !data.ok || !data.details) {
          setCgmError(
            `${data.error || `CGM HTTP ${res.status}`} — tap Reset or scan bottom-right QR`
          );
          return;
        }

        const d = data.details;
        const mergedPass = d.passNo || baseInspection.verifiedPassNo;
        if (!mergedPass) {
          setCgmError("CGM page opened but Pass No was not found — tap Reset or scan bottom-right QR");
          return;
        }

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
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        setCgmError(`CGM unreachable (${msg}) — tap Reset or scan bottom-right QR`);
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
          ? "CGM URL detected — tap Shutter or Reset to scan again"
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
              {quickMode
                ? "Point at QR — tap Add to Sheet"
                : "Hold near QR · Auto-jumps to 3 weight boxes as soon as QP pass locks"}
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

      <div className="camera-controls" style={{ flexDirection: "column", gap: 8 }}>
        {quickStatusMessage && (
          <div
            style={{
              width: "100%",
              background: quickStatusMessage.startsWith("Error:")
                ? "rgba(185, 28, 28, 0.94)"
                : "rgba(5, 150, 105, 0.92)",
              color: "#fff",
              borderRadius: 10,
              padding: "7px 12px",
              fontSize: "0.82rem",
              fontWeight: 700,
              textAlign: "center",
            }}
          >
            {quickStatusMessage}
          </div>
        )}

        {quickMode && quickDetected ? (
          <div style={{ width: "100%", display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="btn btn-emerald"
              style={{ flex: 1, minHeight: 50, fontSize: "1rem" }}
              disabled={quickAdding}
              onClick={() => void handleConfirmQuickAdd()}
            >
              {quickAdding ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>Adding...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={18} />
                  <span>Add to Sheet</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="ctrl-pill"
              style={{ minHeight: 50, padding: "0 14px" }}
              disabled={quickAdding}
              onClick={resetQuickScan}
              aria-label="Cancel and rescan"
              title="Rescan"
            >
              <X size={18} />
            </button>
          </div>
        ) : detectedCgmUrl && !isFetchingCgm ? (
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ width: "100%", display: "flex", gap: 8, alignItems: "center" }}>
              <a
                href={detectedCgmUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-amber"
                style={{ flex: 1, minHeight: 46, textDecoration: "none", fontSize: "0.9rem" }}
              >
                <ExternalLink size={16} />
                <span>Open Pass</span>
              </a>
              <button
                type="button"
                className="btn btn-emerald"
                style={{ flex: 1.2, minHeight: 46, fontSize: "0.9rem" }}
                disabled={quickAdding}
                onClick={() => void handlePasteFromClipboard()}
              >
                {quickAdding ? (
                  <>
                    <Loader2 size={16} className="spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <ClipboardPaste size={16} />
                    <span>Paste &amp; Save</span>
                  </>
                )}
              </button>
              <button
                type="button"
                className="ctrl-pill"
                style={{ minHeight: 46, padding: "0 12px" }}
                disabled={quickAdding}
                onClick={resetQuickScan}
                aria-label="Reset scan"
                title="Reset"
              >
                <X size={18} />
              </button>
            </div>
            {showPasteFallback && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <textarea
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="Paste copied CGM pass page text here..."
                  rows={2}
                  style={{
                    width: "100%",
                    borderRadius: 8,
                    padding: "8px 10px",
                    fontSize: "0.82rem",
                    border: "1px solid rgba(255,255,255,0.25)",
                    background: "#020617",
                    color: "#F8FAFC",
                  }}
                />
                <button
                  type="button"
                  className="btn btn-emerald btn-sm"
                  disabled={!pasteText.trim() || quickAdding}
                  onClick={() => void submitPastedCgmText(pasteText)}
                >
                  <ClipboardPaste size={14} />
                  <span>Parse &amp; Save</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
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
              <span>{torchOn ? "On" : "Torch"}</span>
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

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {quickMode && (cgmLinkDetected || cgmError) && (
                <button
                  type="button"
                  className="ctrl-pill"
                  disabled={isFallbackDecoding || isFetchingCgm}
                  onClick={resetQuickScan}
                  aria-label="Reset scan"
                  title="Reset scan"
                  style={{ padding: "8px 10px" }}
                >
                  <RotateCcw size={15} />
                </button>
              )}
              {fullMode && (
                <button
                  type="button"
                  className="ctrl-pill"
                  disabled={isFallbackDecoding}
                  onClick={handleManualPassEntry}
                  aria-label="Manual Pass"
                  title="Manual Pass"
                  style={{ padding: "8px 10px" }}
                >
                  <Keyboard size={15} />
                </button>
              )}
              {onToggleFullMode && (
                <button
                  type="button"
                  className={`ctrl-pill ${fullMode ? "active" : ""}`}
                  onClick={onToggleFullMode}
                  role="switch"
                  aria-checked={fullMode}
                  aria-label="Toggle weights and checks"
                  title={fullMode ? "Weights & Checks: ON" : "Weights & Checks: OFF"}
                >
                  <SlidersHorizontal size={15} />
                  <span>{fullMode ? "Checks ON" : "Checks"}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
