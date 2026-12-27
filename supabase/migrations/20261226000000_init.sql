-- vkscope uses only its own schemas and roles, so it can share a database with another application.
--   vkscope_app      owns everything here. The website, indexer and build worker sign in as this role.
--   vkscope_visitor  what anyone may read
--   vkscope_member   what one signed-in person may read and change
-- None of them can reach another application's tables.
do $$ begin
  if not exists (select from pg_roles where rolname = 'vkscope_app') then create role vkscope_app nologin noinherit; end if;
  if not exists (select from pg_roles where rolname = 'vkscope_visitor') then create role vkscope_visitor nologin; end if;
  if not exists (select from pg_roles where rolname = 'vkscope_member') then create role vkscope_member nologin; end if;
end $$;
grant vkscope_visitor, vkscope_member to vkscope_app;
grant vkscope_app to current_user;
create schema vkscope authorization vkscope_app;
create schema vkscope_private authorization vkscope_app;
set role vkscope_app;

-- Public data is readable by anyone. User data is readable only by its owner. Everything else has no policy,
-- so only vkscope_app can reach it.

create table vkscope.contracts (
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
create index contracts_newest on vkscope.contracts (network, last_modified_ledger desc, id);
create index contracts_wasm on vkscope.contracts (wasm_hash);

create table vkscope.contract_keys (
  network text not null,
  contract_id text not null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  system text not null,
  curve text not null,
  location text not null,
  path text not null,
  public_inputs integer,
  primary key (network, contract_id, key_hash, path),
  foreign key (network, contract_id) references vkscope.contracts (network, id) on delete cascade
);
create index contract_keys_hash on vkscope.contract_keys (key_hash);

-- Append-only history. The ledger range says when the change can have happened.
create table vkscope.events (
  id bigint generated always as identity primary key,
  network text not null,
  contract_id text not null,
  kind text not null check (kind in ('first-seen', 'key', 'code', 'control', 'archival')),
  before jsonb,
  after jsonb,
  from_ledger bigint not null,
  to_ledger bigint not null check (to_ledger >= from_ledger),
  created_at timestamptz not null default now(),
  foreign key (network, contract_id) references vkscope.contracts (network, id)
);
create index events_contract on vkscope.events (network, contract_id, id desc);

create function vkscope_private.refuse_change() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'history is append-only';
end $$;
create trigger events_append_only before update or delete on vkscope.events
  for each row execute function vkscope_private.refuse_change();
create trigger events_no_truncate before truncate on vkscope.events
  for each statement execute function vkscope_private.refuse_change();

create table vkscope.census_runs (
  network text not null,
  ledger bigint not null,
  coverage jsonb not null,
  finished_at timestamptz not null default now(),
  primary key (network, ledger)
);

-- Successful transactions that loaded a verifier, grouped by the contract the transaction called.
create table vkscope.observed_calls (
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
  foreign key (network, verifier) references vkscope.contracts (network, id)
);
create index observed_calls_entry on vkscope.observed_calls (network, entry);

create table vkscope.submissions (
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
create index submissions_contract on vkscope.submissions (network, contract_id, created_at desc);

-- Private tables -------------------------------------------------------------------------------------------

create table vkscope_private.reviews (
  network text not null,
  contract_id text not null,
  source text not null,
  report jsonb not null,
  state text not null default 'pending' check (state in ('pending', 'cleared')),
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  primary key (network, contract_id, source)
);

create table vkscope_private.jobs (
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
create index jobs_ready on vkscope_private.jobs (kind, run_at) where status in ('queued', 'running');

-- How far each reader of the ledger has come.
create table vkscope_private.cursors (
  name text primary key,
  ledger bigint not null,
  updated_at timestamptz not null default now()
);

create table vkscope_private.corrections (
  id uuid primary key default gen_random_uuid(),
  network text not null,
  contract_id text not null,
  message text not null check (length(message) between 20 and 5000),
  contact text not null check (length(contact) between 3 and 320),
  state text not null default 'open' check (state in ('open', 'accepted', 'declined')),
  created_at timestamptz not null default now()
);

create table vkscope_private.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null,
  primary key (bucket, window_start)
);

-- User data ------------------------------------------------------------------------------------------------

create table vkscope.watches (
  id uuid primary key default gen_random_uuid(),
  -- Linked to auth.users by the accounts migration.
  user_id uuid not null,
  network text not null,
  contract_id text not null,
  channel text not null check (channel in ('email', 'webhook')),
  url text check ((channel = 'webhook') = (url is not null) and length(url) <= 2000),
  -- Used to sign webhooks. The owner can read it.
  secret text check ((channel = 'webhook') = (secret is not null)),
  created_at timestamptz not null default now(),
  foreign key (network, contract_id) references vkscope.contracts (network, id)
);
create unique index watches_once on vkscope.watches (user_id, network, contract_id, channel, coalesce(url, ''));
create index watches_contract on vkscope.watches (network, contract_id);

create function vkscope_private.limit_watches() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- One lock per user, so two requests at once cannot pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  if (select count(distinct (w.network, w.contract_id)) from vkscope.watches w
      where w.user_id = new.user_id and (w.network, w.contract_id) <> (new.network, new.contract_id)) >= 25 then
    raise exception 'watch limit reached' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger watches_limit before insert on vkscope.watches
  for each row execute function vkscope_private.limit_watches();

create table vkscope.deliveries (
  id bigint generated always as identity primary key,
  watch_id uuid not null references vkscope.watches (id) on delete cascade,
  event_id bigint not null references vkscope.events (id),
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  detail text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (watch_id, event_id)
);

-- Access ---------------------------------------------------------------------------------------------------

alter table vkscope.contracts enable row level security;
alter table vkscope.contract_keys enable row level security;
alter table vkscope.events enable row level security;
alter table vkscope.census_runs enable row level security;
alter table vkscope.observed_calls enable row level security;
alter table vkscope.submissions enable row level security;
alter table vkscope.watches enable row level security;
alter table vkscope.deliveries enable row level security;
alter table vkscope_private.reviews enable row level security;
alter table vkscope_private.jobs enable row level security;
alter table vkscope_private.cursors enable row level security;
alter table vkscope_private.corrections enable row level security;
alter table vkscope_private.rate_limits enable row level security;

revoke execute on all functions in schema vkscope_private from public;

-- The person a transaction acts for. The server sets it, see as() in packages/db.
create function vkscope.member_id() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('vkscope.member', true), '')::uuid
$$;
revoke execute on function vkscope.member_id() from public;
grant execute on function vkscope.member_id() to vkscope_member;

grant usage on schema vkscope to vkscope_visitor, vkscope_member;
grant select on vkscope.contracts, vkscope.contract_keys, vkscope.events, vkscope.census_runs, vkscope.observed_calls to vkscope_visitor, vkscope_member;
grant select (id, network, contract_id, manifest, status, step, withheld, created_at, finished_at)
  on vkscope.submissions to vkscope_visitor, vkscope_member;
grant select, delete on vkscope.watches to vkscope_member;
grant insert (user_id, network, contract_id, channel, url, secret) on vkscope.watches to vkscope_member;
grant select on vkscope.deliveries to vkscope_member;

create policy read_all on vkscope.contracts for select to vkscope_visitor, vkscope_member using (true);
create policy read_all on vkscope.contract_keys for select to vkscope_visitor, vkscope_member using (true);
create policy read_all on vkscope.events for select to vkscope_visitor, vkscope_member using (true);
create policy read_all on vkscope.census_runs for select to vkscope_visitor, vkscope_member using (true);
create policy read_all on vkscope.observed_calls for select to vkscope_visitor, vkscope_member using (true);
create policy read_all on vkscope.submissions for select to vkscope_visitor, vkscope_member using (true);

create policy own_read on vkscope.watches for select to vkscope_member using (user_id = (select vkscope.member_id()));
create policy own_insert on vkscope.watches for insert to vkscope_member with check (user_id = (select vkscope.member_id()));
create policy own_delete on vkscope.watches for delete to vkscope_member using (user_id = (select vkscope.member_id()));
create policy own_read on vkscope.deliveries for select to vkscope_member
  using (exists (select 1 from vkscope.watches w where w.id = watch_id and w.user_id = (select vkscope.member_id())));

reset role;
