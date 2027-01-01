import { NextResponse } from "next/server";
import { isAuthenticatedRequest } from "@/lib/auth";
import {
  isAppsScriptConfigured,
  isGoogleSheetsConfigured,
  isLocalLedgerAllowed,
} from "@/lib/sheets";

export async function GET() {
  const authenticated = await isAuthenticatedRequest();
  return NextResponse.json({
    ok: true,
    authenticated,
    sheetsConfigured:
      isAppsScriptConfigured() || isGoogleSheetsConfigured() || isLocalLedgerAllowed(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
}
