-- Run this once in Supabase SQL Editor.
-- Auth is email/password, and every row/photo belongs to the signed-in user.

create extension if not exists pgcrypto;

create table if not exists public.sightings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text,
  species text not null,
  scientific_name text,
  family_name text,
  seen_on date not null default current_date,
  location text not null,
  notes text,
  photo_path text,
  share_photo_path text,
  created_at timestamptz not null default now()
);

alter table public.sightings
  add column if not exists family_name text;

alter table public.sightings
  add column if not exists client_id text;

alter table public.sightings
  add column if not exists share_photo_path text;

create unique index if not exists sightings_user_client_id_key
  on public.sightings (user_id, client_id)
  where client_id is not null;

alter table public.sightings enable row level security;

drop policy if exists "Users can view their own sightings" on public.sightings;
create policy "Users can view their own sightings"
  on public.sightings for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own sightings" on public.sightings;
create policy "Users can add their own sightings"
  on public.sightings for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own sightings" on public.sightings;
create policy "Users can update their own sightings"
  on public.sightings for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own sightings" on public.sightings;
create policy "Users can delete their own sightings"
  on public.sightings for delete to authenticated
  using ((select auth.uid()) = user_id);

-- A share token identifies a collection without exposing the owner's user id.
-- The public client can only read through the security-definer RPC below.
create table if not exists public.collection_shares (
  user_id uuid primary key references auth.users(id) on delete cascade,
  share_token uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now()
);

alter table public.collection_shares enable row level security;
grant select, insert on table public.collection_shares to authenticated;
grant delete on table public.collection_shares to authenticated;
revoke all on table public.collection_shares from anon;

drop policy if exists "Users can view their own collection share" on public.collection_shares;
create policy "Users can view their own collection share"
  on public.collection_shares for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own collection share" on public.collection_shares;
create policy "Users can create their own collection share"
  on public.collection_shares for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can revoke their own collection share" on public.collection_shares;
create policy "Users can revoke their own collection share"
  on public.collection_shares for delete to authenticated
  using ((select auth.uid()) = user_id);

drop function if exists public.get_shared_sightings(uuid);

create function public.get_shared_sightings(p_share_token uuid)
returns table (
  id uuid,
  species text,
  scientific_name text,
  family_name text,
  seen_on date,
  location text,
  notes text,
  photo_path text,
  share_photo_path text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, s.species, s.scientific_name, s.family_name, s.seen_on, s.location, s.notes, s.photo_path, s.share_photo_path, s.created_at
  from public.sightings as s
  join public.collection_shares as c on c.user_id = s.user_id
  where c.share_token = p_share_token
  order by s.seen_on desc, s.created_at desc;
$$;

revoke all on function public.get_shared_sightings(uuid) from public;
grant execute on function public.get_shared_sightings(uuid) to anon, authenticated;

insert into storage.buckets (id, name, public)
values ('field-photos', 'field-photos', false)
on conflict (id) do update set public = false;

insert into storage.buckets (id, name, public)
values ('field-share-photos', 'field-share-photos', true)
on conflict (id) do update set public = true;

drop policy if exists "Users can view their own field photos" on storage.objects;
create policy "Users can view their own field photos"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'field-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can upload their own field photos" on storage.objects;
create policy "Users can upload their own field photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'field-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can update their own field photos" on storage.objects;
create policy "Users can update their own field photos"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'field-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'field-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can delete their own field photos" on storage.objects;
create policy "Users can delete their own field photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'field-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can upload their own shared field photos" on storage.objects;
create policy "Users can upload their own shared field photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'field-share-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can update their own shared field photos" on storage.objects;
create policy "Users can update their own shared field photos"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'field-share-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'field-share-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Users can delete their own shared field photos" on storage.objects;
create policy "Users can delete their own shared field photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'field-share-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
