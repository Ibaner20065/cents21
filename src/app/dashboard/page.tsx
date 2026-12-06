import { redirect } from "next/navigation";
import { DashboardClient } from "@/components/DashboardClient";
import { getAuthenticatedUser } from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await getAuthenticatedUser();
  if (!user) {
    redirect("/");
  }

  const supabase = getSupabaseAdmin();
  const snapshot = await getDashboardSnapshot(supabase);

  return <DashboardClient initialSnapshot={snapshot} />;
}
