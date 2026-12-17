/*
 * Data store — the single source of truth for every screen.
 *
 * Backed by Supabase (see supabase/schema.sql for the tables and RLS
 * policies). Reads are served from an in-memory mirror of every table —
 * all()/get() stay synchronous so view code doesn't need to change —
 * refilled by load() on sign-in, on a timer, and after every write.
 * Writes (insert/update/remove/log) hit Supabase first and only touch the
 * local mirror once the database confirms the change, so a failed write
 * can't get out of sync with what's actually saved.
 *
 * Calendar and Tracker both read the same `bookings` collection, which is
 * what keeps them in sync with each other.
 */
window.AD = window.AD || {};

AD.store = (function () {
  const TABLES = ['vehicles', 'drivers', 'sites', 'bookings', 'services', 'defects', 'documents', 'power_tools', 'workshops', 'activity'];
  let db = Object.fromEntries(TABLES.map((t) => [t, []]));
  const listeners = new Set();

  function sb() { return AD.sb; }

  function emit(coll) {
    if (coll === 'vehicles' || coll === '*') activeCache = { src: null, out: [] };   // a vehicle changed (e.g. archived): rebuild the active list
    listeners.forEach((fn) => fn(coll));
  }

  const uid = (prefix) => prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /**
   * Refetch every table. Call after sign-in, and periodically to pick up
   * other users' changes.
   *
   * The activity log is the one table with an order the views depend on —
   * the dashboard takes the first 6 entries and expects the newest — and
   * it's the one table that grows without bound, so it's capped here.
   */
  const ACTIVITY_LIMIT = 100;
  const PRESTART_DAYS = 120;
  const PRESTART_COLS = 'id,vehicleId,form,checkDate,submittedAt,operatorEmail,operatorName,otherOperators,location,readings,fit,unfit,items,damagedCount,comments,defectIds';

  function query(t) {
    const q = sb().from(t).select('*');
    return t === 'activity' ? q.order('ts', { ascending: false }).limit(ACTIVITY_LIMIT) : q;
  }

  // Recent odometer snapshots, for distance-driven (usage). Loaded separately
  // and tolerantly: the table may not exist yet on older databases, and a
  // missing table must not break the rest of the app's data load.
  const ODO_READING_DAYS = 45;
  // Optional tables that failed to load (usually: migration not run yet),
  // so a page can say "run the setup SQL" instead of failing on save.
  const unavailable = new Set();
  // Supabase returns at most 1,000 rows per request (the project's max-rows
  // setting), however high a .limit() asks for. Tables that can grow past that
  // — fuel transactions, daily telematics — are fetched page by page, ordered
  // on a unique key so no row is skipped or repeated between pages. Without
  // this, rows past the first 1,000 were saved but never loaded, so an import
  // looked lost after a refresh.
  async function loadOptional(table, build, columns = '*', order = null) {
    try {
      if (!order) {
        const { data, error } = await build(sb().from(table).select(columns));
        if (error) { unavailable.add(table); return []; }
        unavailable.delete(table);
        return data || [];
      }
      const out = [];
      for (let from = 0; from < 500000;) {
        let q = build(sb().from(table).select(columns));
        order.forEach((col) => { q = q.order(col, { ascending: true }); });
        const { data, error } = await q.range(from, from + 999);
        if (error) { unavailable.add(table); return []; }
        if (!data || !data.length) break;
        out.push(...data);
        from += data.length;   // step by what came back, in case the server caps pages lower than 1,000
      }
      unavailable.delete(table);
      return out;
    } catch (e) {
      unavailable.add(table);
      return [];
    }
  }

  async function load() {
    const since = new Date(Date.now() - ODO_READING_DAYS * 86400000).toISOString().slice(0, 10);
    // Daily telematics: 40 days covers the rolling charts, but the dashboard's
    // year-to-date totals need everything since 1 January — so reach back to
    // whichever is earlier. One row per tracked vehicle per day, so this stays
    // small; if the tracked fleet ever grows enough to near the row cap below,
    // move these totals to a server-side aggregate instead.
    const rollingSince = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
    const yearSince = new Date().getFullYear() + '-01-01';
    const dailySince = rollingSince < yearSince ? rollingSince : yearSince;
    const prestartSince = new Date(Date.now() - PRESTART_DAYS * 86400000).toISOString().slice(0, 10);
    const [results, readings, workHours, tripStats, workDaily, fuel, vehicleCosts, syncLog, employees, employeeDocs, techDevices, equipment, employeeRates, standpipes, standpipeReadings, standpipeMoves, prestarts] = await Promise.all([
      Promise.all(TABLES.map(query)),
      loadOptional('odometer_readings', (q) => q.gte('readDate', since), '*', ['id']),
      loadOptional('vehicle_work_hours', (q) => q),
      loadOptional('vehicle_trip_stats', (q) => q),
      loadOptional('vehicle_work_hours_daily', (q) => q.gte('day', dailySince), '*', ['day', 'vehicleId']),
      loadOptional('fuel_entries', (q) => q, '*', ['id']),
      // Kept optional so the app still loads before the vehicle-costs migration
      // has been applied. The Costs tab can already show fuel, services and
      // repairs, while manual rego / insurance entries become available as soon
      // as the table exists.
      loadOptional('vehicle_costs', (q) => q, '*', ['id']),
      // GPS sync run history (dashboard's "Telematic inputs") — most recent first.
      // Not "details" (the per-vehicle breakdown): the dashboard fetches that
      // for one run only when it's clicked, so it isn't downloaded 100 times over.
      loadOptional('sync_log', (q) => q.order('ranAt', { ascending: false }).limit(100),
        'id,source,depth,quick,ok,updated,verified,dailyRecorded,tripStatsRecorded,workHoursRecorded,error,ranAt'),
      // Employee register — optional until create-employees.sql is run.
      loadOptional('employees', (q) => q.order('name')),
      // Employee personal documents — optional until create-employee-documents.sql is run.
      loadOptional('employee_documents', (q) => q.order('uploadedAt', { ascending: false })),
      // Technology register — optional until create-tech-devices.sql is run.
      loadOptional('tech_devices', (q) => q),
      // Equipment register — optional until create-equipment.sql is run.
      loadOptional('equipment', (q) => q),
      // Employee rates — optional until create-employee-rates.sql is run, and
      // RESTRICTED: people not on the rates_viewers list just get no rows.
      loadOptional('employee_rates', (q) => q),
      // Standpipe register — optional until create-standpipes.sql is run.
      loadOptional('standpipes', (q) => q),
      loadOptional('standpipe_readings', (q) => q, '*', ['id']),
      loadOptional('standpipe_moves', (q) => q, '*', ['id']),
      // Pre starts sent from the QR codes — optional until create-prestarts.sql is run.
      // The last PRESTART_DAYS only, and without the photos and signatures (fetched
      // when one is opened), so this stays light however many are done.
      loadOptional('prestarts', (q) => q.gte('checkDate', prestartSince), PRESTART_COLS, ['id'])
    ]);
    const next = {};
    results.forEach((r, i) => {
      if (r.error) throw r.error;
      next[TABLES[i]] = r.data;
    });
    next.odometer_readings = readings;
    next.vehicle_work_hours = workHours;
    next.vehicle_trip_stats = tripStats;
    next.vehicle_work_hours_daily = workDaily;
    next.fuel_entries = fuel;
    next.vehicle_costs = vehicleCosts;
    next.sync_log = syncLog;
    next.employees = employees;
    next.employee_documents = employeeDocs;
    next.tech_devices = techDevices;
    next.equipment = equipment;
    next.employee_rates = employeeRates;
    next.standpipes = standpipes;
    next.standpipe_readings = standpipeReadings;
    next.standpipe_moves = standpipeMoves;
    next.prestarts = prestarts;
    next.toll_entries = db.toll_entries || [];   // loaded on demand (loadTolls), kept across refreshes
    db = next;
    emit('*');
  }

  /** Bulk-import fuel-card rows (WEX/BP export). Upserts on the row id so
   *  re-importing the same file doesn't double-count. Returns the saved rows. */
  async function importFuel(rows) {
    if (!rows || !rows.length) return [];
    const saved = [];
    // Chunk to keep each request small.
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { data, error } = await sb().from('fuel_entries').upsert(chunk, { onConflict: 'id' }).select();
      if (error) throw error;
      saved.push(...(data || []));
    }
    db.fuel_entries = (db.fuel_entries || []).filter((r) => !saved.some((s) => s.id === r.id)).concat(saved);
    emit('fuel_entries');
    return saved;
  }

  /**
   * Toll lines (Linkt). Loaded on demand by the Cost sheet rather than with
   * everything else: a quarter is ~8,000 rows, more than one request returns
   * (Supabase caps responses at 1,000 rows), and no other screen needs them.
   * Only the columns the app uses. A year of statements is ~32,000 rows, so
   * the pages are fetched SIX AT A TIME rather than one after another (which
   * took about a minute), with progress reported as they arrive.
   */
  const TOLL_COLS = 'id,vehicleId,date,plate,tag,road,kind,amount,statement,periodStart,periodEnd';
  const TOLL_PAGE = 1000, TOLL_PARALLEL = 6;
  let tollsState = 'idle';   // idle | loading | ready | missing
  let tollsReloadQueued = false;
  let tollsProgress = { loaded: 0, total: 0 };
  const tollProgressFns = new Set();
  const tollProgressEmit = () => tollProgressFns.forEach((fn) => { try { fn(tollsProgress); } catch (e) { /* display only */ } });

  async function loadTolls(force) {
    // A forced reload (after an import) that arrives mid-load runs again once
    // the current load finishes, so freshly imported lines always show.
    if (tollsState === 'loading') { if (force) tollsReloadQueued = true; return tollsState; }
    if (!force && (tollsState === 'ready' || tollsState === 'missing')) return tollsState;
    tollsState = 'loading';
    const fail = () => { unavailable.add('toll_entries'); tollsState = 'missing'; db.toll_entries = []; };
    try {
      // How many rows, so the pages can be fetched side by side.
      const head = await sb().from('toll_entries').select('id', { count: 'exact', head: true });
      if (head.error) { fail(); emit('toll_entries'); return tollsState; }
      const total = head.count || 0;
      tollsProgress = { loaded: 0, total };
      tollProgressEmit();
      const pages = Math.ceil(total / TOLL_PAGE);
      const got = new Array(pages);
      let next = 0, short = false;
      // One page, retried up to three times: with ~30 pages in flight, a single
      // dropped request used to fail the whole load and leave tolls out silently.
      const fetchPage = async (p) => {
        for (let attempt = 1; ; attempt++) {
          const res = await sb().from('toll_entries').select(TOLL_COLS).order('id').range(p * TOLL_PAGE, p * TOLL_PAGE + TOLL_PAGE - 1);
          if (!res.error || attempt >= 3) return res;
          await new Promise((r) => setTimeout(r, 600 * attempt));
        }
      };
      const worker = async () => {
        while (next < pages) {
          const p = next++;
          const { data, error } = await fetchPage(p);
          if (error) throw error;
          got[p] = data || [];
          if (p < pages - 1 && got[p].length < TOLL_PAGE) short = true;   // server pages smaller than 1,000
          tollsProgress = { loaded: Math.min(total, tollsProgress.loaded + got[p].length), total };
          tollProgressEmit();
        }
      };
      await Promise.all(Array.from({ length: Math.min(TOLL_PARALLEL, pages) }, worker));
      let out = [].concat(...got.map((g) => g || []));
      // If the server caps pages below 1,000, some rows were skipped: fall
      // back to stepping through by however many come back.
      if (short || out.length < total) {
        out = [];
        for (let from = 0; from < 1000000;) {
          const { data, error } = await sb().from('toll_entries').select(TOLL_COLS).order('id').range(from, from + TOLL_PAGE - 1);
          if (error) throw error;
          if (!data || !data.length) break;
          out.push(...data);
          from += data.length;
        }
      }
      unavailable.delete('toll_entries');
      db.toll_entries = out;
      tollsState = 'ready';
    } catch (e) {
      fail();
    }
    if (tollsReloadQueued) { tollsReloadQueued = false; return loadTolls(true); }
    emit('toll_entries');
    return tollsState;
  }
  /** Follow toll loading progress ({ loaded, total }); returns an unsubscribe function. */
  function onTollProgress(fn) { tollProgressFns.add(fn); return () => tollProgressFns.delete(fn); }

  /** Bulk-import Linkt toll lines. Upserts on the deterministic row id, so re-importing a statement can't double-count. */
  async function importTolls(rows, onProgress) {
    if (!rows || !rows.length) return 0;
    let done = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { error } = await sb().from('toll_entries').upsert(chunk, { onConflict: 'id' });
      if (error) throw error;
      done += chunk.length;
      if (onProgress) onProgress(done, rows.length);
    }
    await loadTolls(true);
    return done;
  }

  /** Insert-or-update rows on their id (e.g. an imported invoice re-imported):
   *  the same document saved twice updates one row instead of adding a second. */
  async function upsert(coll, rows) {
    if (!rows || !rows.length) return [];
    const { data, error } = await sb().from(coll).upsert(rows, { onConflict: 'id' }).select();
    if (error) throw error;
    const saved = data || [];
    db[coll] = (db[coll] || []).filter((r) => !saved.some((s) => s.id === r.id)).concat(saved);
    emit(coll);
    return saved;
  }

  // Archived vehicles (sold, written off: update-vehicles-archive.sql) are left
  // out of all('vehicles'), so every list, register, picker and count works on
  // the current fleet. get() still finds them, so their profile, costs and
  // documents open as normal; withArchived() is for the few places that need
  // them too (the Archived list, and matching imported costs by rego).
  // The filtered list is kept until the vehicles change, so callers that cache
  // on the array's identity (e.g. toll matching) keep hitting their cache.
  let activeCache = { src: null, out: [] };
  function all(coll) {
    const rows = db[coll] || [];
    if (coll !== 'vehicles') return rows;
    if (activeCache.src !== rows || activeCache.len !== rows.length) activeCache = { src: rows, len: rows.length, out: rows.filter((v) => !v.archived) };
    return activeCache.out;
  }
  function withArchived(coll) { return db[coll] || []; }
  function get(coll, id) { return (db[coll] || []).find((r) => r.id === id) || null; }

  async function insert(coll, row, prefix) {
    const rec = Object.assign({ id: row.id || uid(prefix || coll.slice(0, 3)) }, row);
    const { data, error } = await sb().from(coll).insert(rec).select().single();
    if (error) throw error;
    if (coll === 'activity') db[coll].unshift(data); else db[coll].push(data);
    emit(coll);
    return data;
  }

  async function update(coll, id, patch) {
    const { data, error } = await sb().from(coll).update(patch).eq('id', id).select().single();
    if (error) throw error;
    const i = db[coll].findIndex((r) => r.id === id);
    if (i >= 0) db[coll][i] = data; else db[coll].push(data);
    emit(coll);
    return data;
  }

  async function remove(coll, id) {
    const { error } = await sb().from(coll).delete().eq('id', id);
    if (error) throw error;
    const i = db[coll].findIndex((r) => r.id === id);
    if (i >= 0) db[coll].splice(i, 1);
    emit(coll);
  }

  async function log(text, vehicleId) {
    const row = { ts: new Date().toISOString(), vehicleId: vehicleId || '', text, userEmail: AD.currentUserEmail || '' };
    try {
      return await insert('activity', row, 'act');
    } catch (e) {
      // Falls back to logging without the author until update-activity-user.sql has been run.
      const msg = String((e && (e.message || e.details || e.hint)) || e);
      if (!/pgrst204|42703|schema cache|could not find/i.test(msg)) throw e;
      const stripped = Object.assign({}, row); delete stripped.userEmail;
      return insert('activity', stripped, 'act');
    }
  }

  function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  // ---------- Document storage -----------------------------------------
  // Files live in the private 'documents' bucket in Supabase Storage. The
  // documents table row holds the metadata; the file is pulled through a
  // short-lived signed URL only when someone asks to open or download it.
  const BUCKET = 'documents';
  const safeName = (name) => (name || 'file').replace(/[^\w.\-]+/g, '_').slice(0, 80);

  async function uploadDocument(file, { vehicleId, name, category }) {
    const path = `${vehicleId}/${uid('doc')}-${safeName(file.name)}`;
    const up = await sb().storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
    if (up.error) throw up.error;
    let who = '';
    try { const { data } = await sb().auth.getUser(); who = (data && data.user && data.user.email) || ''; } catch (e) { /* leave blank */ }
    // Append to the end: one past the highest existing sortIndex for this vehicle.
    const maxIdx = db.documents.reduce((m, r) => r.vehicleId === vehicleId && typeof r.sortIndex === 'number' && r.sortIndex > m ? r.sortIndex : m, -1);
    const rec = {
      vehicleId, name: name || file.name, category: category || '', placeholder: false,
      storagePath: path, contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size || 0, uploadedAt: new Date().toISOString(), uploadedBy: who,
      sortIndex: maxIdx + 1
    };
    try {
      return await insert('documents', rec, 'doc');
    } catch (dbErr) {
      // The sortIndex column only exists once update-documents-order.sql has run.
      // If it's missing, insert without the ordering field so uploads still work.
      const msg = String((dbErr && (dbErr.message || dbErr.details || dbErr.hint)) || dbErr);
      if ('sortIndex' in rec && /sortindex|pgrst204|42703|schema cache|could not find/i.test(msg)) {
        delete rec.sortIndex;
        try {
          return await insert('documents', rec, 'doc');
        } catch (retryErr) {
          try { await sb().storage.from(BUCKET).remove([path]); } catch (e) { /* best effort */ }
          throw retryErr;
        }
      }
      // Metadata insert failed for some other reason — don't orphan the blob.
      try { await sb().storage.from(BUCKET).remove([path]); } catch (e) { /* best effort */ }
      throw dbErr;
    }
  }

  /** Rename a category: update every document under `oldCat` for this vehicle
   *  to `newCat`. Merges into an existing category if newCat already exists. */
  async function renameDocumentCategory(vehicleId, oldCat, newCat) {
    const rows = db.documents.filter((r) => r.vehicleId === vehicleId && ((r.category || '').trim() || 'Uncategorised') === oldCat);
    await Promise.all(rows.map((r) => update('documents', r.id, { category: newCat })));
  }

  /** Persist a new document order. `ordered` is [{ id, category, sortIndex }].
   *  Only rows whose sortIndex or category actually changed are written. */
  async function reorderDocuments(ordered) {
    const tasks = [];
    ordered.forEach((o) => {
      const cur = db.documents.find((r) => r.id === o.id);
      if (!cur) return;
      const patch = {};
      if (cur.sortIndex !== o.sortIndex) patch.sortIndex = o.sortIndex;
      if (o.category != null && (cur.category || '') !== o.category) patch.category = o.category;
      if (Object.keys(patch).length) tasks.push(update('documents', o.id, patch));
    });
    await Promise.all(tasks);
  }

  // ---------- Documents on a machine's QR code --------------------------
  // Ticking "QR code" on a document copies its file into the public
  // 'qr-documents' bucket under a long random folder name; only the machine's
  // sticker code gets the list of those links (prestart_documents() in
  // supabase/create-qr-documents.sql). Unticking deletes the copy, so its old
  // link stops working. The file in the private bucket is never touched.
  const QR_BUCKET = 'qr-documents';
  const extOf = (s) => (String(s || '').match(/\.[a-z0-9]{1,8}$/i) || [''])[0];

  async function setDocumentOnQr(doc, on) {
    if (!doc || !doc.storagePath) throw new Error('that document has no file attached');
    if (on) {
      if (doc.qrPath) return doc;
      const name = String(doc.name || 'document');
      const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      const path = `${doc.vehicleId}/${random}/${safeName(extOf(name) ? name.slice(0, -extOf(name).length) : name)}${extOf(doc.storagePath) || extOf(name)}`;
      const cp = await sb().storage.from(BUCKET).copy(doc.storagePath, path, { destinationBucket: QR_BUCKET });
      if (cp.error) throw cp.error;
      try {
        return await update('documents', doc.id, { qrPath: path });
      } catch (e) {
        try { await sb().storage.from(QR_BUCKET).remove([path]); } catch (x) { /* best effort */ }
        throw e;
      }
    }
    if (!doc.qrPath) return doc;
    const old = doc.qrPath;
    const rec = await update('documents', doc.id, { qrPath: '' });
    try { await sb().storage.from(QR_BUCKET).remove([old]); } catch (e) { /* no longer listed anywhere */ }
    return rec;
  }

  /** Short-lived signed URL for a file in the private bucket.
   *  Pass { download: 'filename.ext' } to make the response Content-Disposition:
   *  attachment, which forces the browser to download rather than render inline —
   *  the OS then opens the file with its default handler (Adobe Reader for PDFs,
   *  Excel for xlsx, etc). */
  async function signDocumentUrl(storagePath, expiresInSec = 300, opts = {}) {
    const sbOpts = opts.download ? { download: opts.download } : undefined;
    const { data, error } = await sb().storage.from(BUCKET).createSignedUrl(storagePath, expiresInSec, sbOpts);
    if (error) throw error;
    return data.signedUrl;
  }

  /** Remove the row AND the backing file (if any). Order: file first — if that
   *  fails, we keep the row so the user sees something to retry; if it succeeds
   *  but the row delete fails, the row is just an orphan metadata entry which
   *  the UI already treats as "no file attached". */
  async function removeDocument(doc) {
    if (doc.qrPath) {
      // Its QR copy first, so its link stops working (see setDocumentOnQr).
      try { await sb().storage.from(QR_BUCKET).remove([doc.qrPath]); } catch (e) { /* best effort */ }
    }
    if (doc.storagePath) {
      const { error } = await sb().storage.from(BUCKET).remove([doc.storagePath]);
      if (error && error.statusCode !== '404' && error.statusCode !== 404) throw error;
    }
    return remove('documents', doc.id);
  }

  // ---------- Vehicle photos (gallery) ----------------------------------
  async function uploadVehiclePhoto(file, vehicleId) {
    if (!file || !/^image\//.test(file.type)) throw new Error('Not an image file');
    const path = `photos/${vehicleId}/${uid('pho')}-${safeName(file.name)}`;
    const up = await sb().storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    if (up.error) throw up.error;
    const photo = { id: uid('pho'), path, ts: new Date().toISOString() };
    const v = get('vehicles', vehicleId);
    const photos = [...(v.photos || []), photo];
    await update('vehicles', vehicleId, { photos });
    return photo;
  }

  async function removeVehiclePhoto(vehicleId, photoId) {
    const v = get('vehicles', vehicleId);
    const removed = (v.photos || []).find((p) => p.id === photoId);
    const photos = (v.photos || []).filter((p) => p.id !== photoId);
    if (removed && removed.path) {
      try { await sb().storage.from(BUCKET).remove([removed.path]); } catch (e) { /* best effort */ }
    }
    await update('vehicles', vehicleId, { photos });
  }

  /** Upload one of an employee's personal documents into the private bucket
   *  (employees/<id>/…) and record it. If the record can't be saved, the file
   *  is deleted again so nothing is left orphaned in storage. */
  async function uploadEmployeeDocument(file, employeeId) {
    const path = `employees/${employeeId}/${uid('doc')}-${safeName(file.name)}`;
    const up = await sb().storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
    if (up.error) throw up.error;
    let who = '';
    try { const { data } = await sb().auth.getUser(); who = (data && data.user && data.user.email) || ''; } catch (e) { /* leave blank */ }
    const rec = {
      employeeId, name: file.name, storagePath: path, contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size || 0, uploadedAt: new Date().toISOString(), uploadedBy: who
    };
    try {
      const saved = await insert('employee_documents', rec, 'edoc');
      // Newest first, matching the load order.
      db.employee_documents = [saved].concat(db.employee_documents.filter((d) => d.id !== saved.id));
      return saved;
    } catch (dbErr) {
      try { await sb().storage.from(BUCKET).remove([path]); } catch (e) { /* best effort */ }
      throw dbErr;
    }
  }

  /** Delete an employee document: the file first, then its record. */
  async function removeEmployeeDocument(doc) {
    if (doc.storagePath) {
      const { error } = await sb().storage.from(BUCKET).remove([doc.storagePath]);
      if (error && error.statusCode !== '404' && error.statusCode !== 404) throw error;
    }
    return remove('employee_documents', doc.id);
  }

  return { load, all, withArchived, get, available: (table) => !unavailable.has(table), insert, update, upsert, remove, log, on, uid, importFuel, loadTolls, importTolls, tollsState: () => tollsState, tollsProgress: () => tollsProgress, onTollProgress, uploadDocument, signDocumentUrl, removeDocument, setDocumentOnQr, renameDocumentCategory, reorderDocuments, uploadVehiclePhoto, removeVehiclePhoto, uploadEmployeeDocument, removeEmployeeDocument };
})();
