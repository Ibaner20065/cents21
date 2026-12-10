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

function buildPublicState(allRows: MonitoredDateRecord[]): PublicCalendarSnapshot {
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

  let monitoringStatus: MonitoringServiceState = "ACTIVE";
  if (!isEnabled) {
    monitoringStatus = "PAUSED";
  } else if (errorRow) {
    monitoringStatus = "ERROR";
  }

  const latestChecked =
    upcomingRows
      .map((r) => r.last_checked_at)
      .filter((t): t is string => Boolean(t))
      .sort((a, b) => b.localeCompare(a))[0] ?? null;

  const latestSuccess =
    upcomingRows
      .map((r) => r.last_successful_check)
      .filter((t): t is string => Boolean(t))
      .sort((a, b) => b.localeCompare(a))[0] ?? null;

  const nextScheduledCheck = isEnabled
    ? upcomingRows.find((r) => r.next_retry_at)?.next_retry_at ||
      upcomingRows.find((r) => r.next_scheduled_check)?.next_scheduled_check ||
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
      lastCheckedAt: row.last_checked_at ?? row.last_successful_check,
      entries,
    };
  });

  return {
    monitoringStatus,
    backendOperational: !errorRow,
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

  return buildPublicState((rowsData ?? []) as MonitoredDateRecord[]);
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
  const publicState = buildPublicState(allRows);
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
