import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedUser,
  isPrivilegedAdmin,
  isValidSameOriginRequest,
  verifySecretHeader,
} from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getCronSecret } from "@/lib/env";
import { checkRateLimit } from "@/lib/rate-limit";
import { ONE_TIME_STATUS_REPORT_ID } from "@/lib/status-report";
import { getSupabaseAdmin } from "@/lib/supabase";

const ARM_COOLDOWN_SECONDS = 900; // 15 minutes durable cooldown between arming actions

const StatusReportActionSchema = z.object({
  action: z.enum(["arm", "disarm", "create_generation"]),
});

function hasValidAdminBearer(request: Request): boolean {
  const auth = request.headers.get("authorization");
  const token =
    auth && auth.startsWith("Bearer ")
      ? auth.slice("Bearer ".length).trim()
      : request.headers.get("x-cron-secret")?.trim() || null;
  if (!token) return false;
  try {
    return verifySecretHeader(token, getCronSecret());
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const isCronAdmin = hasValidAdminBearer(request);
  let userIsAdmin = isCronAdmin;

  if (!isCronAdmin) {
    if (!isValidSameOriginRequest(request)) {
      return NextResponse.json(
        { error: "Invalid request origin." },
        { status: 403 }
      );
    }

    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!isPrivilegedAdmin(user)) {
      return NextResponse.json(
        { error: "Admin authorization required." },
        { status: 403 }
      );
    }
    userIsAdmin = true;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = StatusReportActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: rows, error: readErr } = await supabase
      .from("one_time_status_reports")
      .select("id, generation, status, armed_at, updated_at")
      .order("generation", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(1);

    if (readErr) {
      return NextResponse.json(
        {
          error:
            "Status report hardening tables/columns missing. Run migrations 002 and 003 in Supabase first.",
        },
        { status: 400 }
      );
    }

    const latest = rows?.[0] as
      | { id: string; generation?: number; status: string }
      | undefined;

    if (latest?.status === "in_progress") {
      return NextResponse.json(
        { error: "One-time status report is currently in progress." },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const action = parsed.data.action;

    if (action === "disarm") {
      if (!latest || latest.status !== "armed") {
        return NextResponse.json(
          { error: "No armed status report to disarm." },
          { status: 409 }
        );
      }

      const { error: updateErr } = await supabase
        .from("one_time_status_reports")
        .update({ status: "disarmed", updated_at: nowIso })
        .eq("id", latest.id)
        .eq("status", "armed");

      if (updateErr) {
        return NextResponse.json(
          { error: "Unable to disarm status report." },
          { status: 500 }
        );
      }

      const snapshot = await getDashboardSnapshot(supabase, userIsAdmin);
      return NextResponse.json({ snapshot });
    }

    if (action === "arm") {
      if (latest?.status === "completed") {
        return NextResponse.json(
          {
            error:
              "Completed status reports are terminal and cannot be re-armed. Authorize a new generation instead.",
          },
          { status: 409 }
        );
      }

      if (latest?.status === "armed") {
        return NextResponse.json(
          { error: "A status report is already armed." },
          { status: 409 }
        );
      }

      const cooldown = await checkRateLimit(
        supabase,
        "status_report_arm_cooldown",
        1,
        ARM_COOLDOWN_SECONDS
      );
      if (!cooldown.allowed) {
        return NextResponse.json(
          {
            error: `Status report arming is on cooldown. Wait ${cooldown.retryAfterSeconds}s.`,
            retryAfterSeconds: cooldown.retryAfterSeconds,
          },
          { status: 429 }
        );
      }

      const targetId = latest?.id ?? ONE_TIME_STATUS_REPORT_ID;
      const { error: upsertErr } = await supabase
        .from("one_time_status_reports")
        .upsert(
          {
            id: targetId,
            generation: latest?.generation ?? 1,
            idempotency_key: crypto.randomUUID(),
            status: "armed",
            armed_at: nowIso,
            started_at: null,
            completed_at: null,
            report_summary: null,
            delivery_results: [],
            error_message: null,
            armed_by_label: "admin",
            updated_at: nowIso,
          },
          { onConflict: "id" }
        );

      if (upsertErr) {
        return NextResponse.json(
          { error: "Unable to arm one-time status report." },
          { status: 500 }
        );
      }

      const snapshot = await getDashboardSnapshot(supabase, userIsAdmin);
      return NextResponse.json({ snapshot });
    }

    // action === "create_generation"
    if (latest?.status === "armed") {
      return NextResponse.json(
        { error: "An armed status report generation already exists." },
        { status: 409 }
      );
    }

    const cooldown = await checkRateLimit(
      supabase,
      "status_report_arm_cooldown",
      1,
      ARM_COOLDOWN_SECONDS
    );
    if (!cooldown.allowed) {
      return NextResponse.json(
        {
          error: `Creating a new status report generation is on cooldown. Wait ${cooldown.retryAfterSeconds}s.`,
          retryAfterSeconds: cooldown.retryAfterSeconds,
        },
        { status: 429 }
      );
    }

    const nextGeneration = Number(latest?.generation ?? 1) + 1;
    const newId = `cent_home_status_report_v${nextGeneration}`;
    const { error: insertErr } = await supabase
      .from("one_time_status_reports")
      .insert({
        id: newId,
        generation: nextGeneration,
        idempotency_key: crypto.randomUUID(),
        status: "armed",
        armed_at: nowIso,
        started_at: null,
        completed_at: null,
        report_summary: null,
        delivery_results: [],
        error_message: null,
        armed_by_label: "admin",
        updated_at: nowIso,
      });

    if (insertErr) {
      return NextResponse.json(
        { error: "Unable to create new status report generation." },
        { status: 500 }
      );
    }

    const snapshot = await getDashboardSnapshot(supabase, userIsAdmin);
    return NextResponse.json({ snapshot });
  } catch {
    return NextResponse.json(
      { error: "Unable to update one-time status report." },
      { status: 500 }
    );
  }
}
