"use client";

import type { DashboardDateItem } from "@/lib/dashboard-data";
import type { AvailabilityStatus } from "@/lib/types";

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 60 === 0) {
    const mins = seconds / 60;
    return mins === 1 ? "1 minute" : `${mins} minutes`;
  }
  return `${seconds}s`;
}

function formatAvailabilityLabel(status: AvailabilityStatus): string {
  return status.replace(/_/g, " ");
}

function getAvailabilityBadgeClass(status: AvailabilityStatus): string {
  switch (status) {
    case "AVAILABLE":
      return "border-emerald-400 bg-emerald-100/90 text-emerald-950";
    case "FULLY_BOOKED":
    case "UNAVAILABLE":
      return "border-rose-300 bg-rose-200/80 text-rose-950";
    case "NOT_LISTED":
      return "border-pink-300 bg-pink-100/85 text-rose-900";
    case "UNKNOWN":
    default:
      return "border-amber-300 bg-amber-100/90 text-amber-950";
  }
}

export function DatesList({
  dates,
  emptyHint,
}: {
  dates: DashboardDateItem[];
  emptyHint: string;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-rose-900">
          Upcoming CEnT@HOME Dates ({dates.length})
        </h2>
      </div>

      {dates.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-pink-300 bg-pink-50/80 p-6 text-center text-sm text-rose-900 shadow-sm backdrop-blur-md">
          {emptyHint}
        </div>
      ) : (
        <div className="space-y-3">
          {dates.map((item) => (
            <article
              key={item.id}
              className="rounded-2xl border border-pink-200/90 bg-pink-50/82 p-4 shadow-md shadow-pink-950/10 backdrop-blur-md"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pink-200/80 pb-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-rose-700">
                    Test Date
                  </p>
                  <p className="font-gothic-display text-2xl tracking-wide text-rose-950 tabular-nums">
                    {item.dateDisplay}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center rounded-xl border px-3 py-1 text-xs font-bold tracking-wider ${getAvailabilityBadgeClass(
                    item.status
                  )}`}
                >
                  {formatAvailabilityLabel(item.status)}
                </span>
              </div>

              <dl className="mt-3 grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <dt className="text-xs font-bold uppercase tracking-wider text-rose-700">
                    Universities
                  </dt>
                  <dd className="mt-1">
                    {item.entries.length > 0 ? (
                      <ul className="space-y-1.5">
                        {item.entries.map((entry, idx) => (
                          <li
                            key={`${entry.university}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-pink-200/70 bg-white/65 px-3 py-1.5"
                          >
                            <span className="font-bold text-rose-950">
                              {entry.university}
                            </span>
                            <span className="text-xs text-rose-800">
                              {entry.availability === "AVAILABLE" &&
                              entry.seatsRaw &&
                              entry.seatsRaw !== "---"
                                ? `${entry.seatsRaw} seats • `
                                : ""}
                              {entry.stateRaw}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : item.universities.length > 0 ? (
                      <span className="font-bold text-rose-950">
                        {item.universities.join(", ")}
                      </span>
                    ) : (
                      <span className="text-rose-400">---</span>
                    )}
                  </dd>
                </div>

                <div>
                  <dt className="text-xs font-bold uppercase tracking-wider text-rose-700">
                    Available seats
                  </dt>
                  <dd className="mt-0.5 font-bold text-rose-950">
                    {item.seatsDisplay ?? "---"}
                  </dd>
                </div>

                <div>
                  <dt className="text-xs font-bold uppercase tracking-wider text-rose-700">
                    Booking deadline
                  </dt>
                  <dd className="mt-0.5 font-bold text-rose-950 tabular-nums">
                    {item.bookingDeadlineDisplay ?? "---"}
                  </dd>
                </div>

                <div className="sm:col-span-2">
                  <dt className="text-xs font-bold uppercase tracking-wider text-rose-700">
                    Last checked
                  </dt>
                  <dd className="mt-0.5 font-bold text-rose-950 tabular-nums">
                    {formatTimestamp(item.lastCheckedAt)}
                  </dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
