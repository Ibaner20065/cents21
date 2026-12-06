import type { CalendarFetchResult } from "./types";

const FETCH_TIMEOUT_MS = 15_000;

function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(60, Number.parseInt(trimmed, 10));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const diffSeconds = Math.ceil((timestamp - Date.now()) / 1000);
    return Math.max(60, diffSeconds);
  }
  return null;
}

export async function fetchCisiaCalendarHtml(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<CalendarFetchResult> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; CEnTMonitor/1.0; +https://vercel.com)",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (response.status === 429) {
      return {
        ok: false,
        statusCode: 429,
        html: null,
        retryAfterSeconds: parseRetryAfterSeconds(
          response.headers.get("retry-after")
        ),
        isRateLimited: true,
        isTransientError: true,
        errorMessage: "CISIA calendar returned HTTP 429 (rate limited).",
      };
    }

    if (response.status >= 500 || response.status === 408) {
      return {
        ok: false,
        statusCode: response.status,
        html: null,
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: true,
        errorMessage: `CISIA calendar returned HTTP ${response.status}.`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status,
        html: null,
        retryAfterSeconds: null,
        isRateLimited: false,
        isTransientError: false,
        errorMessage: `CISIA calendar returned unexpected HTTP ${response.status}.`,
      };
    }

    const html = await response.text();
    return {
      ok: true,
      statusCode: response.status,
      html,
      retryAfterSeconds: null,
      isRateLimited: false,
      isTransientError: false,
      errorMessage: null,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown network error";
    return {
      ok: false,
      statusCode: null,
      html: null,
      retryAfterSeconds: null,
      isRateLimited: false,
      isTransientError: true,
      errorMessage: `Calendar fetch failed: ${message}`,
    };
  }
}
