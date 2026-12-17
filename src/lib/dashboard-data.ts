import type { SupabaseClient } from "@supabase/supabase-js";
import {
  formatIsoToDdmmyyyy,
  getTodayIsoRome,
  isWithinMonitoredDateRange,
} from "./dates";
import { getMonitoringConfig } from "./env";
import {
  type OneTimeReportStatus,
  type StatusReportDeliveryRecord,
} from "./status-report";
import type {
  AvailabilityStatus,
  MonitoredDateRecord,
  MonitoringServiceState,
  NotificationStatus,
  ParsedCalendarEntry,
} from "./types";
import type { MonitorHeartbeatPayload } from "./monitoring-engine";

const HEARTBEAT_LOCK_KEY = "cisia_cent_home_heartbeat";

export interface DashboardDateItem {
  id: string;
  dateIso: string;
  dateDisplay: string;
  status: AvailabilityStatus;
  universities: string[];
  seatsDisplay: string | null;
  bookingDeadlineDisplay: string | null;
  lastCheckedAt: string | null;
  entries: ParsedCalendarEntry[];
}

export interface PublicCalendarSnapshot {
  monitoringStatus: MonitoringServiceState;
  backendOperational: boolean;
  isEnabled: boolean;
  checkIntervalSeconds: number;
  lastCheckedAt: string | null;
  lastSuccessfulCheck: string | null;
  nextScheduledCheck: string | null;
  dates: DashboardDateItem[];
}

export interface OneTimeStatusReportSnapshot {
  migrationApplied: boolean;
  id: string | null;
  generation: number;
  status: OneTimeReportStatus;
  armedAt: string | null;
  completedAt: string | null;
  reportSummary: string | null;
  deliveryResults: StatusReportDeliveryRecord[];
  errorMessage: string | null;
}

export interface DashboardSnapshot extends PublicCalendarSnapshot {
  isAdmin: boolean;
  isTestingInterval: boolean;
  smsTestMode: boolean;
  lastAlertTimestamp: string | null;
  lastAlertStatus: NotificationStatus | null;
  warningMessage: string | null;
  notificationWarning: string | null;
  oneTimeStatusReport: OneTimeStatusReportSnapshot;
}

function pickLatestIso(...values: Array<string | null | undefined>): string | null {
  return (
    values
      .filter((t): t is string => Boolean(t))
      .sort((a, b) => b.localeCompare(a))[0] ?? null
  );
}

async function readMonitorHeartbeat(
  supabase: SupabaseClient
): Promise<MonitorHeartbeatPayload | null> {
  try {
    const { data, error } = await supabase
      .from("monitoring_locks")
      .select("holder_id, acquired_at, expires_at")
      .eq("lock_key", HEARTBEAT_LOCK_KEY)
      .maybeSingle();

    if (error || !data || typeof data.holder_id !== "string") {
      return null;
    }

    const parsed = JSON.parse(data.holder_id) as Partial<MonitorHeartbeatPayload>;
    if (!parsed || typeof parsed.checkedAt !== "string") {
      return null;
    }

    return {
      ok: Boolean(parsed.ok),
      status: (parsed.status as MonitorHeartbeatPayload["status"]) ?? "UNKNOWN",
      checkedAt: parsed.checkedAt,
      lastSuccessfulCheck:
        typeof parsed.lastSuccessfulCheck === "string"
          ? parsed.lastSuccessfulCheck
          : null,
      nextScheduledCheck:
        typeof parsed.nextScheduledCheck === "string"
          ? parsed.nextScheduledCheck
          : typeof data.expires_at === "string"
          ? data.expires_at
          : null,
      discoveredCount: Number(parsed.discoveredCount ?? 0),
      changedCount: Number(parsed.changedCount ?? 0),
      source: parsed.source === "manual" ? "manual" : "cron",
    };
  } catch {
    return null;
  }
}

function buildPublicState(
  allRows: MonitoredDateRecord[],
  heartbeat: MonitorHeartbeatPayload | null
): PublicCalendarSnapshot {
  const cfg = getMonitoringConfig();
  const todayIso = getTodayIsoRome();
  const upcomingRows = allRows.filter(
    (row) => row.date >= todayIso && isWithinMonitoredDateRange(row.date)
  );

  const isEnabled =
    allRows.length === 0 ? true : allRows.some((row) => row.is_enabled);

  const errorRow = upcomingRows.find(
    (row) => row.consecutive_failures > 0 || Boolean(row.last_error)
  );
  const heartbeatFailed =
    Boolean(heartbeat) &&
    heartbeat?.ok === false &&
    (!errorRow ||
      (heartbeat.checkedAt &&
        (!errorRow.last_error_at || heartbeat.checkedAt >= errorRow.last_error_at)));

  let monitoringStatus: MonitoringServiceState = "ACTIVE";
  if (!isEnabled) {
    monitoringStatus = "PAUSED";
  } else if (errorRow || heartbeatFailed) {
    monitoringStatus = "ERROR";
  }

  const latestChecked = pickLatestIso(
    heartbeat?.checkedAt ?? null,
    ...upcomingRows.map((r) => r.last_checked_at)
  );

  const latestSuccess = pickLatestIso(
    heartbeat?.lastSuccessfulCheck ?? null,
    ...upcomingRows.map((r) => r.last_successful_check)
  );

  const retryScheduledAt = upcomingRows.find((r) => r.next_retry_at)?.next_retry_at;
  const rowNextScheduled = upcomingRows.find((r) => r.next_scheduled_check)?.next_scheduled_check;
  const nextScheduledCheck = isEnabled
    ? retryScheduledAt ||
      (heartbeatFailed
        ? heartbeat?.nextScheduledCheck ?? null
        : pickLatestIso(heartbeat?.nextScheduledCheck ?? null, rowNextScheduled)) ||
      new Date(Date.now() + cfg.checkIntervalSeconds * 1000).toISOString()
    : null;

  const dates: DashboardDateItem[] = upcomingRows.map((row) => {
    const entries = Array.isArray(row.matched_entries)
      ? row.matched_entries
      : [];
    const universities =
      entries.length > 0
        ? Array.from(new Set(entries.map((e) => e.university).filter(Boolean)))
        : row.matched_university
        ? row.matched_university.split(" • ").filter(Boolean)
        : [];

    const seatsDisplay =
      row.matched_seats && row.matched_seats !== "---"
        ? row.matched_seats
        : null;

    const rowCheckedAt =
      row.current_status !== "NOT_LISTED" &&
      row.consecutive_failures === 0 &&
      !row.last_error
        ? pickLatestIso(
            row.last_checked_at ?? row.last_successful_check,
            heartbeat?.lastSuccessfulCheck ?? null
          )
        : row.last_checked_at ?? row.last_successful_check;

    return {
      id: row.id,
      dateIso: row.date,
      dateDisplay: formatIsoToDdmmyyyy(row.date),
      status: row.current_status,
      universities,
      seatsDisplay,
      bookingDeadlineDisplay: row.matched_booking_deadline
        ? formatIsoToDdmmyyyy(row.matched_booking_deadline)
        : null,
      lastCheckedAt: rowCheckedAt,
      entries,
    };
  });

  return {
    monitoringStatus,
    backendOperational: !errorRow && !heartbeatFailed,
    isEnabled,
    checkIntervalSeconds: cfg.checkIntervalSeconds,
    lastCheckedAt: latestChecked,
    lastSuccessfulCheck: latestSuccess,
    nextScheduledCheck,
    dates,
  };
}

/**
 * Returns sanitized public CEnT@HOME calendar dates and monitoring health
 * without exposing phone numbers, secrets, alert history, or admin errors.
 */
export async function getPublicCalendarSnapshot(
  supabase: SupabaseClient
): Promise<PublicCalendarSnapshot> {
  const { data: rowsData, error } = await supabase
    .from("monitored_dates")
    .select("*")
    .order("date", { ascending: true });

  if (error) {
    throw new Error(`Failed to load monitored_dates: ${error.message}`);
  }

  const heartbeat = await readMonitorHeartbeat(supabase);
  return buildPublicState((rowsData ?? []) as MonitoredDateRecord[], heartbeat);
}

export async function getDashboardSnapshot(
  supabase: SupabaseClient,
  isAdmin = false
): Promise<DashboardSnapshot> {
  const cfg = getMonitoringConfig();
  const todayIso = getTodayIsoRome();

  const { data: rowsData, error } = await supabase
    .from("monitored_dates")
    .select("*")
    .order("date", { ascending: true });

  if (error) {
    throw new Error(`Failed to load monitored_dates: ${error.message}`);
  }

  const allRows = (rowsData ?? []) as MonitoredDateRecord[];
  const upcomingRows = allRows.filter(
    (row) => row.date >= todayIso && isWithinMonitoredDateRange(row.date)
  );
  const heartbeat = await readMonitorHeartbeat(supabase);
  const publicState = buildPublicState(allRows, heartbeat);
  const errorRow = upcomingRows.find(
    (row) => row.consecutive_failures > 0 || Boolean(row.last_error)
  );

  const { data: latestEvent } = await supabase
    .from("availability_events")
    .select("detected_at, notification_status")
    .order("detected_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let notificationWarning: string | null = null;
  if (latestEvent?.notification_status === "failed") {
    notificationWarning =
      "Last SMS alert delivery failed after retries. Verify Fast2SMS configuration.";
  } else if (latestEvent?.notification_status === "retry_scheduled") {
    notificationWarning =
      "Some SMS alerts are queued for retry due to a temporary provider error.";
  }

  const { data: reportRows, error: reportErr } = await supabase
    .from("one_time_status_reports")
    .select(
      "id, generation, status, armed_at, completed_at, report_summary, delivery_results, error_message"
    )
    .order("generation", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1);

  const reportRow = reportRows?.[0];

  const oneTimeStatusReport: OneTimeStatusReportSnapshot = reportErr
    ? {
        migrationApplied: false,
        id: null,
        generation: 1,
        status: "disarmed",
        armedAt: null,
        completedAt: null,
        reportSummary: null,
        deliveryResults: [],
        errorMessage: null,
      }
    : {
        migrationApplied: true,
        id: (reportRow?.id as string | null) ?? null,
        generation: Number(reportRow?.generation ?? 1),
        status: (reportRow?.status as OneTimeReportStatus) ?? "disarmed",
        armedAt: (reportRow?.armed_at as string | null) ?? null,
        completedAt: (reportRow?.completed_at as string | null) ?? null,
        reportSummary: (reportRow?.report_summary as string | null) ?? null,
        deliveryResults: Array.isArray(reportRow?.delivery_results)
          ? (reportRow.delivery_results as StatusReportDeliveryRecord[])
          : [],
        errorMessage: (reportRow?.error_message as string | null) ?? null,
      };

  return {
    ...publicState,
    isAdmin,
    isTestingInterval: cfg.isTestingInterval,
    smsTestMode: cfg.safeTestMode,
    lastAlertTimestamp: latestEvent?.detected_at ?? null,
    lastAlertStatus:
      (latestEvent?.notification_status as NotificationStatus | undefined) ??
      null,
    warningMessage: errorRow?.last_error ?? null,
    notificationWarning,
    oneTimeStatusReport,
  };
}
