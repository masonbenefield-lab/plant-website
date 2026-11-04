import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

// Returns stock held by a single-listing checkout that never completed.
export async function restoreListingStock(
  supabase: SupabaseClient<Database>,
  listingId: string,
  qty: number,
  inventoryId?: string | null
) {
  const { data: listing } = await supabase
    .from("listings")
    .select("quantity, status")
    .eq("id", listingId)
    .single();
  if (!listing) return;

  await supabase
    .from("listings")
    .update({
      quantity: listing.quantity + qty,
      // Re-activate if the purchase marked it sold_out; leave seller-paused listings alone
      ...(listing.status === "sold_out" ? { status: "active" } : {}),
    })
    .eq("id", listingId);

  if (inventoryId) {
    const { data: inv } = await supabase
      .from("inventory")
      .select("quantity, listing_quantity")
      .eq("id", inventoryId)
      .single();
    if (inv) {
      await supabase
        .from("inventory")
        .update({
          quantity: inv.quantity + qty,
          listing_quantity: Math.max(0, (inv.listing_quantity ?? 0) + qty),
          listing_id: listingId,
        })
        .eq("id", inventoryId);
    }
  }
}
