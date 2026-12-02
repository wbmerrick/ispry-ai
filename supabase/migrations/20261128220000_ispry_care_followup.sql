-- One-time visit questions, refill check-in dates, and reminder opt-in.
-- api/member.js, api/refill-reminder.js, and api/akute-webhook.js use the
-- service role, which bypasses RLS. The browser cannot read or write these
-- tables. Rows store an email, a date, and opaque ids. Clinical text is not
-- stored. Safe to re-run.
--
-- Runs after 20261128210000_ispry_visit_authorization.sql. That file changes
-- ispry_requests (decision and capture status) and does not change the
-- checks below. These checks are dropped and recreated with every value they
-- already allow, plus visit_question and summary, so a second run does not
-- remove a value. This file does not alter ispry_requests.

alter table public.ispry_review_queue drop constraint if exists ispry_review_queue_source_check;
alter table public.ispry_review_queue add constraint ispry_review_queue_source_check check (
  source = any (array[
    'intake'::text,
    'member_request'::text,
    'stripe_visit'::text,
    'stripe_membership'::text,
    'visit_question'::text
  ])
);

alter table public.ispry_status_notices drop constraint if exists ispry_status_notices_key_check;
alter table public.ispry_status_notices add constraint ispry_status_notices_key_check check (
  notice_key ~ '^(received|reviewed|rx|summary):[A-Za-z0-9_:-]{4,160}$'
);

alter table public.ispry_status_notices drop constraint if exists ispry_status_notices_kind_check;
alter table public.ispry_status_notices add constraint ispry_status_notices_kind_check check (
  kind = any (array['received'::text, 'reviewed'::text, 'rx_sent'::text, 'summary'::text])
);

-- Which non-clinical request a task was, so a completed refill can set a
-- check-in date. The kind is a fixed label, not the patient's words.
create table if not exists public.ispry_task_meta (
  akute_task_id text primary key,
  patient_email text not null,
  request_kind text not null,
  created_at timestamptz not null default now(),
  constraint ispry_task_meta_task_check check (
    akute_task_id ~ '^[A-Za-z0-9_-]{1,80}$'
  ),
  constraint ispry_task_meta_email_check check (
    patient_email = lower(patient_email)
    and char_length(patient_email) <= 120
    and patient_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  constraint ispry_task_meta_kind_check check (
    request_kind = any (array['refill'::text, 'followup'::text, 'question'::text, 'visit_question'::text])
  )
);

alter table public.ispry_task_meta enable row level security;

revoke all on table public.ispry_task_meta from public, anon, authenticated;

grant select, insert on table public.ispry_task_meta to service_role;

-- Opt-in for the check-in email. The token is the opt-out link and is not
-- an email address. Default is off.
create table if not exists public.ispry_care_prefs (
  patient_email text primary key,
  refill_opt_in boolean not null default false,
  opt_out_token text unique,
  updated_at timestamptz not null default now(),
  constraint ispry_care_prefs_email_check check (
    patient_email = lower(patient_email)
    and char_length(patient_email) <= 120
    and patient_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  constraint ispry_care_prefs_token_check check (
    opt_out_token is null or opt_out_token ~ '^[a-f0-9]{64}$'
  )
);

alter table public.ispry_care_prefs enable row level security;

revoke all on table public.ispry_care_prefs from public, anon, authenticated;

grant select, insert, update on table public.ispry_care_prefs to service_role;

-- A date to send the check-in email. source says how the date was chosen.
-- There is no column for a drug name.
create table if not exists public.ispry_refill_due (
  id uuid primary key default gen_random_uuid(),
  patient_email text not null,
  due_on date not null,
  source text not null,
  external_key text not null unique,
  akute_patient_id text,
  reminded_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ispry_refill_due_email_check check (
    patient_email = lower(patient_email)
    and char_length(patient_email) <= 120
    and patient_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  constraint ispry_refill_due_source_check check (
    source = any (array['task_completed'::text, 'days_supply'::text])
  ),
  constraint ispry_refill_due_key_check check (
    external_key ~ '^(task|med):[A-Za-z0-9_-]{1,80}$'
  ),
  constraint ispry_refill_due_patient_check check (
    akute_patient_id is null or akute_patient_id ~ '^[A-Za-z0-9_-]{1,80}$'
  )
);

create index if not exists ispry_refill_due_open_idx
  on public.ispry_refill_due (due_on)
  where reminded_at is null;

alter table public.ispry_refill_due enable row level security;

revoke all on table public.ispry_refill_due from public, anon, authenticated;

grant select, insert, update on table public.ispry_refill_due to service_role;
