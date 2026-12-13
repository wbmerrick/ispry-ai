-- Cloudflare D1 schema for the free "Opening January 2027" site.
-- Run once in the Cloudflare dashboard: Workers & Pages → D1 → ispry → Console.
-- No health information is stored here: email and city only.

create table if not exists waitlist (
  email text primary key,
  city text not null default '',
  source text not null default '',
  created_at text not null default (datetime('now'))
);

create table if not exists interest (
  id integer primary key autoincrement,
  kind text not null check (kind in ('employer', 'clinician')),
  name text not null,
  email text not null,
  details text not null default '{}',
  created_at text not null default (datetime('now'))
);

-- Spry preview chat: daily turn counts only (a hashed IP or "all"). No chat text.
create table if not exists spry_usage (
  day text not null,
  bucket text not null,
  count integer not null default 0,
  primary key (day, bucket)
);

create table if not exists source_daily (
  day text not null,
  source text not null,
  stage text not null,
  count integer not null default 0,
  primary key (day, source, stage)
);
