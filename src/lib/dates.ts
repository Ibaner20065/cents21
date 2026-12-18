const DDMMYYYY_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTH_ABBR_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export const MONITORED_DATE_START_ISO = "2027-01-10";
export const MONITORED_DATE_END_ISO = "2027-01-31";

/**
 * Returns true only for exam dates from 10/01/2027 through 31/01/2027 (inclusive).
 */
export function isWithinMonitoredDateRange(dateIso: string): boolean {
  return (
    ISO_DATE_RE.test(dateIso) &&
    dateIso >= MONITORED_DATE_START_ISO &&
    dateIso <= MONITORED_DATE_END_ISO
  );
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Strictly converts CISIA DD/MM/YYYY strings to ISO 8601 (YYYY-MM-DD).
 * Returns null for ambiguous or invalid dates.
 */
export function parseDdmmyyyyToIso(raw: string): string | null {
  const trimmed = raw.trim();
  const match = DDMMYYYY_RE.exec(trimmed);
  if (!match) return null;

  const day = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const year = Number.parseInt(match[3], 10);

  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }

  return `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Validates and normalizes either YYYY-MM-DD or DD/MM/YYYY input to ISO 8601 (YYYY-MM-DD).
 */
export function parseFlexibleInputDateToIso(raw: string): string | null {
  const trimmed = raw.trim();
  const isoMatch = ISO_DATE_RE.exec(trimmed);
  if (isoMatch) {
    const year = Number.parseInt(isoMatch[1], 10);
    const month = Number.parseInt(isoMatch[2], 10);
    const day = Number.parseInt(isoMatch[3], 10);
    return isValidCalendarDate(year, month, day) ? trimmed : null;
  }
  return parseDdmmyyyyToIso(trimmed);
}

/**
 * Formats an ISO 8601 date (YYYY-MM-DD) into CISIA's DD/MM/YYYY format.
 */
export function formatIsoToDdmmyyyy(isoDate: string): string {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Formats an ISO 8601 date (YYYY-MM-DD) into "DD MMM" format (e.g. "12 Jan").
 */
export function formatIsoToDdMmm(isoDate: string): string {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (!isValidCalendarDate(year, month, day)) {
    return isoDate;
  }
  return `${match[3]} ${MONTH_ABBR_EN[month - 1]}`;
}

/**
 * Returns today's ISO 8601 date (YYYY-MM-DD) in Europe/Rome timezone (CISIA CET/CEST).
 */
export function getTodayIsoRome(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowMs));
}
