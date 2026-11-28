-- Run in Supabase SQL editor
create table if not exists verdicts (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  owner text not null,
  destination text not null,
  amount_sol double precision not null,
  intent text,
  decision text not null,          -- ALLOW | WARN | BLOCK
  score int not null,
  findings jsonb,
  explanation text,
  verdict_hash text not null,      -- same hash recorded on-chain
  action text not null,            -- paid | blocked_recorded | needs_confirmation | blocked_offchain
  signature text
);
create index if not exists verdicts_owner_idx on verdicts (owner, created_at desc);
-- Only the backend (service role, which bypasses RLS) reads and writes; no public access.
alter table verdicts enable row level security;
