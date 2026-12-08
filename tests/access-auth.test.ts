import crypto from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  authenticateWithAccessCode,
  INVALID_CREDENTIALS_MESSAGE,
  UNAUTHORIZED_PHONE_MESSAGE,
  verifyPrivateAccessCode,
} from "../src/lib/access-auth";
import { normalizeToE164 } from "../src/lib/phone";
import { checkRateLimit } from "../src/lib/rate-limit";
import { createMockSupabase } from "./helpers/mock-supabase";

describe("Phone allowlist + private access code authentication", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
    process.env.ACCESS_CODE = "my-private-access-code";
    delete process.env.ACCESS_CODE_HASH;
    process.env.LOGIN_MAX_FAILED_ATTEMPTS = "3";
    process.env.LOGIN_LOCKOUT_SECONDS = "900";
  });

  it("normalizes phone numbers to E.164", () => {
    expect(normalizeToE164("+39", "340 123-4567")).toBe("+393401234567");
    expect(normalizeToE164("+91", "9876543210")).toBe("+919876543210");
    expect(normalizeToE164("+39", "12")).toBeNull();
  });

  it("authenticates an authorized phone number with valid ACCESS_CODE or ACCESS_CODE_HASH", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    const okPlain = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "my-private-access-code",
      clientIp: "127.0.0.1",
      nowMs: 1_000_000,
    });
    expect(okPlain.ok).toBe(true);
    expect(okPlain.status).toBe(200);
    expect(okPlain.user).toEqual({ id: "u1", phoneNumber: "+393401234567" });

    // Also verify SHA-256 hash mode
    delete process.env.ACCESS_CODE;
    process.env.ACCESS_CODE_HASH = crypto
      .createHash("sha256")
      .update("hashed-secret-code", "utf8")
      .digest("hex");

    expect(
      verifyPrivateAccessCode("hashed-secret-code", null, process.env.ACCESS_CODE_HASH)
    ).toBe(true);
    expect(
      verifyPrivateAccessCode("wrong-code", null, process.env.ACCESS_CODE_HASH)
    ).toBe(false);

    const okHash = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "hashed-secret-code",
      clientIp: "127.0.0.1",
      nowMs: 1_010_000,
    });
    expect(okHash.ok).toBe(true);
  });

  it("rejects unauthorized phone numbers even with a valid access code", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    const res = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393409999999",
      accessCode: "my-private-access-code",
      clientIp: "127.0.0.1",
      nowMs: 1_000_000,
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.message).toBe(UNAUTHORIZED_PHONE_MESSAGE);
  });

  it("rejects wrong access code without revealing allowlist membership", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    const res = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "wrong-code",
      clientIp: "127.0.0.1",
      nowMs: 1_000_000,
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(res.message).toBe(INVALID_CREDENTIALS_MESSAGE);
  });

  it("temporarily locks out repeated failed attempts and recovers after lockout expires", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    // Attempts 1 and 2 fail with 401
    for (let i = 0; i < 2; i += 1) {
      const bad = await authenticateWithAccessCode({
        supabase,
        phoneNumber: "+393401234567",
        accessCode: "bad-code",
        clientIp: "10.0.0.5",
        nowMs: 1_000_000 + i * 1000,
      });
      expect(bad.ok).toBe(false);
      expect(bad.status).toBe(401);
    }

    // Attempt 3 hits LOGIN_MAX_FAILED_ATTEMPTS=3 and triggers 429 lockout
    const lockedAttempt = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "bad-code",
      clientIp: "10.0.0.5",
      nowMs: 1_005_000,
    });
    expect(lockedAttempt.ok).toBe(false);
    expect(lockedAttempt.status).toBe(429);

    // Even the correct access code is blocked during the 900s lockout window
    const blockedValid = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "my-private-access-code",
      clientIp: "10.0.0.5",
      nowMs: 1_010_000,
    });
    expect(blockedValid.ok).toBe(false);
    expect(blockedValid.status).toBe(429);

    // After 900s lockout expires, valid login succeeds again
    const recovered = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "my-private-access-code",
      clientIp: "10.0.0.5",
      nowMs: 1_005_000 + 901_000,
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.status).toBe(200);
  });

  it("enforces request rate limiting across excessive login attempts", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    // Simulate 15 valid login requests in quick succession (maxRequestsPerWindow = 15)
    for (let i = 0; i < 15; i += 1) {
      const ok = await authenticateWithAccessCode({
        supabase,
        phoneNumber: "+393401234567",
        accessCode: "my-private-access-code",
        clientIp: "10.0.0.9",
        nowMs: 2_000_000 + i * 100,
      });
      expect(ok.ok).toBe(true);
    }

    const rateLimited = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "my-private-access-code",
      clientIp: "10.0.0.9",
      nowMs: 2_005_000,
    });
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.status).toBe(429);
  });

  it("fails closed if neither ACCESS_CODE nor ACCESS_CODE_HASH is set", async () => {
    delete process.env.ACCESS_CODE;
    delete process.env.ACCESS_CODE_HASH;

    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+393401234567", is_active: true },
      ],
    });

    const res = await authenticateWithAccessCode({
      supabase,
      phoneNumber: "+393401234567",
      accessCode: "anything",
      clientIp: "127.0.0.1",
      nowMs: 1_000_000,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(500);
  });

  it("enforces atomic rate limits under concurrent bursts and fails closed on DB error", async () => {
    const { supabase } = createMockSupabase();

    const burstResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        checkRateLimit(supabase, "burst_key", 4, 60, 5_000_000)
      )
    );

    const allowedCount = burstResults.filter((r) => r.allowed).length;
    const blockedCount = burstResults.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(4);
    expect(blockedCount).toBe(6);

    const { supabase: failingSupabase } = createMockSupabase({
      failTable: "otp_rate_limits",
    });
    await expect(
      checkRateLimit(failingSupabase, "any_key", 5, 60, 5_000_000)
    ).rejects.toThrow(/Rate limit check failed/);
  });
});
