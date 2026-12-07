import type { SellerMilestone } from "@/lib/email";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SellerProgress {
  stripeOnboarded: boolean;
  listingCount: number;
  hasActiveListing: boolean;
  firstListingAt: number | null;
  hasPaidOrder: boolean;
  firstShippedAt: number | null;
  // Milestone → when it was sent (ms). Existing sellers are seeded by migration 030.
  sent: Partial<Record<SellerMilestone, number>>;
}

// Picks the one email a seller is due right now, or null. Returning a single email keeps
// a seller from getting two in the same run; the next run picks up anything still due.
export function nextSellerMilestone(seller: SellerProgress, now: number): SellerMilestone | null {
  const { sent } = seller;
  const within = (at: number | undefined, days: number) => at !== undefined && now - at < days * DAY_MS;

  if (seller.hasPaidOrder && !sent.first_order) return "first_order";

  if (
    seller.firstShippedAt !== null &&
    !sent.first_shipment &&
    now - seller.firstShippedAt >= 3 * DAY_MS &&
    // Keep the two feedback asks at least a week apart.
    !within(sent.listing_checkin, 7) &&
    !within(sent.recent_checkin, 7)
  ) {
    return "first_shipment";
  }

  // A seller whose first sale beats the cron goes straight to the order emails.
  if (!seller.hasPaidOrder) {
    if (seller.hasActiveListing && seller.stripeOnboarded && !sent.live) return "live";
    // Any listing counts here, even one marked sold out: without Stripe nothing they
    // list can be bought, so they need this nudge whatever its status.
    if (seller.listingCount > 0 && !seller.stripeOnboarded && !sent.live && !sent.almost_live) return "almost_live";

    // One follow-up a week later if they still haven't connected, then never again.
    if (
      seller.listingCount > 0 &&
      !seller.stripeOnboarded &&
      sent.almost_live !== undefined &&
      !sent.stripe_reminder &&
      now - sent.almost_live >= 7 * DAY_MS &&
      !within(sent.listing_checkin, 2)
    ) {
      return "stripe_reminder";
    }
  }

  const startedAt = sent.live ?? sent.almost_live;
  if (
    !sent.listing_checkin &&
    startedAt !== undefined &&
    // Once they've shipped, the first-shipment check-in asks instead.
    seller.firstShippedAt === null &&
    // Someone who lists 16 plants at once shouldn't get two emails back to back.
    !within(startedAt, 2) &&
    // Leave them alone while they're packing their first order.
    !within(sent.first_order, 3) &&
    !within(sent.stripe_reminder, 2) &&
    (seller.listingCount >= 3 ||
      (seller.firstListingAt !== null && now - seller.firstListingAt >= 7 * DAY_MS))
  ) {
    return "listing_checkin";
  }

  return null;
}
