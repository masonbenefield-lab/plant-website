import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { BroadcastClient } from "./broadcast-client";

export const dynamic = "force-dynamic";

// Pre-filled with the September 2026 announcement: August winner + new giveaway
// (Pakistan Mulberry, entries close 9/30 11:59pm CT). Editable before sending.
const SEPTEMBER_DRAFT = {
  subject: "We picked August's winner — and September's tree is live 🌿",
  heading: "August's Winner — and September's Prize",
  subheading: "Free to enter — closes September 30th",
  bodyMarkdown: `Congratulations to **@elgatodiablo**, who won August's Panache Tiger Fig Tree. It's headed to their door.

That's three months of real winners now, and you can see every one of them on the giveaway page. We say that because "monthly giveaway" usually means nothing — ours has a name attached to it every single month.

## This month: a Pakistan Mulberry

September's prize is a **Pakistan Mulberry**, and it's a genuinely unusual tree. The berries grow three to five inches long — not a typo — and taste like a cross between raspberry, blackberry, and fig. Sweet, low-acid, and almost impossible to find in a store, because a berry that size and that soft doesn't survive shipping.

It's fast-growing and ripens in waves from late spring through mid-summer, so one tree keeps producing for months rather than dumping everything in a single week.

Entering is free and takes about ten seconds — sign in and press the button below. **Entries close September 30th at 11:59pm CT**, and we ship the tree free to whoever wins.

Worth knowing: 41 people entered last month. Those are far better odds than any giveaway you'll scroll past today.

---

### While you're here — what are you growing?

If you haven't put your plants into My Garden yet, it's worth ten minutes. Tell Plantet what you're growing and it remembers the rest — when to water each one, when to feed it, when it's overdue. It's free, there's no limit on how many plants you track, and it works whether you own one pot or forty trees.

[Add your first plant →](https://www.plantet.shop/garden)

Happy growing,
The Plantet Team

---

No purchase necessary. Open to US residents 18+. Limit one entry per person per month. [Official rules](https://www.plantet.shop/giveaway/rules)`,
  ctaLabel: "Enter to Win",
  ctaUrl: "https://www.plantet.shop/giveaway",
  includeReferralBlock: true,
};

export default async function BroadcastPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("is_admin")
    .eq("id", user.id)
    .single();
  if (!(profile as { is_admin?: boolean } | null)?.is_admin) redirect("/");

  const admin = createAdminClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const { count } = await admin
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("email_marketing_opt_in", true)
    .is("deleted_at", null);

  return (
    <BroadcastClient
      initial={SEPTEMBER_DRAFT}
      optedInCount={count ?? 0}
      adminEmail={user.email ?? ""}
    />
  );
}
