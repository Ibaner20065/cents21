import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedUser,
  isValidSameOriginRequest,
  verifySecretHeader,
} from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getCronSecret } from "@/lib/env";
import { ONE_TIME_STATUS_REPORT_ID } from "@/lib/status-report";
import { getSupabaseAdmin } from "@/lib/supabase";

const ArmSchema = z.object({
  action: z.enum(["arm", "disarm"]),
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
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = ArmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: existing, error: readErr } = await supabase
      .from("one_time_status_reports")
      .select("id, status")
      .eq("id", ONE_TIME_STATUS_REPORT_ID)
      .maybeSingle();

    if (readErr) {
      return NextResponse.json(
        {
          error:
            "Status report table not found. Run supabase/migrations/002_one_time_status_report.sql in Supabase first.",
        },
        { status: 400 }
      );
    }

    if (existing?.status === "in_progress") {
      return NextResponse.json(
        { error: "One-time status report is currently in progress." },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const nextStatus = parsed.data.action === "arm" ? "armed" : "disarmed";

    const { error: upsertErr } = await supabase
      .from("one_time_status_reports")
      .upsert(
        {
          id: ONE_TIME_STATUS_REPORT_ID,
          status: nextStatus,
          ...(nextStatus === "armed"
            ? {
                armed_at: nowIso,
                started_at: null,
                completed_at: null,
                report_summary: null,
                delivery_results: [],
                error_message: null,
              }
            : {}),
          updated_at: nowIso,
        },
        { onConflict: "id" }
      );

    if (upsertErr) {
      return NextResponse.json(
        { error: "Unable to update one-time status report state." },
        { status: 500 }
      );
    }

    const snapshot = await getDashboardSnapshot(supabase);
    return NextResponse.json({ snapshot });
  } catch {
    return NextResponse.json(
      { error: "Unable to update one-time status report." },
      { status: 500 }
    );
  }
}
