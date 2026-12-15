import type { SupabaseClient } from "@supabase/supabase-js";
import { formatIsoToDdmmyyyy, isWithinMonitoredDateRange } from "./dates";
import { getMonitoringConfig } from "./env";
import { sendAvailabilitySms, type SmsSender } from "./sms";
import type { NotificationStatus } from "./types";

export function buildAlertMessages(targetDateIso: string): [string] {
  const displayDate = formatIsoToDdmmyyyy(targetDateIso);
  return [
    `CEnT@HOME ALERT: January 2027 CEnT@HOME slots are now AVAILABLE for ${displayDate}. Open the official CISIA platform to book immediately.`,
  ];
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeRetryTimestamp(retryCount: number, nowMs: number): string {
  const delayMinutes = Math.min(15 * Math.pow(2, Math.max(0, retryCount - 1)), 120);
  return new Date(nowMs + delayMinutes * 60_000 - 30_000).toISOString();
}

async function refreshEventNotificationStatus(
  supabase: SupabaseClient,
  eventId: string
): Promise<NotificationStatus> {
  const { data: rows } = await supabase
    .from("notification_logs")
    .select("status")
    .eq("availability_event_id", eventId);

  if (!rows || rows.length === 0) {
    await supabase
      .from("availability_events")
      .update({ notification_status: "failed" })
      .eq("id", eventId);
    return "failed";
  }

  const statuses = rows.map((r) => r.status as NotificationStatus);
  let aggregate: NotificationStatus = "failed";

  if (statuses.every((s) => s === "sent")) {
    aggregate = "sent";
  } else if (statuses.some((s) => s === "retry_scheduled" || s === "pending")) {
    aggregate = "retry_scheduled";
  }

  await supabase
    .from("availability_events")
    .update({ notification_status: aggregate })
    .eq("id", eventId);

  return aggregate;
}

interface NotificationLogRow {
  id: string;
  availability_event_id: string;
  recipient_phone: string;
  message_number: number;
  status: NotificationStatus;
  retry_count: number;
}

async function processNotificationRows(params: {
  supabase: SupabaseClient;
  rows: NotificationLogRow[];
  messages: [string];
  smsSender: SmsSender;
  delayMs: number;
  maxRetries: number;
  nowMs: number;
}): Promise<{ sentCount: number; failedCount: number }> {
  const { supabase, rows, messages, smsSender, delayMs, maxRetries, nowMs } = params;
  let sentCount = 0;
  let failedCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.status === "sent" || row.status === "failed") {
      continue;
    }

    const body = messages[0];
    const result = await smsSender(row.recipient_phone, body);

    if (result.ok) {
      sentCount += 1;
      await supabase
        .from("notification_logs")
        .update({
          status: "sent",
          provider_message_id: result.messageId,
          sent_at: new Date().toISOString(),
          error_message: null,
          next_retry_at: null,
        })
        .eq("id", row.id);
    } else {
      failedCount += 1;
      const nextRetryCount = row.retry_count + 1;
      const exhausted = nextRetryCount >= maxRetries;
      await supabase
        .from("notification_logs")
        .update({
          status: exhausted ? "failed" : "retry_scheduled",
          retry_count: nextRetryCount,
          next_retry_at: exhausted
            ? null
            : computeRetryTimestamp(nextRetryCount, nowMs),
          error_message: result.errorMessage,
        })
        .eq("id", row.id);
    }

    if (i < rows.length - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return { sentCount, failedCount };
}

/**
 * Sends exactly ONE SMS per active authorized user for an availability event.
 * Pre-creates idempotent notification_logs rows so retries never duplicate sent messages.
 */
export async function dispatchAlertSequenceForEvent(params: {
  supabase: SupabaseClient;
  eventId: string;
  targetDateIso: string;
  smsSender?: SmsSender;
  delayMs?: number;
  maxRetries?: number;
  nowMs?: number;
}): Promise<{
  aggregateStatus: NotificationStatus;
  sentCount: number;
  failedCount: number;
}> {
  const cfg = getMonitoringConfig();
  const {
    supabase,
    eventId,
    targetDateIso,
    smsSender = sendAvailabilitySms,
    delayMs = cfg.smsSequenceDelayMs,
    maxRetries = cfg.maxSmsRetries,
    nowMs = Date.now(),
  } = params;

  if (!isWithinMonitoredDateRange(targetDateIso)) {
    return { aggregateStatus: "failed", sentCount: 0, failedCount: 0 };
  }

  const { data: users, error: usersErr } = await supabase
    .from("authorized_users")
    .select("phone_number")
    .eq("is_active", true)
    .order("created_at", { ascending: true });

  if (usersErr || !users || users.length === 0) {
    await supabase
      .from("availability_events")
      .update({ notification_status: "failed" })
      .eq("id", eventId);
    return { aggregateStatus: "failed", sentCount: 0, failedCount: 0 };
  }

  const rowsToSeed = users.map((user) => ({
    availability_event_id: eventId,
    recipient_phone: user.phone_number as string,
    message_number: 1,
    status: "pending" as const,
  }));

  await supabase.from("notification_logs").upsert(rowsToSeed, {
    onConflict: "availability_event_id,recipient_phone,message_number",
    ignoreDuplicates: true,
  });

  const { data: pendingRows } = await supabase
    .from("notification_logs")
    .select("id, availability_event_id, recipient_phone, message_number, status, retry_count")
    .eq("availability_event_id", eventId)
    .in("status", ["pending", "retry_scheduled"])
    .order("message_number", { ascending: true })
    .order("recipient_phone", { ascending: true });

  const messages = buildAlertMessages(targetDateIso);
  const { sentCount, failedCount } = await processNotificationRows({
    supabase,
    rows: (pendingRows ?? []) as NotificationLogRow[],
    messages,
    smsSender,
    delayMs,
    maxRetries,
    nowMs,
  });

  const aggregateStatus = await refreshEventNotificationStatus(supabase, eventId);
  return { aggregateStatus, sentCount, failedCount };
}

/**
 * Retries any due notification_logs rows from previous partial/failed SMS runs.
 */
export async function retryDueNotifications(params: {
  supabase: SupabaseClient;
  smsSender?: SmsSender;
  delayMs?: number;
  maxRetries?: number;
  nowMs?: number;
}): Promise<{ retriedEvents: number; sentCount: number; failedCount: number }> {
  const cfg = getMonitoringConfig();
  const {
    supabase,
    smsSender = sendAvailabilitySms,
    delayMs = cfg.smsSequenceDelayMs,
    maxRetries = cfg.maxSmsRetries,
    nowMs = Date.now(),
  } = params;

  const nowIso = new Date(nowMs).toISOString();
  const { data: dueRows, error } = await supabase
    .from("notification_logs")
    .select("id, availability_event_id, recipient_phone, message_number, status, retry_count")
    .eq("status", "retry_scheduled")
    .lte("next_retry_at", nowIso)
    .order("created_at", { ascending: true })
    .limit(30);

  if (error || !dueRows || dueRows.length === 0) {
    return { retriedEvents: 0, sentCount: 0, failedCount: 0 };
  }

  const byEvent = new Map<string, NotificationLogRow[]>();
  for (const row of dueRows as NotificationLogRow[]) {
    const list = byEvent.get(row.availability_event_id) ?? [];
    list.push(row);
    byEvent.set(row.availability_event_id, list);
  }

  let totalSent = 0;
  let totalFailed = 0;

  for (const [eventId, rows] of byEvent.entries()) {
    const { data: eventRow } = await supabase
      .from("availability_events")
      .select("id, monitored_date_id, monitored_dates(date)")
      .eq("id", eventId)
      .maybeSingle();

    const monitoredDatesRel = eventRow?.monitored_dates as
      | { date?: string }
      | { date?: string }[]
      | null
      | undefined;
    const targetDateIso = Array.isArray(monitoredDatesRel)
      ? monitoredDatesRel[0]?.date
      : monitoredDatesRel?.date;

    if (!targetDateIso || !isWithinMonitoredDateRange(targetDateIso)) continue;

    const messages = buildAlertMessages(targetDateIso);
    const res = await processNotificationRows({
      supabase,
      rows,
      messages,
      smsSender,
      delayMs,
      maxRetries,
      nowMs,
    });
    totalSent += res.sentCount;
    totalFailed += res.failedCount;
    await refreshEventNotificationStatus(supabase, eventId);
  }

  return {
    retriedEvents: byEvent.size,
    sentCount: totalSent,
    failedCount: totalFailed,
  };
}
