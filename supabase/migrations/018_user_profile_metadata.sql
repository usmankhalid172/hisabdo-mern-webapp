alter table app.user_profiles
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table app.user_profiles enable row level security;

drop policy if exists user_profiles_select_own on app.user_profiles;
create policy user_profiles_select_own
  on app.user_profiles for select to authenticated
  using (auth.uid() = id);

drop policy if exists user_profiles_insert_own on app.user_profiles;
create policy user_profiles_insert_own
  on app.user_profiles for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists user_profiles_update_own on app.user_profiles;
create policy user_profiles_update_own
  on app.user_profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);
