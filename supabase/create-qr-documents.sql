-- ==========================================================================
-- Astrea Drive — documents on a machine's QR code.
-- Run once in the Supabase SQL Editor, after create-prestarts.sql (the QR
-- stickers) and update-documents-storage.sql (uploaded files). Safe to re-run.
--
-- On an excavator's, vac truck's or tipper's Documents tab, the office ticks
-- "QR code" next to a document. Anyone who scans that machine's QR sticker
-- can then open or download it on their phone, with no login. Nothing shows
-- until it's ticked, so receipts and the like stay private.
--
-- How: ticking copies the file into the public "qr-documents" bucket under a
-- long random folder name, and unticking deletes the copy (its link stops
-- working). Files in a public bucket download by their exact link, but nobody
-- outside the office can list the bucket, so the links can't be found without
-- prestart_documents() below, which hands them out only for the sticker's
-- code (or to office staff). Nothing in the private "documents" bucket changes.
-- ==========================================================================

BEGIN;

-- 1. Where a document's QR copy is ('' = not on the QR code).
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS "qrPath" text NOT NULL DEFAULT '';

-- 2. The public bucket for the copies.
INSERT INTO storage.buckets (id, name, public)
VALUES ('qr-documents', 'qr-documents', true)
ON CONFLICT (id) DO UPDATE SET public = true;

-- 3. Only office staff (approved users) can add, change, list or delete
--    copies. No policy for anyone else: downloading a public bucket's file by
--    its exact link needs none, and without one nobody else can list it.
DROP POLICY IF EXISTS "approved users read qr documents"   ON storage.objects;
DROP POLICY IF EXISTS "approved users add qr documents"    ON storage.objects;
DROP POLICY IF EXISTS "approved users update qr documents" ON storage.objects;
DROP POLICY IF EXISTS "approved users delete qr documents" ON storage.objects;

CREATE POLICY "approved users read qr documents"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'qr-documents' AND is_approved());

CREATE POLICY "approved users add qr documents"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'qr-documents' AND is_approved());

CREATE POLICY "approved users update qr documents"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'qr-documents' AND is_approved())
  WITH CHECK (bucket_id = 'qr-documents' AND is_approved());

CREATE POLICY "approved users delete qr documents"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'qr-documents' AND is_approved());

-- 4. The QR page's list: a machine's ticked documents, only with its sticker
--    code (or for office staff), in the Documents tab's order. Same checks as
--    prestart_machine(): no list for an archived machine or one without a
--    sticker. to_jsonb() keeps it working whether or not the optional
--    sortIndex column (update-documents-order.sql) has been added.
create or replace function public.prestart_documents(p_id text, p_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v jsonb;
begin
  if not (is_approved() or prestart_key_ok(p_id, p_key)) then return null; end if;
  select to_jsonb(t) into v from public.vehicles t where t.id = p_id;
  if v is null
     or coalesce((v ->> 'archived')::boolean, false)
     or v ->> 'type' not in ('Excavator', 'Vac truck', 'Tipper truck') then
    return null;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', d ->> 'id',
             'name', d ->> 'name',
             'category', coalesce(d ->> 'category', ''),
             'sizeBytes', coalesce((d ->> 'sizeBytes')::bigint, 0),
             'qrPath', d ->> 'qrPath')
           order by coalesce((d ->> 'sortIndex')::numeric, 0),
                    (d ->> 'uploadedAt')::timestamptz desc nulls last,
                    d ->> 'name')
    from (select to_jsonb(x) as d from public.documents x where x."vehicleId" = p_id) s
    where coalesce(d ->> 'qrPath', '') <> ''
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.prestart_documents(text, text) from public, anon, authenticated;
grant execute on function public.prestart_documents(text, text) to anon, authenticated;

COMMIT;

-- So the app sees the new column straight away.
NOTIFY pgrst, 'reload schema';
