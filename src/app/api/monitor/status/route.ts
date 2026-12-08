import { NextResponse } from "next/server";
import { getAuthenticatedUser, isPrivilegedAdmin } from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getSupabaseAdmin } from "@/lib/supabase";

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const snapshot = await getDashboardSnapshot(supabase, isPrivilegedAdmin(user));
    return NextResponse.json({ snapshot });
  } catch {
    return NextResponse.json(
      { error: "Unable to load monitoring status." },
      { status: 500 }
    );
  }
}
