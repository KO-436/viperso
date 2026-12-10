-- ViperSo: shared data for homes and events.
-- Run this once in Supabase → SQL Editor → New query → paste → Run.
--
-- Model
--   spaces  : a home, or an event (trip, party…). An event can belong to a home (parent).
--   members : who joined which space (by invite link).
--   items   : every piece of data (expense, task, grocery item, event expense…) as JSON.
-- Access
--   You can read and write a space's items if you are a member of it,
--   or a member of the home it belongs to. Friends invited to an event see only that event.

create table if not exists public.spaces (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('home', 'event')),
  name        text not null default '',
  parent      uuid references public.spaces(id) on delete cascade,
  invite_code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_by  uuid not null default auth.uid(),
  created_at  timestamptz not null default now()
);

create table if not exists public.members (
  space_id  uuid not null references public.spaces(id) on delete cascade,
  user_id   uuid not null default auth.uid(),
  name      text not null default '',
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);

create table if not exists public.items (
  id         text primary key,
  space_id   uuid not null references public.spaces(id) on delete cascade,
  kind       text not null,
  data       jsonb not null default '{}'::jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid default auth.uid()
);
create index if not exists items_updated_at on public.items (updated_at);
create index if not exists items_space on public.items (space_id);
create index if not exists members_user on public.members (user_id);

-- Can the signed-in user use this space?
create or replace function public.can_access(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members m where m.space_id = s and m.user_id = auth.uid())
      or exists (select 1 from spaces sp join members m on m.space_id = sp.parent
                 where sp.id = s and m.user_id = auth.uid());
$$;

-- The server decides the time of each change (used by phones to fetch what's new).
create or replace function public.touch_item() returns trigger
language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists items_touch on public.items;
create trigger items_touch before insert or update on public.items
  for each row execute function public.touch_item();

-- Let signed-in phones reach the tables through the Data API (needed if Supabase's
-- "Grant API access to new tables automatically" was turned off). The rules below still
-- decide which rows each person sees. Visitors who are not signed in get nothing.
grant usage on schema public to authenticated;
grant select, insert, update on public.items   to authenticated;
grant select, update         on public.spaces  to authenticated;
grant select, update         on public.members to authenticated;
revoke all on public.items, public.spaces, public.members from anon;

alter table public.spaces  enable row level security;
alter table public.members enable row level security;
alter table public.items   enable row level security;

drop policy if exists "read spaces"   on public.spaces;
drop policy if exists "rename spaces" on public.spaces;
drop policy if exists "read members"  on public.members;
drop policy if exists "rename myself" on public.members;
drop policy if exists "read items"    on public.items;
drop policy if exists "add items"     on public.items;
drop policy if exists "change items"  on public.items;

create policy "read spaces"   on public.spaces  for select to authenticated using (public.can_access(id));
create policy "rename spaces" on public.spaces  for update to authenticated using (public.can_access(id)) with check (public.can_access(id));
create policy "read members"  on public.members for select to authenticated using (public.can_access(space_id));
create policy "rename myself" on public.members for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "read items"    on public.items   for select to authenticated using (public.can_access(space_id));
create policy "add items"     on public.items   for insert to authenticated with check (public.can_access(space_id));
create policy "change items"  on public.items   for update to authenticated using (public.can_access(space_id)) with check (public.can_access(space_id));
-- No delete policy: phones mark items as deleted instead, so the others hear about it.

-- Create a home or an event, and join it.
create or replace function public.create_space(p_kind text, p_name text, p_parent uuid, p_member_name text)
returns public.spaces language plpgsql security definer set search_path = public as $$
declare s spaces;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_parent is not null and not can_access(p_parent) then raise exception 'no access'; end if;
  insert into spaces (kind, name, parent, created_by)
    values (p_kind, coalesce(p_name, ''), p_parent, auth.uid()) returning * into s;
  insert into members (space_id, user_id, name) values (s.id, auth.uid(), coalesce(p_member_name, ''));
  return s;
end $$;

-- An invite is the full code (in links) or its first 8 characters (typed by hand, any case).
create or replace function public.find_invite(p_code text)
returns uuid language sql stable security definer set search_path = public as $$
  select id from spaces
  where invite_code = p_code
     or (length(p_code) = 8 and left(invite_code, 8) = lower(p_code))
  order by created_at limit 1;
$$;
revoke execute on function public.find_invite(text) from anon, public;

-- What an invite link points to (shown before joining).
create or replace function public.space_preview(p_code text)
returns table (kind text, name text) language sql stable security definer set search_path = public as $$
  select kind, name from spaces where id = public.find_invite(p_code);
$$;

create or replace function public.join_space(p_code text, p_name text)
returns public.spaces language plpgsql security definer set search_path = public as $$
declare s spaces;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into s from spaces where id = find_invite(p_code);
  if not found then raise exception 'invalid invite'; end if;
  insert into members (space_id, user_id, name) values (s.id, auth.uid(), coalesce(trim(p_name), ''))
    on conflict (space_id, user_id) do update set name = excluded.name;
  -- Same name joining again (new phone, app reinstalled…): it replaces the old entry.
  if coalesce(p_name, '') <> '' then
    delete from members where space_id = s.id and user_id <> auth.uid() and lower(trim(name)) = lower(trim(p_name));
  end if;
  return s;
end $$;

-- Remove someone from a home or event you are in (moved out, old phone…).
create or replace function public.remove_member(p_space uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from members where space_id = p_space and user_id = auth.uid()) then raise exception 'no access'; end if;
  delete from members where space_id = p_space and user_id = p_user;
end $$;

create or replace function public.leave_space(p_space uuid)
returns void language sql security definer set search_path = public as $$
  delete from members where space_id = p_space and user_id = auth.uid();
$$;

-- Make a new invite link (the old one stops working).
create or replace function public.new_invite_code(p_space uuid)
returns text language plpgsql security definer set search_path = public as $$
declare c text := replace(gen_random_uuid()::text, '-', '');
begin
  if not can_access(p_space) then raise exception 'no access'; end if;
  update spaces set invite_code = c where id = p_space;
  return c;
end $$;

revoke execute on function public.create_space(text, text, uuid, text) from anon, public;
revoke execute on function public.join_space(text, text)               from anon, public;
revoke execute on function public.leave_space(uuid)                    from anon, public;
revoke execute on function public.remove_member(uuid, uuid)            from anon, public;
grant  execute on function public.remove_member(uuid, uuid)            to authenticated;
revoke execute on function public.new_invite_code(uuid)                from anon, public;
revoke execute on function public.space_preview(text)                  from anon, public;
grant  execute on function public.create_space(text, text, uuid, text) to authenticated;
grant  execute on function public.join_space(text, text)               to authenticated;
grant  execute on function public.leave_space(uuid)                    to authenticated;
grant  execute on function public.new_invite_code(uuid)                to authenticated;
grant  execute on function public.space_preview(text)                  to authenticated;

-- ============================================================================
-- 🐍 Ring: a button that makes the other phones of the home rattle.
-- (Added later. Running the whole file again is safe.)
-- ============================================================================
-- Where to send a ring: one row per phone that turned rings on.
create table if not exists public.push_subs (
  endpoint   text primary key,
  user_id    uuid not null,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
-- When each person last rang (to stop accidental floods).
create table if not exists public.rings (
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id  uuid not null,
  at       timestamptz not null default now(),
  primary key (space_id, user_id)
);
alter table public.push_subs enable row level security;  -- no policies: only the functions below touch them
alter table public.rings     enable row level security;
revoke all on public.push_subs, public.rings from anon, authenticated;

create or replace function public.save_push_sub(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into push_subs (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function public.remove_push_sub(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subs where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- Used by the "ring" function: the phones of the other people of my home, and my name.
-- At most one ring every 5 seconds per person.
create or replace function public.ring_targets(p_space uuid)
returns table (endpoint text, p256dh text, auth_key text, member text, from_name text)
language plpgsql security definer set search_path = public as $$
declare me text;
begin
  select m.name into me from members m join spaces s on s.id = m.space_id
    where m.space_id = p_space and m.user_id = auth.uid() and s.kind = 'home';
  if not found then raise exception 'not in this home'; end if;
  if exists (select 1 from rings r where r.space_id = p_space and r.user_id = auth.uid() and r.at > now() - interval '5 seconds')
    then raise exception 'too fast'; end if;
  insert into rings (space_id, user_id) values (p_space, auth.uid())
    on conflict (space_id, user_id) do update set at = now();
  return query
    select ps.endpoint, ps.p256dh, ps.auth, m.name, me
    from members m left join push_subs ps on ps.user_id = m.user_id
    where m.space_id = p_space and m.user_id <> auth.uid();
end $$;

-- Phones that uninstalled the app: forget them (only phones of people in my homes).
create or replace function public.drop_push_subs(p_endpoints text[])
returns void language sql security definer set search_path = public as $$
  delete from push_subs ps where ps.endpoint = any(p_endpoints) and ps.user_id in (
    select m2.user_id from members m1 join members m2 on m2.space_id = m1.space_id where m1.user_id = auth.uid());
$$;

revoke execute on function public.save_push_sub(text, text, text) from anon, public;
revoke execute on function public.remove_push_sub(text)           from anon, public;
revoke execute on function public.ring_targets(uuid)              from anon, public;
revoke execute on function public.drop_push_subs(text[])          from anon, public;
grant  execute on function public.save_push_sub(text, text, text) to authenticated;
grant  execute on function public.remove_push_sub(text)           to authenticated;
grant  execute on function public.ring_targets(uuid)              to authenticated;
grant  execute on function public.drop_push_subs(text[])          to authenticated;

-- Tell the Data API about the new functions right away.
notify pgrst, 'reload schema';
