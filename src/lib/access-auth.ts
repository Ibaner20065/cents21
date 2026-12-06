import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getLoginAccessConfig } from "./env";
import { checkRateLimit } from "./rate-limit";

export const UNAUTHORIZED_PHONE_MESSAGE =
  "This phone number is not authorized to access this application.";

export const INVALID_CREDENTIALS_MESSAGE =
  "Invalid phone number or access code.";

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time comparison against ACCESS_CODE_HASH (64-char SHA-256 hex)
 * or ACCESS_CODE. Never logs or exposes the access code.
 */
export function verifyPrivateAccessCode(
  submittedCode: string,
  accessCode: string | null,
  accessCodeHash: string | null
): boolean {
  if (!submittedCode) return false;

  if (accessCodeHash && /^[a-f0-9]{64}$/i.test(accessCodeHash)) {
    const providedDigest = sha256Buffer(submittedCode);
    const expectedDigest = Buffer.from(accessCodeHash.toLowerCase(), "hex");
    return (
      providedDigest.length === expectedDigest.length &&
      crypto.timingSafeEqual(providedDigest, expectedDigest)
    );
  }

  if (accessCode) {
    const providedDigest = sha256Buffer(submittedCode);
    const expectedDigest = sha256Buffer(accessCode);
    return crypto.timingSafeEqual(providedDigest, expectedDigest);
  }

  return false;
}

async function getLockoutRemainingSeconds(
  supabase: SupabaseClient,
  key: string,
  maxFailedAttempts: number,
  lockoutSeconds: number,
  nowMs: number
): Promise<number> {
  const { data, error } = await supabase
    .from("otp_rate_limits")
    .select("window_start, request_count")
    .eq("key", key)
    .maybeSingle();

  if (error) {
    throw new Error(`Lockout state lookup failed: ${error.message}`);
  }

  if (!data || data.request_count < maxFailedAttempts) {
    return 0;
  }

  const startMs = Date.parse(data.window_start);
  if (!Number.isFinite(startMs)) {
    return 0;
  }

  const elapsedSeconds = Math.floor((nowMs - startMs) / 1000);
  if (elapsedSeconds >= lockoutSeconds) {
    return 0;
  }

  return Math.max(1, lockoutSeconds - elapsedSeconds);
}

async function recordFailedAttempt(
  supabase: SupabaseClient,
  key: string,
  maxFailedAttempts: number,
  lockoutSeconds: number,
  nowMs: number
): Promise<{ locked: boolean; retryAfterSeconds: number }> {
  const { data: existing, error } = await supabase
    .from("otp_rate_limits")
    .select("key, window_start, request_count")
    .eq("key", key)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed attempt update failed: ${error.message}`);
  }

  const nowIso = new Date(nowMs).toISOString();

  if (!existing) {
    await supabase.from("otp_rate_limits").insert({
      key,
      window_start: nowIso,
      request_count: 1,
    });
    const locked = maxFailedAttempts <= 1;
    return {
      locked,
      retryAfterSeconds: locked ? lockoutSeconds : 0,
    };
  }

  const startMs = Date.parse(existing.window_start);
  const elapsedSeconds = Math.floor((nowMs - startMs) / 1000);

  if (!Number.isFinite(startMs) || elapsedSeconds >= lockoutSeconds) {
    await supabase
      .from("otp_rate_limits")
      .update({ window_start: nowIso, request_count: 1 })
      .eq("key", key);
    const locked = maxFailedAttempts <= 1;
    return {
      locked,
      retryAfterSeconds: locked ? lockoutSeconds : 0,
    };
  }

  const nextCount = existing.request_count + 1;
  const reachedLockout = nextCount >= maxFailedAttempts;

  await supabase
    .from("otp_rate_limits")
    .update({
      request_count: nextCount,
      // Anchor the lockout duration to the moment the threshold is reached.
      ...(reachedLockout ? { window_start: nowIso } : {}),
    })
    .eq("key", key);

  return {
    locked: reachedLockout,
    retryAfterSeconds: reachedLockout ? lockoutSeconds : 0,
  };
}

async function clearFailedAttempts(
  supabase: SupabaseClient,
  key: string,
  nowMs: number
): Promise<void> {
  await supabase
    .from("otp_rate_limits")
    .upsert(
      {
        key,
        window_start: new Date(nowMs).toISOString(),
        request_count: 0,
      },
      { onConflict: "key" }
    );
}

export interface AccessLoginResult {
  ok: boolean;
  status: number;
  message: string;
  retryAfterSeconds?: number;
  user?: { id: string; phoneNumber: string };
}

export async function authenticateWithAccessCode(params: {
  supabase: SupabaseClient;
  phoneNumber: string;
  accessCode: string;
  clientIp: string;
  nowMs?: number;
}): Promise<AccessLoginResult> {
  const { supabase, phoneNumber, accessCode, clientIp, nowMs = Date.now() } =
    params;
  const cfg = getLoginAccessConfig();

  if (!cfg.accessCode && !cfg.accessCodeHash) {
    return {
      ok: false,
      status: 500,
      message: "Access code authentication is not configured on the server.",
    };
  }

  // 1. Fixed-window rate limit per IP and normalized phone number.
  const ipLimit = await checkRateLimit(
    supabase,
    `login_ip:${clientIp}`,
    cfg.maxRequestsPerWindow * 2,
    cfg.rateLimitWindowSeconds,
    nowMs
  );
  if (!ipLimit.allowed) {
    return {
      ok: false,
      status: 429,
      message: "Too many login attempts. Please wait before trying again.",
      retryAfterSeconds: ipLimit.retryAfterSeconds,
    };
  }

  const phoneLimit = await checkRateLimit(
    supabase,
    `login_phone:${phoneNumber}`,
    cfg.maxRequestsPerWindow,
    cfg.rateLimitWindowSeconds,
    nowMs
  );
  if (!phoneLimit.allowed) {
    return {
      ok: false,
      status: 429,
      message: "Too many login attempts. Please wait before trying again.",
      retryAfterSeconds: phoneLimit.retryAfterSeconds,
    };
  }

  // 2. Enforce temporary lockout if repeated failed attempts occurred recently.
  const phoneFailKey = `login_fail_phone:${phoneNumber}`;
  const ipFailKey = `login_fail_ip:${clientIp}`;

  const phoneLockRemaining = await getLockoutRemainingSeconds(
    supabase,
    phoneFailKey,
    cfg.maxFailedAttempts,
    cfg.lockoutSeconds,
    nowMs
  );
  if (phoneLockRemaining > 0) {
    return {
      ok: false,
      status: 429,
      message: `Too many incorrect attempts. Account temporarily locked for ${Math.ceil(
        phoneLockRemaining / 60
      )} minute(s).`,
      retryAfterSeconds: phoneLockRemaining,
    };
  }

  const ipLockRemaining = await getLockoutRemainingSeconds(
    supabase,
    ipFailKey,
    cfg.maxFailedAttempts * 2,
    cfg.lockoutSeconds,
    nowMs
  );
  if (ipLockRemaining > 0) {
    return {
      ok: false,
      status: 429,
      message: `Too many incorrect attempts. Please wait ${Math.ceil(
        ipLockRemaining / 60
      )} minute(s) before trying again.`,
      retryAfterSeconds: ipLockRemaining,
    };
  }

  // 3. Verify private access code before revealing allowlist membership.
  const codeValid = verifyPrivateAccessCode(
    accessCode,
    cfg.accessCode,
    cfg.accessCodeHash
  );
  if (!codeValid) {
    const failState = await recordFailedAttempt(
      supabase,
      phoneFailKey,
      cfg.maxFailedAttempts,
      cfg.lockoutSeconds,
      nowMs
    );
    await recordFailedAttempt(
      supabase,
      ipFailKey,
      cfg.maxFailedAttempts * 2,
      cfg.lockoutSeconds,
      nowMs
    );

    if (failState.locked) {
      return {
        ok: false,
        status: 429,
        message: `Too many incorrect attempts. Temporarily locked for ${Math.ceil(
          failState.retryAfterSeconds / 60
        )} minute(s).`,
        retryAfterSeconds: failState.retryAfterSeconds,
      };
    }

    return {
      ok: false,
      status: 401,
      message: INVALID_CREDENTIALS_MESSAGE,
    };
  }

  // 4. Verify phone number is in the Supabase authorized_users allowlist.
  const { data: authorizedUser, error: authErr } = await supabase
    .from("authorized_users")
    .select("id, phone_number, is_active")
    .eq("phone_number", phoneNumber)
    .eq("is_active", true)
    .maybeSingle();

  if (authErr) {
    return {
      ok: false,
      status: 500,
      message: "Unable to process login request right now.",
    };
  }

  if (!authorizedUser) {
    await recordFailedAttempt(
      supabase,
      phoneFailKey,
      cfg.maxFailedAttempts,
      cfg.lockoutSeconds,
      nowMs
    );
    await recordFailedAttempt(
      supabase,
      ipFailKey,
      cfg.maxFailedAttempts * 2,
      cfg.lockoutSeconds,
      nowMs
    );

    return {
      ok: false,
      status: 403,
      message: UNAUTHORIZED_PHONE_MESSAGE,
    };
  }

  // 5. Clear failure counters on valid sign-in.
  await clearFailedAttempts(supabase, phoneFailKey, nowMs);
  await clearFailedAttempts(supabase, ipFailKey, nowMs);

  return {
    ok: true,
    status: 200,
    message: "Authenticated.",
    user: {
      id: authorizedUser.id as string,
      phoneNumber: authorizedUser.phone_number as string,
    },
  };
}
