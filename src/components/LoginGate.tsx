"use client";

import React, { useState } from "react";
import { Lock, QrCode, ShieldCheck } from "lucide-react";

interface LoginGateProps {
  onSuccess: () => void;
}

export function LoginGate({ onSuccess }: LoginGateProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || "Incorrect password.");
        return;
      }
      onSuccess();
    } catch {
      setError("Network error while signing in.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={handleSubmit}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="brand-mark" style={{ width: 40, height: 40, fontSize: "0.95rem" }}>
            <QrCode size={22} />
          </span>
          <div>
            <h1>TripSlip QR Fast</h1>
            <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
              Zero-API Live QR + 3-Value Weight Entry
            </p>
          </div>
        </div>

        <p style={{ fontSize: "0.86rem", color: "var(--text-secondary)" }}>
          Enter your gatehouse operator password to unlock the QR scanner and Google Sheets ledger.
        </p>

        <div>
          <label
            htmlFor="operator-password"
            style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, marginBottom: 6 }}
          >
            Operator Password
          </label>
          <input
            id="operator-password"
            type="password"
            autoComplete="current-password"
            className="field-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
            required
          />
        </div>

        {error && (
          <div className="alert-box block" role="alert">
            <span style={{ fontSize: "0.84rem", fontWeight: 700 }}>{error}</span>
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={loading || !password}>
          <Lock size={17} />
          {loading ? "Verifying..." : "Unlock QR Scanner"}
        </button>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: "0.74rem",
            color: "var(--text-muted)",
          }}
        >
          <ShieldCheck size={14} />
          <span>Protected session · Live rear camera QR only</span>
        </div>
      </form>
    </div>
  );
}
