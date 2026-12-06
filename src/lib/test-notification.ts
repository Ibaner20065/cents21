import type { SupabaseClient } from "@supabase/supabase-js";
import { maskPhoneNumber } from "./phone";
import { sendAvailabilitySms, type SmsSender } from "./sms";

export interface TestNotificationDelivery {
  recipient: string;
  ok: boolean;
  statusCode: number | null;
  messageId: string | null;
  errorMessage: string | null;
  testMode: boolean;
  providerResponse: unknown;
}

export async function dispatchManualTestNotification(params: {
  supabase: SupabaseClient;
  targetPhone?: string;
  allUsers?: boolean;
  dryRun?: boolean;
  customMessage?: string;
  smsSender?: SmsSender;
}): Promise<{
  ok: boolean;
  deliveries: TestNotificationDelivery[];
}> {
  const {
    supabase,
    targetPhone,
    allUsers = false,
    dryRun = false,
    customMessage,
    smsSender = sendAvailabilitySms,
  } = params;

  let recipients: string[] = [];
  if (allUsers || !targetPhone) {
    const { data: users, error } = await supabase
      .from("authorized_users")
      .select("phone_number")
      .eq("is_active", true)
      .order("created_at", { ascending: true });

    if (error) {
      throw new Error(`Failed to query authorized_users: ${error.message}`);
    }
    recipients = (users ?? []).map((u) => u.phone_number as string);
  } else {
    recipients = [targetPhone];
  }

  if (recipients.length === 0) {
    return { ok: false, deliveries: [] };
  }

  const body =
    customMessage?.trim() ||
    "[TEST SMS] CEnT@HOME Monitor: This is a manual test message (not a real availability alert).";

  const deliveries: TestNotificationDelivery[] = [];
  for (const phone of recipients) {
    if (dryRun) {
      deliveries.push({
        recipient: maskPhoneNumber(phone),
        ok: true,
        statusCode: 200,
        messageId: `dry-run-${Date.now()}`,
        errorMessage: null,
        testMode: true,
        providerResponse: { dryRun: true },
      });
      continue;
    }

    const res = await smsSender(phone, body);
    deliveries.push({
      recipient: maskPhoneNumber(phone),
      ok: res.ok,
      statusCode: res.statusCode ?? null,
      messageId: res.messageId,
      errorMessage: res.errorMessage,
      testMode: Boolean(res.testMode),
      providerResponse: res.providerResponse ?? null,
    });
  }

  return {
    ok: deliveries.every((d) => d.ok),
    deliveries,
  };
}
