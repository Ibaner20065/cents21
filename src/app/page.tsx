import { redirect } from "next/navigation";
import { PublicMonitorView } from "@/components/PublicMonitorView";
import { getAuthenticatedUser } from "@/lib/auth";
import { getPublicCalendarSnapshot } from "@/lib/dashboard-data";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getAuthenticatedUser();
  if (user) {
    redirect("/dashboard");
  }

  const supabase = getSupabaseAdmin();
  const snapshot = await getPublicCalendarSnapshot(supabase);
  return <PublicMonitorView snapshot={snapshot} />;
}
