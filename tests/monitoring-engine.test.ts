import { beforeEach, describe, expect, it } from "vitest";
import {
  getDashboardSnapshot,
  getPublicCalendarSnapshot,
} from "../src/lib/dashboard-data";
import { runMonitoringCheck } from "../src/lib/monitoring-engine";
import type { CalendarFetchResult } from "../src/lib/types";
import { createMockSupabase } from "./helpers/mock-supabase";

function makeMultiDateCalendarHtml(options?: {
  dec17State?: string;
  dec17Seats?: string;
  jan12State?: string;
  jan12Seats?: string;
  includeJan25?: boolean;
}) {
  const {
    dec17State = "NOT LONGER AVAILABLE",
    dec17Seats = "---",
    jan12State = "NOT LONGER AVAILABLE",
    jan12Seats = "---",
    includeJan25 = false,
  } = options ?? {};

  return `
    <html><body>
      <table id="calendario">
        <thead>
          <tr><th>FORMAT</th><th>UNIVERSITY</th><th>REGION / FOREIGN COUNTRY</th><th>CITY</th><th>BOOKINGS DEADLINE</th><th>SEATS</th><th>STATE</th><th>DATE</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>CENT@UNI</td>
            <td>Politecnico di Torino</td>
            <td>PIEMONTE</td>
            <td>TORINO</td>
            <td>11/12/2026</td>
            <td>25</td>
            <td>AVAILABLE SEATS</td>
            <td>17/12/2026</td>
          </tr>
          <tr>
            <td>CENT@HOME</td>
            <td>Politecnico di Milano</td>
            <td>LOMBARDIA</td>
            <td>MILANO</td>
            <td>11/12/2026</td>
            <td>${dec17Seats}</td>
            <td>${dec17State}</td>
            <td>17/12/2026</td>
          </tr>
          <tr>
            <td>CENT@HOME</td>
            <td>Sapienza Università di Roma</td>
            <td>LAZIO</td>
            <td>ROMA</td>
            <td>06/01/2027</td>
            <td>${jan12Seats}</td>
            <td>${jan12State}</td>
            <td>12/01/2027</td>
          </tr>
          ${
            includeJan25
              ? `<tr>
                  <td>CENT@HOME</td>
                  <td>Università di Padova</td>
                  <td>VENETO</td>
                  <td>PADOVA</td>
                  <td>19/01/2027</td>
                  <td>10</td>
                  <td>AVAILABLE SEATS</td>
                  <td>25/01/2027</td>
                </tr>`
              : ""
          }
        </tbody>
      </table>
    </body></html>
  `;
}

describe("Multi-date monitoring engine, transitions, and resilience", () => {
  const fixedNowMs = Date.parse("2026-12-07T10:00:00Z");

  beforeEach(() => {
    process.env.CISIA_CALENDAR_URL =
      "https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese";
    process.env.CHECK_INTERVAL_SECONDS = "900";
    process.env.SMS_SEQUENCE_DELAY_MS = "0";
    process.env.MAX_SMS_RETRIES = "5";
    process.env.FAST2SMS_TEST_MODE = "false";
    process.env.SAFE_TEST_MODE = "false";
  });

  it("discovers all upcoming CENT@HOME dates, alerts on newly available dates, and handles AVAILABLE -> FULLY_BOOKED without alerting", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
        { id: "u2", phone_number: "+919123456789", is_active: true },
      ],
    });

    const sentMessages: Array<{ to: string; body: string }> = [];
    const sender = async (to: string, body: string) => {
      sentMessages.push({ to, body });
      return { ok: true, messageId: `sid-${sentMessages.length}`, errorMessage: null };
    };

    // Run 1: discovers 2026-12-17 and 2027-01-12 (both FULLY_BOOKED, CENT@UNI ignored -> 0 SMS)
    const run1 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async (): Promise<CalendarFetchResult> => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml(),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(run1.ok).toBe(true);
    expect(run1.discoveredCount).toBe(2);
    expect(run1.transitionsTriggered).toBe(0);
    expect(sentMessages).toHaveLength(0);

    // Run 2: newly announced 2027-01-25 appears as AVAILABLE -> sends 3 SMS x 2 users = 6
    const run2 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 900_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ includeJan25: true }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(run2.discoveredCount).toBe(3);
    expect(run2.transitionsTriggered).toBe(1);
    expect(sentMessages).toHaveLength(6);

    // Run 3: 2027-01-25 remains AVAILABLE -> no repeated SMS
    const run3 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 1_800_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ includeJan25: true }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(run3.transitionsTriggered).toBe(0);
    expect(sentMessages).toHaveLength(6);

    // Run 4: 2026-12-17 transitions FULLY_BOOKED -> AVAILABLE (alert), while 2027-01-25 becomes NOT_LISTED
    const run4 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 2_700_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          dec17State: "AVAILABLE SEATS",
          dec17Seats: "5",
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(run4.transitionsTriggered).toBe(1);
    expect(sentMessages).toHaveLength(12);

    // Run 5: 2026-12-17 transitions AVAILABLE -> FULLY_BOOKED (dashboard updated, 0 new alerts)
    const run5 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 3_600_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          dec17State: "NOT LONGER AVAILABLE",
          dec17Seats: "---",
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(run5.transitionsTriggered).toBe(0);
    expect(sentMessages).toHaveLength(12);
    expect(state.monitored_dates.find((d) => d.date === "2026-12-17")?.current_status).toBe("FULLY_BOOKED");
  });

  it("preserves prior known status on network failure, marks UNKNOWN on parse failure, and prevents false/duplicate alerts", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
      ],
    });

    const sentMessages: string[] = [];
    const sender = async (_to: string, body: string) => {
      sentMessages.push(body);
      return { ok: true, messageId: `sid-${sentMessages.length}`, errorMessage: null };
    };

    // Check 1: 2027-01-12 is AVAILABLE (triggers 3 SMS), 2026-12-17 is FULLY_BOOKED
    await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ jan12State: "AVAILABLE SEATS", jan12Seats: "9" }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(sentMessages).toHaveLength(3);

    // Network failure (503): preserves previous statuses (AVAILABLE and FULLY_BOOKED) and logs FAILED
    const failedRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 900_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: false,
        statusCode: 503,
        html: null,
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: true,
        errorMessage: "HTTP 503",
      }),
    });
    expect(failedRun.ok).toBe(false);
    expect(state.monitored_dates.find((d) => d.date === "2027-01-12")?.current_status).toBe("AVAILABLE");
    expect(state.monitored_dates.find((d) => d.date === "2026-12-17")?.current_status).toBe("FULLY_BOOKED");
    expect(state.monitoring_logs.some((l) => l.status === "FAILED")).toBe(true);
    expect(sentMessages).toHaveLength(3);

    // Structure change -> UNKNOWN, 0 alerts
    const parseFailRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 2_700_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: "<html><body>No table here</body></html>",
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(parseFailRun.status).toBe("UNKNOWN");
    expect(state.monitored_dates.every((d) => d.current_status === "UNKNOWN")).toBe(true);
    expect(sentMessages).toHaveLength(3);

    // Recovery after parse error:
    // - 2027-01-12 was already confirmed AVAILABLE before UNKNOWN -> NO duplicate alert
    // - 2026-12-17 was FULLY_BOOKED before UNKNOWN and is now explicitly AVAILABLE -> sends 3 alerts!
    const recoveryRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 3_600_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          dec17State: "AVAILABLE SEATS",
          dec17Seats: "4",
          jan12State: "AVAILABLE SEATS",
          jan12Seats: "9",
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(recoveryRun.transitionsTriggered).toBe(1);
    expect(sentMessages).toHaveLength(6);
  });

  it("never triggers false positive on ambiguous state or missing seats with 0 seats", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
      ],
    });

    let smsCount = 0;
    const res = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: async () => {
        smsCount += 1;
        return { ok: true, messageId: "x", errorMessage: null };
      },
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          dec17State: "AVAILABLE SOON",
          dec17Seats: "---",
          jan12State: "AVAILABLE SEATS",
          jan12Seats: "0",
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(res.transitionsTriggered).toBe(0);
    expect(smsCount).toBe(0);
    expect(state.monitored_dates.find((d) => d.date === "2026-12-17")?.current_status).toBe("UNKNOWN");
    expect(state.monitored_dates.find((d) => d.date === "2027-01-12")?.current_status).toBe("FULLY_BOOKED");
  });

  it("prevents duplicate execution when monitoring lock is already held", async () => {
    const { supabase } = createMockSupabase({
      locks: new Map([
        [
          "cisia_cent_home_monitor",
          { holderId: "other-worker", expiresAt: Date.now() + 60_000 },
        ],
      ]),
    });

    let fetched = false;
    const res = await runMonitoringCheck({
      supabase,
      source: "cron",
      fetchCalendar: async () => {
        fetched = true;
        return {
          ok: true,
          statusCode: 200,
          html: makeMultiDateCalendarHtml(),
          retryAfterSeconds: null,
          isRateLimited: false,
          isTransientError: false,
          errorMessage: null,
        };
      },
    });

    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("lock_held");
    expect(fetched).toBe(false);
  });

  it("retries failed SMS messages safely without duplicating already-sent messages", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
      ],
      monitored_dates: [
        {
          id: "md1",
          date: "2027-01-12",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "UNAVAILABLE",
          matched_entries: [],
          consecutive_failures: 0,
        },
      ],
    });

    let callIndex = 0;
    const deliveredBodies: string[] = [];

    await runMonitoringCheck({
      supabase,
      source: "cron",
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      nowMs: fixedNowMs,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ jan12State: "AVAILABLE SEATS", jan12Seats: "4" }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
      smsSender: async (_to, body) => {
        callIndex += 1;
        if (callIndex === 2) {
          return { ok: false, messageId: null, errorMessage: "Fast2SMS 503" };
        }
        deliveredBodies.push(body);
        return { ok: true, messageId: `sid-${callIndex}`, errorMessage: null };
      },
    });

    expect(deliveredBodies).toHaveLength(2);
    expect(state.availability_events[0].notification_status).toBe("retry_scheduled");

    await runMonitoringCheck({
      supabase,
      source: "cron",
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      nowMs: fixedNowMs + 20 * 60_000,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ jan12State: "AVAILABLE SEATS", jan12Seats: "4" }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
      smsSender: async (_to, body) => {
        deliveredBodies.push(body);
        return { ok: true, messageId: "sid-retry-2", errorMessage: null };
      },
    });

    expect(deliveredBodies).toHaveLength(3);
    expect(deliveredBodies[2]).toContain("booking alert");
    expect(state.availability_events[0].notification_status).toBe("sent");
  });

  it("exposes sanitized public dates without alert history and preserves chronological ordering", async () => {
    const { supabase } = createMockSupabase({
      monitored_dates: [
        {
          id: "md-past",
          date: "2020-01-01",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "FULLY_BOOKED",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-2",
          date: "2027-01-12",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "FULLY_BOOKED",
          matched_university: "Sapienza Università di Roma",
          matched_seats: "---",
          matched_booking_deadline: "2027-01-06",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-1",
          date: "2026-12-17",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "AVAILABLE",
          matched_university: "Politecnico di Milano",
          matched_seats: "12",
          matched_booking_deadline: "2026-12-11",
          matched_entries: [],
          consecutive_failures: 1,
          last_error: "Sensitive internal error detail",
        },
      ],
      availability_events: [
        {
          id: "ev1",
          monitored_date_id: "md-1",
          previous_status: "FULLY_BOOKED",
          new_status: "AVAILABLE",
          detected_at: "2026-12-07T09:00:00Z",
          notification_status: "sent",
        },
      ],
    });

    const publicSnap = await getPublicCalendarSnapshot(supabase);
    expect(publicSnap.dates.map((d) => d.dateIso)).toEqual([
      "2026-12-17",
      "2027-01-12",
    ]);
    expect("lastAlertTimestamp" in publicSnap).toBe(false);
    expect("warningMessage" in publicSnap).toBe(false);
    expect(publicSnap.monitoringStatus).toBe("ERROR");

    const adminSnap = await getDashboardSnapshot(supabase);
    expect(adminSnap.isTestingInterval).toBe(false);
    expect(adminSnap.checkIntervalSeconds).toBe(900);
    expect(adminSnap.lastAlertTimestamp).toBe("2026-12-07T09:00:00Z");
    expect(adminSnap.warningMessage).toBe("Sensitive internal error detail");
  });

  it("propagates database failure safely without sending alerts", async () => {
    const { supabase } = createMockSupabase({
      failTable: "monitored_dates",
    });

    let smsCount = 0;
    await expect(
      runMonitoringCheck({
        supabase,
        source: "cron",
        smsSender: async () => {
          smsCount += 1;
          return { ok: true, messageId: "x", errorMessage: null };
        },
      })
    ).rejects.toThrow(/Simulated DB failure/);

    expect(smsCount).toBe(0);
  });
});
