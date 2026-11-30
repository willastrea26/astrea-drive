-- =====================================================================
-- Astrea Drive — archive workshops you no longer use, with a reason
--
-- Run in the Supabase SQL Editor. Safe to re-run (if you ran an earlier
-- version of this file, run it again to add the reason and date).
--
-- Workshops are added and edited in the app (Workshops page). "archived"
-- puts an old workshop aside without deleting it: it moves to the page's
-- Archived list, drops out of the booking and vehicle-status pickers, and
-- its geofence is switched off (the app sets "geofenceEnabled" to false
-- when archiving), so vehicles are no longer marked "In workshop" there.
-- "archivedReason" and "archivedAt" record why and when; restoring clears
-- them (the Activity log keeps the history).
--
-- Adding and editing workshops works before this is run; only Archive
-- needs it.
-- =====================================================================

alter table public.workshops add column if not exists archived boolean not null default false;
alter table public.workshops add column if not exists "archivedReason" text not null default '';
alter table public.workshops add column if not exists "archivedAt" timestamptz;
