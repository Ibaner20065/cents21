import { getFast2SmsConfig } from "./env";
import { formatPhoneForFast2Sms, maskPhoneNumber } from "./phone";

export const FAST2SMS_ENDPOINT = "https://www.fast2sms.com/dev/bulkV2";
const FAST2SMS_TIMEOUT_MS = 10_000;

export interface SmsSendResult {
  ok: boolean;
  messageId: string | null;
  errorMessage: string | null;
  statusCode?: number | null;
  testMode?: boolean;
  providerResponse?: unknown;
}

export interface SmsSendOptions {
  suppressRecipientLog?: boolean;
}

export type SmsSender = (
  to: string,
  body: string,
  options?: SmsSendOptions
) => Promise<SmsSendResult>;

interface Fast2SmsApiResponse {
  return?: boolean;
  request_id?: string;
  message?: string | string[];
  status_code?: number;
}

function sanitizeProviderMessage(msg: string | string[] | undefined): string {
  if (Array.isArray(msg)) {
    return msg.map((part) => String(part)).join("; ");
  }
  if (typeof msg === "string" && msg.trim()) {
    return msg.trim();
  }
  return "Unknown Fast2SMS response";
}

export function createFast2SmsSender(
  fetchImpl: typeof fetch = fetch
): SmsSender {
  return async (
    to: string,
    body: string,
    options?: SmsSendOptions
  ): Promise<SmsSendResult> => {
    const { testMode } = getFast2SmsConfigSafe();
    const formattedNumber = formatPhoneForFast2Sms(to);
    const recipientLogValue = options?.suppressRecipientLog
      ? "redacted"
      : maskPhoneNumber(to);

    if (!formattedNumber) {
      const errMsg =
        "Phone number is not a valid 10-digit Indian mobile number for Fast2SMS.";
      console.error("[fast2sms] invalid_recipient", {
        recipient: recipientLogValue,
        error: errMsg,
      });
      return {
        ok: false,
        messageId: null,
        errorMessage: errMsg,
        statusCode: null,
        providerResponse: null,
      };
    }

    if (testMode) {
      const route = process.env.FAST2SMS_ROUTE?.trim() || "q";
      const messageId = `test-fast2sms-${Date.now()}`;
      const mockResp = {
        testMode: true,
        route,
        message: "Suppressed because FAST2SMS_TEST_MODE or SAFE_TEST_MODE is true.",
      };
      console.info("[fast2sms] test_mode_skipped", {
        recipient: recipientLogValue,
        route,
        messageId,
      });
      return {
        ok: true,
        messageId,
        errorMessage: null,
        statusCode: 200,
        testMode: true,
        providerResponse: mockResp,
      };
    }

    let apiKey: string;
    let route: string;
    try {
      const cfg = getFast2SmsConfig();
      apiKey = cfg.apiKey;
      route = cfg.route;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Fast2SMS configuration error";
      console.error("[fast2sms] config_error", { error: message });
      return {
        ok: false,
        messageId: null,
        errorMessage: message,
        statusCode: null,
        providerResponse: null,
      };
    }

    try {
      const response = await fetchImpl(FAST2SMS_ENDPOINT, {
        method: "POST",
        headers: {
          authorization: apiKey,
          "Content-Type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          route,
          message: body,
          numbers: formattedNumber,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(FAST2SMS_TIMEOUT_MS),
      });

      let payload: Fast2SmsApiResponse | null = null;
      let rawText = "";
      try {
        rawText = await response.text();
        payload = rawText ? (JSON.parse(rawText) as Fast2SmsApiResponse) : null;
      } catch {
        payload = null;
      }

      const safeProviderPayload = payload ?? (rawText ? { raw: rawText.slice(0, 300) } : null);

      if (response.ok && payload?.return === true) {
        const messageId = payload.request_id || `fast2sms-${Date.now()}`;
        console.info("[fast2sms] delivery_succeeded", {
          recipient: recipientLogValue,
          httpStatus: response.status,
          route,
          requestId: messageId,
          providerMessage: sanitizeProviderMessage(payload.message),
        });
        return {
          ok: true,
          messageId,
          errorMessage: null,
          statusCode: response.status,
          providerResponse: safeProviderPayload,
        };
      }

      const providerDetail = payload
        ? sanitizeProviderMessage(payload.message)
        : rawText.slice(0, 200) || `HTTP ${response.status}`;
      const errorMessage = `Fast2SMS error (${response.status}): ${providerDetail}`;

      console.error("[fast2sms] delivery_failed", {
        recipient: recipientLogValue,
        httpStatus: response.status,
        route,
        providerStatusCode: payload?.status_code ?? null,
        error: providerDetail,
      });

      return {
        ok: false,
        messageId: null,
        errorMessage,
        statusCode: response.status,
        providerResponse: safeProviderPayload,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Fast2SMS network error";
      console.error("[fast2sms] request_exception", {
        recipient: recipientLogValue,
        error: message,
      });
      return {
        ok: false,
        messageId: null,
        errorMessage: message,
        statusCode: null,
        providerResponse: null,
      };
    }
  };
}

function getFast2SmsConfigSafe(): { testMode: boolean } {
  return {
    testMode:
      process.env.FAST2SMS_TEST_MODE === "true" ||
      process.env.SAFE_TEST_MODE === "true",
  };
}

export const sendAvailabilitySms: SmsSender = createFast2SmsSender();
