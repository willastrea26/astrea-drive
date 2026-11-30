-- =====================================================================
-- Astrea Drive — archive workshops you no longer use
--
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Workshops are now added and edited in the app (Workshops page). This
-- adds "archived" so an old workshop can be put aside without deleting it:
-- archived workshops move to the page's Archived list, drop out of the
-- booking and vehicle-status pickers, and their geofence is switched off
-- (the app sets "geofenceEnabled" to false when archiving), so vehicles are
-- no longer marked "In workshop" there. Restoring brings it all back.
--
-- Adding and editing workshops works before this is run; only Archive
-- needs it.
-- =====================================================================

alter table public.workshops add column if not exists archived boolean not null default false;
