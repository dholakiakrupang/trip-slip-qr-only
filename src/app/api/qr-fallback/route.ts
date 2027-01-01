import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/auth";
import { decodeQrCodesFromImageBuffer } from "@/lib/qr";

const QrFallbackSchema = z.object({
  imageBase64: z.string().min(100, "Captured frame is empty."),
  clientQrHints: z.array(z.string()).max(10).optional().default([]),
});

/**
 * Pure local (zero AI API) server-side multi-ROI QR fallback endpoint
 * used only when manual capture is pressed and browser BarcodeDetector/jsQR did not find QP pass yet.
 */
export async function POST(request: NextRequest) {
  const authErr = await requireApiAuth();
  if (authErr) return authErr;

  try {
    const body = await request.json();
    const parsed = QrFallbackSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid QR frame payload." },
        { status: 400 }
      );
    }

    const cleaned = parsed.data.imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, "");
    const buf = Buffer.from(cleaned, "base64");
    if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
      return NextResponse.json(
        { ok: false, error: "Image buffer must be between 1 byte and 4 MB." },
        { status: 400 }
      );
    }

    const qrInspection = await decodeQrCodesFromImageBuffer(buf, parsed.data.clientQrHints);
    return NextResponse.json({ ok: true, qrInspection });
  } catch (err) {
    const message = err instanceof Error ? err.message : "QR decode failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
