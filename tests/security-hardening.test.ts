import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig, {
  buildSecurityHeaders,
  PRIVATE_NOINDEX_HEADER,
} from "../next.config";
import robots from "../src/app/robots";
import {
  getSessionCookieOptions,
  isPrivilegedAdmin,
  SESSION_MAX_AGE_SECONDS,
} from "../src/lib/auth";
import { validateSessionSecretStrength } from "../src/lib/env";
import { createMockSupabase } from "./helpers/mock-supabase";

describe("Security hardening audit controls", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "strong-random-session-secret-0123456789xyz";
    process.env.CRON_SECRET = "strong-random-cron-secret-0123456789xyz";
    delete process.env.ADMIN_PHONE_NUMBERS;
  });

  it("revokes EXECUTE from PUBLIC/anon/authenticated and grants service_role in SQL migrations", () => {
    const m1 = readFileSync(
      path.join(process.cwd(), "supabase/migrations/001_initial_schema.sql"),
      "utf8"
    ).toLowerCase();
    const m2 = readFileSync(
      path.join(process.cwd(), "supabase/migrations/002_one_time_status_report.sql"),
      "utf8"
    ).toLowerCase();
    const m3 = readFileSync(
      path.join(process.cwd(), "supabase/migrations/003_security_hardening.sql"),
      "utf8"
    ).toLowerCase();

    expect(m1).toContain("from public, anon, authenticated");
    expect(m2).toContain("from public, anon, authenticated");
    expect(m3).toContain("revoke all on function public.acquire_monitoring_lock");
    expect(m3).toContain("revoke all on function public.release_monitoring_lock");
    expect(m3).toContain("revoke all on function public.claim_one_time_status_report");
    expect(m3).toContain("revoke all on function public.claim_next_armed_status_report");
    expect(m3).toContain("revoke all on function public.consume_rate_limit");
    expect(m3).toContain("grant execute on function public.consume_rate_limit(text, integer, integer, timestamptz) to service_role");
    expect(m3).toContain("alter default privileges in schema public revoke all on functions from public, anon, authenticated");
  });

  it("enforces SESSION_SECRET minimum length, entropy, and safe error messages", () => {
    expect(() => validateSessionSecretStrength("short")).toThrow(/at least 32/);
    expect(() =>
      validateSessionSecretStrength("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    ).toThrow(/diversity/);
    expect(() =>
      validateSessionSecretStrength("changeme-super-secret-0123456789abcd")
    ).toThrow(/placeholder/);
    expect(() =>
      validateSessionSecretStrength("9f3a8c1d4b7e20658a1c9f0d3e7b5a2c4d8e")
    ).not.toThrow();
  });

  it("configures HttpOnly 7-day session cookies and browser security headers", () => {
    const cookieOpts = getSessionCookieOptions();
    expect(cookieOpts.httpOnly).toBe(true);
    expect(cookieOpts.sameSite).toBe("lax");
    expect(cookieOpts.maxAge).toBe(60 * 60 * 24 * 7);
    expect(SESSION_MAX_AGE_SECONDS).toBe(60 * 60 * 24 * 7);

    const headers = buildSecurityHeaders(true);
    const map = new Map(headers.map((h) => [h.key, h.value]));
    expect(map.get("X-Frame-Options")).toBe("DENY");
    expect(map.get("X-Content-Type-Options")).toBe("nosniff");
    expect(map.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(map.get("Permissions-Policy")).toContain("camera=()");
    const csp = map.get("Content-Security-Policy") || "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it("allows indexing on public homepage while keeping private dashboard and API routes noindex", async () => {
    const layoutSrc = readFileSync(
      path.join(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    const homePageSrc = readFileSync(
      path.join(process.cwd(), "src/app/page.tsx"),
      "utf8"
    );
    const dashboardPageSrc = readFileSync(
      path.join(process.cwd(), "src/app/dashboard/page.tsx"),
      "utf8"
    );

    expect(layoutSrc).toContain("index: false, follow: false");
    expect(homePageSrc).toMatch(/robots:\s*\{\s*index:\s*true,\s*follow:\s*true/s);
    expect(dashboardPageSrc).toMatch(
      /robots:\s*\{\s*index:\s*false,\s*follow:\s*false/s
    );

    const robotsRules = robots();
    expect(robotsRules.rules).toMatchObject({
      userAgent: "*",
      allow: ["/", "/google88e825ba461d2bb7.html"],
      disallow: ["/dashboard", "/api/"],
    });

    const headerRules = await nextConfig.headers!();
    const dashboardRule = headerRules.find((r) => r.source === "/dashboard/:path*");
    const apiRule = headerRules.find((r) => r.source === "/api/:path*");
    const rootRule = headerRules.find((r) => r.source === "/:path*");

    expect(dashboardRule?.headers).toContainEqual(PRIVATE_NOINDEX_HEADER);
    expect(apiRule?.headers).toContainEqual(PRIVATE_NOINDEX_HEADER);
    expect(rootRule?.headers.some((h) => h.key === "X-Robots-Tag")).toBe(false);
  });

  it("enforces admin role/allowlist for arming, blocks re-arming completed reports, and limits new generations", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u-admin", phone_number: "+919876543210", label: "Owner", role: "admin", is_active: true },
        { id: "u-viewer", phone_number: "+919123456789", label: "Partner", role: "viewer", is_active: true },
      ],
      one_time_status_reports: [
        {
          id: "cent_home_status_report_v1",
          generation: 1,
          status: "completed",
          completed_at: "2026-12-08T00:00:00Z",
        },
      ],
    });

    expect(
      isPrivilegedAdmin({ userId: "u-viewer", phoneNumber: "+919123456789", role: "viewer" })
    ).toBe(false);
    expect(
      isPrivilegedAdmin({ userId: "u-admin", phoneNumber: "+919876543210", role: "admin" })
    ).toBe(true);

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseAdmin: () => supabase,
    }));

    const { createSessionToken: makeToken } = await import("../src/lib/auth");
    const { POST: statusReportPost } = await import(
      "../src/app/api/monitor/status-report/route"
    );

    const viewerToken = await makeToken({
      userId: "u-viewer",
      phoneNumber: "+919123456789",
    });
    const adminToken = await makeToken({
      userId: "u-admin",
      phoneNumber: "+919876543210",
    });

    // Viewer cannot arm -> 403
    const viewerRes = await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `cent_session=${viewerToken}`,
        },
        body: JSON.stringify({ action: "arm" }),
      })
    );
    expect(viewerRes.status).toBe(403);

    // Admin cannot re-arm a completed report -> 409
    const rearmRes = await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `cent_session=${adminToken}`,
        },
        body: JSON.stringify({ action: "arm" }),
      })
    );
    expect(rearmRes.status).toBe(409);

    // Admin CAN create a new generation -> 200
    const genRes = await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `cent_session=${adminToken}`,
        },
        body: JSON.stringify({ action: "create_generation" }),
      })
    );
    expect(genRes.status).toBe(200);
    expect(state.one_time_status_reports).toHaveLength(2);
    expect(state.one_time_status_reports[1]).toMatchObject({
      id: "cent_home_status_report_v2",
      generation: 2,
      status: "armed",
    });

    // Immediate second generation after disarming hits durable 15-min cooldown -> 429
    await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `cent_session=${adminToken}`,
        },
        body: JSON.stringify({ action: "disarm" }),
      })
    );

    const burstGenRes = await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `cent_session=${adminToken}`,
        },
        body: JSON.stringify({ action: "create_generation" }),
      })
    );
    expect(burstGenRes.status).toBe(429);

    vi.doUnmock("@/lib/supabase");
  });
});
