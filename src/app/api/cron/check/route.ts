import { NextResponse } from "next/server";
import { verifySecretHeader } from "@/lib/auth";
import { getCronSecret } from "@/lib/env";
import { runMonitoringCheck } from "@/lib/monitoring-engine";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

function extractCronToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth && auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim();
  }
  return request.headers.get("x-cron-secret")?.trim() || null;
}

async function handleCron(request: Request) {
  let expectedSecret: string;
  try {
    expectedSecret = getCronSecret();
  } catch {
    return NextResponse.json(
      { error: "Server cron secret is not configured." },
      { status: 500 }
    );
  }

  const provided = extractCronToken(request);
  if (!verifySecretHeader(provided, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const outcome = await runMonitoringCheck({
      supabase,
      source: "cron",
    });

    return NextResponse.json(
      {
        ok: outcome.ok,
        skipped: outcome.skipped ?? false,
        reason: outcome.reason ?? null,
        status: outcome.status ?? null,
        discoveredCount: outcome.discoveredCount ?? 0,
        transitionsTriggered: outcome.transitionsTriggered ?? 0,
        statusReportAttempted: outcome.statusReport?.attempted ?? false,
        statusReportStatus: outcome.statusReport?.status ?? null,
      },
      { status: outcome.ok ? 200 : 503 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Monitoring execution failed." },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return handleCron(request);
}

export async function POST(request: Request) {
  return handleCron(request);
}
