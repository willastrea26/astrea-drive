-- ==========================================================================
-- Astrea Drive — pre starts done on the phone, from a QR code on each machine.
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Each excavator, vac truck and tipper truck gets a QR sticker for its cab.
-- The link in it carries a secret code for that one machine. Anyone who scans
-- it can do that machine's pre start, with no login: they type their name and
-- sign with a finger. They can't see or do anything else in Astrea Drive.
-- What they send goes to the office (the machine's Pre starts tab), and every
-- "Damaged" check raises a defect on the machine with their note and photos.
--
-- Without a sticker's code nobody can send a pre start (office staff signed
-- in to Drive can, from the vehicle page). If a sticker is lost or copied,
-- "Replace the QR code" in Drive gives the machine a new code: the old
-- sticker stops working.
--
--   prestarts       one row per pre start sent
--   prestart_keys   each machine's sticker code (office staff only)
-- ==========================================================================

BEGIN;

-- Pre start defects carry the operator's photos. These columns already exist
-- if update-defects-photos.sql and update-defects-cost.sql were run.
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS photos           jsonb   NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS "resolvedPhotos" jsonb   NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS cost             numeric NOT NULL DEFAULT 0;

-- --------------------------------------------------------------------------
-- 1. Tables
-- --------------------------------------------------------------------------
create table if not exists public.prestarts (
  id                      text primary key,
  "vehicleId"             text not null references public.vehicles(id) on delete cascade,
  form                    text not null,                         -- 'excavator' | 'heavy'
  "checkDate"             date not null,                         -- set by the server (Sydney date)
  "submittedAt"           timestamptz not null default now(),    -- set by the server
  "operatorEmail"         text not null default '',              -- only when office staff send one
  "operatorName"          text not null default '',              -- typed by the operator
  "otherOperators"        text not null default '',
  location                text not null default '',
  readings                jsonb not null default '{}'::jsonb,    -- hour meter, odometer, etc.
  fit                     jsonb not null default '[]'::jsonb,    -- [{ q, answer }]
  unfit                   boolean not null default false,        -- 'Yes' to any of the first four
  items                   jsonb not null default '[]'::jsonb,    -- [{ n, label, result, note }]
  "damagedCount"          integer not null default 0,
  comments                text not null default '',
  photos                  jsonb not null default '{}'::jsonb,    -- { "<n>" | "comments": [jpeg data URL] }
  signature               text not null default '',              -- PNG data URL
  "declarationSignature"  text not null default '',              -- lance / lifting declaration
  "defectIds"             jsonb not null default '[]'::jsonb     -- defects raised from this pre start
);
create index if not exists prestarts_vehicle_date on public.prestarts ("vehicleId", "checkDate" desc);

create table if not exists public.prestart_keys (
  "vehicleId"  text primary key references public.vehicles(id) on delete cascade,
  key          text not null unique,
  "createdAt"  timestamptz not null default now()
);

alter table public.prestarts enable row level security;
alter table public.prestart_keys enable row level security;
revoke all on table public.prestarts from anon;
revoke all on table public.prestart_keys from anon;
grant select, insert, update, delete on table public.prestarts to authenticated;
grant select on table public.prestart_keys to authenticated;

-- Office staff (approved users) see and manage pre starts, as for every other
-- table. Nobody else can read or write either table directly: a pre start from
-- a QR code comes in only through submit_prestart() below.
drop policy if exists "approved users manage prestarts" on public.prestarts;
create policy "approved users manage prestarts" on public.prestarts
  for all to authenticated using (is_approved()) with check (is_approved());

drop policy if exists "approved users read prestart keys" on public.prestart_keys;
create policy "approved users read prestart keys" on public.prestart_keys
  for select to authenticated using (is_approved());

-- The first version of this file used operator logins. If it was run, remove
-- what's no longer used. (Its operators table, if created, is left alone:
-- nothing uses it now and it can be dropped.)
drop policy if exists "operators submit prestarts" on public.prestarts;
drop policy if exists "operators read own prestarts" on public.prestarts;
drop function if exists public.prestart_vehicle(text);

-- --------------------------------------------------------------------------
-- 2. Who's signed in: office staff or not. The app asks after sign-in.
-- --------------------------------------------------------------------------
create or replace function public.my_access()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select jsonb_build_object('role', case when is_approved() then 'admin' end);
$$;

drop function if exists public.is_operator();

-- --------------------------------------------------------------------------
-- 3. Sticker codes
-- --------------------------------------------------------------------------
-- True if p_key is p_id's current sticker code. Used only inside the
-- functions below (no one can call it directly).
create or replace function public.prestart_key_ok(p_id text, p_key text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(p_key, '') <> '' and exists (
    select 1 from public.prestart_keys k where k."vehicleId" = p_id and k.key = p_key);
$$;

-- Office staff printing stickers: each machine's code, made the first time
-- it's asked for. Returns { "<vehicleId>": "<code>" }.
create or replace function public.prestart_qr_keys(p_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_approved() then
    raise exception 'Only office staff can print pre start QR codes';
  end if;
  insert into public.prestart_keys ("vehicleId", key)
    select t.id, substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 20)
    from public.vehicles t
    where t.id = any(p_ids) and t.type in ('Excavator', 'Vac truck', 'Tipper truck')
  on conflict ("vehicleId") do nothing;
  return coalesce((select jsonb_object_agg(k."vehicleId", k.key)
                   from public.prestart_keys k where k."vehicleId" = any(p_ids)), '{}'::jsonb);
end;
$$;

-- Office staff: a new code for one machine (its old sticker stops working).
create or replace function public.prestart_new_key(p_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  k text := substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 20);
begin
  if not is_approved() then
    raise exception 'Only office staff can replace pre start QR codes';
  end if;
  insert into public.prestart_keys ("vehicleId", key) values (p_id, k)
  on conflict ("vehicleId") do update set key = excluded.key, "createdAt" = now();
  return k;
end;
$$;

-- --------------------------------------------------------------------------
-- 4. What the pre start page may read about a machine: the basics only, and
--    only with its sticker code (or for office staff). to_jsonb() keeps it
--    working whether or not the optional vehicle columns (archived, hired,
--    capacity, hours) have been added yet.
-- --------------------------------------------------------------------------
create or replace function public.prestart_machine(p_id text, p_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v       jsonb;
  sp      text;
  last_ps jsonb;
begin
  if not (is_approved() or prestart_key_ok(p_id, p_key)) then return null; end if;
  select to_jsonb(t) into v from public.vehicles t where t.id = p_id;
  if v is null
     or coalesce((v ->> 'archived')::boolean, false)
     or v ->> 'type' not in ('Excavator', 'Vac truck', 'Tipper truck') then
    return null;
  end if;
  begin
    select string_agg("meterNumber", ', ' order by "meterNumber") into sp
    from public.standpipes where "vehicleId" = p_id and status <> 'Returned';
  exception when undefined_table then sp := null;
  end;
  select jsonb_build_object('submittedAt', p."submittedAt", 'operatorName', p."operatorName")
    into last_ps
  from public.prestarts p where p."vehicleId" = p_id
  order by p."submittedAt" desc limit 1;
  return jsonb_build_object(
    'id', v ->> 'id', 'rego', v ->> 'rego', 'type', v ->> 'type',
    'make', v ->> 'make', 'model', v ->> 'model', 'capacity', v ->> 'capacity',
    'hired', coalesce((v ->> 'hired')::boolean, false), 'hireCompany', v ->> 'hireCompany',
    'nextServiceHours', v -> 'nextServiceHours', 'nextServiceKm', v -> 'nextServiceKm',
    'standpipes', sp, 'lastPrestart', last_ps);
end;
$$;

-- Office staff: the machines to pick from when doing one in Drive.
create or replace function public.prestart_vehicles()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select case when is_approved() then coalesce(jsonb_agg(jsonb_build_object(
      'id', v ->> 'id', 'rego', v ->> 'rego', 'type', v ->> 'type',
      'make', v ->> 'make', 'model', v ->> 'model',
      'hired', coalesce((v ->> 'hired')::boolean, false))
    order by v ->> 'type', v ->> 'id'), '[]'::jsonb) end
  from (select to_jsonb(t) as v from public.vehicles t) s
  where v ->> 'type' in ('Excavator', 'Vac truck', 'Tipper truck')
    and not coalesce((v ->> 'archived')::boolean, false);
$$;

-- --------------------------------------------------------------------------
-- 5. Sending a pre start. Checks the sticker code (or that it's office
--    staff), checks what's sent, and saves it. The date, time and record id
--    come from the server, not the phone. At most 5 per machine in 10
--    minutes from a sticker, so a copied link can't flood the office.
-- --------------------------------------------------------------------------
create or replace function public.submit_prestart(p_key text, p_row jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  vid     text := p_row ->> 'vehicleId';
  staff   boolean := is_approved();
  v       jsonb;
  nm      text := btrim(coalesce(p_row ->> 'operatorName', ''));
  loc     text := btrim(coalesce(p_row ->> 'location', ''));
  sig     text := coalesce(p_row ->> 'signature', '');
  dsig    text := coalesce(p_row ->> 'declarationSignature', '');
  pics    jsonb := coalesce(p_row -> 'photos', '{}'::jsonb);
  ph      record;
  pic     jsonb;
  recent  integer;
  r       public.prestarts;
begin
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    raise exception 'Nothing was sent';
  end if;
  if not (staff or prestart_key_ok(vid, p_key)) then
    raise exception 'This QR code isn''t valid any more. Ask the office for a new sticker.';
  end if;
  select to_jsonb(t) into v from public.vehicles t where t.id = vid;
  if v is null
     or coalesce((v ->> 'archived')::boolean, false)
     or v ->> 'type' not in ('Excavator', 'Vac truck', 'Tipper truck') then
    raise exception '% doesn''t do pre starts', coalesce(vid, 'This machine');
  end if;

  if nm = '' then raise exception 'Enter your name.'; end if;
  if loc = '' then raise exception 'Enter the location.'; end if;
  if sig !~ '^data:image/png;base64,' then raise exception 'Sign off at the bottom.'; end if;
  if dsig <> '' and dsig !~ '^data:image/png;base64,' then raise exception 'The declaration signature didn''t come through. Sign it again.'; end if;
  if octet_length(p_row::text) > 12000000 then
    raise exception 'Too many photos to send in one go. Remove a few and try again.';
  end if;
  if coalesce(jsonb_typeof(p_row -> 'items'), '') <> 'array'
     or coalesce(jsonb_typeof(p_row -> 'fit'), '') <> 'array' then
    raise exception 'The checks didn''t come through. Try again.';
  end if;
  if jsonb_array_length(p_row -> 'items') > 40 or jsonb_array_length(p_row -> 'fit') > 12 then
    raise exception 'The checks didn''t come through. Try again.';
  end if;
  if jsonb_typeof(pics) <> 'object' then pics := '{}'::jsonb; end if;
  for ph in select key, value from jsonb_each(pics) loop
    if jsonb_typeof(ph.value) <> 'array' then
      raise exception 'A photo didn''t come through. Remove it and add it again.';
    end if;
    if jsonb_array_length(ph.value) > 6 then
      raise exception 'Too many photos on one check.';
    end if;
    for pic in select value from jsonb_array_elements(ph.value) loop
      if jsonb_typeof(pic) <> 'string' or (pic #>> '{}') !~ '^data:image/(jpeg|png);base64,' then
        raise exception 'A photo didn''t come through. Remove it and add it again.';
      end if;
    end loop;
  end loop;

  if not staff then
    select count(*) into recent from public.prestarts
      where "vehicleId" = vid and "submittedAt" > now() - interval '10 minutes';
    if recent >= 5 then
      raise exception 'Too many pre starts for % in the last few minutes. Try again shortly.', vid;
    end if;
  end if;

  insert into public.prestarts (id, "vehicleId", form, "checkDate", "operatorEmail", "operatorName",
      "otherOperators", location, readings, fit, items, comments, photos, signature, "declarationSignature")
  values (
    'ps-' || substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 12),
    vid,
    case when v ->> 'type' = 'Excavator' then 'excavator' else 'heavy' end,
    (now() at time zone 'Australia/Sydney')::date,
    case when staff then coalesce(auth.jwt() ->> 'email', '') else '' end,
    left(nm, 80),
    left(btrim(coalesce(p_row ->> 'otherOperators', '')), 200),
    left(loc, 200),
    case when jsonb_typeof(p_row -> 'readings') = 'object' and octet_length((p_row -> 'readings')::text) < 4000
         then p_row -> 'readings' else '{}'::jsonb end,
    p_row -> 'fit',
    p_row -> 'items',
    left(coalesce(p_row ->> 'comments', ''), 4000),
    pics, sig, dsig)
  returning * into r;

  return jsonb_build_object('id', r.id, 'damagedCount', r."damagedCount", 'unfit', r.unfit);
end;
$$;

-- --------------------------------------------------------------------------
-- 6. On every new pre start: work out unfit-for-duty and the damaged count,
--    raise a defect for each Damaged check with its note and photos, and add
--    an activity line. All in one transaction: if anything fails, nothing is
--    saved.
-- --------------------------------------------------------------------------
create or replace function public.prestart_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  it         jsonb;
  pics       jsonb;
  def_id     text;
  ids        jsonb := '[]'::jsonb;
  damaged    integer := 0;
  item_label text;
  item_note  text;
  summary    text;
begin
  new."submittedAt" := now();
  if coalesce(new."operatorName", '') = '' then
    new."operatorName" := coalesce(nullif(new."operatorEmail", ''), 'Unknown');
  end if;

  new.unfit := exists (
    select 1 from jsonb_array_elements(coalesce(new.fit, '[]'::jsonb)) with ordinality as f(x, i)
    where f.i <= 4 and f.x ->> 'answer' = 'Yes');

  for it in select x from jsonb_array_elements(coalesce(new.items, '[]'::jsonb)) as e(x) loop
    if it ->> 'result' = 'Damaged' then
      damaged := damaged + 1;
      item_label := left(coalesce(nullif(it ->> 'label', ''), 'Check ' || coalesce(it ->> 'n', '')), 200);
      item_note  := coalesce(it ->> 'note', '');
      pics := coalesce(new.photos -> (it ->> 'n'), '[]'::jsonb);
      if jsonb_typeof(pics) <> 'array' then pics := '[]'::jsonb; end if;
      def_id := 'def-' || substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 12);
      insert into public.defects (id, "vehicleId", "reportedDate", "reportedBy", description, priority, status, photos)
      values (def_id, new."vehicleId", new."checkDate", new."operatorName",
              left('Pre start: ' || item_label || case when item_note <> '' then ' — ' || item_note else '' end, 2000),
              'High', 'Open', pics);
      ids := ids || to_jsonb(def_id);
    end if;
  end loop;
  new."damagedCount" := damaged;
  new."defectIds" := ids;

  summary := case
    when new.unfit and damaged > 0 then 'operator unfit for duty, ' || damaged || ' damaged'
    when new.unfit then 'operator unfit for duty'
    when damaged = 0 then 'all checks OK'
    when damaged = 1 then '1 item damaged, defect raised'
    else damaged || ' items damaged, defects raised' end;
  insert into public.activity (id, ts, "vehicleId", text)
  values ('act-' || substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 12), now(), new."vehicleId",
          'Pre start by ' || new."operatorName" || ': ' || summary);
  return new;
end;
$$;

drop trigger if exists prestarts_before_insert on public.prestarts;
create trigger prestarts_before_insert
  before insert on public.prestarts
  for each row execute function public.prestart_before_insert();

-- --------------------------------------------------------------------------
-- 7. Who may call what. Functions are callable by everyone unless revoked,
--    so revoke first, then allow only what's needed.
-- --------------------------------------------------------------------------
revoke all on function public.my_access()                    from public, anon, authenticated;
revoke all on function public.prestart_key_ok(text, text)    from public, anon, authenticated;
revoke all on function public.prestart_qr_keys(text[])       from public, anon, authenticated;
revoke all on function public.prestart_new_key(text)         from public, anon, authenticated;
revoke all on function public.prestart_machine(text, text)   from public, anon, authenticated;
revoke all on function public.prestart_vehicles()            from public, anon, authenticated;
revoke all on function public.submit_prestart(text, jsonb)   from public, anon, authenticated;

grant execute on function public.my_access()                  to authenticated;
grant execute on function public.prestart_qr_keys(text[])     to authenticated;
grant execute on function public.prestart_new_key(text)       to authenticated;
grant execute on function public.prestart_vehicles()          to authenticated;
-- Open to anyone, but useless without a sticker's code:
grant execute on function public.prestart_machine(text, text) to anon, authenticated;
grant execute on function public.submit_prestart(text, jsonb) to anon, authenticated;

COMMIT;
