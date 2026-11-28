-- Authorize-then-capture for the $49 visit, plus PHI-free ops counters.
-- api/review.js, api/stripe-webhook.js, api/stale-queue.js, and api/ops.js
-- use the service role, which bypasses RLS. The browser cannot read or
-- write these tables. No clinical text and no contact addresses are stored.
-- Safe to re-run.

alter table public.ispry_requests
  add column if not exists capture_status text,
  add column if not exists authorized_at timestamptz,
  add column if not exists capture_expires_at timestamptz,
  add column if not exists captured_at timestamptz,
  add column if not exists voided_at timestamptz,
  add column if not exists expiry_alerted_at timestamptz;

alter table public.ispry_requests drop constraint if exists ispry_requests_decision_check;
alter table public.ispry_requests add constraint ispry_requests_decision_check
  check (decision is null or decision = any (array['ineligible'::text, 'accepted'::text]));

alter table public.ispry_requests drop constraint if exists ispry_requests_capture_status_check;
alter table public.ispry_requests add constraint ispry_requests_capture_status_check
  check (
    capture_status is null
    or capture_status = any (array['authorized'::text, 'captured'::text, 'canceled'::text, 'expired'::text])
  );

create index if not exists ispry_requests_auth_expiry_idx
  on public.ispry_requests (capture_expires_at)
  where capture_status = 'authorized' and decision is null;

-- One row per physician alert. Counts only: no request id and no contact address.
create table if not exists public.ispry_ops_events (
  id bigint generated always as identity primary key,
  kind text not null,
  created_at timestamptz not null default now(),
  constraint ispry_ops_events_kind_check check (
    kind = any (array['stale_alert'::text, 'auth_expiry_alert'::text])
  )
);

create index if not exists ispry_ops_events_created_idx
  on public.ispry_ops_events (created_at desc);

alter table public.ispry_ops_events enable row level security;

revoke all on table public.ispry_ops_events from public, anon, authenticated;

grant select, insert on table public.ispry_ops_events to service_role;
