import { NextRequest, NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { buildTripsExcelBuffer } from "@/lib/excel";
import { getTripStorageBackend } from "@/lib/sheets";
import type { TripLedgerRow } from "@/lib/types";

function mergeRowsDeduplicated(serverRows: TripLedgerRow[], extraRows: TripLedgerRow[]): TripLedgerRow[] {
  const seenKeys = new Set(
    serverRows.map((r) => `${r.entryNo}|${r.royaltyNo}|${r.rstNo}`)
  );
  const merged = [...serverRows];
  for (const r of extraRows) {
    const k = `${r.entryNo}|${r.royaltyNo}|${r.rstNo}`;
    if (!seenKeys.has(k)) {
      merged.push(r);
      seenKeys.add(k);
    }
  }
  return merged;
}

export async function GET() {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const backend = getTripStorageBackend();
    const rows = await backend.listTrips();
    const buffer = await buildTripsExcelBuffer(rows);
    const today = new Date().toISOString().slice(0, 10);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="tripslip-qr-ledger-${today}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Excel export failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const body = (await request.json().catch(() => ({}))) as {
      localRows?: TripLedgerRow[];
    };
    let serverRows: TripLedgerRow[] = [];
    try {
      const backend = getTripStorageBackend();
      serverRows = await backend.listTrips();
    } catch {
      serverRows = [];
    }

    const merged = mergeRowsDeduplicated(serverRows, body.localRows ?? []);
    const buffer = await buildTripsExcelBuffer(merged);
    const today = new Date().toISOString().slice(0, 10);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="tripslip-qr-ledger-${today}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Excel export failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
