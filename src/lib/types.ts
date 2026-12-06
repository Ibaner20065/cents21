export type AvailabilityStatus =
  | "AVAILABLE"
  | "UNAVAILABLE"
  | "FULLY_BOOKED"
  | "NOT_LISTED"
  | "UNKNOWN";

export type MonitoringRunStatus = AvailabilityStatus | "FAILED";

export type MonitoringServiceState = "ACTIVE" | "PAUSED" | "ERROR";

export type NotificationStatus =
  | "pending"
  | "sent"
  | "failed"
  | "retry_scheduled";

export interface ParsedCalendarEntry {
  format: string;
  university: string;
  region: string;
  city: string;
  bookingDeadlineRaw: string;
  bookingDeadlineIso: string | null;
  seatsRaw: string;
  seatsCount: number | null;
  stateRaw: string;
  availability: AvailabilityStatus;
  dateRaw: string;
  dateIso: string;
}

export interface CalendarParseSuccess {
  ok: true;
  entries: ParsedCalendarEntry[];
}

export interface CalendarParseFailure {
  ok: false;
  errorCode: "STRUCTURE_CHANGED" | "INVALID_HTML" | "CHALLENGE_DETECTED";
  errorMessage: string;
}

export type CalendarParseResult = CalendarParseSuccess | CalendarParseFailure;

export interface TargetEvaluationResult {
  status: AvailabilityStatus;
  matchingEntries: ParsedCalendarEntry[];
  primaryEntry: ParsedCalendarEntry | null;
  parseError?: string;
}

export interface DiscoveredCentHomeDate {
  dateIso: string;
  dateDisplay: string;
  status: AvailabilityStatus;
  entries: ParsedCalendarEntry[];
  primaryEntry: ParsedCalendarEntry;
  universities: string[];
  seatsSummary: string | null;
  bookingDeadlineIso: string | null;
  parseError?: string;
}

export interface DiscoveredDatesResult {
  ok: boolean;
  dates: DiscoveredCentHomeDate[];
  errorMessage?: string;
}

export interface CalendarFetchResult {
  ok: boolean;
  statusCode: number | null;
  html: string | null;
  retryAfterSeconds: number | null;
  isRateLimited: boolean;
  isTransientError: boolean;
  errorMessage: string | null;
}

export interface MonitoredDateRecord {
  id: string;
  date: string; // ISO YYYY-MM-DD
  test_type: string;
  is_enabled: boolean;
  current_status: AvailabilityStatus;
  matched_university: string | null;
  matched_seats: string | null;
  matched_booking_deadline: string | null;
  matched_raw_state: string | null;
  matched_entries: ParsedCalendarEntry[];
  last_successful_check: string | null;
  last_checked_at: string | null;
  next_scheduled_check: string | null;
  consecutive_failures: number;
  next_retry_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_at: string;
  updated_at: string;
}
