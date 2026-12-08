import type { SupabaseClient } from "@supabase/supabase-js";
import { formatIsoToDdmmyyyy } from "./dates";
import { sendAvailabilitySms, type SmsSender } from "./sms";
import type { DiscoveredCentHomeDate } from "./types";

export const ONE_TIME_STATUS_REPORT_ID = "cent_home_status_report_v1";

export type OneTimeReportStatus =
  | "disarmed"
  | "armed"
  | "in_progress"
  | "completed"
  | "failed";

export interface StatusReportDeliveryRecord {
  label: string;
  ok: boolean;
  statusCode: number | null;
  messageId: string | null;
  errorMessage: string | null;
}

export interface OneTimeStatusReportRecord {
  id: string;
  generation: number;
  idempotency_key: string | null;
  status: OneTimeReportStatus;
  armed_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  report_summary: string | null;
  delivery_results: StatusReportDeliveryRecord[];
  error_message: string | null;
  updated_at: string;
}

export function isProductionCronRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.VERCEL === "1" &&
    process.env.VERCEL_ENV === "production"
  );
}

/**
 * Formats a concise single-SMS CEnT@HOME status report from discovered upcoming dates.
 * Expects CENT@UNI already excluded by discoverUpcomingCentHomeDates.
 */
export function buildCentHomeStatusReportSms(
  dates: DiscoveredCentHomeDate[]
): string {
  const centHomeDates = dates.filter((d) =>
    d.entries.every((e) => e.format === "CENT@HOME")
  );

  if (centHomeDates.length === 0) {
    return "[CEnT@HOME Status Report] No upcoming CEnT@HOME dates are listed on CISIA. No seats are currently available.";
  }

  const anyAvailable = centHomeDates.some((d) => d.status === "AVAILABLE");
  const header = anyAvailable
    ? "[CEnT@HOME Status Report] CEnT@HOME seats available:"
    : "[CEnT@HOME Status Report] No CEnT@HOME seats are currently available.";

  const lines = centHomeDates.map((item) => {
    const deadline = item.bookingDeadlineIso
      ? formatIsoToDdmmyyyy(item.bookingDeadlineIso)
      : "---";

    if (item.status === "AVAILABLE") {
      const availableUnis = item.entries
        .filter((e) => e.availability === "AVAILABLE")
        .map((e) =>
          e.seatsCount !== null
            ? `${e.university} (${e.seatsCount} seats)`
            : e.university
        );
      const uniText =
        availableUnis.length > 0
          ? availableUnis.join(", ")
          : item.universities.join(", ");
      return `${item.dateDisplay}: AVAILABLE - ${uniText} (deadline ${deadline})`;
    }

    const label = item.status.replace(/_/g, " ");
    return `${item.dateDisplay}: ${label} (deadline ${deadline})`;
  });

  return [header, ...lines].join("\n");
}

export interface StatusReportExecutionResult {
  attempted: boolean;
  reason?: string;
  reportId?: string;
  generation?: number;
  status?: "completed" | "failed";
  sentCount?: number;
  failedCount?: number;
}

/**
 * Sends a single one-time status SMS per active authorized user ONLY when:
 * - triggered by a scheduled cron run (source === "cron")
 * - running in production (unless overridden in automated tests)
 * - an armed generation exists in Supabase and is atomically claimed via RPC
 */
export async function maybeSendOneTimeStatusReport(params: {
  supabase: SupabaseClient;
  discoveredDates: DiscoveredCentHomeDate[];
  source: "cron" | "manual";
  smsSender?: SmsSender;
  isProductionOverride?: boolean;
  nowMs?: number;
}): Promise<StatusReportExecutionResult> {
  const {
    supabase,
    discoveredDates,
    source,
    smsSender = sendAvailabilitySms,
    isProductionOverride,
    nowMs = Date.now(),
  } = params;

  if (source !== "cron") {
    return { attempted: false, reason: "not_cron" };
  }

  const isProd = isProductionOverride ?? isProductionCronRuntime();
  if (!isProd) {
    return { attempted: false, reason: "not_production" };
  }

  const { data: claimedRows, error: claimErr } = await supabase.rpc(
    "claim_next_armed_status_report"
  );

  if (claimErr) {
    console.info("[status-report] claim_unavailable", {
      reason: "table_or_rpc_unavailable",
    });
    return { attempted: false, reason: "rpc_unavailable" };
  }

  const claimed = Array.isArray(claimedRows) ? claimedRows[0] : claimedRows;
  if (!claimed || typeof claimed.id !== "string") {
    return { attempted: false, reason: "not_armed_or_already_completed" };
  }

  const reportId = claimed.id;
  const generation = Number(claimed.generation ?? 1);
  const nowIso = new Date(nowMs).toISOString();
  const reportBody = buildCentHomeStatusReportSms(discoveredDates);

  console.info("[status-report] generated", {
    reportId,
    generation,
    upcomingDatesCount: discoveredDates.length,
    anyAvailable: discoveredDates.some((d) => d.status === "AVAILABLE"),
  });

  try {
    const { data: users, error: usersErr } = await supabase
      .from("authorized_users")
      .select("phone_number, label")
      .eq("is_active", true)
      .order("created_at", { ascending: true });

    if (usersErr) {
      throw new Error(`Failed to query authorized_users: ${usersErr.message}`);
    }

    const seenPhones = new Set<string>();
    const recipients: Array<{ phone: string; label: string }> = [];
    for (const u of users ?? []) {
      const phone = String(u.phone_number || "").trim();
      if (!phone || seenPhones.has(phone)) continue;
      seenPhones.add(phone);
      recipients.push({
        phone,
        label:
          typeof u.label === "string" && u.label.trim()
            ? u.label.trim()
            : `Recipient ${recipients.length + 1}`,
      });
    }

    if (recipients.length === 0) {
      const errMsg = "No active authorized recipients found.";
      console.error("[status-report] delivery_failed", {
        reportId,
        generation,
        error: errMsg,
      });
      await supabase
        .from("one_time_status_reports")
        .update({
          status: "failed",
          completed_at: nowIso,
          report_summary: reportBody,
          delivery_results: [],
          error_message: errMsg,
          updated_at: nowIso,
        })
        .eq("id", reportId);
      return {
        attempted: true,
        reportId,
        generation,
        status: "failed",
        sentCount: 0,
        failedCount: 0,
      };
    }

    const deliveryResults: StatusReportDeliveryRecord[] = [];
    let sentCount = 0;
    let failedCount = 0;

    for (let i = 0; i < recipients.length; i += 1) {
      const recipient = recipients[i];
      const res = await smsSender(recipient.phone, reportBody, {
        suppressRecipientLog: true,
      });

      if (res.ok) {
        sentCount += 1;
        console.info("[status-report] delivery_succeeded", {
          reportId,
          generation,
          recipientIndex: i + 1,
          label: recipient.label,
          statusCode: res.statusCode ?? null,
          requestId: res.messageId,
        });
      } else {
        failedCount += 1;
        console.error("[status-report] delivery_failed", {
          reportId,
          generation,
          recipientIndex: i + 1,
          label: recipient.label,
          statusCode: res.statusCode ?? null,
          error: res.errorMessage,
        });
      }

      deliveryResults.push({
        label: recipient.label,
        ok: res.ok,
        statusCode: res.statusCode ?? null,
        messageId: res.messageId,
        errorMessage: res.errorMessage,
      });
    }

    const finalStatus: "completed" | "failed" =
      failedCount === 0 ? "completed" : "failed";
    const combinedError =
      failedCount > 0
        ? deliveryResults
            .filter((r) => !r.ok)
            .map((r) => `${r.label}: ${r.errorMessage || "Failed"}`)
            .join("; ")
        : null;

    await supabase
      .from("one_time_status_reports")
      .update({
        status: finalStatus,
        completed_at: new Date().toISOString(),
        report_summary: reportBody,
        delivery_results: deliveryResults,
        error_message: combinedError,
        updated_at: new Date().toISOString(),
      })
      .eq("id", reportId);

    return {
      attempted: true,
      reportId,
      generation,
      status: finalStatus,
      sentCount,
      failedCount,
    };
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "Status report execution failed";
    console.error("[status-report] execution_error", {
      reportId,
      generation,
      error: errMsg,
    });
    await supabase
      .from("one_time_status_reports")
      .update({
        status: "failed",
        completed_at: new Date().toISOString(),
        report_summary: reportBody,
        error_message: errMsg,
        updated_at: new Date().toISOString(),
      })
      .eq("id", reportId);
    return {
      attempted: true,
      reportId,
      generation,
      status: "failed",
      sentCount: 0,
      failedCount: 1,
    };
  }
}
