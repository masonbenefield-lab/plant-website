import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe } from "@/lib/stripe";
import { restoreListingStock } from "@/lib/order-stock";

export const maxDuration = 60;

// How long an unpaid checkout may hold stock before it is released
const EXPIRE_AFTER_MS = 60 * 60 * 1000;
// Give the payment_intent.canceled webhook time to clean up before stepping in
const WEBHOOK_GRACE_SECONDS = 10 * 60;

const admin = createClient<Database>(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Auction orders are excluded: they have their own payment deadline in /api/auctions/close
  const cutoff = new Date(Date.now() - EXPIRE_AFTER_MS).toISOString();
  const { data: orders, error } = await admin
    .from("orders")
    .select("id, listing_id, stripe_payment_intent_id")
    .eq("status", "pending")
    .is("auction_id", null)
    .lt("created_at", cutoff)
    .limit(50);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  let expired = 0;
  let cleanedUp = 0;
  let paidUnconfirmed = 0;

  for (const order of orders ?? []) {
    if (!order.stripe_payment_intent_id) continue;

    try {
      const pi = await getStripe().paymentIntents.retrieve(order.stripe_payment_intent_id);

      if (pi.status === "succeeded") {
        // The buyer paid but the webhook never marked the order — needs a human, never expire it
        console.error(`[ExpirePending] Order ${order.id} is paid in Stripe but still pending`);
        paidUnconfirmed++;
      } else if (pi.status === "canceled") {
        // Canceled earlier but the webhook never cleaned up
        const canceledAt = pi.canceled_at ?? 0;
        if (Date.now() / 1000 - canceledAt < WEBHOOK_GRACE_SECONDS) continue;

        const { data: removed } = await admin
          .from("orders")
          .delete()
          .eq("id", order.id)
          .eq("status", "pending")
          .select("id");
        if (removed?.length && order.listing_id && pi.metadata?.listing_qty) {
          await restoreListingStock(
            admin,
            order.listing_id,
            Number(pi.metadata.listing_qty),
            pi.metadata.inventory_id ?? null
          );
        }
        if (removed?.length) cleanedUp++;
      } else if (pi.status !== "processing") {
        // The payment_intent.canceled webhook deletes the order and restores stock
        await getStripe().paymentIntents.cancel(pi.id);
        expired++;
      }
    } catch (err) {
      console.error(`[ExpirePending] Failed on order ${order.id}:`, err);
    }
  }

  return NextResponse.json({ ok: true, expired, cleanedUp, paidUnconfirmed });
}
