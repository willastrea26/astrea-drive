-- Astrea Drive — archive vehicles (sold, written off, returned) without deleting them.
-- Run once in the Supabase SQL Editor.
--
-- An archived vehicle drops out of the Fleet register's Owned / Hired lists,
-- the dashboard, compliance registers, the tracker and every picker, but its
-- record, costs, documents, services, defects and photos are all kept and
-- stay on its profile (Fleet register > Archived). Its past spend still
-- counts in the Cost sheet, and imports still match it by rego, because that
-- money was really spent. Restoring clears the three archive fields.

alter table public.vehicles add column if not exists archived boolean not null default false;
alter table public.vehicles add column if not exists "archivedReason" text not null default '';   -- Sold / Written off / Returned / Other
alter table public.vehicles add column if not exists "archivedAt" date;                          -- when it left the fleet
alter table public.vehicles add column if not exists "archivedNote" text not null default '';     -- buyer, claim number, etc.

notify pgrst, 'reload schema';
