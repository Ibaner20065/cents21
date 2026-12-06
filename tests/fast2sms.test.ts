import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as testNotificationPost } from "../src/app/api/monitor/test-notification/route";
import { formatPhoneForFast2Sms } from "../src/lib/phone";
import { createFast2SmsSender, FAST2SMS_ENDPOINT } from "../src/lib/sms";
import { dispatchManualTestNotification } from "../src/lib/test-notification";
import { createMockSupabase } from "./helpers/mock-supabase";

describe("Fast2SMS integration", () => {
  beforeEach(() => {
    process.env.FAST2SMS_API_KEY = "super-secret-fast2sms-key";
    process.env.FAST2SMS_ROUTE = "q";
    process.env.FAST2SMS_TEST_MODE = "false";
    process.env.SAFE_TEST_MODE = "false";
    process.env.CRON_SECRET = "cron-secret-value";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats Indian mobile numbers to 10-digit strings and rejects non-Indian numbers", () => {
    expect(formatPhoneForFast2Sms("+919876543210")).toBe("9876543210");
    expect(formatPhoneForFast2Sms("919876543210")).toBe("9876543210");
    expect(formatPhoneForFast2Sms("09876543210")).toBe("9876543210");
    expect(formatPhoneForFast2Sms("9876543210")).toBe("9876543210");
    expect(formatPhoneForFast2Sms("+393401234567")).toBeNull();
    expect(formatPhoneForFast2Sms("+9112345")).toBeNull();
  });

  it("posts Quick SMS payload to Fast2SMS bulkV2 without logging the API key", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          return: true,
          request_id: "f2s-req-999",
          message: ["SMS sent successfully."],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const sender = createFast2SmsSender(mockFetch);
    const result = await sender("+919876543210", "Test CEnT alert");

    expect(result.ok).toBe(true);
    expect(result.messageId).toBe("f2s-req-999");
    expect(capturedUrl).toBe(FAST2SMS_ENDPOINT);
    expect(capturedInit?.method).toBe("POST");

    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe("super-secret-fast2sms-key");

    const parsedBody = JSON.parse(String(capturedInit?.body));
    expect(parsedBody).toEqual({
      route: "q",
      message: "Test CEnT alert",
      numbers: "9876543210",
    });

    const allLogs = [
      ...infoSpy.mock.calls.flat().map((x) => JSON.stringify(x)),
      ...errorSpy.mock.calls.flat().map((x) => JSON.stringify(x)),
    ].join(" ");
    expect(allLogs).not.toContain("super-secret-fast2sms-key");
  });

  it("handles Fast2SMS failure responses cleanly without exposing the API key", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          return: false,
          status_code: 412,
          message: "Invalid Authorization Key",
        }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    const sender = createFast2SmsSender(mockFetch);
    const result = await sender("+919876543210", "Test CEnT alert");

    expect(result.ok).toBe(false);
    expect(result.messageId).toBeNull();
    expect(result.errorMessage).toContain("401");

    const errLogs = errorSpy.mock.calls
      .flat()
      .map((x) => JSON.stringify(x))
      .join(" ");
    expect(errLogs).not.toContain("super-secret-fast2sms-key");
  });

  it("does not make external requests in FAST2SMS_TEST_MODE", async () => {
    process.env.FAST2SMS_TEST_MODE = "true";
    vi.spyOn(console, "info").mockImplementation(() => {});

    let fetchCalled = false;
    const mockFetch = (async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const sender = createFast2SmsSender(mockFetch);
    const result = await sender("+919876543210", "Test message");

    expect(fetchCalled).toBe(false);
    expect(result.ok).toBe(true);
    expect(result.testMode).toBe(true);
  });

  it("rejects unauthenticated requests to /api/monitor/test-notification", async () => {
    const req = new Request("http://localhost/api/monitor/test-notification", {
      method: "POST",
    });
    const res = await testNotificationPost(req);
    expect(res.status).toBe(401);
  });

  it("dispatches manual test notification to active authorized users in test/dry-run mode", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
        { id: "u2", phone_number: "+919123456789", is_active: true },
        { id: "u3", phone_number: "+919999999999", is_active: false },
      ],
    });

    const sentTo: string[] = [];
    const res = await dispatchManualTestNotification({
      supabase,
      allUsers: true,
      dryRun: false,
      smsSender: async (to) => {
        sentTo.push(to);
        return { ok: true, messageId: `id-${sentTo.length}`, errorMessage: null };
      },
    });

    expect(res.ok).toBe(true);
    expect(sentTo).toEqual(["+919876543210", "+919123456789"]);
    expect(res.deliveries).toHaveLength(2);
    expect(res.deliveries[0].recipient).toBe("+919****10");
  });
});
