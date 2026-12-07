-- Seller milestone emails: "you're live", first order tips, and two feedback check-ins.
-- Sent by the hourly cron at /api/cron/seller-milestones.

-- When an order first shipped. The trigger covers every route that changes status, so
-- the "3 days after first shipment" check doesn't depend on which screen the seller used.
alter table orders add column if not exists shipped_at timestamptz;

create or replace function stamp_order_shipped_at()
returns trigger
language plpgsql
as $$
begin
  if new.status in ('shipped', 'delivered')
     and old.status not in ('shipped', 'delivered')
     and new.shipped_at is null then
    new.shipped_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists orders_stamp_shipped_at on orders;
create trigger orders_stamp_shipped_at
  before update of status on orders
  for each row execute function stamp_order_shipped_at();

-- Sellers can turn these off separately from the marketing digest.
alter table profiles add column if not exists seller_milestone_emails boolean not null default true;

-- One row per email per seller. The primary key is what stops a repeat send, including
-- when a seller deletes their listings and lists again.
create table if not exists seller_milestone_sends (
  seller_id uuid not null references profiles(id) on delete cascade,
  milestone text not null,
  sent_at timestamptz not null default now(),
  primary key (seller_id, milestone)
);

-- Service role only: no policies, so clients can neither read nor write it.
alter table seller_milestone_sends enable row level security;

-- Mark milestones existing sellers have already passed, so nobody gets a late "congrats".
insert into seller_milestone_sends (seller_id, milestone)
select s.seller_id, m.milestone
from (select seller_id from listings union select seller_id from auctions) s
cross join (values ('almost_live'), ('live'), ('listing_checkin')) as m(milestone)
on conflict do nothing;

insert into seller_milestone_sends (seller_id, milestone)
select distinct seller_id, 'first_order' from orders where status <> 'pending'
on conflict do nothing;

insert into seller_milestone_sends (seller_id, milestone)
select distinct seller_id, 'first_shipment' from orders where status in ('shipped', 'delivered')
on conflict do nothing;
