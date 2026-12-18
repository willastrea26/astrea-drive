-- ==========================================================================
-- Astrea Drive — previous pre starts on a machine's QR code.
-- Run once in the Supabase SQL Editor, after create-prestarts.sql. Safe to
-- re-run.
--
-- The pre start page a machine's QR sticker opens gets a "Previous pre
-- starts" list: the machine's pre starts at its current job, each as its
-- filled-in PDF, plus all of them as one PDF. Like the paper book kept in
-- the cab, so they can be shown on site.
--
-- "Its current job" is the job site on its latest pre start. Pre starts count
-- as the same job when their job sites match, ignoring capitals, spaces and
-- punctuation ("5 Smith St, Penrith" = "5 smith st penrith"). So someone on
-- one job never sees the machine's records from other jobs. When the machine
-- moves and its first pre start is done at the new site, the list switches
-- to the new job.
--
-- Both functions need the sticker's code (or office staff), and check the
-- machine the same way prestart_machine() does. Nothing else changes.
-- ==========================================================================

BEGIN;

-- A job site reduced to letters and numbers, lower case, for matching.
create or replace function public.prestart_site_key(s text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(regexp_replace(coalesce(s, ''), '[^[:alnum:]]+', '', 'g'));
$$;

-- The list: the current job's site, the machine's serial number (the VIN
-- field, which its PDFs show), and each of that job's pre starts in brief,
-- newest first (the latest 400).
create or replace function public.prestart_history(p_id text, p_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v    jsonb;
  site text;
begin
  if not (is_approved() or prestart_key_ok(p_id, p_key)) then return null; end if;
  select to_jsonb(t) into v from public.vehicles t where t.id = p_id;
  if v is null
     or coalesce((v ->> 'archived')::boolean, false)
     or v ->> 'type' not in ('Excavator', 'Vac truck', 'Tipper truck') then
    return null;
  end if;
  select p.location into site from public.prestarts p
  where p."vehicleId" = p_id order by p."submittedAt" desc limit 1;
  return jsonb_build_object(
    'site', site,
    'vin', v ->> 'vin',
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'form', q.form, 'formVersion', q.readings -> 'formVersion',
               'checkDate', q."checkDate", 'submittedAt', q."submittedAt",
               'operatorName', q."operatorName", 'otherOperators', q."otherOperators",
               'location', q.location, 'damagedCount', q."damagedCount", 'unfit', q.unfit,
               'faultHazard', q.readings ->> 'faultHazard', 'faultRepair', q.readings ->> 'faultRepair')
             order by q."submittedAt" desc)
      from (select * from public.prestarts x
            where site is not null
              and x."vehicleId" = p_id
              and prestart_site_key(x.location) = prestart_site_key(site)
            order by x."submittedAt" desc
            limit 400) q
    ), '[]'::jsonb));
end;
$$;

-- One of those pre starts in full (answers, signatures, photos), for its PDF.
-- Only one of the machine's current job: any other id gets nothing.
create or replace function public.prestart_record(p_id text, p_key text, p_ps text)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v    jsonb;
  site text;
  r    jsonb;
begin
  if not (is_approved() or prestart_key_ok(p_id, p_key)) then return null; end if;
  select to_jsonb(t) into v from public.vehicles t where t.id = p_id;
  if v is null
     or coalesce((v ->> 'archived')::boolean, false)
     or v ->> 'type' not in ('Excavator', 'Vac truck', 'Tipper truck') then
    return null;
  end if;
  select p.location into site from public.prestarts p
  where p."vehicleId" = p_id order by p."submittedAt" desc limit 1;
  if site is null then return null; end if;
  select to_jsonb(x) into r from public.prestarts x
  where x.id = p_ps
    and x."vehicleId" = p_id
    and prestart_site_key(x.location) = prestart_site_key(site);
  -- The office login of whoever sent it from Drive isn't on the PDF: leave it out.
  return r - 'operatorEmail';
end;
$$;

revoke all on function public.prestart_site_key(text)              from public, anon, authenticated;
revoke all on function public.prestart_history(text, text)         from public, anon, authenticated;
revoke all on function public.prestart_record(text, text, text)    from public, anon, authenticated;
grant execute on function public.prestart_history(text, text)      to anon, authenticated;
grant execute on function public.prestart_record(text, text, text) to anon, authenticated;

COMMIT;
