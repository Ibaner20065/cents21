import { beforeEach, describe, expect, it } from "vitest";
import {
  getDashboardSnapshot,
  getPublicCalendarSnapshot,
} from "../src/lib/dashboard-data";
import { getMonitoringConfig } from "../src/lib/env";
import { runMonitoringCheck } from "../src/lib/monitoring-engine";
import {
  buildAlertMessages,
  dispatchAlertSequenceForEvent,
  inspectGsm7Text,
} from "../src/lib/notifications";
import type { CalendarFetchResult } from "../src/lib/types";
import { createMockSupabase } from "./helpers/mock-supabase";

function makeMultiDateCalendarHtml(options?: {
  dec17State?: string;
  dec17Seats?: string;
  jan09State?: string;
  jan09Seats?: string;
  jan10State?: string;
  jan10Seats?: string;
  jan12State?: string;
  jan12Seats?: string;
  includeJan25?: boolean;
  includeJan31Available?: boolean;
  includeFeb05Available?: boolean;
}) {
  const {
    dec17State = "AVAILABLE SEATS",
    dec17Seats = "15",
    jan09State = "AVAILABLE SEATS",
    jan09Seats = "8",
    jan10State = "NOT LONGER AVAILABLE",
    jan10Seats = "---",
    jan12State = "NOT LONGER AVAILABLE",
    jan12Seats = "---",
    includeJan25 = false,
    includeJan31Available = false,
    includeFeb05Available = false,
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
            <td>06/01/2027</td>
            <td>25</td>
            <td>AVAILABLE SEATS</td>
            <td>12/01/2027</td>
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
            <td>Università di Firenze</td>
            <td>TOSCANA</td>
            <td>FIRENZE</td>
            <td>03/01/2027</td>
            <td>${jan09Seats}</td>
            <td>${jan09State}</td>
            <td>09/01/2027</td>
          </tr>
          <tr>
            <td>CENT@HOME</td>
            <td>Università di Verona</td>
            <td>VENETO</td>
            <td>VERONA</td>
            <td>04/01/2027</td>
            <td>${jan10Seats}</td>
            <td>${jan10State}</td>
            <td>10/01/2027</td>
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
          <tr>
            <td>CENT@HOME</td>
            <td>Università di Pisa</td>
            <td>TOSCANA</td>
            <td>PISA</td>
            <td>25/01/2027</td>
            <td>${includeJan31Available ? "6" : "---"}</td>
            <td>${includeJan31Available ? "AVAILABLE SEATS" : "NOT LONGER AVAILABLE"}</td>
            <td>31/01/2027</td>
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
          ${
            includeFeb05Available
              ? `<tr>
                  <td>CENT@HOME</td>
                  <td>Università degli Studi di Milano</td>
                  <td>LOMBARDIA</td>
                  <td>MILANO</td>
                  <td>26/01/2027</td>
                  <td>15</td>
                  <td>AVAILABLE SEATS</td>
                  <td>01/02/2027</td>
                </tr>
                <tr>
                  <td>CENT@HOME</td>
                  <td>Università di Bologna</td>
                  <td>EMILIA-ROMAGNA</td>
                  <td>BOLOGNA</td>
                  <td>29/01/2027</td>
                  <td>20</td>
                  <td>AVAILABLE SEATS</td>
                  <td>05/02/2027</td>
                </tr>`
              : ""
          }
        </tbody>
      </table>
    </body></html>
  `;
}

describe("Multi-date monitoring engine (10/01/2027-31/01/2027), 120s interval, and single-SMS alerts", () => {
  const fixedNowMs = Date.parse("2026-12-15T10:00:00Z");

  beforeEach(() => {
    process.env.CISIA_CALENDAR_URL =
      "https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese";
    delete process.env.CHECK_INTERVAL_SECONDS;
    process.env.SMS_SEQUENCE_DELAY_MS = "0";
    process.env.MAX_SMS_RETRIES = "5";
    process.env.FAST2SMS_TEST_MODE = "false";
    process.env.SAFE_TEST_MODE = "false";
  });

  it("defaults CHECK_INTERVAL_SECONDS to 120 (2 minutes) without triggering TEST MODE", () => {
    const cfg = getMonitoringConfig();
    expect(cfg.checkIntervalSeconds).toBe(120);
    expect(cfg.isTestingInterval).toBe(false);

    process.env.CHECK_INTERVAL_SECONDS = "60";
    const fastCfg = getMonitoringConfig();
    expect(fastCfg.checkIntervalSeconds).toBe(60);
    expect(fastCfg.isTestingInterval).toBe(true);
  });

  it("ignores dates outside 10/01/2027-31/01/2027 even when AVAILABLE and sends 1 SMS per recipient only for dates inside the range", async () => {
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

    // Run 1: 17/12/2026, 09/01/2027, and 05/02/2027 are AVAILABLE, while 10/01/2027, 12/01/2027 & 31/01/2027 are FULLY_BOOKED -> 0 SMS!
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
        html: makeMultiDateCalendarHtml({ includeFeb05Available: true }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(run1.ok).toBe(true);
    expect(run1.discoveredCount).toBe(3);
    expect(run1.transitionsTriggered).toBe(0);
    expect(sentMessages).toHaveLength(0);
    expect(state.monitored_dates.map((d) => d.date)).toEqual([
      "2027-01-10",
      "2027-01-12",
      "2027-01-31",
    ]);

    // Run 2: newly announced 25/01/2027 appears as AVAILABLE -> sends exactly 1 SMS per recipient (2 total)
    const run2 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 120_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({ includeJan25: true, includeFeb05Available: true }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(run2.discoveredCount).toBe(4);
    expect(run2.transitionsTriggered).toBe(1);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages.map((m) => m.to).sort()).toEqual([
      "+919123456789",
      "+919876543210",
    ]);
    expect(sentMessages[0].body).toBe("CEnT@HOME | Padova | 25 Jan | Seats: 10");
    expect(sentMessages[0].body).not.toMatch(/ALERT|AVAILABLE|Book now|https?:\/\//i);
    expect(inspectGsm7Text(sentMessages[0].body)).toMatchObject({
      isGsm7: true,
      segments: 1,
    });

    // Run 3: 25/01/2027 remains AVAILABLE -> no repeated SMS
    const run3 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 1_200_000,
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
    expect(sentMessages).toHaveLength(2);

    // Run 4: 10/01/2027 (lower boundary) and 31/01/2027 (upper boundary) transition FULLY_BOOKED -> AVAILABLE
    const run4 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 1_800_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          jan10State: "AVAILABLE SEATS",
          jan10Seats: "5",
          includeJan31Available: true,
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(run4.transitionsTriggered).toBe(2);
    expect(sentMessages).toHaveLength(6); // 2 recipients x 2 newly available dates
    expect(
      sentMessages
        .slice(2, 4)
        .every((m) => m.body === "CEnT@HOME | Verona | 10 Jan | Seats: 5")
    ).toBe(true);
    expect(
      sentMessages
        .slice(4, 6)
        .every((m) => m.body === "CEnT@HOME | Pisa | 31 Jan | Seats: 6")
    ).toBe(true);

    // Run 5: 10/01/2027 transitions AVAILABLE -> FULLY_BOOKED (dashboard updated, 0 new alerts)
    const run5 = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 2_400_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          jan10State: "NOT LONGER AVAILABLE",
          jan10Seats: "---",
          includeJan31Available: true,
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(run5.transitionsTriggered).toBe(0);
    expect(sentMessages).toHaveLength(6);
    expect(state.monitored_dates.find((d) => d.date === "2027-01-10")?.current_status).toBe("FULLY_BOOKED");
  });

  it("blocks direct notification dispatch for dates outside 10/01/2027-31/01/2027", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
      ],
    });

    let smsCalled = false;
    const outOfRange1 = await dispatchAlertSequenceForEvent({
      supabase,
      eventId: "ev-jan09",
      targetDateIso: "2027-01-09",
      smsSender: async () => {
        smsCalled = true;
        return { ok: true, messageId: "x", errorMessage: null };
      },
    });
    const outOfRange2 = await dispatchAlertSequenceForEvent({
      supabase,
      eventId: "ev-feb01",
      targetDateIso: "2027-02-01",
      smsSender: async () => {
        smsCalled = true;
        return { ok: true, messageId: "x", errorMessage: null };
      },
    });

    expect(smsCalled).toBe(false);
    expect(outOfRange1.sentCount).toBe(0);
    expect(outOfRange2.sentCount).toBe(0);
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

    // Check 1: 12/01/2027 is AVAILABLE (triggers 1 SMS), 31/01/2027 is FULLY_BOOKED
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
    expect(sentMessages).toHaveLength(1);

    // Network failure (503): preserves previous statuses and logs FAILED
    const failedRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 120_000,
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
    expect(state.monitored_dates.find((d) => d.date === "2027-01-31")?.current_status).toBe("FULLY_BOOKED");
    expect(state.monitoring_logs.some((l) => l.status === "FAILED")).toBe(true);
    expect(sentMessages).toHaveLength(1);

    // Structure change -> UNKNOWN, 0 alerts
    const parseFailRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 1_800_000,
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
    expect(sentMessages).toHaveLength(1);

    // Recovery after parse error:
    // - 12/01/2027 was already confirmed AVAILABLE before UNKNOWN -> NO duplicate alert
    // - 31/01/2027 was FULLY_BOOKED before UNKNOWN and is now AVAILABLE -> sends 1 alert
    const recoveryRun = await runMonitoringCheck({
      supabase,
      source: "cron",
      nowMs: fixedNowMs + 2_400_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: async () => ({
        ok: true,
        statusCode: 200,
        html: makeMultiDateCalendarHtml({
          jan12State: "AVAILABLE SEATS",
          jan12Seats: "9",
          includeJan31Available: true,
        }),
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });
    expect(recoveryRun.transitionsTriggered).toBe(1);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1]).toBe("CEnT@HOME | Pisa | 31 Jan | Seats: 6");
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
        html: `
          <html><body>
            <table id="calendario">
              <thead><tr><th>FORMAT</th><th>UNIVERSITY</th><th>REGION / FOREIGN COUNTRY</th><th>CITY</th><th>BOOKINGS DEADLINE</th><th>SEATS</th><th>STATE</th><th>DATE</th></tr></thead>
              <tbody>
                <tr><td>CENT@HOME</td><td>PoliMi</td><td>LOMBARDIA</td><td>MILANO</td><td>06/01/2027</td><td>---</td><td>AVAILABLE SOON</td><td>12/01/2027</td></tr>
                <tr><td>CENT@HOME</td><td>Sapienza</td><td>LAZIO</td><td>ROMA</td><td>25/01/2027</td><td>0</td><td>AVAILABLE SEATS</td><td>31/01/2027</td></tr>
              </tbody>
            </table>
          </body></html>
        `,
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: null,
      }),
    });

    expect(res.transitionsTriggered).toBe(0);
    expect(smsCount).toBe(0);
    expect(state.monitored_dates.find((d) => d.date === "2027-01-12")?.current_status).toBe("UNKNOWN");
    expect(state.monitored_dates.find((d) => d.date === "2027-01-31")?.current_status).toBe("FULLY_BOOKED");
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

  it("retries failed SMS recipient safely without duplicating already-sent recipient", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
        { id: "u2", phone_number: "+919123456789", is_active: true },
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

    const deliveredTo: string[] = [];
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
      smsSender: async (to, body) => {
        if (to === "+919123456789" && !deliveredTo.includes("retry")) {
          return { ok: false, messageId: null, errorMessage: "Fast2SMS 503" };
        }
        deliveredTo.push(to);
        deliveredBodies.push(body);
        return { ok: true, messageId: `sid-${deliveredTo.length}`, errorMessage: null };
      },
    });

    expect(deliveredTo).toEqual(["+919876543210"]);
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
      smsSender: async (to, body) => {
        deliveredTo.push(to);
        deliveredBodies.push(body);
        return { ok: true, messageId: "sid-retry-2", errorMessage: null };
      },
    });

    expect(deliveredTo).toEqual(["+919876543210", "+919123456789"]);
    expect(deliveredBodies).toEqual([
      "CEnT@HOME | Roma | 12 Jan | Seats: 4",
      "CEnT@HOME | Roma | 12 Jan | Seats: 4",
    ]);
    expect(state.availability_events[0].notification_status).toBe("sent");
  });

  it("exposes only 10/01/2027-31/01/2027 sanitized public dates with 120s interval and chronological ordering", async () => {
    const { supabase } = createMockSupabase({
      monitored_dates: [
        {
          id: "md-before",
          date: "2027-01-09",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "AVAILABLE",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-feb01",
          date: "2027-02-01",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "AVAILABLE",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-feb",
          date: "2027-02-05",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "AVAILABLE",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-2",
          date: "2027-01-31",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "FULLY_BOOKED",
          matched_university: "Università di Pisa",
          matched_seats: "---",
          matched_booking_deadline: "2027-01-25",
          matched_entries: [],
          consecutive_failures: 0,
        },
        {
          id: "md-1",
          date: "2027-01-10",
          test_type: "CEnT@HOME",
          is_enabled: true,
          current_status: "AVAILABLE",
          matched_university: "Università di Verona",
          matched_seats: "12",
          matched_booking_deadline: "2027-01-04",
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
          detected_at: "2026-12-15T09:00:00Z",
          notification_status: "sent",
        },
      ],
    });

    const publicSnap = await getPublicCalendarSnapshot(supabase);
    expect(publicSnap.dates.map((d) => d.dateIso)).toEqual([
      "2027-01-10",
      "2027-01-31",
    ]);
    expect("lastAlertTimestamp" in publicSnap).toBe(false);
    expect("warningMessage" in publicSnap).toBe(false);
    expect(publicSnap.monitoringStatus).toBe("ERROR");
    expect(publicSnap.checkIntervalSeconds).toBe(120);

    const adminSnap = await getDashboardSnapshot(supabase, true);
    expect(adminSnap.isAdmin).toBe(true);
    expect(adminSnap.isTestingInterval).toBe(false);
    expect(adminSnap.checkIntervalSeconds).toBe(120);
    expect(adminSnap.lastAlertTimestamp).toBe("2026-12-15T09:00:00Z");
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

  it("skips monitored_dates updates and monitoring_logs inserts when calendar data is unchanged while keeping heartbeat health observable", async () => {
    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", is_active: true },
        { id: "u2", phone_number: "+919123456789", is_active: true },
      ],
    });

    const writeCounts: Record<string, number> = {};
    const rawFrom = supabase.from.bind(supabase);
    const instrumentedSupabase = {
      ...supabase,
      rpc: supabase.rpc.bind(supabase),
      from(tableName: string) {
        const builder = rawFrom(tableName) as unknown as Record<string, (...args: unknown[]) => unknown>;
        for (const method of ["insert", "update", "upsert"] as const) {
          const orig = builder[method].bind(builder);
          builder[method] = (...args: unknown[]) => {
            const key = `${tableName}.${method}`;
            writeCounts[key] = (writeCounts[key] ?? 0) + 1;
            return orig(...args);
          };
        }
        return builder;
      },
    } as unknown as typeof supabase;

    const resetWriteCounts = () => {
      for (const k of Object.keys(writeCounts)) {
        delete writeCounts[k];
      }
    };

    const fetcher = async (html: string): Promise<CalendarFetchResult> => ({
      ok: true,
      statusCode: 200,
      html,
      retryAfterSeconds: null,
      isRateLimited: false,
      isTransientError: false,
      errorMessage: null,
    });

    const sentMessages: Array<{ to: string; body: string }> = [];
    const sender = async (to: string, body: string) => {
      sentMessages.push({ to, body });
      return { ok: true, messageId: `sid-${sentMessages.length}`, errorMessage: null };
    };

    // Run 1: initial discovery inserts 3 monitored_dates and 3 monitoring_logs
    await runMonitoringCheck({
      supabase: instrumentedSupabase,
      source: "cron",
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: () => fetcher(makeMultiDateCalendarHtml()),
    });
    expect(writeCounts["monitored_dates.insert"]).toBe(3);
    expect(writeCounts["monitoring_logs.insert"]).toBe(3);
    expect(writeCounts["monitoring_locks.upsert"]).toBe(1);
    expect(state.monitoring_logs).toHaveLength(3);

    // Run 2: completely unchanged calendar 120s later -> 0 monitored_dates writes, 0 monitoring_logs inserts!
    resetWriteCounts();
    await runMonitoringCheck({
      supabase: instrumentedSupabase,
      source: "cron",
      nowMs: fixedNowMs + 120_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: () => fetcher(makeMultiDateCalendarHtml()),
    });
    expect(writeCounts["monitored_dates.update"]).toBeUndefined();
    expect(writeCounts["monitored_dates.insert"]).toBeUndefined();
    expect(writeCounts["monitoring_logs.insert"]).toBeUndefined();
    expect(writeCounts["availability_events.insert"]).toBeUndefined();
    expect(writeCounts["monitoring_locks.upsert"]).toBe(1);
    expect(state.monitoring_logs).toHaveLength(3);

    // Verify public & admin snapshots still reflect the fresh 120s check timestamps
    const snapAfterUnchanged = await getPublicCalendarSnapshot(instrumentedSupabase);
    expect(snapAfterUnchanged.monitoringStatus).toBe("ACTIVE");
    expect(snapAfterUnchanged.backendOperational).toBe(true);
    expect(snapAfterUnchanged.lastCheckedAt).toBe(
      new Date(fixedNowMs + 120_000).toISOString()
    );
    expect(snapAfterUnchanged.lastSuccessfulCheck).toBe(
      new Date(fixedNowMs + 120_000).toISOString()
    );
    expect(snapAfterUnchanged.nextScheduledCheck).toBe(
      new Date(fixedNowMs + 240_000).toISOString()
    );

    // Run 3: only 12/01/2027 changes to AVAILABLE -> only 1 monitored_dates update & 1 monitoring_logs insert
    resetWriteCounts();
    await runMonitoringCheck({
      supabase: instrumentedSupabase,
      source: "cron",
      nowMs: fixedNowMs + 240_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: () =>
        fetcher(
          makeMultiDateCalendarHtml({
            jan12State: "AVAILABLE SEATS",
            jan12Seats: "7",
          })
        ),
    });
    expect(writeCounts["monitored_dates.update"]).toBe(1);
    expect(writeCounts["monitoring_logs.insert"]).toBe(1);
    expect(writeCounts["availability_events.insert"]).toBe(1);
    expect(sentMessages).toHaveLength(2);

    // Run 4: 12/01/2027 stays AVAILABLE with same 7 seats -> 0 updates, 0 logs, 0 duplicate SMS
    resetWriteCounts();
    await runMonitoringCheck({
      supabase: instrumentedSupabase,
      source: "cron",
      nowMs: fixedNowMs + 360_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      smsSender: sender,
      fetchCalendar: () =>
        fetcher(
          makeMultiDateCalendarHtml({
            jan12State: "AVAILABLE SEATS",
            jan12Seats: "7",
          })
        ),
    });
    expect(writeCounts["monitored_dates.update"]).toBeUndefined();
    expect(writeCounts["monitoring_logs.insert"]).toBeUndefined();
    expect(sentMessages).toHaveLength(2);

    // Run 5: network failure still updates health/failures & logs FAILED, preserving lastSuccessfulCheck
    resetWriteCounts();
    const failedRun = await runMonitoringCheck({
      supabase: instrumentedSupabase,
      source: "cron",
      nowMs: fixedNowMs + 480_000,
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
    expect(writeCounts["monitoring_logs.insert"]).toBe(3);
    expect(writeCounts["monitored_dates.update"]).toBe(3);

    const errSnap = await getPublicCalendarSnapshot(instrumentedSupabase);
    expect(errSnap.monitoringStatus).toBe("ERROR");
    expect(errSnap.backendOperational).toBe(false);
    expect(errSnap.lastSuccessfulCheck).toBe(
      new Date(fixedNowMs + 360_000).toISOString()
    );
  });

  it("formats compact GSM-7 SMS messages with DD MMM dates and Unknown seat fallback", () => {
    const [exact] = buildAlertMessages("2027-01-12", {
      city: "MILANO",
      seatsCount: 5,
    });
    expect(exact).toBe("CEnT@HOME | Milano | 12 Jan | Seats: 5");
    expect(exact.length).toBe(38);
    expect(exact).not.toMatch(/ALERT|AVAILABLE|Book now|https?:\/\//i);
    expect(inspectGsm7Text(exact)).toEqual({
      isGsm7: true,
      septets: 41,
      segments: 1,
    });

    const [unknownSeats] = buildAlertMessages("2027-01-12", {
      city: "FORLÌ",
      seatsCount: null,
      seatsRaw: "---",
    });
    expect(unknownSeats).toBe("CEnT@HOME | Forli | 12 Jan | Seats: Unknown");
    expect(unknownSeats.length).toBeLessThan(160);
    expect(inspectGsm7Text(unknownSeats)).toMatchObject({
      isGsm7: true,
      segments: 1,
    });
  });
});
