import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateWithAccessCode } from "@/lib/access-auth";
import {
  createSessionToken,
  getSessionCookieOptions,
  isValidSameOriginRequest,
} from "@/lib/auth";
import { normalizeToE164 } from "@/lib/phone";
import { getSupabaseAdmin } from "@/lib/supabase";

const LoginSchema = z.object({
  countryCode: z.string().min(1).max(8),
  phoneNumber: z.string().min(4).max(24),
  accessCode: z.string().min(1).max(128),
});

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export async function POST(request: Request) {
  if (!isValidSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid phone number and access code." },
      { status: 400 }
    );
  }

  const normalized = normalizeToE164(
    parsed.data.countryCode,
    parsed.data.phoneNumber
  );
  if (!normalized) {
    return NextResponse.json(
      { error: "Please enter a valid phone number." },
      { status: 400 }
    );
  }

  try {
    const supabase = getSupabaseAdmin();
    const result = await authenticateWithAccessCode({
      supabase,
      phoneNumber: normalized,
      accessCode: parsed.data.accessCode,
      clientIp: getClientIp(request),
    });

    if (!result.ok || !result.user) {
      return NextResponse.json(
        {
          error: result.message,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        { status: result.status }
      );
    }

    const token = await createSessionToken({
      userId: result.user.id,
      phoneNumber: result.user.phoneNumber,
    });

    const response = NextResponse.json({ ok: true });
    response.cookies.set(
      getSessionCookieOptions().name,
      token,
      getSessionCookieOptions()
    );
    return response;
  } catch {
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable." },
      { status: 500 }
    );
  }
}
