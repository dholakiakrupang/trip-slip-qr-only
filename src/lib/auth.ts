import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "tripslip_session";
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 14; // 14 days

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim();
  if (secret && secret.length >= 16) return secret;
  // Fallback derived from APP_PASSWORD only for local dev when AUTH_SECRET is unset
  const pw = process.env.APP_PASSWORD?.trim();
  if (pw && process.env.NODE_ENV !== "production") {
    return crypto.createHash("sha256").update(`dev-secret:${pw}`).digest("hex");
  }
  throw new Error("AUTH_SECRET (min 16 chars) must be configured in environment variables.");
}

export function isPasswordValid(candidate: string): boolean {
  const expected = process.env.APP_PASSWORD;
  if (!expected || expected.length === 0) {
    throw new Error("APP_PASSWORD is not configured in environment variables.");
  }
  const candidateDigest = crypto.createHash("sha256").update(candidate, "utf8").digest();
  const expectedDigest = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

interface SessionPayload {
  sub: "operator";
  iat: number;
  exp: number;
}

export function createSessionToken(nowSec = Math.floor(Date.now() / 1000)): string {
  const secret = getAuthSecret();
  const payload: SessionPayload = {
    sub: "operator",
    iat: nowSec,
    exp: nowSec + SESSION_MAX_AGE_SEC,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined | null,
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return false;

  try {
    const secret = getAuthSecret();
    const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expectedSig, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return false;
    }
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (payload.sub !== "operator" || typeof payload.exp !== "number") return false;
    return payload.exp > nowSec;
  } catch {
    return false;
  }
}

export async function isAuthenticatedRequest(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export async function requireApiAuth(): Promise<NextResponse | null> {
  const authed = await isAuthenticatedRequest();
  if (!authed) {
    return NextResponse.json(
      { ok: false, error: "Authentication required. Please sign in." },
      { status: 401 }
    );
  }
  return null;
}

export function getSessionCookieOptions(isHttps = process.env.NODE_ENV === "production") {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttps,
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  };
}
