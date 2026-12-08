import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedUser,
  isPrivilegedAdmin,
  isValidSameOriginRequest,
} from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getMonitoringConfig } from "@/lib/env";
import { getSupabaseAdmin } from "@/lib/supabase";

const ToggleSchema = z.object({
  enabled: z.boolean(),
});

export async function POST(request: Request) {
  if (!isValidSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = ToggleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid enabled flag." }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const cfg = getMonitoringConfig();

    const { data: rows } = await supabase.from("monitored_dates").select("id");
    const ids = (rows ?? []).map((r) => r.id as string);

    if (ids.length > 0) {
      await supabase
        .from("monitored_dates")
        .update({
          is_enabled: parsed.data.enabled,
          ...(parsed.data.enabled
            ? {
                next_scheduled_check: new Date(
                  Date.now() + cfg.checkIntervalSeconds * 1000
                ).toISOString(),
              }
            : {}),
        })
        .in("id", ids);
    }

    const snapshot = await getDashboardSnapshot(supabase, isPrivilegedAdmin(user));
    return NextResponse.json({ snapshot });
  } catch {
    return NextResponse.json(
      { error: "Unable to update monitoring state." },
      { status: 500 }
    );
  }
}
