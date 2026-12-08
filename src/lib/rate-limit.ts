import type { SupabaseClient } from "@supabase/supabase-js";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Atomic fixed-window rate limiter backed by PostgreSQL RPC (`consume_rate_limit`).
 * Fails closed on any database/RPC error.
 */
export async function checkRateLimit(
  supabase: SupabaseClient,
  key: string,
  maxRequests: number,
  windowSeconds: number,
  nowMs: number = Date.now()
): Promise<RateLimitResult> {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    p_key: key,
    p_max_requests: maxRequests,
    p_window_seconds: windowSeconds,
    p_now: new Date(nowMs).toISOString(),
  });

  if (error) {
    throw new Error(`Rate limit check failed: ${error.message}`);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.allowed !== "boolean") {
    throw new Error("Rate limit check returned an invalid response.");
  }

  return {
    allowed: row.allowed,
    retryAfterSeconds: Number(row.retry_after_seconds ?? 0),
  };
}
