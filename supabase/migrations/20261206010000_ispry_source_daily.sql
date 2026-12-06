-- Marketing attribution: daily counts per traffic source and funnel stage.
-- Counts only. No user id, email, IP, page path, or clinical data is stored.
-- A tracked link (https://ispry.ai/?src=tiktok) sets the source in the
-- visitor's browser; /api/track bumps one counter per stage reached.
-- The browser cannot read or write this table. The API writes it with the
-- service role (RLS bypass); /api/ops reads it for the physician.
-- Sources and stages must match api/_lib/attribution.js. Safe to re-run.

create table if not exists public.ispry_source_daily (
  day date not null,
  source text not null,
  stage text not null,
  count integer not null default 0,
  primary key (day, source, stage),
  constraint ispry_source_daily_source_check check (source ~ '^[a-z0-9-]{1,24}$'),
  constraint ispry_source_daily_stage_check check (
    stage = any (array['visit'::text, 'chat'::text, 'signup'::text, 'intake'::text, 'checkout'::text, 'paid'::text])
  ),
  constraint ispry_source_daily_count_check check (count >= 0 and count <= 1000000)
);

alter table public.ispry_source_daily enable row level security;

revoke all on table public.ispry_source_daily from public, anon, authenticated;
grant select, insert, update on table public.ispry_source_daily to service_role;

create or replace function public.ispry_bump_source(p_source text, p_stage text)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  n integer;
begin
  insert into public.ispry_source_daily as s (day, source, stage, count)
  values ((timezone('America/Chicago', now()))::date, p_source, p_stage, 1)
  on conflict (day, source, stage)
  do update set count = least(s.count + 1, 1000000)
  returning s.count into n;
  return n;
end;
$function$;

revoke all on function public.ispry_bump_source(text, text) from public, anon, authenticated;
grant execute on function public.ispry_bump_source(text, text) to service_role;
