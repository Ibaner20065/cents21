"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { DashboardSnapshot } from "@/lib/dashboard-data";
import type { MonitoringServiceState } from "@/lib/types";
import { DatesList, formatInterval, formatTimestamp } from "./DatesList";

interface TestSmsResultState {
  ok: boolean;
  recipient?: string;
  messageId?: string | null;
  statusCode?: number | null;
  errorMessage?: string | null;
  testMode?: boolean;
  providerResponse?: unknown;
}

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

export function DashboardClient({
  initialSnapshot,
}: {
  initialSnapshot: DashboardSnapshot;
}) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(initialSnapshot);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testSmsResult, setTestSmsResult] = useState<TestSmsResultState | null>(
    null
  );

  const isTestModeActive = snapshot.isTestingInterval || snapshot.smsTestMode;

  async function handleCheckNow() {
    setBusyAction("check");
    setActionError(null);
    try {
      const res = await fetch("/api/monitor/check", { method: "POST" });
      if (res.status === 401) {
        router.replace("/");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || "Check failed.");
        return;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } catch {
      setActionError("Network error while checking calendar.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleMonitoring() {
    const nextEnabled = !snapshot.isEnabled;
    setBusyAction("toggle");
    setActionError(null);
    try {
      const res = await fetch("/api/monitor/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.status === 401) {
        router.replace("/");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || "Unable to update monitoring status.");
        return;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } catch {
      setActionError("Network error while updating monitoring status.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSendTestSms() {
    setBusyAction("test-sms");
    setActionError(null);
    setTestSmsResult(null);
    try {
      const res = await fetch("/api/monitor/test-notification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.status === 401) {
        router.replace("/");
        return;
      }
      const data = await res.json();
      const first = Array.isArray(data.deliveries) ? data.deliveries[0] : null;
      if (first) {
        setTestSmsResult({
          ok: Boolean(first.ok),
          recipient: first.recipient,
          messageId: first.messageId,
          statusCode: first.statusCode,
          errorMessage: first.errorMessage || data.error || null,
          testMode: Boolean(first.testMode),
          providerResponse: first.providerResponse ?? null,
        });
      } else {
        setTestSmsResult({
          ok: false,
          errorMessage: data.error || "Failed to send test SMS.",
        });
      }
    } catch {
      setTestSmsResult({
        ok: false,
        errorMessage: "Network error while sending test SMS.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleStatusReport(
    action: "arm" | "disarm" | "create_generation"
  ) {
    setBusyAction("status-report");
    setActionError(null);
    try {
      const res = await fetch("/api/monitor/status-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.status === 401) {
        router.replace("/");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || "Unable to update status report test.");
        return;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } catch {
      setActionError("Network error while updating status report test.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLogout() {
    setBusyAction("logout");
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/");
      router.refresh();
    }
  }

  return (
    <main className="mx-auto min-h-dvh w-full max-w-3xl px-4 py-6 sm:py-10">
      <div className="space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-pink-200/90 bg-pink-50/80 p-4 shadow-md shadow-pink-950/10 backdrop-blur-md">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-gothic-display text-3xl tracking-wide text-rose-950 sm:text-4xl">
                CEnT@HOME Monitor
              </h1>
              {isTestModeActive && (
                <span className="rounded-full border border-amber-300 bg-amber-100/90 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-950">
                  TEST MODE
                </span>
              )}
            </div>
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

          <span
            className={`rounded-full px-3 py-1 text-xs font-bold tracking-wider ${getMonitoringBadgeClass(
              snapshot.monitoringStatus
            )}`}
          >
            {snapshot.monitoringStatus}
          </span>
        </header>

        {isTestModeActive && (
          <div className="rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950 backdrop-blur-md">
            <span className="font-bold">TEST MODE ACTIVE:</span>{" "}
            {snapshot.isTestingInterval
              ? `Checking every ${formatInterval(snapshot.checkIntervalSeconds)}. `
              : ""}
            {snapshot.smsTestMode
              ? "SMS delivery is suppressed (test mode)."
              : "Real SMS alerts remain enabled only for new availability transitions."}
          </div>
        )}

        {(actionError || snapshot.warningMessage || snapshot.notificationWarning) && (
          <div className="space-y-2">
            {actionError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-100/90 px-3.5 py-2.5 text-sm font-bold text-rose-900 backdrop-blur-md"
              >
                {actionError}
              </div>
            )}
            {snapshot.warningMessage && (
              <div className="rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-sm text-amber-950 backdrop-blur-md">
                <p className="font-bold">Calendar check warning</p>
                <p className="mt-0.5 text-xs opacity-90">
                  {snapshot.warningMessage}
                </p>
              </div>
            )}
            {snapshot.notificationWarning && (
              <div className="rounded-xl border border-rose-300 bg-rose-100/90 px-3.5 py-2.5 text-sm font-bold text-rose-900 backdrop-blur-md">
                {snapshot.notificationWarning}
              </div>
            )}
          </div>
        )}

        <section className="grid grid-cols-1 gap-3 rounded-2xl border border-pink-200/90 bg-pink-50/82 p-4 text-sm shadow-md shadow-pink-950/10 backdrop-blur-md sm:grid-cols-3">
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
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-rose-700">
              Last alert
            </p>
            <p className="mt-1 font-bold text-rose-950 tabular-nums">
              {snapshot.lastAlertTimestamp
                ? `${formatTimestamp(snapshot.lastAlertTimestamp)} (${
                    snapshot.lastAlertStatus ?? "unknown"
                  })`
                : "None sent"}
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-2.5 sm:flex-row">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleCheckNow}
            className="flex-1 rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold tracking-wider text-pink-50 shadow-sm transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busyAction === "check" ? "Checking Calendar..." : "Check Now"}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleToggleMonitoring}
            className="flex-1 rounded-xl border border-pink-300 bg-pink-100/85 px-4 py-3 text-sm font-bold tracking-wider text-rose-950 shadow-sm backdrop-blur-md transition hover:bg-pink-200/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busyAction === "toggle"
              ? "Updating..."
              : snapshot.isEnabled
              ? "Pause Monitoring"
              : "Resume Monitoring"}
          </button>

          {snapshot.isAdmin && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleSendTestSms}
              className="flex-1 rounded-xl border border-pink-400 bg-white/80 px-4 py-3 text-sm font-bold tracking-wider text-rose-900 shadow-sm backdrop-blur-md transition hover:bg-pink-100/90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyAction === "test-sms" ? "Sending Test SMS..." : "Send Test SMS"}
            </button>
          )}

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleLogout}
            className="rounded-xl border border-pink-300/80 bg-pink-50/75 px-4 py-3 text-sm font-bold tracking-wider text-rose-800 backdrop-blur-md transition hover:bg-pink-100 disabled:opacity-60"
          >
            {busyAction === "logout" ? "Logging out..." : "Logout"}
          </button>
        </section>

        {testSmsResult && (
          <section
            className={`rounded-2xl border p-4 text-xs backdrop-blur-md ${
              testSmsResult.ok
                ? "border-emerald-300 bg-emerald-50/90 text-emerald-950"
                : "border-rose-300 bg-rose-100/90 text-rose-950"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold">
                {testSmsResult.ok
                  ? testSmsResult.testMode
                    ? "Test SMS simulated (SMS test mode active)"
                    : "Test SMS accepted by Fast2SMS"
                  : "Test SMS failed"}
              </p>
              {testSmsResult.recipient && (
                <span className="font-mono text-[11px] opacity-80">
                  To: {testSmsResult.recipient}
                </span>
              )}
            </div>
            {testSmsResult.errorMessage && (
              <p className="mt-1.5 font-bold">
                Reason: {testSmsResult.errorMessage}
              </p>
            )}
            {testSmsResult.messageId && (
              <p className="mt-1 opacity-85">
                Request ID:{" "}
                <span className="font-mono">{testSmsResult.messageId}</span>
              </p>
            )}
            {testSmsResult.providerResponse !== undefined &&
              testSmsResult.providerResponse !== null && (
                <pre className="mt-2 overflow-x-auto rounded-lg bg-black/5 p-2.5 font-mono text-[11px]">
                  {JSON.stringify(testSmsResult.providerResponse, null, 2)}
                </pre>
              )}
          </section>
        )}

        <section className="rounded-2xl border border-pink-200/90 bg-pink-50/82 p-4 text-xs shadow-md shadow-pink-950/10 backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-bold uppercase tracking-wider text-rose-700">
                One-Time Scheduled Cron Status SMS
              </p>
              <p className="mt-1 text-rose-900">
                State:{" "}
                <span className="font-bold uppercase">
                  {snapshot.oneTimeStatusReport.status.replace(/_/g, " ")}
                </span>
                {snapshot.oneTimeStatusReport.completedAt
                  ? ` • Completed ${formatTimestamp(
                      snapshot.oneTimeStatusReport.completedAt
                    )}`
                  : snapshot.oneTimeStatusReport.armedAt
                  ? ` • Armed ${formatTimestamp(
                      snapshot.oneTimeStatusReport.armedAt
                    )}`
                  : ""}
              </p>
            </div>

            {!snapshot.isAdmin ? (
              <span className="rounded-lg bg-pink-100 px-2.5 py-1 font-bold text-rose-800">
                Admin role required
              </span>
            ) : snapshot.oneTimeStatusReport.migrationApplied ? (
              snapshot.oneTimeStatusReport.status === "armed" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleToggleStatusReport("disarm")}
                  className="rounded-xl border border-pink-300 bg-white/85 px-3 py-2 text-xs font-bold text-rose-900 transition hover:bg-pink-100 disabled:opacity-60"
                >
                  {busyAction === "status-report" ? "Updating..." : "Disarm"}
                </button>
              ) : snapshot.oneTimeStatusReport.status === "completed" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleToggleStatusReport("create_generation")}
                  className="rounded-xl border border-rose-400 bg-white/85 px-3 py-2 text-xs font-bold text-rose-900 transition hover:bg-pink-100 disabled:opacity-60"
                >
                  {busyAction === "status-report"
                    ? "Creating..."
                    : "New Status SMS Generation"}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    busyAction !== null ||
                    snapshot.oneTimeStatusReport.status === "in_progress"
                  }
                  onClick={() => handleToggleStatusReport("arm")}
                  className="rounded-xl bg-rose-600 px-3 py-2 text-xs font-bold text-pink-50 transition hover:bg-rose-700 disabled:opacity-60"
                >
                  {busyAction === "status-report"
                    ? "Arming..."
                    : "Arm Next Cron Status SMS"}
                </button>
              )
            ) : (
              <span className="rounded-lg bg-amber-100 px-2.5 py-1 font-bold text-amber-950">
                Run migrations 002 &amp; 003 in Supabase first
              </span>
            )}
          </div>

          {snapshot.oneTimeStatusReport.errorMessage && (
            <p className="mt-2 font-bold text-rose-900">
              Error: {snapshot.oneTimeStatusReport.errorMessage}
            </p>
          )}

          {snapshot.oneTimeStatusReport.deliveryResults.length > 0 && (
            <ul className="mt-2 space-y-1">
              {snapshot.oneTimeStatusReport.deliveryResults.map((res, idx) => (
                <li
                  key={`${res.label}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/70 px-2.5 py-1.5 text-rose-950"
                >
                  <span className="font-bold">{res.label}</span>
                  <span>
                    {res.ok
                      ? `Sent (${res.messageId ?? "ok"})`
                      : `Failed: ${res.errorMessage ?? "unknown error"}`}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {snapshot.oneTimeStatusReport.reportSummary && (
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-lg bg-white/70 p-2.5 font-mono text-[11px] text-rose-950">
              {snapshot.oneTimeStatusReport.reportSummary}
            </pre>
          )}
        </section>

        <DatesList
          dates={snapshot.dates}
          emptyHint='No upcoming CEnT@HOME dates discovered yet. Tap "Check Now" to scan the CISIA calendar.'
        />
      </div>
    </main>
  );
}
