import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createSupabaseAdmin } from "@supabase/supabase-js";
import { sendSellerMilestoneEmail, SELLER_MILESTONES } from "@/lib/email";

// The sellers who started before the automated emails existed, as of 2026-11-04.
const RECENT_SELLERS = ["pacificrootscollective", "plantxshop"];

// Admin only. Open while logged in:
//   /api/admin/seller-emails                     → sends every version to you, to review
//   /api/admin/seller-emails?send=recent-sellers → sends the one-time check-in to RECENT_SELLERS
// The one-time send records each seller, so opening it again can't email anyone twice.
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: profile } = await supabase
    .from("profiles")
    .select("is_admin, username, display_name")
    .eq("id", user.id)
    .single();

  if (!profile?.is_admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const pause = () => new Promise((resolve) => setTimeout(resolve, 600));

  if (new URL(request.url).searchParams.get("send") !== "recent-sellers") {
    for (const milestone of SELLER_MILESTONES) {
      await sendSellerMilestoneEmail({
        recipientEmail: user.email!,
        milestone,
        username: profile.username ?? "there",
        displayName: profile.display_name,
        userId: user.id,
      });
      await pause();
    }
    return NextResponse.json({ testSentTo: user.email, emails: SELLER_MILESTONES });
  }

  const admin = createSupabaseAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const { data: sellers, error } = await admin
    .from("profiles")
    .select("id, username, display_name, seller_milestone_emails, banned_at")
    .in("username", RECENT_SELLERS)
    .is("deleted_at", null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const results: Record<string, string> = {};
  for (const seller of sellers ?? []) {
    if (seller.banned_at) {
      results[seller.username] = "skipped: banned";
      continue;
    }
    if (!seller.seller_milestone_emails) {
      results[seller.username] = "skipped: turned these emails off";
      continue;
    }
    const { data: { user: account } } = await admin.auth.admin.getUserById(seller.id);
    if (!account?.email) {
      results[seller.username] = "skipped: no email address";
      continue;
    }

    const { data: claimed, error: claimError } = await admin
      .from("seller_milestone_sends")
      .upsert({ seller_id: seller.id, milestone: "recent_checkin" }, { onConflict: "seller_id,milestone", ignoreDuplicates: true })
      .select("seller_id");
    if (claimError) {
      results[seller.username] = `failed: ${claimError.message}`;
      continue;
    }
    if (!claimed?.length) {
      results[seller.username] = "skipped: already sent";
      continue;
    }

    try {
      await sendSellerMilestoneEmail({
        recipientEmail: account.email,
        milestone: "recent_checkin",
        username: seller.username,
        displayName: seller.display_name,
        userId: seller.id,
      });
      results[seller.username] = "sent";
    } catch (e) {
      await admin.from("seller_milestone_sends").delete().eq("seller_id", seller.id).eq("milestone", "recent_checkin");
      results[seller.username] = `failed: ${(e as Error).message}`;
    }
    await pause();
  }

  return NextResponse.json({ results });
}
