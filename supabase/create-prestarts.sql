-- ==========================================================================
-- Astrea Drive — pre starts done on the phone (QR code on each machine).
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Operators scan the QR sticker on a heavy vehicle or excavator, sign in once
-- on their phone, and fill in that machine's pre start. A "Damaged" check
-- raises a defect on the vehicle automatically, with the operator's note and
-- photos.
--
--   operators   who may do pre starts. Operators are NOT approved users: they
--               can't see the fleet, costs, rates or anything else. All they
--               can do is read the basics of one pre start machine and submit
--               a pre start under their own email.
--   prestarts   one row per pre start submitted.
--
-- To give an operator access:
--   1. In Astrea Drive: Fleet register › Pre starts › Operators › add their
--      name and email.
--   2. In Supabase: Authentication › Users › Add user › Create new user, with
--      the same email and a password, and tick "Auto Confirm User". Give them
--      the email and password; their phone remembers them after the first
--      sign-in.
-- To take access away: untick "Can do pre starts" in Astrea Drive (or delete
-- the operator there), and delete the user in Supabase if they've left.
-- ==========================================================================

BEGIN;

-- Pre start defects carry the operator's photos. These columns already exist
-- if update-defects-photos.sql and update-defects-cost.sql were run.
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS photos           jsonb   NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS "resolvedPhotos" jsonb   NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.defects ADD COLUMN IF NOT EXISTS cost             numeric NOT NULL DEFAULT 0;

-- --------------------------------------------------------------------------
-- 1. Operators
-- --------------------------------------------------------------------------
create table if not exists public.operators (
  id          text primary key,
  email       text not null,                        -- the address they sign in with
  name        text not null default '',
  active      boolean not null default true,        -- false = can't do pre starts
  "createdAt" timestamptz not null default now()
);
create unique index if not exists operators_email on public.operators (lower(email));

-- True if the signed-in user is an active operator. SECURITY DEFINER so it can
-- read the operators table, which operators themselves can't.
create or replace function public.is_operator()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.operators
    where lower(email) = lower(auth.jwt() ->> 'email') and active
  );
$$;

-- What the signed-in person may do: 'admin' (an approved user: the whole app),
-- 'operator' (pre starts only) or null. The app calls this after sign-in.
create or replace function public.my_access()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select case
    when is_approved() then jsonb_build_object('role', 'admin')
    when is_operator() then jsonb_build_object('role', 'operator', 'name',
      (select name from public.operators where lower(email) = lower(auth.jwt() ->> 'email') limit 1))
    else jsonb_build_object('role', null)
  end;
$$;

-- --------------------------------------------------------------------------
-- 2. Pre starts
-- --------------------------------------------------------------------------
create table if not exists public.prestarts (
  id                      text primary key,
  "vehicleId"             text not null references public.vehicles(id) on delete cascade,
  form                    text not null,                         -- 'excavator' | 'heavy'
  "checkDate"             date not null,
  "submittedAt"           timestamptz not null default now(),    -- set by the server
  "operatorEmail"         text not null default '',              -- set by the server for operators
  "operatorName"          text not null default '',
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

alter table public.operators enable row level security;
alter table public.prestarts enable row level security;
revoke all on table public.operators from anon;
revoke all on table public.prestarts from anon;
grant select, insert, update, delete on table public.operators to authenticated;
grant select, insert, update, delete on table public.prestarts to authenticated;

-- Approved users manage everything (as for every other table).
drop policy if exists "approved users manage operators" on public.operators;
create policy "approved users manage operators" on public.operators
  for all to authenticated using (is_approved()) with check (is_approved());

drop policy if exists "approved users manage prestarts" on public.prestarts;
create policy "approved users manage prestarts" on public.prestarts
  for all to authenticated using (is_approved()) with check (is_approved());

-- Operators: submit pre starts under their own email, and see their own.
drop policy if exists "operators submit prestarts" on public.prestarts;
create policy "operators submit prestarts" on public.prestarts
  for insert to authenticated
  with check (is_operator() and lower("operatorEmail") = lower(auth.jwt() ->> 'email'));

drop policy if exists "operators read own prestarts" on public.prestarts;
create policy "operators read own prestarts" on public.prestarts
  for select to authenticated
  using (is_operator() and lower("operatorEmail") = lower(auth.jwt() ->> 'email'));

-- --------------------------------------------------------------------------
-- 3. What the pre start form may read about a machine. Operators can't read
--    the vehicles table (it holds costs and more), so these return only the
--    basics, and only for the machine types that do pre starts. to_jsonb()
--    keeps them working whether or not the optional vehicle columns
--    (archived, hired, capacity, hours) have been added yet.
-- --------------------------------------------------------------------------
create or replace function public.prestart_vehicle(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v    jsonb;
  sp   text;
  last_ps jsonb;
begin
  if not (is_approved() or is_operator()) then return null; end if;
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

-- The machines an operator can pick from when there's no QR code to scan.
create or replace function public.prestart_vehicles()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select case when is_approved() or is_operator() then coalesce(jsonb_agg(jsonb_build_object(
      'id', v ->> 'id', 'rego', v ->> 'rego', 'type', v ->> 'type',
      'make', v ->> 'make', 'model', v ->> 'model',
      'hired', coalesce((v ->> 'hired')::boolean, false))
    order by v ->> 'type', v ->> 'id'), '[]'::jsonb) end
  from (select to_jsonb(t) as v from public.vehicles t) s
  where v ->> 'type' in ('Excavator', 'Vac truck', 'Tipper truck')
    and not coalesce((v ->> 'archived')::boolean, false);
$$;

revoke all on function public.is_operator()             from anon;
revoke all on function public.my_access()               from anon;
revoke all on function public.prestart_vehicle(text)    from anon;
revoke all on function public.prestart_vehicles()       from anon;
grant execute on function public.is_operator()          to authenticated;
grant execute on function public.my_access()            to authenticated;
grant execute on function public.prestart_vehicle(text) to authenticated;
grant execute on function public.prestart_vehicles()    to authenticated;

-- --------------------------------------------------------------------------
-- 4. On every new pre start: stamp who and when (from the sign-in, not the
--    phone), work out unfit-for-duty and the damaged count, raise a defect
--    for each Damaged check with its note and photos, and add an activity
--    line. SECURITY DEFINER so an operator's pre start can write the defects
--    and activity rows they can't write themselves. All in one transaction:
--    if anything fails, nothing is saved.
-- --------------------------------------------------------------------------
create or replace function public.prestart_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  it      jsonb;
  pics    jsonb;
  def_id  text;
  ids     jsonb := '[]'::jsonb;
  damaged integer := 0;
  op_name text;
  item_label text;
  item_note  text;
  summary text;
begin
  new."submittedAt" := now();
  if not is_approved() then
    new."operatorEmail" := coalesce(auth.jwt() ->> 'email', '');
    select nullif(name, '') into op_name from public.operators
      where lower(email) = lower(new."operatorEmail") limit 1;
    if op_name is not null then new."operatorName" := op_name; end if;
  end if;
  if coalesce(new."operatorName", '') = '' then new."operatorName" := new."operatorEmail"; end if;

  new.unfit := exists (
    select 1 from jsonb_array_elements(coalesce(new.fit, '[]'::jsonb)) with ordinality as f(x, i)
    where f.i <= 4 and f.x ->> 'answer' = 'Yes');

  for it in select x from jsonb_array_elements(coalesce(new.items, '[]'::jsonb)) as e(x) loop
    if it ->> 'result' = 'Damaged' then
      damaged := damaged + 1;
      item_label := coalesce(nullif(it ->> 'label', ''), 'Check ' || coalesce(it ->> 'n', ''));
      item_note  := coalesce(it ->> 'note', '');
      pics  := coalesce(new.photos -> (it ->> 'n'), '[]'::jsonb);
      if jsonb_typeof(pics) <> 'array' then pics := '[]'::jsonb; end if;
      def_id := 'def-' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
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
    when new.unfit then 'operator unfit for duty'
    when damaged = 0 then 'all checks OK'
    when damaged = 1 then '1 item damaged, defect raised'
    else damaged || ' items damaged, defects raised' end;
  insert into public.activity (id, ts, "vehicleId", text)
  values ('act-' || substr(md5(random()::text || clock_timestamp()::text), 1, 12), now(), new."vehicleId",
          'Pre start by ' || new."operatorName" || ': ' || summary);
  return new;
end;
$$;

drop trigger if exists prestarts_before_insert on public.prestarts;
create trigger prestarts_before_insert
  before insert on public.prestarts
  for each row execute function public.prestart_before_insert();

COMMIT;
