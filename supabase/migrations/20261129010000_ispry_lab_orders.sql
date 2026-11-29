-- Physician-initiated lab orders (api/lab-orders.js, api/akute-webhook.js).
-- The service role bypasses RLS. The browser cannot read or write this table.
-- A row stores the curated panel id, lab partner, status, and opaque Akute ids.
-- It does not store result values, interpretations, specimen notes, or a
-- diagnosis. Safe to re-run.
--
-- Runs after 20261128220000_ispry_care_followup.sql. Requires ispry_requests.

create table if not exists public.ispry_lab_orders (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.ispry_requests (id),
  patient_email text not null,
  akute_patient_id text not null,
  panel_id text not null,
  lab_partner text not null,
  billing_type text not null,
  status text not null,
  akute_order_id text,
  akute_request_id text,
  akute_report_id text,
  ordered_by uuid,
  results_email_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ispry_lab_orders_email_check check (
    patient_email = lower(patient_email)
    and char_length(patient_email) <= 120
    and patient_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  constraint ispry_lab_orders_patient_check check (
    akute_patient_id ~ '^[A-Za-z0-9_-]{1,200}$'
  ),
  constraint ispry_lab_orders_panel_check check (
    panel_id = any (array['cmp'::text, 'lipid'::text, 'a1c'::text, 'tsh'::text, 'cbc'::text])
  ),
  constraint ispry_lab_orders_partner_check check (
    lab_partner = any (array['quest'::text, 'labcorp'::text, 'testing'::text])
  ),
  constraint ispry_lab_orders_billing_check check (
    billing_type = any (array['third_party'::text, 'patient'::text, 'client'::text])
  ),
  constraint ispry_lab_orders_status_check check (
    status = any (array[
      'submitting'::text,
      'pending'::text,
      'ordered'::text,
      'confirmed'::text,
      'failed'::text,
      'results_available'::text,
      'cancelled'::text
    ])
  ),
  constraint ispry_lab_orders_order_check check (
    akute_order_id is null or akute_order_id ~ '^[A-Za-z0-9_-]{1,80}$'
  ),
  constraint ispry_lab_orders_request_id_check check (
    akute_request_id is null or akute_request_id ~ '^[A-Za-z0-9_-]{1,80}$'
  ),
  constraint ispry_lab_orders_report_check check (
    akute_report_id is null or akute_report_id ~ '^[A-Za-z0-9_-]{1,80}$'
  )
);

create unique index if not exists ispry_lab_orders_order_idx
  on public.ispry_lab_orders (akute_order_id)
  where akute_order_id is not null;

create unique index if not exists ispry_lab_orders_akute_request_idx
  on public.ispry_lab_orders (akute_request_id)
  where akute_request_id is not null;

create unique index if not exists ispry_lab_orders_open_panel_idx
  on public.ispry_lab_orders (request_id, panel_id, lab_partner)
  where status = any (array[
    'submitting'::text,
    'pending'::text,
    'ordered'::text,
    'confirmed'::text,
    'results_available'::text
  ]);

create index if not exists ispry_lab_orders_patient_idx
  on public.ispry_lab_orders (akute_patient_id, created_at desc);

create index if not exists ispry_lab_orders_created_idx
  on public.ispry_lab_orders (created_at desc);

alter table public.ispry_lab_orders enable row level security;

revoke all on table public.ispry_lab_orders from public, anon, authenticated;

grant select, insert, update on table public.ispry_lab_orders to service_role;
