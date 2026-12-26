-- Public data is readable by anyone. User data is readable only by its owner. Everything else has no policy,
-- so only the server's own role can reach it.
create schema if not exists private;
revoke all on schema private from public;

create table public.contracts (
  network text not null check (network in ('mainnet', 'testnet')),
  id text not null check (id ~ '^C[A-Z2-7]{55}$'),
  kind text not null,
  confidence text not null,
  archival text not null check (archival in ('live', 'archived')),
  wasm_hash text not null,
  -- Taken from the contract's own metadata, so it is only a claim.
  source_repo text,
  -- The public report. For a critical mainnet finding this is only {"underReview": true}. The full one is private.
  report jsonb not null,
  under_review boolean not null default false,
  stored_links text[] not null default '{}',
  last_modified_ledger bigint not null,
  checked_ledger bigint not null,
  checked_at timestamptz not null default now(),
  first_seen_at timestamptz not null default now(),
  primary key (network, id)
);
create index contracts_newest on public.contracts (network, last_modified_ledger desc, id);
create index contracts_wasm on public.contracts (wasm_hash);

create table public.contract_keys (
  network text not null,
  contract_id text not null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  system text not null,
  curve text not null,
  location text not null,
  path text not null,
  public_inputs integer,
  primary key (network, contract_id, key_hash, path),
  foreign key (network, contract_id) references public.contracts (network, id) on delete cascade
);
create index contract_keys_hash on public.contract_keys (key_hash);

-- Append-only history. The ledger range says when the change can have happened.
create table public.events (
  id bigint generated always as identity primary key,
  network text not null,
  contract_id text not null,
  kind text not null check (kind in ('first-seen', 'key', 'code', 'control', 'archival')),
  before jsonb,
  after jsonb,
  from_ledger bigint not null,
  to_ledger bigint not null check (to_ledger >= from_ledger),
  created_at timestamptz not null default now(),
  foreign key (network, contract_id) references public.contracts (network, id)
);
create index events_contract on public.events (network, contract_id, id desc);

create function private.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'history is append-only';
end $$;
create trigger events_append_only before update or delete on public.events
  for each row execute function private.refuse_change();
create trigger events_no_truncate before truncate on public.events
  for each statement execute function private.refuse_change();

create table public.census_runs (
  network text not null,
  ledger bigint not null,
  coverage jsonb not null,
  finished_at timestamptz not null default now(),
  primary key (network, ledger)
);

-- Successful transactions that loaded a verifier, grouped by the contract the transaction called.
create table public.observed_calls (
  network text not null,
  entry text not null,
  verifier text not null,
  calls bigint not null,
  first_ledger bigint not null,
  last_ledger bigint not null,
  last_transaction text not null,
  -- Keys that callers passed as arguments, most recent first.
  key_hashes text[] not null default '{}',
  primary key (network, verifier, entry),
  foreign key (network, verifier) references public.contracts (network, id)
);
create index observed_calls_entry on public.observed_calls (network, entry);

create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  network text not null,
  contract_id text not null,
  manifest jsonb not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  step text,
  -- What the rebuild established, with its full log. Withheld from the public when it leads to a critical finding.
  result jsonb,
  withheld boolean not null default false,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index submissions_contract on public.submissions (network, contract_id, created_at desc);

-- Private tables -------------------------------------------------------------------------------------------

create table private.reviews (
  network text not null,
  contract_id text not null,
  source text not null,
  report jsonb not null,
  state text not null default 'pending' check (state in ('pending', 'cleared')),
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  primary key (network, contract_id, source)
);

create table private.jobs (
  id bigint generated always as identity primary key,
  kind text not null,
  payload jsonb not null,
  dedupe text unique,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  run_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index jobs_ready on private.jobs (kind, run_at) where status in ('queued', 'running');

-- How far each reader of the ledger has come.
create table private.cursors (
  name text primary key,
  ledger bigint not null,
  updated_at timestamptz not null default now()
);

create table private.corrections (
  id uuid primary key default gen_random_uuid(),
  network text not null,
  contract_id text not null,
  message text not null check (length(message) between 20 and 5000),
  contact text not null check (length(contact) between 3 and 320),
  state text not null default 'open' check (state in ('open', 'accepted', 'declined')),
  created_at timestamptz not null default now()
);

create table private.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null,
  primary key (bucket, window_start)
);

-- User data ------------------------------------------------------------------------------------------------

create table public.watches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  network text not null,
  contract_id text not null,
  channel text not null check (channel in ('email', 'webhook')),
  url text check ((channel = 'webhook') = (url is not null) and length(url) <= 2000),
  -- Used to sign webhooks. The owner can read it.
  secret text check ((channel = 'webhook') = (secret is not null)),
  created_at timestamptz not null default now(),
  foreign key (network, contract_id) references public.contracts (network, id)
);
create unique index watches_once on public.watches (user_id, network, contract_id, channel, coalesce(url, ''));
create index watches_contract on public.watches (network, contract_id);

create function private.limit_watches() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- One lock per user, so two requests at once cannot pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  if (select count(distinct (w.network, w.contract_id)) from public.watches w
      where w.user_id = new.user_id and (w.network, w.contract_id) <> (new.network, new.contract_id)) >= 25 then
    raise exception 'watch limit reached' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger watches_limit before insert on public.watches
  for each row execute function private.limit_watches();

create table public.deliveries (
  id bigint generated always as identity primary key,
  watch_id uuid not null references public.watches (id) on delete cascade,
  event_id bigint not null references public.events (id),
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  detail text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (watch_id, event_id)
);

-- Access ---------------------------------------------------------------------------------------------------

alter table public.contracts enable row level security;
alter table public.contract_keys enable row level security;
alter table public.events enable row level security;
alter table public.census_runs enable row level security;
alter table public.observed_calls enable row level security;
alter table public.submissions enable row level security;
alter table public.watches enable row level security;
alter table public.deliveries enable row level security;
alter table private.reviews enable row level security;
alter table private.jobs enable row level security;
alter table private.cursors enable row level security;
alter table private.corrections enable row level security;
alter table private.rate_limits enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all tables in schema private from anon, authenticated;
revoke execute on all functions in schema private from public;

grant usage on schema public to anon, authenticated;
grant select on public.contracts, public.contract_keys, public.events, public.census_runs, public.observed_calls to anon, authenticated;
grant select (id, network, contract_id, manifest, status, step, withheld, created_at, finished_at)
  on public.submissions to anon, authenticated;
grant select, delete on public.watches to authenticated;
grant insert (user_id, network, contract_id, channel, url, secret) on public.watches to authenticated;
grant select on public.deliveries to authenticated;

create policy read_all on public.contracts for select to anon, authenticated using (true);
create policy read_all on public.contract_keys for select to anon, authenticated using (true);
create policy read_all on public.events for select to anon, authenticated using (true);
create policy read_all on public.census_runs for select to anon, authenticated using (true);
create policy read_all on public.observed_calls for select to anon, authenticated using (true);
create policy read_all on public.submissions for select to anon, authenticated using (true);

create policy own_read on public.watches for select to authenticated using (user_id = (select auth.uid()));
create policy own_insert on public.watches for insert to authenticated with check (user_id = (select auth.uid()));
create policy own_delete on public.watches for delete to authenticated using (user_id = (select auth.uid()));
create policy own_read on public.deliveries for select to authenticated
  using (exists (select 1 from public.watches w where w.id = watch_id and w.user_id = (select auth.uid())));
