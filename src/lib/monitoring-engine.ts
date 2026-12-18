import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchCisiaCalendarHtml } from "./calendar-fetcher";
import {
  discoverUpcomingCentHomeDates,
  parseCisiaCalendarHtml,
} from "./calendar-parser";
import { getTodayIsoRome, isWithinMonitoredDateRange } from "./dates";
import { getMonitoringConfig } from "./env";
import {
  dispatchAlertSequenceForEvent,
  retryDueNotifications,
} from "./notifications";
import { sendAvailabilitySms, type SmsSender } from "./sms";
import {
  maybeSendOneTimeStatusReport,
  type StatusReportExecutionResult,
} from "./status-report";
import type {
  AvailabilityStatus,
  CalendarFetchResult,
  MonitoredDateRecord,
  MonitoringRunStatus,
  ParsedCalendarEntry,
} from "./types";

const MONITOR_LOCK_KEY = "cisia_cent_home_monitor";
const HEARTBEAT_LOCK_KEY = "cisia_cent_home_heartbeat";

export interface MonitorHeartbeatPayload {
  ok: boolean;
  status: MonitoringRunStatus;
  checkedAt: string;
  lastSuccessfulCheck: string | null;
  nextScheduledCheck: string | null;
  discoveredCount: number;
  changedCount: number;
  source: "cron" | "manual";
}

function areEntriesEqual(
  a: ParsedCalendarEntry[] | null | undefined,
  b: ParsedCalendarEntry[]
): boolean {
  const listA = Array.isArray(a) ? a : [];
  if (listA.length !== b.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    const x = listA[i];
    const y = b[i];
    if (
      x.format !== y.format ||
      x.university !== y.university ||
      x.region !== y.region ||
      x.city !== y.city ||
      x.bookingDeadlineRaw !== y.bookingDeadlineRaw ||
      (x.bookingDeadlineIso ?? null) !== (y.bookingDeadlineIso ?? null) ||
      x.seatsRaw !== y.seatsRaw ||
      (x.seatsCount ?? null) !== (y.seatsCount ?? null) ||
      x.stateRaw !== y.stateRaw ||
      x.availability !== y.availability ||
      x.dateRaw !== y.dateRaw ||
      x.dateIso !== y.dateIso
    ) {
      return false;
    }
  }
  return true;
}

function hasMonitoredRowChanged(params: {
  existing: MonitoredDateRecord;
  newStatus: AvailabilityStatus;
  universitiesText: string | null;
  matchedSeats: string | null;
  matchedDeadline: string | null;
  matchedRawState: string | null;
  entries: ParsedCalendarEntry[];
  parseError: string | null;
}): boolean {
  const {
    existing,
    newStatus,
    universitiesText,
    matchedSeats,
    matchedDeadline,
    matchedRawState,
    entries,
    parseError,
  } = params;

  return (
    existing.current_status !== newStatus ||
    (existing.matched_university ?? null) !== universitiesText ||
    (existing.matched_seats ?? null) !== matchedSeats ||
    (existing.matched_booking_deadline ?? null) !== matchedDeadline ||
    (existing.matched_raw_state ?? null) !== matchedRawState ||
    !areEntriesEqual(existing.matched_entries, entries) ||
    existing.consecutive_failures !== 0 ||
    (existing.next_retry_at ?? null) !== null ||
    (existing.last_error ?? null) !== parseError ||
    Boolean(existing.last_error_at) !== Boolean(parseError) ||
    (newStatus !== "UNKNOWN" && existing.last_successful_check === null)
  );
}

function pickLatestIso(...values: Array<string | null | undefined>): string | null {
  return (
    values
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .sort((a, b) => b.localeCompare(a))[0] ?? null
  );
}

async function readHeartbeatLastSuccessIso(
  supabase: SupabaseClient
): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("monitoring_locks")
      .select("holder_id")
      .eq("lock_key", HEARTBEAT_LOCK_KEY)
      .maybeSingle();

    if (error || !data || typeof data.holder_id !== "string") {
      return null;
    }

    const parsed = JSON.parse(data.holder_id) as { lastSuccessfulCheck?: unknown };
    return typeof parsed.lastSuccessfulCheck === "string"
      ? parsed.lastSuccessfulCheck
      : null;
  } catch {
    return null;
  }
}

async function writeMonitorHeartbeat(
  supabase: SupabaseClient,
  payload: MonitorHeartbeatPayload
): Promise<void> {
  try {
    const expiresAt =
      payload.nextScheduledCheck ??
      new Date(Date.parse(payload.checkedAt) + 120_000).toISOString();

    const { error } = await supabase.from("monitoring_locks").upsert(
      {
        lock_key: HEARTBEAT_LOCK_KEY,
        holder_id: JSON.stringify(payload),
        acquired_at: payload.checkedAt,
        expires_at: expiresAt,
      },
      { onConflict: "lock_key" }
    );

    if (error) {
      console.warn("[monitor] heartbeat_write_skipped", {
        reason: error.message,
      });
    }
  } catch {
    console.warn("[monitor] heartbeat_write_skipped", {
      reason: "unexpected_error",
    });
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeFailureBackoffIso(
  consecutiveFailures: number,
  retryAfterSeconds: number | null,
  checkIntervalSeconds: number,
  nowMs: number
): string {
  if (retryAfterSeconds !== null) {
    return new Date(nowMs + retryAfterSeconds * 1000).toISOString();
  }
  if (consecutiveFailures <= 1) {
    // Allow the very next scheduled interval to retry after a single transient failure.
    const nextSeconds = Math.max(20, checkIntervalSeconds - 10);
    return new Date(nowMs + nextSeconds * 1000).toISOString();
  }
  const backoffSeconds = Math.min(
    checkIntervalSeconds * Math.pow(2, consecutiveFailures - 1),
    7200
  );
  return new Date(nowMs + backoffSeconds * 1000 - 10_000).toISOString();
}

async function wasLastConfirmedStatusAvailable(
  supabase: SupabaseClient,
  monitoredDateId: string
): Promise<boolean> {
  const { data } = await supabase
    .from("monitoring_logs")
    .select("status")
    .eq("monitored_date_id", monitoredDateId)
    .in("status", ["AVAILABLE", "UNAVAILABLE", "FULLY_BOOKED", "NOT_LISTED"])
    .order("checked_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return data?.status === "AVAILABLE";
}

export interface MonitoringRunOutcome {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  status?: AvailabilityStatus | "FAILED";
  discoveredCount?: number;
  transitionsTriggered?: number;
  transitionTriggered?: boolean;
  statusReport?: StatusReportExecutionResult;
  errorMessage?: string;
}

export async function runMonitoringCheck(params: {
  supabase: SupabaseClient;
  source: "cron" | "manual";
  fetchCalendar?: (url: string) => Promise<CalendarFetchResult>;
  smsSender?: SmsSender;
  transientRetryDelayMs?: number;
  smsDelayMs?: number;
  isProductionOverride?: boolean;
  nowMs?: number;
}): Promise<MonitoringRunOutcome> {
  const cfg = getMonitoringConfig();
  const {
    supabase,
    source,
    fetchCalendar = fetchCisiaCalendarHtml,
    smsSender = sendAvailabilitySms,
    transientRetryDelayMs = 1500,
    smsDelayMs = cfg.smsSequenceDelayMs,
    isProductionOverride,
    nowMs = Date.now(),
  } = params;

  const holderId = crypto.randomUUID();
  const { data: lockAcquired, error: lockErr } = await supabase.rpc(
    "acquire_monitoring_lock",
    {
      p_lock_key: MONITOR_LOCK_KEY,
      p_holder_id: holderId,
      p_ttl_seconds: 90,
    }
  );

  if (lockErr) {
    throw new Error(`Unable to acquire monitoring lock: ${lockErr.message}`);
  }

  if (!lockAcquired) {
    return { ok: true, skipped: true, reason: "lock_held" };
  }

  try {
    // Always process any pending SMS retries first so partial failures recover automatically.
    await retryDueNotifications({
      supabase,
      smsSender,
      delayMs: smsDelayMs,
      maxRetries: cfg.maxSmsRetries,
      nowMs,
    });

    const { data: existingData, error: existingErr } = await supabase
      .from("monitored_dates")
      .select("*")
      .order("date", { ascending: true });

    if (existingErr) {
      throw new Error(`Failed to query monitored_dates: ${existingErr.message}`);
    }

    const existingRows = (existingData ?? []) as MonitoredDateRecord[];
    const todayIso = getTodayIsoRome(nowMs);
    const upcomingExisting = existingRows.filter(
      (r) => r.date >= todayIso && isWithinMonitoredDateRange(r.date)
    );

    const isEnabled =
      existingRows.length === 0
        ? true
        : existingRows.some((row) => row.is_enabled);

    if (source === "cron" && !isEnabled) {
      return { ok: true, skipped: true, reason: "paused" };
    }

    const activeBackoff = existingRows.find(
      (r) => r.next_retry_at && Date.parse(r.next_retry_at) > nowMs
    );
    if (source === "cron" && activeBackoff) {
      return {
        ok: true,
        skipped: true,
        reason: "backoff_active",
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const nextScheduledIso = new Date(
      nowMs + cfg.checkIntervalSeconds * 1000
    ).toISOString();
    const priorSuccessIso = pickLatestIso(
      ...upcomingExisting.map((r) => r.last_successful_check)
    );

    // Fetch calendar with 1 bounded transient retry (never on 429 rate limits).
    let fetchResult = await fetchCalendar(cfg.calendarUrl);
    if (
      !fetchResult.ok &&
      fetchResult.isTransientError &&
      !fetchResult.isRateLimited
    ) {
      await sleep(transientRetryDelayMs);
      fetchResult = await fetchCalendar(cfg.calendarUrl);
    }

    // Handle fetch / network / HTTP / rate-limit failure: preserve last known availability state.
    if (!fetchResult.ok || !fetchResult.html) {
      const errMsg = fetchResult.errorMessage || "Calendar fetch failed.";
      let earliestBackoffIso = nextScheduledIso;

      for (const row of upcomingExisting) {
        const nextFailures = row.consecutive_failures + 1;
        const nextRetryAt = computeFailureBackoffIso(
          nextFailures,
          fetchResult.retryAfterSeconds,
          cfg.checkIntervalSeconds,
          nowMs
        );
        earliestBackoffIso = nextRetryAt;

        await supabase.from("monitoring_logs").insert({
          monitored_date_id: row.id,
          status: "FAILED",
          response_code: fetchResult.statusCode,
          error_message: errMsg,
        });

        await supabase
          .from("monitored_dates")
          .update({
            last_checked_at: nowIso,
            next_scheduled_check: nextScheduledIso,
            consecutive_failures: nextFailures,
            next_retry_at: nextRetryAt,
            last_error: errMsg,
            last_error_at: nowIso,
          })
          .eq("id", row.id);
      }

      if (upcomingExisting.length === 0) {
        earliestBackoffIso = computeFailureBackoffIso(
          1,
          fetchResult.retryAfterSeconds,
          cfg.checkIntervalSeconds,
          nowMs
        );
      }

      console.error("[monitor] run_failed", {
        source,
        status: "FAILED",
        statusCode: fetchResult.statusCode,
        upcomingCount: upcomingExisting.length,
        checkedAt: nowIso,
        nextScheduledCheck: earliestBackoffIso,
      });

      const preservedSuccessIso = pickLatestIso(
        priorSuccessIso,
        await readHeartbeatLastSuccessIso(supabase)
      );

      await writeMonitorHeartbeat(supabase, {
        ok: false,
        status: "FAILED",
        checkedAt: nowIso,
        lastSuccessfulCheck: preservedSuccessIso,
        nextScheduledCheck: earliestBackoffIso,
        discoveredCount: upcomingExisting.length,
        changedCount: upcomingExisting.length,
        source,
      });

      return {
        ok: false,
        status: "FAILED",
        discoveredCount: upcomingExisting.length,
        transitionsTriggered: 0,
        transitionTriggered: false,
        errorMessage: errMsg,
      };
    }

    const parsed = parseCisiaCalendarHtml(fetchResult.html);
    const discovery = discoverUpcomingCentHomeDates(parsed, todayIso);

    // Handle calendar structure change / bot challenge: mark all upcoming rows UNKNOWN, never alert.
    if (!parsed.ok || !discovery.ok) {
      const rawError =
        discovery.errorMessage ||
        (!parsed.ok ? parsed.errorMessage : "Calendar structure invalid.");
      let changedCount = 0;

      for (const row of upcomingExisting) {
        const parseStateChanged =
          row.current_status !== "UNKNOWN" ||
          row.consecutive_failures !== 0 ||
          (row.next_retry_at ?? null) !== null ||
          (row.last_error ?? null) !== rawError;

        if (!parseStateChanged) {
          continue;
        }

        changedCount += 1;
        await supabase.from("monitoring_logs").insert({
          monitored_date_id: row.id,
          status: "UNKNOWN",
          response_code: fetchResult.statusCode,
          error_message: rawError,
          details: {
            errorCode: parsed.ok ? "DISCOVERY_FAILED" : parsed.errorCode,
          },
        });

        await supabase
          .from("monitored_dates")
          .update({
            current_status: "UNKNOWN",
            last_checked_at: nowIso,
            next_scheduled_check: nextScheduledIso,
            consecutive_failures: 0,
            next_retry_at: null,
            last_error: rawError,
            last_error_at: nowIso,
          })
          .eq("id", row.id);
      }

      console.warn("[monitor] parse_unknown", {
        source,
        status: "UNKNOWN",
        errorCode: parsed.ok ? "DISCOVERY_FAILED" : parsed.errorCode,
        changedCount,
        checkedAt: nowIso,
        nextScheduledCheck: nextScheduledIso,
      });

      const preservedSuccessIso = pickLatestIso(
        priorSuccessIso,
        await readHeartbeatLastSuccessIso(supabase)
      );

      await writeMonitorHeartbeat(supabase, {
        ok: true,
        status: "UNKNOWN",
        checkedAt: nowIso,
        lastSuccessfulCheck: preservedSuccessIso,
        nextScheduledCheck: nextScheduledIso,
        discoveredCount: upcomingExisting.length,
        changedCount,
        source,
      });

      return {
        ok: true,
        status: "UNKNOWN",
        discoveredCount: upcomingExisting.length,
        transitionsTriggered: 0,
        transitionTriggered: false,
        errorMessage: rawError,
      };
    }

    const existingByDate = new Map<string, MonitoredDateRecord>();
    for (const row of existingRows) {
      existingByDate.set(row.date, row);
    }

    const discoveredDatesSet = new Set<string>();
    let transitionsTriggered = 0;
    let changedCount = 0;

    for (const item of discovery.dates) {
      discoveredDatesSet.add(item.dateIso);
      const existing = existingByDate.get(item.dateIso);
      const universitiesText = item.universities.join(" • ") || null;
      const matchedSeats = item.seatsSummary ?? item.primaryEntry.seatsRaw ?? null;
      const matchedDeadline = item.bookingDeadlineIso ?? null;
      const matchedRawState = item.primaryEntry.stateRaw ?? null;
      const parseErr = item.parseError ?? null;

      if (existing) {
        const previousStatus = existing.current_status;
        const newStatus = item.status;

        const rowChanged = hasMonitoredRowChanged({
          existing,
          newStatus,
          universitiesText,
          matchedSeats,
          matchedDeadline,
          matchedRawState,
          entries: item.entries,
          parseError: parseErr,
        });

        if (!rowChanged) {
          continue;
        }

        changedCount += 1;
        let shouldAlert = false;
        if (newStatus === "AVAILABLE" && previousStatus !== "AVAILABLE") {
          if (previousStatus === "UNKNOWN") {
            const alreadyConfirmedAvailable =
              await wasLastConfirmedStatusAvailable(supabase, existing.id);
            shouldAlert = !alreadyConfirmedAvailable;
          } else {
            shouldAlert = true;
          }
        }

        let updateQuery = supabase
          .from("monitored_dates")
          .update({
            current_status: newStatus,
            matched_university: universitiesText,
            matched_seats: matchedSeats,
            matched_booking_deadline: matchedDeadline,
            matched_raw_state: matchedRawState,
            matched_entries: item.entries,
            last_successful_check: item.status === "UNKNOWN" ? existing.last_successful_check : nowIso,
            last_checked_at: nowIso,
            next_scheduled_check: nextScheduledIso,
            consecutive_failures: 0,
            next_retry_at: null,
            last_error: parseErr,
            last_error_at: parseErr ? nowIso : null,
          })
          .eq("id", existing.id);

        if (shouldAlert) {
          updateQuery = updateQuery.eq("current_status", previousStatus);
        }

        const { data: updatedRows, error: updateErr } =
          await updateQuery.select("id");
        if (updateErr) {
          throw new Error(`Database update failed: ${updateErr.message}`);
        }

        await supabase.from("monitoring_logs").insert({
          monitored_date_id: existing.id,
          status: newStatus,
          response_code: fetchResult.statusCode,
          error_message: parseErr,
          details: {
            universities: item.universities,
            seats: item.seatsSummary,
          },
        });

        const wonTransition =
          shouldAlert && Array.isArray(updatedRows) && updatedRows.length === 1;

        if (wonTransition) {
          transitionsTriggered += 1;
          const idempotencyKey = `${existing.id}:${existing.date}:${nowMs}:${crypto.randomUUID()}`;
          const { data: eventRow, error: eventErr } = await supabase
            .from("availability_events")
            .insert({
              monitored_date_id: existing.id,
              idempotency_key: idempotencyKey,
              previous_status: previousStatus,
              new_status: newStatus,
              detected_at: nowIso,
              notification_status: "pending",
              matched_summary: item.primaryEntry,
            })
            .select("id")
            .single();

          if (eventErr || !eventRow) {
            throw new Error(
              `Failed to record availability event: ${eventErr?.message}`
            );
          }

          await dispatchAlertSequenceForEvent({
            supabase,
            eventId: eventRow.id as string,
            targetDateIso: existing.date,
            matchedSummary: item.primaryEntry,
            seatsSummary: item.seatsSummary,
            smsSender,
            delayMs: smsDelayMs,
            maxRetries: cfg.maxSmsRetries,
            nowMs,
          });
        }
      } else {
        // Newly announced upcoming CEnT@HOME date
        changedCount += 1;
        const { data: inserted, error: insertErr } = await supabase
          .from("monitored_dates")
          .insert({
            date: item.dateIso,
            test_type: "CEnT@HOME",
            is_enabled: isEnabled,
            current_status: item.status,
            matched_university: universitiesText,
            matched_seats: item.seatsSummary ?? item.primaryEntry.seatsRaw ?? null,
            matched_booking_deadline: item.bookingDeadlineIso,
            matched_raw_state: item.primaryEntry.stateRaw,
            matched_entries: item.entries,
            last_successful_check: item.status === "UNKNOWN" ? null : nowIso,
            last_checked_at: nowIso,
            next_scheduled_check: nextScheduledIso,
            consecutive_failures: 0,
            last_error: item.parseError ?? null,
            last_error_at: item.parseError ? nowIso : null,
          })
          .select("id")
          .single();

        if (insertErr || !inserted) {
          throw new Error(
            `Failed to insert discovered date ${item.dateIso}: ${insertErr?.message}`
          );
        }

        const newId = inserted.id as string;

        await supabase.from("monitoring_logs").insert({
          monitored_date_id: newId,
          status: item.status,
          response_code: fetchResult.statusCode,
          error_message: item.parseError ?? null,
          details: {
            newlyDiscovered: true,
            universities: item.universities,
            seats: item.seatsSummary,
          },
        });

        if (item.status === "AVAILABLE") {
          transitionsTriggered += 1;
          const idempotencyKey = `${newId}:${item.dateIso}:${nowMs}:${crypto.randomUUID()}`;
          const { data: eventRow, error: eventErr } = await supabase
            .from("availability_events")
            .insert({
              monitored_date_id: newId,
              idempotency_key: idempotencyKey,
              previous_status: "NOT_LISTED",
              new_status: "AVAILABLE",
              detected_at: nowIso,
              notification_status: "pending",
              matched_summary: item.primaryEntry,
            })
            .select("id")
            .single();

          if (eventErr || !eventRow) {
            throw new Error(
              `Failed to record availability event: ${eventErr?.message}`
            );
          }

          await dispatchAlertSequenceForEvent({
            supabase,
            eventId: eventRow.id as string,
            targetDateIso: item.dateIso,
            matchedSummary: item.primaryEntry,
            seatsSummary: item.seatsSummary,
            smsSender,
            delayMs: smsDelayMs,
            maxRetries: cfg.maxSmsRetries,
            nowMs,
          });
        }
      }
    }

    // Preserve historical/missing upcoming rows without deleting them.
    for (const row of upcomingExisting) {
      if (discoveredDatesSet.has(row.date)) continue;

      const alreadyNotListed =
        row.current_status === "NOT_LISTED" &&
        (row.matched_university ?? null) === null &&
        (row.matched_seats ?? null) === null &&
        (row.matched_booking_deadline ?? null) === null &&
        (row.matched_raw_state ?? null) === null &&
        (!Array.isArray(row.matched_entries) || row.matched_entries.length === 0) &&
        row.consecutive_failures === 0 &&
        (row.next_retry_at ?? null) === null &&
        (row.last_error ?? null) === null &&
        (row.last_error_at ?? null) === null &&
        row.last_successful_check !== null;

      if (alreadyNotListed) continue;

      changedCount += 1;
      await supabase
        .from("monitored_dates")
        .update({
          current_status: "NOT_LISTED",
          matched_university: null,
          matched_seats: null,
          matched_booking_deadline: null,
          matched_raw_state: null,
          matched_entries: [],
          last_successful_check: nowIso,
          last_checked_at: nowIso,
          next_scheduled_check: nextScheduledIso,
          consecutive_failures: 0,
          next_retry_at: null,
          last_error: null,
          last_error_at: null,
        })
        .eq("id", row.id);

      await supabase.from("monitoring_logs").insert({
        monitored_date_id: row.id,
        status: "NOT_LISTED",
        response_code: fetchResult.statusCode,
      });
    }

    const statusReport = await maybeSendOneTimeStatusReport({
      supabase,
      discoveredDates: discovery.dates,
      source,
      smsSender,
      isProductionOverride,
      nowMs,
    });

    const overallStatus: AvailabilityStatus = discovery.dates.some(
      (d) => d.status === "AVAILABLE"
    )
      ? "AVAILABLE"
      : discovery.dates.some((d) => d.status === "UNKNOWN")
      ? "UNKNOWN"
      : discovery.dates.length > 0
      ? discovery.dates[0].status
      : "NOT_LISTED";

    const latestSuccessIso =
      overallStatus === "UNKNOWN"
        ? pickLatestIso(priorSuccessIso, await readHeartbeatLastSuccessIso(supabase))
        : nowIso;

    console.info("[monitor] run_completed", {
      source,
      status: overallStatus,
      discoveredCount: discovery.dates.length,
      changedCount,
      transitionsTriggered,
      checkedAt: nowIso,
      nextScheduledCheck: nextScheduledIso,
    });

    await writeMonitorHeartbeat(supabase, {
      ok: true,
      status: overallStatus,
      checkedAt: nowIso,
      lastSuccessfulCheck: latestSuccessIso,
      nextScheduledCheck: nextScheduledIso,
      discoveredCount: discovery.dates.length,
      changedCount,
      source,
    });

    return {
      ok: true,
      status: overallStatus,
      discoveredCount: discovery.dates.length,
      transitionsTriggered,
      transitionTriggered: transitionsTriggered > 0,
      statusReport,
    };
  } finally {
    await supabase.rpc("release_monitoring_lock", {
      p_lock_key: MONITOR_LOCK_KEY,
      p_holder_id: holderId,
    });
  }
}
