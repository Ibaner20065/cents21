import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  isPrivilegedAdmin,
  isValidSameOriginRequest,
} from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { runMonitoringCheck } from "@/lib/monitoring-engine";
import { getSupabaseAdmin } from "@/lib/supabase";

export async function POST(request: Request) {
  if (!isValidSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const outcome = await runMonitoringCheck({
      supabase,
      source: "manual",
    });
    const snapshot = await getDashboardSnapshot(supabase, isPrivilegedAdmin(user));
    return NextResponse.json({ outcome, snapshot });
  } catch {
    return NextResponse.json(
      { error: "Unable to run calendar check right now." },
      { status: 500 }
    );
  }
}
