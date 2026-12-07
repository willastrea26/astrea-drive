-- Astrea Drive — standpipe register (Compliance registers › Standpipes).
-- Run once in the Supabase SQL Editor.
--
-- Sydney Water hires Astrea metered standpipes under a permit, so the vac
-- trucks can draw water from street hydrants. Every 3 months each meter is
-- read and the readings sent back to Sydney Water, which bills the water used
-- since the previous reading. The meters move between vac trucks.
--
--   standpipes          one row per standpipe (meter number, permit, status,
--                       the truck it's on now, when its next reading is due)
--   standpipe_readings  every reading sent, per standpipe (the app works out
--                       the water used since the previous one)
--   standpipe_moves     every time a standpipe moves to a different truck

create table if not exists public.standpipes (
  id                 text primary key,
  "meterNumber"      text not null unique,                 -- e.g. YFPM0006, as on the Sydney Water form
  permit             text not null default '',             -- e.g. 6348974
  status             text not null default 'In use',       -- In use / Spare / Returned
  "vehicleId"        text references public.vehicles(id) on delete set null,   -- the truck it's on now
  "nextReadingDue"   date,
  notes              text not null default '',
  "createdAt"        timestamptz not null default now()
);

create table if not exists public.standpipe_readings (
  id                 text primary key,
  "standpipeId"      text not null references public.standpipes(id) on delete cascade,
  "readDate"         date not null,
  reading            numeric not null check (reading >= 0),  -- the meter's running total
  "vehicleId"        text,                                   -- the truck it was on when read
  note               text not null default '',
  "createdAt"        timestamptz not null default now()
);
create index if not exists standpipe_readings_pipe_idx on public.standpipe_readings ("standpipeId", "readDate");

create table if not exists public.standpipe_moves (
  id                 text primary key,
  "standpipeId"      text not null references public.standpipes(id) on delete cascade,
  "movedAt"          date not null,
  "fromVehicleId"    text,
  "toVehicleId"      text,
  note               text not null default '',
  "createdAt"        timestamptz not null default now()
);
create index if not exists standpipe_moves_pipe_idx on public.standpipe_moves ("standpipeId", "movedAt");

-- Same access as the other registers: approved users only.
do $$
declare t text;
begin
  foreach t in array array['standpipes', 'standpipe_readings', 'standpipe_moves'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('drop policy if exists "approved users read %1$s" on public.%1$I', t);
    execute format('drop policy if exists "approved users write %1$s" on public.%1$I', t);
    execute format('drop policy if exists "approved users update %1$s" on public.%1$I', t);
    execute format('drop policy if exists "approved users delete %1$s" on public.%1$I', t);
    execute format('create policy "approved users read %1$s" on public.%1$I for select to authenticated using (is_approved())', t);
    execute format('create policy "approved users write %1$s" on public.%1$I for insert to authenticated with check (is_approved())', t);
    execute format('create policy "approved users update %1$s" on public.%1$I for update to authenticated using (is_approved()) with check (is_approved())', t);
    execute format('create policy "approved users delete %1$s" on public.%1$I for delete to authenticated using (is_approved())', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
