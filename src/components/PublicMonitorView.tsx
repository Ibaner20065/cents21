"use client";

import { useState } from "react";
import type { PublicCalendarSnapshot } from "@/lib/dashboard-data";
import type { MonitoringServiceState } from "@/lib/types";
import { AccessLogin } from "./AccessLogin";
import { DatesList, formatInterval, formatTimestamp } from "./DatesList";

function getMonitoringBadgeClass(status: MonitoringServiceState): string {
  switch (status) {
    case "ACTIVE":
      return "border border-emerald-300 bg-emerald-100/90 text-emerald-900";
    case "PAUSED":
      return "border border-pink-300 bg-pink-200/80 text-rose-900";
    case "ERROR":
      return "border border-rose-400 bg-rose-200/90 text-rose-950";
  }
}

export function PublicMonitorView({
  snapshot,
}: {
  snapshot: PublicCalendarSnapshot;
}) {
  const [showLogin, setShowLogin] = useState(false);

  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl px-4 py-6 sm:py-10">
      <div className="space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-pink-200/90 bg-pink-50/80 p-4 shadow-md shadow-pink-950/10 backdrop-blur-md">
          <div>
            <h1 className="font-gothic-display text-3xl tracking-wide text-rose-950 sm:text-4xl">
              CEnT@HOME Monitor
            </h1>
            <div className="mt-1.5 flex items-center gap-2 text-xs font-bold text-rose-800">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  snapshot.backendOperational ? "bg-emerald-500" : "bg-rose-600"
                }`}
              />
              <span>
                Backend:{" "}
                {snapshot.backendOperational ? "Operational" : "Degraded"}
              </span>
              <span className="text-pink-400">•</span>
              <span>Interval: {formatInterval(snapshot.checkIntervalSeconds)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold tracking-wider ${getMonitoringBadgeClass(
                snapshot.monitoringStatus
              )}`}
            >
              {snapshot.monitoringStatus}
            </span>
            <button
              type="button"
              onClick={() => setShowLogin((prev) => !prev)}
              className="rounded-xl border border-pink-300 bg-rose-600 px-3.5 py-1.5 text-xs font-bold tracking-wide text-pink-50 shadow-sm transition hover:bg-rose-700"
            >
              {showLogin ? "Hide Login" : "Admin Login"}
            </button>
          </div>
        </header>

        {showLogin && (
          <section aria-label="Admin authentication">
            <AccessLogin embedded />
          </section>
        )}

        <section className="grid grid-cols-1 gap-3 rounded-2xl border border-pink-200/90 bg-pink-50/82 p-4 text-sm shadow-md shadow-pink-950/10 backdrop-blur-md sm:grid-cols-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-rose-700">
              Last successful check
            </p>
            <p className="mt-1 font-bold text-rose-950 tabular-nums">
              {formatTimestamp(snapshot.lastSuccessfulCheck)}
            </p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-rose-700">
              Next scheduled check
            </p>
            <p className="mt-1 font-bold text-rose-950 tabular-nums">
              {snapshot.isEnabled
                ? formatTimestamp(snapshot.nextScheduledCheck)
                : "Paused"}
            </p>
          </div>
        </section>

        <DatesList
          dates={snapshot.dates}
          emptyHint="No upcoming CEnT@HOME dates discovered yet. Sign in as an admin to run an immediate check."
        />
      </div>
    </main>
  );
}
