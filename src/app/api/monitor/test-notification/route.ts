import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedUser,
  isValidSameOriginRequest,
  verifySecretHeader,
} from "@/lib/auth";
import { getAdminPhoneAllowlist, getCronSecret } from "@/lib/env";
import { checkRateLimit } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase";
import { dispatchManualTestNotification } from "@/lib/test-notification";

const TestNotificationSchema = z
  .object({
    allUsers: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    message: z.string().min(1).max(320).optional(),
  })
  .optional();

function extractAdminBearer(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth && auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim();
  }
  return request.headers.get("x-cron-secret")?.trim() || null;
}

function hasValidAdminSecret(request: Request): boolean {
  const provided = extractAdminBearer(request);
  if (!provided) return false;
  try {
    return verifySecretHeader(provided, getCronSecret());
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const isCronAdmin = hasValidAdminSecret(request);
  let authenticatedPhone: string | undefined;

  if (!isCronAdmin) {
    if (!isValidSameOriginRequest(request)) {
      return NextResponse.json(
        { error: "Invalid request origin." },
        { status: 403 }
      );
    }

    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const adminAllowlist = getAdminPhoneAllowlist();
    if (adminAllowlist && !adminAllowlist.includes(user.phoneNumber)) {
      return NextResponse.json(
        { error: "Admin authorization required." },
        { status: 403 }
      );
    }

    authenticatedPhone = user.phoneNumber;
  }

  let rawBody: unknown = undefined;
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const text = await request.text();
      rawBody = text ? JSON.parse(text) : undefined;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }
  }

  const parsed = TestNotificationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid test notification parameters." },
      { status: 400 }
    );
  }

  try {
    const supabase = getSupabaseAdmin();

    // Prevent accidental repeated test SMS spam (max 1 test SMS per 30 seconds per user).
    if (!isCronAdmin && authenticatedPhone) {
      const limit = await checkRateLimit(
        supabase,
        `test_sms:${authenticatedPhone}`,
        1,
        30
      );
      if (!limit.allowed) {
        return NextResponse.json(
          {
            ok: false,
            error: `Please wait ${limit.retryAfterSeconds}s before sending another test SMS.`,
          },
          { status: 429 }
        );
      }
    }

    const result = await dispatchManualTestNotification({
      supabase,
      targetPhone: authenticatedPhone,
      // Dashboard users always send 1 test SMS only to their own authorized number.
      allUsers: isCronAdmin ? Boolean(parsed.data?.allUsers ?? true) : false,
      dryRun: Boolean(parsed.data?.dryRun),
      customMessage: parsed.data?.message,
    });

    if (result.deliveries.length === 0) {
      return NextResponse.json(
        { ok: false, error: "No active authorized recipients found." },
        { status: 404 }
      );
    }

    const first = result.deliveries[0];
    return NextResponse.json(
      {
        ok: result.ok,
        error: result.ok ? undefined : first.errorMessage || "Test SMS failed.",
        deliveries: result.deliveries,
      },
      { status: result.ok ? 200 : 502 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unable to send test notification." },
      { status: 500 }
    );
  }
}
