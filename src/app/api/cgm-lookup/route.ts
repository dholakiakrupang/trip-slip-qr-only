import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/auth";
import { fetchCgmPassDetails } from "@/lib/cgm-fetch";

const CgmLookupSchema = z.object({
  url: z.string().url().max(1000),
});

/**
 * Pure server-side lookup for official Gujarat CGM Royalty Pass verification QR URLs.
 * Fetches Royalty Pass No, Vehicle No, Net Weight (MT), and Issued Date with zero AI API.
 */
export async function POST(request: NextRequest) {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const body = await request.json();
    const parsed = CgmLookupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid CGM verification URL." },
        { status: 400 }
      );
    }

    const result = await fetchCgmPassDetails(parsed.data.url);
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error }, { status: 502 });
    }

    return NextResponse.json({ ok: true, details: result.details });
  } catch (err) {
    const message = err instanceof Error ? err.message : "CGM lookup failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
