import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DashboardClient } from "@/components/DashboardClient";
import { getAuthenticatedUser, isPrivilegedAdmin } from "@/lib/auth";
import { getDashboardSnapshot } from "@/lib/dashboard-data";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function DashboardPage() {
  const user = await getAuthenticatedUser();
  if (!user) {
    redirect("/");
  }

  const supabase = getSupabaseAdmin();
  const snapshot = await getDashboardSnapshot(supabase, isPrivilegedAdmin(user));

  return <DashboardClient initialSnapshot={snapshot} />;
}
