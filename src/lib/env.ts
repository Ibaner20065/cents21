const DEFAULT_CALENDAR_URL =
  "https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese";

const MIN_SESSION_SECRET_LENGTH = 32;
const MIN_SESSION_SECRET_UNIQUE_CHARS = 10;

function readRequired(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function readInt(name: string, fallback: number, min = 0): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

export function validateSessionSecretStrength(secret: string): void {
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters long.`
    );
  }
  const uniqueChars = new Set(secret).size;
  if (uniqueChars < MIN_SESSION_SECRET_UNIQUE_CHARS) {
    throw new Error(
      "SESSION_SECRET does not meet minimum character diversity requirements."
    );
  }
  const lower = secret.toLowerCase();
  if (
    lower.includes("changeme") ||
    lower.includes("change-me") ||
    lower.includes("placeholder") ||
    lower.includes("your-secret")
  ) {
    throw new Error("SESSION_SECRET must not use a placeholder value.");
  }
}

export function getSupabaseConfig() {
  return {
    url: readRequired("SUPABASE_URL"),
    serviceRoleKey: readRequired("SUPABASE_SERVICE_ROLE_KEY"),
  };
}

export function getFast2SmsConfig() {
  return {
    apiKey: readRequired("FAST2SMS_API_KEY"),
    route: process.env.FAST2SMS_ROUTE?.trim() || "q",
    testMode:
      process.env.FAST2SMS_TEST_MODE === "true" ||
      process.env.SAFE_TEST_MODE === "true",
  };
}

export function getAuthSecrets() {
  const sessionSecret = readRequired("SESSION_SECRET");
  validateSessionSecretStrength(sessionSecret);
  return { sessionSecret };
}

export function getLoginAccessConfig() {
  const accessCode = process.env.ACCESS_CODE?.trim() || null;
  const accessCodeHash = process.env.ACCESS_CODE_HASH?.trim() || null;
  return {
    accessCode,
    accessCodeHash,
    maxFailedAttempts: readInt("LOGIN_MAX_FAILED_ATTEMPTS", 5, 1),
    lockoutSeconds: readInt("LOGIN_LOCKOUT_SECONDS", 900, 60),
    rateLimitWindowSeconds: 900,
    maxRequestsPerWindow: 15,
  };
}

export function getCronSecret(): string {
  return readRequired("CRON_SECRET");
}

export function getAdminPhoneAllowlist(): string[] | null {
  const raw = process.env.ADMIN_PHONE_NUMBERS?.trim();
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

export function getCalendarUrl(): string {
  return process.env.CISIA_CALENDAR_URL?.trim() || DEFAULT_CALENDAR_URL;
}

export function getMonitoringConfig() {
  const checkIntervalSeconds = readInt("CHECK_INTERVAL_SECONDS", 900, 30);
  const smsTestMode =
    process.env.FAST2SMS_TEST_MODE === "true" ||
    process.env.SAFE_TEST_MODE === "true";

  return {
    calendarUrl: getCalendarUrl(),
    smsSequenceDelayMs: readInt("SMS_SEQUENCE_DELAY_MS", 2000, 0),
    maxSmsRetries: readInt("MAX_SMS_RETRIES", 5, 1),
    safeTestMode: smsTestMode,
    checkIntervalSeconds,
    isTestingInterval: checkIntervalSeconds < 900,
  };
}
