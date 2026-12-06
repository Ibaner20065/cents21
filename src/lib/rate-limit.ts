import type { SupabaseClient } from "@supabase/supabase-js";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Fixed-window rate limiter backed by Supabase PostgreSQL so limits hold
 * across Vercel serverless invocations.
 */
export async function checkRateLimit(
  supabase: SupabaseClient,
  key: string,
  maxRequests: number,
  windowSeconds: number,
  nowMs: number = Date.now()
): Promise<RateLimitResult> {
  const { data: existing, error } = await supabase
    .from("otp_rate_limits")
    .select("key, window_start, request_count")
    .eq("key", key)
    .maybeSingle();

  if (error) {
    // Fail closed on unexpected rate-limit lookup errors?
    // Wait: if DB is unavailable, OTP flow cannot proceed anyway.
    throw new Error(`Rate limit check failed: ${error.message}`);
  }

  const nowIso = new Date(nowMs).toISOString();

  if (!existing) {
    await supabase.from("otp_rate_limits").insert({
      key,
      window_start: nowIso,
      request_count: 1,
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const windowStartMs = Date.parse(existing.window_start);
  const elapsedSeconds = Math.floor((nowMs - windowStartMs) / 1000);

  if (!Number.isFinite(windowStartMs) || elapsedSeconds >= windowSeconds) {
    await supabase
      .from("otp_rate_limits")
      .update({ window_start: nowIso, request_count: 1 })
      .eq("key", key);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.request_count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, windowSeconds - elapsedSeconds),
    };
  }

  await supabase
    .from("otp_rate_limits")
    .update({ request_count: existing.request_count + 1 })
    .eq("key", key);

  return { allowed: true, retryAfterSeconds: 0 };
}
