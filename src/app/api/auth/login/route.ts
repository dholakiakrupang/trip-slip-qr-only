import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createSessionToken,
  getSessionCookieOptions,
  isPasswordValid,
} from "@/lib/auth";

const LoginSchema = z.object({
  password: z.string().min(1, "Password is required."),
});

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Please enter the operator password." },
        { status: 400 }
      );
    }

    if (!isPasswordValid(parsed.data.password)) {
      return NextResponse.json(
        { ok: false, error: "Invalid password." },
        { status: 401 }
      );
    }

    const token = createSessionToken();
    const isHttps =
      request.nextUrl.protocol === "https:" ||
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
    const cookieOpts = getSessionCookieOptions(isHttps);
    const response = NextResponse.json({ ok: true, authenticated: true });
    response.cookies.set(cookieOpts.name, token, cookieOpts);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Authentication setup error.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
