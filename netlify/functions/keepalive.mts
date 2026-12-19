import { createClient } from "@supabase/supabase-js";
import { KIT_TAG_TRIAL_EXPIRED, tagSubscriber } from "../../lib/kit";

// Look back a few days so a missed daily run doesn't skip anyone. Re-tagging is
// harmless: Kit returns the existing tag if a subscriber already has it.
const LOOKBACK_DAYS = 3;

// Daily job, two tasks:
// 1. Keep-alive: a tiny Supabase query so the free-tier project never hits 7 days
//    of inactivity and auto-pauses. Unnecessary once Supabase is on Pro.
// 2. Tag expired trials in Kit (capkitbot-trial-expired) — people whose free trial
//    ended without paying or using a coupon — so a win-back sequence can reach them.
//    No event fires when a trial ends, which is why this runs on a schedule.
export default async () => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      console.error("[daily] missing Supabase env vars");
      return new Response("missing env", { status: 500 });
    }

    const supabase = createClient(url, key, { auth: { persistSession: false } });

    const now = new Date();
    const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

    // This query also serves as the keep-alive activity.
    const { data: expired, error } = await supabase
      .from("household_billing")
      .select("household_id, households(owner_user_id)")
      .eq("status", "trialing")
      .is("stripe_subscription_id", null)
      .lt("trial_ends_at", now.toISOString())
      .gte("trial_ends_at", since.toISOString());

    if (error) {
      console.error("[daily] query failed:", error.message);
      return new Response("query failed", { status: 500 });
    }

    let tagged = 0;
    for (const row of expired ?? []) {
      const household = row.households as unknown as { owner_user_id: string } | null;
      if (!household?.owner_user_id) continue;
      const { data, error: userError } = await supabase.auth.admin.getUserById(
        household.owner_user_id
      );
      const email = data?.user?.email;
      if (userError || !email) continue;
      await tagSubscriber(email, KIT_TAG_TRIAL_EXPIRED);
      tagged++;
    }

    console.log(`[daily] ok — tagged ${tagged} expired trial(s)`);
    return new Response("ok");
  } catch (e) {
    console.error("[daily] error:", e);
    return new Response("error", { status: 500 });
  }
};

// Run once a day (UTC). Netlify's scheduled-function cron.
export const config = { schedule: "@daily" };
