-- Run this once in Supabase SQL Editor.
-- Auth is email/password, and every row/photo belongs to the signed-in user.

create extension if not exists pgcrypto;

create table if not exists public.sightings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  species text not null,
  scientific_name text,
  family_name text,
  seen_on date not null default current_date,
  location text not null,
  notes text,
  photo_path text,
  created_at timestamptz not null default now()
);

alter table public.sightings
  add column if not exists family_name text;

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

insert into storage.buckets (id, name, public)
values ('field-photos', 'field-photos', true)
on conflict (id) do nothing;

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
