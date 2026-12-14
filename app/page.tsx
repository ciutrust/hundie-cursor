import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { landingPathForUserAgent } from "@/lib/mobile-landing";
import { createClient } from "@/lib/supabase/server";

export default async function HomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const headerList = await headers();
  redirect(user ? landingPathForUserAgent(headerList.get("user-agent")) : "/login");
}
