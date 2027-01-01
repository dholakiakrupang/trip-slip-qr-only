import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/auth";
import { getTripStorageBackend } from "@/lib/sheets";

const NullableString = z.string().nullable();
const NullableNum = z.number().finite().nonnegative().nullable();

const SaveTripSchema = z.object({
  clientSubmissionId: z.string().min(8).max(128),
  royalty: z.object({
    passNo: NullableString,
    vehicleNo: NullableString.optional(),
    weightMt: NullableNum.optional(),
  }),
  weighbridge: z.object({
    rstNo: NullableString.optional(),
    date: NullableString,
    tareKg: NullableNum,
    netKg: NullableNum,
    grossKg: NullableNum,
  }),
  qrSource: z.enum(["geomine_qr", "manual"]).optional(),
  skipChecks: z.boolean().optional(),
  overrideReason: z.string().max(500).optional(),
  userRemarks: z.string().max(500).optional(),
  savedAtClient: z.string().optional(),
});

export async function GET() {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const backend = getTripStorageBackend();
    const rows = await backend.listTrips();
    return NextResponse.json({ ok: true, rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load trips.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const body = await request.json();
    const parsed = SaveTripSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid trip submission payload.", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const backend = getTripStorageBackend();
    const result = await backend.saveTrip(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save trip.";
    const status = message.includes("Validation blocked save") ? 422 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
