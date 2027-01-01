import { NextRequest, NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { normalizePassNo } from "@/lib/parsing";
import { getTripStorageBackend } from "@/lib/sheets";

export async function GET(request: NextRequest) {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  const rawPass = request.nextUrl.searchParams.get("passNo");
  const passNo = normalizePassNo(rawPass);
  if (!passNo) {
    return NextResponse.json({ ok: true, isDuplicate: false, matchingEntryNos: [] });
  }

  try {
    const backend = getTripStorageBackend();
    const rows = await backend.listTrips();
    const matches = rows.filter((r) => normalizePassNo(r.royaltyNo) === passNo);
    return NextResponse.json({
      ok: true,
      passNo,
      isDuplicate: matches.length > 0,
      matchingEntryNos: matches.map((m) => m.entryNo),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Duplicate check failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
