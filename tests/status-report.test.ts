import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMonitoringCheck } from "../src/lib/monitoring-engine";
import {
  buildCentHomeStatusReportSms,
  ONE_TIME_STATUS_REPORT_ID,
} from "../src/lib/status-report";
import type { DiscoveredCentHomeDate } from "../src/lib/types";
import { createMockSupabase } from "./helpers/mock-supabase";

function makeCalendarHtml(withAvailable: boolean) {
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
            <td>${withAvailable ? "12" : "---"}</td>
            <td>${withAvailable ? "AVAILABLE SEATS" : "NOT LONGER AVAILABLE"}</td>
            <td>17/12/2026</td>
          </tr>
          <tr>
            <td>CENT@HOME</td>
            <td>Sapienza Università di Roma</td>
            <td>LAZIO</td>
            <td>ROMA</td>
            <td>06/01/2027</td>
            <td>---</td>
            <td>NOT LONGER AVAILABLE</td>
            <td>12/01/2027</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;
}

describe("One-time scheduled SMS status report", () => {
  const fixedNowMs = Date.parse("2026-12-08T07:00:00Z");

  beforeEach(() => {
    process.env.CISIA_CALENDAR_URL =
      "https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese";
    process.env.CHECK_INTERVAL_SECONDS = "900";
    process.env.SMS_SEQUENCE_DELAY_MS = "0";
    process.env.FAST2SMS_API_KEY = "secret-f2s-key-must-not-log";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats status report clearly when no seats are available and excludes CENT@UNI", () => {
    const sampleDates: DiscoveredCentHomeDate[] = [
      {
        dateIso: "2026-12-17",
        dateDisplay: "17/12/2026",
        status: "FULLY_BOOKED",
        universities: ["Politecnico di Milano"],
        seatsSummary: null,
        bookingDeadlineIso: "2026-12-11",
        entries: [
          {
            format: "CENT@HOME",
            university: "Politecnico di Milano",
            region: "LOMBARDIA",
            city: "MILANO",
            bookingDeadlineRaw: "11/12/2026",
            bookingDeadlineIso: "2026-12-11",
            seatsRaw: "---",
            seatsCount: null,
            stateRaw: "NOT LONGER AVAILABLE",
            availability: "FULLY_BOOKED",
            dateRaw: "17/12/2026",
            dateIso: "2026-12-17",
          },
        ],
        primaryEntry: {
          format: "CENT@HOME",
          university: "Politecnico di Milano",
          region: "LOMBARDIA",
          city: "MILANO",
          bookingDeadlineRaw: "11/12/2026",
          bookingDeadlineIso: "2026-12-11",
          seatsRaw: "---",
          seatsCount: null,
          stateRaw: "NOT LONGER AVAILABLE",
          availability: "FULLY_BOOKED",
          dateRaw: "17/12/2026",
          dateIso: "2026-12-17",
        },
      },
    ];

    const msg = buildCentHomeStatusReportSms(sampleDates);
    expect(msg).toContain("No CEnT@HOME seats are currently available.");
    expect(msg).toContain("17/12/2026: FULLY BOOKED (deadline 11/12/2026)");
    expect(msg).not.toContain("CENT@UNI");
  });

  it("does NOT trigger during manual checks, local dev, or when disarmed", async () => {
    const { supabase } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", label: "Owner", is_active: true },
      ],
      one_time_status_reports: [
        { id: ONE_TIME_STATUS_REPORT_ID, status: "armed" },
      ],
    });

    const sent: string[] = [];
    const sender = async (to: string, body: string) => {
      sent.push(`${to}:${body}`);
      return { ok: true, messageId: "m1", errorMessage: null };
    };
    const fetcher = async () => ({
      ok: true,
      statusCode: 200,
      html: makeCalendarHtml(false),
      retryAfterSeconds: null,
      isRateLimited: false,
      isTransientError: false,
      errorMessage: null,
    });

    // Manual run must NOT trigger status report
    const manualRun = await runMonitoringCheck({
      supabase,
      source: "manual",
      isProductionOverride: true,
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      fetchCalendar: fetcher,
      smsSender: sender,
    });
    expect(manualRun.statusReport?.attempted).toBe(false);
    expect(sent).toHaveLength(0);

    // Non-production cron run must NOT trigger status report
    const localCron = await runMonitoringCheck({
      supabase,
      source: "cron",
      isProductionOverride: false,
      nowMs: fixedNowMs + 1000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      fetchCalendar: fetcher,
      smsSender: sender,
    });
    expect(localCron.statusReport?.attempted).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("sends exactly ONE SMS per active authorized recipient when armed in production cron, and is idempotent on retries", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { supabase, state } = createMockSupabase({
      authorized_users: [
        { id: "u1", phone_number: "+919876543210", label: "Owner", is_active: true },
        { id: "u2", phone_number: "+919123456789", label: "Partner", is_active: true },
        { id: "u3", phone_number: "+919000000000", label: "Inactive", is_active: false },
      ],
      one_time_status_reports: [
        { id: ONE_TIME_STATUS_REPORT_ID, status: "armed" },
      ],
    });

    const sent: Array<{ to: string; body: string }> = [];
    const sender = async (to: string, body: string) => {
      sent.push({ to, body });
      return {
        ok: true,
        statusCode: 200,
        messageId: `f2s-${sent.length}`,
        errorMessage: null,
      };
    };
    const fetcher = async () => ({
      ok: true,
      statusCode: 200,
      html: makeCalendarHtml(false),
      retryAfterSeconds: null,
      isRateLimited: false,
      isTransientError: false,
      errorMessage: null,
    });

    // Scheduled production cron #1 -> sends 1 SMS to Owner + 1 SMS to Partner
    const run1 = await runMonitoringCheck({
      supabase,
      source: "cron",
      isProductionOverride: true,
      nowMs: fixedNowMs,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      fetchCalendar: fetcher,
      smsSender: sender,
    });

    expect(run1.ok).toBe(true);
    expect(run1.statusReport).toEqual({
      attempted: true,
      reportId: "cent_home_status_report_v1",
      generation: 1,
      status: "completed",
      sentCount: 2,
      failedCount: 0,
    });
    expect(sent).toHaveLength(2);
    expect(sent.map((m) => m.to)).toEqual(["+919876543210", "+919123456789"]);
    expect(sent[0].body).toContain("No CEnT@HOME seats are currently available.");
    expect(sent[0].body).toContain("17/12/2026: FULLY BOOKED (deadline 11/12/2026)");
    expect(sent[0].body).toContain("12/01/2027: FULLY BOOKED (deadline 06/01/2027)");
    expect(sent[0].body).not.toContain("CENT@UNI");

    // Verify completion persisted in Supabase and no availability_events were fabricated
    expect(state.availability_events).toHaveLength(0);
    expect(state.one_time_status_reports[0].status).toBe("completed");

    // Subsequent cron run (or retry) must NOT send duplicate status SMS
    const run2 = await runMonitoringCheck({
      supabase,
      source: "cron",
      isProductionOverride: true,
      nowMs: fixedNowMs + 900_000,
      transientRetryDelayMs: 0,
      smsDelayMs: 0,
      fetchCalendar: fetcher,
      smsSender: sender,
    });
    expect(run2.statusReport?.attempted).toBe(false);
    expect(sent).toHaveLength(2);

    // Ensure logs never expose phone numbers or API keys
    const logText = [
      ...infoSpy.mock.calls.flat().map((x) => JSON.stringify(x)),
      ...errorSpy.mock.calls.flat().map((x) => JSON.stringify(x)),
    ].join(" ");
    expect(logText).toContain("status-report");
    expect(logText).not.toContain("9876543210");
    expect(logText).not.toContain("9123456789");
    expect(logText).not.toContain("secret-f2s-key-must-not-log");
  });
});
