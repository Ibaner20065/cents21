import * as cheerio from "cheerio";
import {
  formatIsoToDdmmyyyy,
  isWithinMonitoredDateRange,
  parseDdmmyyyyToIso,
} from "./dates";
import type {
  AvailabilityStatus,
  CalendarParseResult,
  DiscoveredCentHomeDate,
  DiscoveredDatesResult,
  ParsedCalendarEntry,
  TargetEvaluationResult,
} from "./types";

const REQUIRED_HEADERS = [
  "FORMAT",
  "UNIVERSITY",
  "BOOKINGS DEADLINE",
  "SEATS",
  "STATE",
  "DATE",
] as const;

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeUpper(value: string): string {
  return normalizeText(value).toUpperCase();
}

function looksLikeBotChallenge(html: string): boolean {
  const sample = html.slice(0, 6000).toLowerCase();
  return (
    sample.includes("cf-challenge") ||
    (sample.includes("challenge-platform") && !sample.includes("<table")) ||
    sample.includes("<title>just a moment") ||
    sample.includes("attention required! | cloudflare") ||
    sample.includes("verify you are human")
  );
}

/**
 * Conservative state classification for CISIA calendar rows.
 * Negative/unavailable terms are evaluated before positive terms so phrases like
 * "NOT LONGER AVAILABLE" can never match as available.
 */
export function classifyRowState(
  stateRaw: string,
  seatsCount: number | null
): AvailabilityStatus {
  const normalized = normalizeUpper(stateRaw);
  if (!normalized) return "UNKNOWN";

  if (
    normalized.includes("NOT LONGER AVAILABLE") ||
    normalized.includes("FULLY BOOKED") ||
    normalized.includes("NO SEATS AVAILABLE") ||
    normalized.includes("SEATS EXHAUSTED")
  ) {
    return "FULLY_BOOKED";
  }

  if (
    normalized.includes("CLOSED BOOKINGS") ||
    normalized.includes("BOOKINGS CLOSED") ||
    normalized.includes("UNAVAILABLE") ||
    normalized.includes("NOT AVAILABLE") ||
    normalized === "CLOSED"
  ) {
    return "UNAVAILABLE";
  }

  const hasNegation =
    /\b(NOT|NO|LONGER|UNAVAILABLE|CLOSED|FULL|FULLY|EXHAUSTED|NONE|DISABLED)\b/.test(
      normalized
    );

  if (hasNegation) {
    return "UNKNOWN";
  }

  const isExplicitlyAvailable =
    normalized === "AVAILABLE SEATS" ||
    normalized.includes("AVAILABLE SEATS") ||
    normalized === "AVAILABLE" ||
    normalized.includes("SEATS AVAILABLE") ||
    normalized.includes("OPEN FOR BOOKING");

  if (!isExplicitlyAvailable) {
    return "UNKNOWN";
  }

  // If CISIA explicitly reports 0 seats, treat conservatively as fully booked.
  if (seatsCount !== null && seatsCount <= 0) {
    return "FULLY_BOOKED";
  }

  return "AVAILABLE";
}

function parseSeatsCount(seatsRaw: string): number | null {
  const cleaned = normalizeText(seatsRaw);
  if (/^\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  return null;
}

/**
 * Parses CISIA's server-rendered calendario.php HTML table (#calendario).
 * Tolerates CISIA's unclosed <tbody> quirk via cheerio's HTML5 parser.
 */
export function parseCisiaCalendarHtml(html: string): CalendarParseResult {
  if (!html || typeof html !== "string" || html.trim().length < 50) {
    return {
      ok: false,
      errorCode: "INVALID_HTML",
      errorMessage: "Calendar response body was empty or unexpectedly short.",
    };
  }

  if (looksLikeBotChallenge(html)) {
    return {
      ok: false,
      errorCode: "CHALLENGE_DETECTED",
      errorMessage: "Anti-bot or Cloudflare challenge page detected.",
    };
  }

  const $ = cheerio.load(html);
  const table = $("table#calendario").first();
  if (table.length === 0) {
    return {
      ok: false,
      errorCode: "STRUCTURE_CHANGED",
      errorMessage: "Expected table#calendario element was not found in HTML.",
    };
  }

  const headerCells = table.find("thead tr th");
  if (headerCells.length === 0) {
    return {
      ok: false,
      errorCode: "STRUCTURE_CHANGED",
      errorMessage: "Expected table#calendario thead header cells were missing.",
    };
  }

  const colIndex = new Map<string, number>();
  headerCells.each((idx, el) => {
    colIndex.set(normalizeUpper($(el).text()), idx);
  });

  for (const required of REQUIRED_HEADERS) {
    if (!colIndex.has(required)) {
      return {
        ok: false,
        errorCode: "STRUCTURE_CHANGED",
        errorMessage: `Missing expected calendar column header: ${required}`,
      };
    }
  }

  const idxFormat = colIndex.get("FORMAT")!;
  const idxUniversity = colIndex.get("UNIVERSITY")!;
  const idxRegion = colIndex.get("REGION / FOREIGN COUNTRY");
  const idxCity = colIndex.get("CITY");
  const idxDeadline = colIndex.get("BOOKINGS DEADLINE")!;
  const idxSeats = colIndex.get("SEATS")!;
  const idxState = colIndex.get("STATE")!;
  const idxDate = colIndex.get("DATE")!;

  const entries: ParsedCalendarEntry[] = [];
  const dataRows = table.find("tr").filter((_, tr) => $(tr).find("td").length > 0);

  let invalidCentHomeDate = false;

  dataRows.each((_, tr) => {
    const cells = $(tr).find("td");
    if (cells.length < REQUIRED_HEADERS.length) {
      return;
    }

    const cellText = (i: number | undefined): string =>
      i !== undefined && i < cells.length ? normalizeText(cells.eq(i).text()) : "";

    const format = normalizeUpper(cellText(idxFormat));
    const university = cellText(idxUniversity);
    const region = cellText(idxRegion);
    const city = cellText(idxCity);
    const bookingDeadlineRaw = cellText(idxDeadline);
    const seatsRaw = cellText(idxSeats);
    const stateRaw = cellText(idxState);
    const dateRaw = cellText(idxDate);

    const dateIso = parseDdmmyyyyToIso(dateRaw);
    if (!dateIso) {
      if (format === "CENT@HOME") {
        invalidCentHomeDate = true;
      }
      return;
    }

    const seatsCount = parseSeatsCount(seatsRaw);
    const availability = classifyRowState(stateRaw, seatsCount);

    entries.push({
      format,
      university,
      region,
      city,
      bookingDeadlineRaw,
      bookingDeadlineIso: parseDdmmyyyyToIso(bookingDeadlineRaw),
      seatsRaw,
      seatsCount,
      stateRaw,
      availability,
      dateRaw,
      dateIso,
    });
  });

  if (invalidCentHomeDate) {
    return {
      ok: false,
      errorCode: "STRUCTURE_CHANGED",
      errorMessage: "Encountered CENT@HOME row with unparseable DATE cell.",
    };
  }

  return {
    ok: true,
    entries,
  };
}

function summarizeDateGroup(
  dateIso: string,
  entries: ParsedCalendarEntry[]
): DiscoveredCentHomeDate {
  const availableEntries = entries.filter(
    (entry) => entry.availability === "AVAILABLE"
  );

  let status: AvailabilityStatus;
  let primaryEntry: ParsedCalendarEntry;
  let parseError: string | undefined;

  if (availableEntries.length > 0) {
    const sorted = [...availableEntries].sort(
      (a, b) => (b.seatsCount ?? -1) - (a.seatsCount ?? -1)
    );
    status = "AVAILABLE";
    primaryEntry = sorted[0];
  } else if (entries.some((entry) => entry.availability === "UNKNOWN")) {
    const unknownEntry = entries.find(
      (entry) => entry.availability === "UNKNOWN"
    )!;
    status = "UNKNOWN";
    primaryEntry = unknownEntry;
    parseError = `Unrecognized CISIA state: "${unknownEntry.stateRaw}"`;
  } else if (entries.every((entry) => entry.availability === "FULLY_BOOKED")) {
    status = "FULLY_BOOKED";
    primaryEntry = entries[0];
  } else {
    status = "UNAVAILABLE";
    primaryEntry = entries[0];
  }

  const universities = Array.from(
    new Set(entries.map((e) => e.university).filter(Boolean))
  );

  const numericSeats = availableEntries
    .map((e) => e.seatsCount)
    .filter((n): n is number => n !== null);
  const seatsSummary =
    numericSeats.length > 0
      ? String(numericSeats.reduce((acc, n) => acc + n, 0))
      : primaryEntry.seatsRaw && primaryEntry.seatsRaw !== "---"
      ? primaryEntry.seatsRaw
      : null;

  const deadlines = entries
    .map((e) => e.bookingDeadlineIso)
    .filter((d): d is string => Boolean(d))
    .sort((a, b) => a.localeCompare(b));

  return {
    dateIso,
    dateDisplay: formatIsoToDdmmyyyy(dateIso),
    status,
    entries,
    primaryEntry,
    universities,
    seatsSummary,
    bookingDeadlineIso: deadlines[0] ?? primaryEntry.bookingDeadlineIso,
    parseError,
  };
}

/**
 * Discovers upcoming CENT@HOME dates within the configured 10/01/2027–31/01/2027
 * window from the parsed calendar, excluding CENT@UNI and any dates outside the window,
 * grouped by date and sorted chronologically (nearest first).
 */
export function discoverUpcomingCentHomeDates(
  parseResult: CalendarParseResult,
  todayIso: string
): DiscoveredDatesResult {
  if (!parseResult.ok) {
    return {
      ok: false,
      dates: [],
      errorMessage: parseResult.errorMessage,
    };
  }

  const grouped = new Map<string, ParsedCalendarEntry[]>();
  for (const entry of parseResult.entries) {
    if (entry.format !== "CENT@HOME") continue;
    if (!isWithinMonitoredDateRange(entry.dateIso)) continue;
    if (entry.dateIso < todayIso) continue;
    const list = grouped.get(entry.dateIso) ?? [];
    list.push(entry);
    grouped.set(entry.dateIso, list);
  }

  const sortedDateKeys = Array.from(grouped.keys()).sort((a, b) =>
    a.localeCompare(b)
  );

  const dates = sortedDateKeys.map((dateIso) =>
    summarizeDateGroup(dateIso, grouped.get(dateIso)!)
  );

  return {
    ok: true,
    dates,
  };
}

/**
 * Evaluates availability strictly for CENT@HOME rows matching targetDateIso on the DATE column.
 * Never evaluates CENT@UNI rows and never matches against BOOKINGS DEADLINE.
 */
export function evaluateTargetDateAvailability(
  parseResult: CalendarParseResult,
  targetDateIso: string
): TargetEvaluationResult {
  if (!parseResult.ok) {
    return {
      status: "UNKNOWN",
      matchingEntries: [],
      primaryEntry: null,
      parseError: parseResult.errorMessage,
    };
  }

  const matchingEntries = parseResult.entries.filter(
    (entry) => entry.format === "CENT@HOME" && entry.dateIso === targetDateIso
  );

  if (matchingEntries.length === 0) {
    return {
      status: "NOT_LISTED",
      matchingEntries: [],
      primaryEntry: null,
    };
  }

  const summary = summarizeDateGroup(targetDateIso, matchingEntries);
  return {
    status: summary.status,
    matchingEntries,
    primaryEntry: summary.primaryEntry,
    parseError: summary.parseError,
  };
}
