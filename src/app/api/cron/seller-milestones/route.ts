import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendSellerMilestoneEmail, type SellerMilestone } from "@/lib/email";
import { nextSellerMilestone, type SellerProgress } from "@/lib/seller-milestones";

export const maxDuration = 300;

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// Supabase caps a single select at 1000 rows, so page through until a short page.
async function fetchAll<T>(table: string, columns: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return rows;
  }
}

export async function GET(request: Request) {
  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  type ItemRow = { seller_id: string; status: string; created_at: string };
  type OrderRow = { seller_id: string; status: string; shipped_at: string | null };
  type SendRow = { seller_id: string; milestone: SellerMilestone; sent_at: string };
  type ProfileRow = {
    id: string;
    username: string;
    display_name: string | null;
    stripe_onboarded: boolean | null;
    seller_milestone_emails: boolean;
    deleted_at: string | null;
    banned_at: string | null;
  };

  // Any failure here stops the run: without the send history we can't tell who is due.
  let items: ItemRow[], orders: OrderRow[], sends: SendRow[];
  try {
    const [listings, auctions, orderRows, sendRows] = await Promise.all([
      fetchAll<ItemRow>("listings", "seller_id, status, created_at"),
      fetchAll<ItemRow>("auctions", "seller_id, status, created_at"),
      fetchAll<OrderRow>("orders", "seller_id, status, shipped_at"),
      fetchAll<SendRow>("seller_milestone_sends", "seller_id, milestone, sent_at"),
    ]);
    items = [...listings, ...auctions];
    orders = orderRows;
    sends = sendRows;
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  const progress = new Map<string, Omit<SellerProgress, "stripeOnboarded">>();
  const progressFor = (sellerId: string) => {
    let p = progress.get(sellerId);
    if (!p) {
      p = { listingCount: 0, hasActiveListing: false, firstListingAt: null, hasPaidOrder: false, firstShippedAt: null, sent: {} };
      progress.set(sellerId, p);
    }
    return p;
  };

  for (const item of items) {
    const p = progressFor(item.seller_id);
    const createdAt = new Date(item.created_at).getTime();
    p.listingCount++;
    if (item.status === "active") p.hasActiveListing = true;
    if (p.firstListingAt === null || createdAt < p.firstListingAt) p.firstListingAt = createdAt;
  }
  for (const order of orders) {
    if (order.status === "pending") continue;
    const p = progressFor(order.seller_id);
    p.hasPaidOrder = true;
    if (order.shipped_at) {
      const shippedAt = new Date(order.shipped_at).getTime();
      if (p.firstShippedAt === null || shippedAt < p.firstShippedAt) p.firstShippedAt = shippedAt;
    }
  }
  for (const send of sends) {
    if (progress.has(send.seller_id)) progressFor(send.seller_id).sent[send.milestone] = new Date(send.sent_at).getTime();
  }

  const now = Date.now();
  const sellerIds = [...progress.keys()];
  const profiles: ProfileRow[] = [];
  for (let i = 0; i < sellerIds.length; i += 200) {
    const { data, error } = await admin
      .from("profiles")
      .select("id, username, display_name, stripe_onboarded, seller_milestone_emails, deleted_at, banned_at")
      .in("id", sellerIds.slice(i, i + 200));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    profiles.push(...((data ?? []) as ProfileRow[]));
  }

  const sent: Partial<Record<SellerMilestone, number>> = {};
  let failed = 0;

  for (const profile of profiles) {
    // Checked here as well as in the mailer's ban filter, which would drop the send
    // silently and leave it recorded as delivered.
    if (profile.deleted_at || profile.banned_at || !profile.seller_milestone_emails) continue;
    const milestone = nextSellerMilestone(
      { ...progress.get(profile.id)!, stripeOnboarded: !!profile.stripe_onboarded },
      now
    );
    if (!milestone) continue;

    const { data: { user } } = await admin.auth.admin.getUserById(profile.id);
    if (!user?.email) continue;

    // Claim before sending so an overlapping run can't send it twice; release the
    // claim if the send fails so the next run retries.
    const { data: claimed, error: claimError } = await admin
      .from("seller_milestone_sends")
      .upsert({ seller_id: profile.id, milestone }, { onConflict: "seller_id,milestone", ignoreDuplicates: true })
      .select("seller_id");
    if (claimError) {
      failed++;
      continue;
    }
    if (!claimed?.length) continue;

    try {
      await sendSellerMilestoneEmail({
        recipientEmail: user.email,
        milestone,
        username: profile.username,
        displayName: profile.display_name,
        userId: profile.id,
      });
      sent[milestone] = (sent[milestone] ?? 0) + 1;
    } catch {
      failed++;
      await admin.from("seller_milestone_sends").delete().eq("seller_id", profile.id).eq("milestone", milestone);
    }

    // Resend allows about 2 requests a second.
    await new Promise((resolve) => setTimeout(resolve, 600));
  }

  return NextResponse.json({ sellers: profiles.length, sent, failed });
}
