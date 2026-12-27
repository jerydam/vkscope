-- Accounts and alerts, using Supabase Auth. Leave this out when the database's users belong to another application.
grant usage on schema auth to vkscope_app;
grant select (id, email), delete on auth.users to vkscope_app;
alter table vkscope.watches add constraint watches_user foreign key (user_id) references auth.users (id) on delete cascade;
