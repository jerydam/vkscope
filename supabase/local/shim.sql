-- Stands in for the parts of a Supabase database that our migrations use. Local development and tests only.
do $$ begin
  if not exists (select from pg_roles where rolname = 'vkscope_app') then create role vkscope_app nologin noinherit; end if;
end $$;
alter role vkscope_app login password 'local';
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  created_at timestamptz not null default now()
);
grant usage on schema auth to vkscope_app;
-- Locally the website creates users itself. On Supabase, Supabase Auth does.
grant all on auth.users to vkscope_app;
-- Another application's data, which we must never reach.
create table if not exists public.other_application (secret text);
