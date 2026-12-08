/*
 * Standpipe register (a tab in Compliance registers).
 *
 * Sydney Water hires Astrea metered standpipes under a permit so the vac
 * trucks can fill from street hydrants. Every 3 months each meter is read and
 * the readings sent back; Sydney Water bills the water used since the
 * previous reading. Each reading is the meter's running total, like an
 * odometer, so "used" is always this reading minus the one before.
 * Standpipes move between vac trucks: each move is kept (standpipe_moves),
 * and each reading remembers the truck it was on.
 * The Sydney Water reading form PDF can be imported straight in
 * (AD.standpipeImport): it adds any new meters and records the readings.
 * Tables: supabase/create-standpipes.sql.
 */
AD.views = AD.views || {};

AD.STANDPIPE_STATUSES = ['In use', 'Spare', 'Returned'];

AD.standpipes = (function () {
  const T = AD.time;
  const byMeter = (a, b) => String(a.meterNumber || '').localeCompare(String(b.meterNumber || ''), undefined, { numeric: true });
  const all = () => (AD.store.all('standpipes') || []).slice().sort(byMeter);
  /** Readings for one standpipe, oldest first, each with `used` since the one before (null for the first). */
  function history(id) {
    const rs = (AD.store.all('standpipe_readings') || []).filter((r) => r.standpipeId === id)
      .sort((a, b) => String(a.readDate).localeCompare(String(b.readDate)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return rs.map((r, i) => ({ ...r, used: i ? Number(r.reading) - Number(rs[i - 1].reading) : null }));
  }
  const latest = (id) => { const h = history(id); return h.length ? h[h.length - 1] : null; };
  const moves = (id) => (AD.store.all('standpipe_moves') || []).filter((m) => m.standpipeId === id)
    .sort((a, b) => String(b.movedAt).localeCompare(String(a.movedAt)) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const truck = (vid) => {
    if (!vid) return '';
    const v = AD.store.get('vehicles', vid);
    return v ? `${v.id}${v.rego ? ' · ' + v.rego : ''}` : vid;
  };
  const num = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? '' : Number(n).toLocaleString('en-AU', { maximumFractionDigits: 2 }));
  /** key + n months, kept to the last day of a shorter month (30 Nov + 3 → 28 Feb). */
  function addMonths(key, n) {
    const { y, m, d } = T.parseKey(key);
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    return `${t.getUTCFullYear()}-${T.pad(t.getUTCMonth() + 1)}-${T.pad(Math.min(d, last))}`;
  }
  /** Trucks a standpipe can go on: the active vac trucks, plus whatever it's on now. */
  function truckOptions(current) {
    const list = AD.logic.vacTrucks().map((v) => [v.id, `${v.id}${v.rego ? ' · ' + v.rego : ''}`]);
    if (current && !list.some(([id]) => id === current)) list.unshift([current, truck(current)]);
    return [['', 'Not on a truck (depot)']].concat(list);
  }
  const missingTable = (e) => /standpipe|42P01|PGRST205|schema cache|could not find the table|does not exist/i.test(String((e && (e.message || e.details || e.code)) || e));
  return { all, history, latest, moves, truck, num, addMonths, truckOptions, missingTable };
})();

/** Add / edit a standpipe. Records a move whenever the truck changes. */
AD.standpipeForm = function (pipe, onSaved) {
  const { esc, options, formData, showErrors, modal, toast } = AD.ui;
  const S = AD.standpipes, T = AD.time;
  const isNew = !pipe;
  const permits = [...new Set(S.all().map((p) => p.permit).filter(Boolean))];
  const p = pipe || { meterNumber: '', permit: permits[0] || '', status: 'In use', vehicleId: '', nextReadingDue: '', notes: '' };
  const today = T.todayKey();

  modal({
    title: isNew ? 'Add standpipe' : `Edit ${p.meterNumber}`,
    body: `
      <form class="form-grid" novalidate>
        <div class="field"><label>Meter number <span class="req">*</span></label><input type="text" name="meterNumber" value="${esc(p.meterNumber)}" placeholder="e.g. YFPM0006" autocomplete="off"><div class="help">As printed on the Sydney Water reading form.</div></div>
        <div class="field"><label>Permit number</label><input type="text" name="permit" value="${esc(p.permit)}" placeholder="e.g. 6348974"></div>
        <div class="field"><label>Status</label><select name="status">${options(AD.STANDPIPE_STATUSES, p.status || 'In use')}</select><div class="help">Returned standpipes stay listed with their readings.</div></div>
        <div class="field"><label>Currently on</label><select name="vehicleId">${options(S.truckOptions(p.vehicleId), p.vehicleId || '')}</select></div>
        <div class="field" id="sp-moved-wrap" hidden><label>Moved on</label><input type="date" name="movedAt" value="${today}" max="${today}"><div class="help">Kept in its history.</div></div>
        <div class="field"><label>Next reading due</label><input type="date" name="nextReadingDue" value="${esc(p.nextReadingDue || '')}"><div class="help">Sydney Water asks every 3 months.</div></div>
        <div class="field full"><label>Notes</label><textarea name="notes" rows="2" maxlength="400">${esc(p.notes || '')}</textarea></div>
      </form>
      <div class="form-actions">
        <button class="btn btn-ghost" data-close type="button">Cancel</button>
        <button class="btn btn-primary" data-save type="button">${isNew ? 'Add standpipe' : 'Save changes'}</button>
      </div>`,
    onMount(el, close) {
      const form = el.querySelector('form');
      el.querySelector('[data-close]').onclick = close;
      const movedWrap = el.querySelector('#sp-moved-wrap');
      const syncMoved = () => { movedWrap.hidden = (form.elements.vehicleId.value || '') === (p.vehicleId || '') || isNew; };
      form.elements.vehicleId.onchange = syncMoved;
      form.elements.status.onchange = () => { if (form.elements.status.value === 'Returned') { form.elements.vehicleId.value = ''; syncMoved(); } };
      const saveBtn = el.querySelector('[data-save]');
      saveBtn.onclick = async () => {
        const d = formData(form);
        const meter = d.meterNumber.toUpperCase().replace(/\s+/g, '');
        const err = {};
        if (!meter) err.meterNumber = 'Enter the meter number.';
        else if (S.all().some((x) => x.id !== p.id && String(x.meterNumber).toUpperCase() === meter)) err.meterNumber = 'That meter is already in the register.';
        if (d.movedAt && d.movedAt > today) err.movedAt = 'Can’t be in the future.';
        if (!showErrors(form, err)) return;
        const vehicleId = d.status === 'Returned' ? null : (d.vehicleId || null);
        const rec = { meterNumber: meter, permit: d.permit, status: d.status, vehicleId, nextReadingDue: d.nextReadingDue || null, notes: d.notes };
        saveBtn.disabled = true;
        let saved;
        try {
          saved = isNew ? await AD.store.insert('standpipes', rec, 'SP') : await AD.store.update('standpipes', p.id, rec);
          if ((vehicleId || '') !== (p.vehicleId || '') && (vehicleId || p.vehicleId)) {
            await AD.store.insert('standpipe_moves', { standpipeId: saved.id, movedAt: isNew ? today : (d.movedAt || today), fromVehicleId: p.vehicleId || null, toVehicleId: vehicleId }, 'SPM');
          }
          try { await AD.store.log(isNew ? `Standpipe ${meter} added${vehicleId ? ' on ' + vehicleId : ''}` : `Standpipe ${meter} updated${(vehicleId || '') !== (p.vehicleId || '') ? ` (moved to ${vehicleId || 'the depot'})` : ''}`, vehicleId || ''); } catch (e) { /* best-effort */ }
          toast(isNew ? `Standpipe ${meter} added` : `Standpipe ${meter} saved`);
        } catch (e) {
          saveBtn.disabled = false;
          const msg = String((e && (e.message || e.details)) || e);
          toast(/23505|duplicate/i.test(msg + (e && e.code)) ? 'That meter is already in the register.'
            : S.missingTable(e) ? 'Run supabase/create-standpipes.sql in Supabase first.' : 'Could not save the standpipe: ' + msg, 'error');
          return;
        }
        close();
        onSaved && onSaved(saved);
      };
    }
  });
};

/** One reading round: every standpipe at once, like the Sydney Water form. */
AD.standpipeReadingsForm = function (onSaved) {
  const { esc, modal, toast } = AD.ui;
  const S = AD.standpipes, T = AD.time;
  const today = T.todayKey();
  const pipes = S.all().filter((p) => p.status !== 'Returned');
  if (!pipes.length) { toast('Add the standpipes first.', 'warning'); return; }

  modal({
    title: 'Add readings',
    wide: true,
    body: `
      <p class="modal-lede">Copy each meter’s number from its dials, including leading zeros, as you do on the Sydney Water form. Leave a meter blank to skip it.</p>
      <form novalidate>
        <div class="form-grid">
          <div class="field"><label>Reading date <span class="req">*</span></label><input type="date" name="readDate" value="${today}" max="${today}"></div>
          <div class="field"><label>Next readings due</label><input type="date" name="nextDue" value="${S.addMonths(today, 3)}"><div class="help">3 months on. Change it if Sydney Water asks sooner.</div></div>
        </div>
        <div class="table-wrap" style="margin-top:12px"><table class="data">
          <thead><tr><th>Meter</th><th class="col-opt">Currently on</th><th>Last reading</th><th style="width:170px">New reading</th><th>Used</th></tr></thead>
          <tbody>
            ${pipes.map((p) => {
              const last = S.latest(p.id);
              return `<tr data-pipe="${esc(p.id)}">
                <td><span class="id">${esc(p.meterNumber)}</span>${p.permit ? `<span class="t2">Permit ${esc(p.permit)}</span>` : ''}</td>
                <td class="col-opt">${esc(S.truck(p.vehicleId)) || '<span class="muted">Depot</span>'}</td>
                <td>${last ? `${S.num(last.reading)}<span class="t2">${T.fmtKey(String(last.readDate).slice(0, 10))}</span>` : '<span class="muted">None yet</span>'}</td>
                <td><input type="number" min="0" step="any" inputmode="decimal" name="r-${esc(p.id)}" aria-label="New reading for ${esc(p.meterNumber)}" style="width:100%"></td>
                <td data-used class="muted">—</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table></div>
        <p class="field-error" id="sp-err" role="alert"></p>
      </form>
      <div class="form-actions">
        <button class="btn btn-ghost" data-close type="button">Cancel</button>
        <button class="btn btn-primary" data-save type="button">Save readings</button>
      </div>`,
    onMount(el, close) {
      const form = el.querySelector('form');
      el.querySelector('[data-close]').onclick = close;
      const errBox = el.querySelector('#sp-err');
      const rows = () => pipes.map((p) => ({ p, last: S.latest(p.id), input: form.elements['r-' + p.id], cell: el.querySelector(`tr[data-pipe="${CSS.escape(p.id)}"] [data-used]`) }));
      const showUsed = () => rows().forEach(({ last, input, cell }) => {
        const v = input.value.trim();
        if (v === '' || !last) { cell.textContent = v === '' ? '—' : 'First reading'; cell.className = 'muted'; return; }
        const used = Number(v) - Number(last.reading);
        cell.textContent = used < 0 ? 'Lower than last' : S.num(used);
        cell.className = used < 0 ? 'flag flag-red' : '';
      });
      form.addEventListener('input', showUsed);
      const saveBtn = el.querySelector('[data-save]');
      saveBtn.onclick = async () => {
        errBox.textContent = '';
        const date = form.elements.readDate.value, nextDue = form.elements.nextDue.value;
        if (!date || date > today) { errBox.textContent = 'Enter the reading date (not in the future).'; return; }
        const filled = rows().filter((r) => r.input.value.trim() !== '');
        if (!filled.length) { errBox.textContent = 'Enter at least one reading.'; return; }
        for (const r of filled) {
          const v = Number(r.input.value);
          if (!Number.isFinite(v) || v < 0) { errBox.textContent = `${r.p.meterNumber}: enter the number on the dials.`; r.input.focus(); return; }
          const before = S.history(r.p.id).filter((h) => String(h.readDate).slice(0, 10) < date).pop();
          if (before && v < Number(before.reading)) {
            errBox.textContent = `${r.p.meterNumber}: ${S.num(v)} is lower than its last reading (${S.num(before.reading)} on ${T.fmtKey(String(before.readDate).slice(0, 10))}). Check the dials.`;
            r.input.focus(); return;
          }
        }
        saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
        try {
          for (const r of filled) {
            const reading = Number(r.input.value);
            // A second reading on the same date corrects the first rather than adding another.
            const same = S.history(r.p.id).find((h) => String(h.readDate).slice(0, 10) === date);
            if (same) await AD.store.update('standpipe_readings', same.id, { reading, vehicleId: r.p.vehicleId || null });
            else await AD.store.insert('standpipe_readings', { standpipeId: r.p.id, readDate: date, reading, vehicleId: r.p.vehicleId || null }, 'SPR');
            if (nextDue) await AD.store.update('standpipes', r.p.id, { nextReadingDue: nextDue });
          }
          try { await AD.store.log(`Standpipe readings for ${T.fmtKey(date)} recorded (${filled.length} meter${filled.length === 1 ? '' : 's'})`); } catch (e) { /* best-effort */ }
          toast(`Readings saved for ${filled.length} standpipe${filled.length === 1 ? '' : 's'}`);
        } catch (e) {
          saveBtn.disabled = false; saveBtn.textContent = 'Save readings';
          errBox.textContent = S.missingTable(e) ? 'Run supabase/create-standpipes.sql in Supabase first.' : 'Could not save: ' + ((e && e.message) || e);
          return;
        }
        close();
        onSaved && onSaved();
      };
    }
  });
};

/**
 * Reads the Sydney Water standpipe reading form (the filled-in PDF): the
 * permit number, then each meter with its reading and reading date. The typed
 * values sit a few points above or below their meter's row, so they don't
 * share a text line with it; each value is paired with the meter nearest to it
 * on the page (within half a row), never by line order.
 */
AD.standpipeFormPdf = (function () {
  const METER = /^[A-Z]{2,5}\d{3,6}$/;
  const DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;
  const READING = /^\d{1,10}(\.\d+)?$/;

  function dateKey(s) {
    const m = DATE.exec(s);
    if (!m) return null;
    const d = +m[1], mo = +m[2], y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  /** Positioned words. Dial digits typed one per box ("0 0 0 0 4 6 3") stay one reading. */
  function wordsOf(cells) {
    const out = [];
    cells.forEach((c) => {
      const s = String(c.s || '').trim();
      if (/^\d[\d ]*$/.test(s)) { out.push({ x: c.x, y: c.y, s: s.replace(/\s+/g, '') }); return; }
      s.split(/\s+/).forEach((w, i) => out.push({ x: c.x + i, y: c.y, s: w }));
    });
    return out;
  }
  /** Nearest first: each meter takes at most one value, each value goes to one meter, and only one to its right. */
  function pair(meters, values, tol) {
    const cand = [];
    meters.forEach((m, mi) => values.forEach((v, vi) => {
      const dy = Math.abs(v.y - m.y);
      if (dy <= tol && v.x > m.x) cand.push({ mi, vi, dy });
    }));
    cand.sort((a, b) => a.dy - b.dy);
    const got = new Map(), taken = new Set();
    cand.forEach(({ mi, vi }) => { if (!got.has(mi) && !taken.has(vi)) { got.set(mi, values[vi]); taken.add(vi); } });
    return got;
  }

  function parse(pages) {
    const text = pages.map((p) => p.join('\n')).join('\n');
    const pm = /Permit\s*(?:number|no\.?|#)?\s*[:#]?\s*(\d{4,})/i.exec(text);
    const rows = [], seen = new Set();
    pages.forEach((lines) => {
      const cells = lines.cells || [];
      // Values live under the column headings; skip everything above them (the permit number among it).
      const head = cells.find((c) => /meter\s*(number|reading)|reading\s*date/i.test(c.s));
      const words = wordsOf(cells).filter((w) => !head || w.y > head.y + 1);
      const meters = words.filter((w) => METER.test(w.s)).sort((a, b) => a.y - b.y);
      if (!meters.length) return;
      const gaps = meters.slice(1).map((m, i) => m.y - meters[i].y).filter((g) => g > 4).sort((a, b) => a - b);
      const tol = (gaps.length ? gaps[Math.floor(gaps.length / 2)] : 30) / 2;
      const readings = pair(meters, words.filter((w) => READING.test(w.s)), tol);
      const dates = pair(meters, words.filter((w) => dateKey(w.s)), tol);
      meters.forEach((m, i) => {
        if (seen.has(m.s)) return;
        seen.add(m.s);
        const r = readings.get(i), d = dates.get(i);
        rows.push({ meter: m.s, readingText: r ? r.s : '', reading: r ? Number(r.s) : null, date: d ? dateKey(d.s) : null });
      });
    });
    return { permit: pm ? pm[1] : '', rows, hasText: !!text.trim() };
  }

  return { parse, dateKey };
})();

/**
 * Import the Sydney Water reading form: drop the PDF, check what was read,
 * and it adds any standpipes not yet in the register and records each reading.
 * Nothing is saved until Import is pressed. Importing the same form twice
 * changes nothing (its readings show as already recorded).
 */
AD.standpipeImport = function (onSaved) {
  const { esc, options, modal, toast } = AD.ui;
  const S = AD.standpipes, T = AD.time;
  const PDFJS_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const today = T.todayKey();
  let fileUrl = null;

  function loadPDFJS() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PDFJS_SRC;
      s.onload = () => {
        if (!window.pdfjsLib) { reject(new Error('The PDF reader did not load.')); return; }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        resolve(window.pdfjsLib);
      };
      s.onerror = () => reject(new Error('Could not load the PDF reader. Check your internet connection.'));
      document.head.appendChild(s);
    });
  }

  modal({
    title: 'Import Sydney Water form',
    wide: true,
    body: `<div id="spi-body">${dropStep()}</div>`,
    onMount: (el, close) => wireDrop(el.querySelector('#spi-body'), close),
    onClose: () => { if (fileUrl) URL.revokeObjectURL(fileUrl); }
  });

  function dropStep(err) {
    return `
      <p class="note">Drop the <b>standpipe meter reading form</b> from Sydney Water (the PDF with the permit number, meter numbers and readings). Each meter’s reading and date are read off it, and any standpipe not yet in the register is added. You check everything before it’s saved.</p>
      <label class="fi-drop" id="spi-drop" style="margin-top:14px">
        <input type="file" id="spi-file" accept=".pdf,application/pdf" hidden>
        <span class="fi-drop-ico">${AD.icons.file}</span>
        <span class="fi-drop-main">Drop the form here, or <b>browse</b></span>
        <span class="fi-drop-sub">Nothing is saved until you press Import.</span>
      </label>
      ${err ? `<p class="fi-err" role="alert">${esc(err)}</p>` : ''}`;
  }

  function wireDrop(box, close) {
    const drop = box.querySelector('#spi-drop'), input = box.querySelector('#spi-file');
    input.addEventListener('change', () => input.files[0] && handleFile(input.files[0], box, close));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f, box, close); });
  }

  async function handleFile(file, box, close) {
    const fail = (msg) => { box.innerHTML = dropStep(msg); wireDrop(box, close); };
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { fail('That isn’t a PDF. Drop the Sydney Water reading form PDF.'); return; }
    box.innerHTML = `<p class="note">Reading <b>${esc(file.name)}</b>…</p>`;
    let form;
    try {
      const pages = await AD.linkt.readPages(file, await loadPDFJS());
      form = AD.standpipeFormPdf.parse(pages);
    } catch (e) { fail('Could not read that PDF: ' + ((e && e.message) || e)); return; }
    if (!form.hasText) { fail('This PDF has no readable text (it looks like a scan or photo). Use Add readings and type the numbers in instead.'); return; }
    if (!form.rows.length) { fail('No standpipe meter numbers were found in this PDF. Is it the Sydney Water standpipe reading form? You can still use Add readings.'); return; }
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    fileUrl = URL.createObjectURL(file);
    reviewStep(box, close, file, form);
  }

  function reviewStep(box, close, file, form) {
    const pipes = S.all();
    const find = (meter) => pipes.find((p) => String(p.meterNumber || '').toUpperCase() === meter) || null;
    // A reading the form left undated takes the date most of the others share.
    const counts = {};
    form.rows.forEach((r) => { if (r.date) counts[r.date] = (counts[r.date] || 0) + 1; });
    const common = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || b.localeCompare(a))[0] || '';
    const rows = form.rows.map((r) => ({ ...r, pipe: find(r.meter), date: r.date || (r.reading != null ? common : '') }));
    const newest = rows.map((r) => r.date).filter(Boolean).sort().pop();
    const onForm = new Set(rows.map((r) => r.meter));
    const missing = pipes.filter((p) => p.status !== 'Returned' && !onForm.has(String(p.meterNumber || '').toUpperCase())
      && (!form.permit || !p.permit || p.permit === form.permit));
    const adding = rows.filter((r) => !r.pipe).length;

    box.innerHTML = `
      <p class="note">Read from <b>${esc(file.name)}</b> (<a href="${fileUrl}" target="_blank" rel="noopener">open it</a>)${form.permit ? ` · permit <b>${esc(form.permit)}</b>` : ''} · ${rows.length} meter${rows.length === 1 ? '' : 's'}${adding ? `, ${adding} not yet in the register` : ''}.
        Check each reading against the form; you can correct any of them here.</p>
      <form novalidate>
        <div class="form-grid" style="margin-top:12px">
          <div class="field"><label for="spi-next">Next readings due</label><input type="date" id="spi-next" name="nextDue" value="${newest ? S.addMonths(newest, 3) : ''}"><div class="help">3 months after these readings. Change it if Sydney Water asks sooner.</div></div>
        </div>
        <div class="table-wrap" style="margin-top:12px"><table class="data">
          <thead><tr><th style="width:36px"><span class="hide">Import</span></th><th>Meter</th><th>Currently on</th><th style="width:160px">Read on</th><th style="width:150px">Reading</th><th>Used since last</th></tr></thead>
          <tbody>
            ${rows.map((r, i) => `<tr data-i="${i}">
              <td><input type="checkbox" data-inc aria-label="Import ${esc(r.meter)}"></td>
              <td><span class="id">${esc(r.meter)}</span><span class="t2">${r.pipe ? (r.pipe.status === 'Returned' ? 'In the register (marked Returned)' : 'In the register') : '<b class="flag-green">New:</b> will be added'}</span></td>
              <td>${r.pipe ? (esc(S.truck(r.pipe.vehicleId)) || '<span class="muted">Depot</span>')
                : `<select data-truck aria-label="Truck ${esc(r.meter)} is on">${options(S.truckOptions(''), '')}</select>`}</td>
              <td><input type="date" data-date value="${esc(r.date || '')}" max="${today}" aria-label="Reading date for ${esc(r.meter)}" style="width:100%"></td>
              <td><input type="number" data-reading min="0" step="any" inputmode="decimal" value="${r.reading != null ? esc(String(r.reading)) : ''}" aria-label="Reading for ${esc(r.meter)}" style="width:100%">
                ${r.readingText ? `<span class="t2">Form: ${esc(r.readingText)}</span>` : '<span class="t2">Blank on the form</span>'}</td>
              <td data-used></td>
            </tr>`).join('')}
          </tbody>
        </table></div>
        ${missing.length ? `<p class="note" style="margin-top:12px">Not on this form: <b>${missing.map((p) => esc(p.meterNumber)).join(', ')}</b>. If ${missing.length === 1 ? 'it has' : 'they have'} gone back to Sydney Water, edit ${missing.length === 1 ? 'it' : 'them'} in the register and set the status to Returned.</p>` : ''}
        <p class="field-error" id="spi-err" role="alert"></p>
      </form>
      <div class="form-actions">
        <button class="btn btn-ghost" data-back type="button">Choose another file</button>
        <button class="btn btn-ghost" data-cancel type="button">Cancel</button>
        <button class="btn btn-primary" data-save type="button">Import</button>
      </div>`;

    const form$ = box.querySelector('form');
    const errBox = box.querySelector('#spi-err');
    const saveBtn = box.querySelector('[data-save]');
    box.querySelector('[data-cancel]').onclick = close;
    box.querySelector('[data-back]').onclick = () => { box.innerHTML = dropStep(); wireDrop(box, close); };
    const trs = [...box.querySelectorAll('tr[data-i]')];
    const ui = (i) => {
      const tr = trs[i];
      return { inc: tr.querySelector('[data-inc]'), date: tr.querySelector('[data-date]'), reading: tr.querySelector('[data-reading]'), truck: tr.querySelector('[data-truck]'), used: tr.querySelector('[data-used]') };
    };

    /** What importing row i would do, from what's in its inputs now. */
    function assess(i) {
      const r = rows[i], u = ui(i);
      const raw = u.reading.value.trim(), date = u.date.value;
      const out = { hasReading: raw !== '', value: Number(raw), date, before: null, same: null, problem: '', dup: false };
      if (!out.hasReading) return out;
      if (!Number.isFinite(out.value) || out.value < 0) { out.problem = 'Enter the number on the dials'; return out; }
      if (!date) { out.problem = 'Enter the reading date'; return out; }
      if (date > today) { out.problem = 'Date is in the future'; return out; }
      if (r.pipe) {
        const h = S.history(r.pipe.id);
        out.before = h.filter((x) => String(x.readDate).slice(0, 10) < date).pop() || null;
        out.same = h.find((x) => String(x.readDate).slice(0, 10) === date) || null;
      }
      if (out.same && Number(out.same.reading) === out.value) out.dup = true;
      else if (out.before && out.value < Number(out.before.reading)) out.problem = `Lower than the last reading (${S.num(out.before.reading)} on ${T.fmtKey(String(out.before.readDate).slice(0, 10))})`;
      return out;
    }

    function paint(i, first) {
      const r = rows[i], u = ui(i), a = assess(i);
      // A meter already in the register with no reading has nothing to import; a reading already saved starts unticked.
      u.inc.disabled = !!(r.pipe && !a.hasReading);
      if (u.inc.disabled) u.inc.checked = false;
      else if (first) u.inc.checked = !a.problem && !a.dup;
      let text, cls = '';
      if (!a.hasReading) { text = r.pipe ? 'Nothing to record' : 'Standpipe only, no reading'; cls = 'muted'; }
      else if (a.problem) { text = a.problem; cls = 'flag flag-red'; }
      else if (a.dup) { text = 'Already recorded'; cls = 'muted'; }
      else {
        const used = a.before ? a.value - Number(a.before.reading) : null;
        text = used == null ? 'First reading' : S.num(used);
        if (used == null) cls = 'muted';
        if (a.same) text += ` (replaces ${S.num(a.same.reading)} on the same date)`;
      }
      u.used.textContent = text;
      u.used.className = cls;
      return a;
    }

    function plan() {
      const p = rows.map((r, i) => ({ r, i, a: assess(i), on: ui(i).inc.checked }));
      const chosen = p.filter((x) => x.on);
      return {
        chosen,
        add: chosen.filter((x) => !x.r.pipe).length,
        record: chosen.filter((x) => x.a.hasReading && !x.a.dup && !x.a.problem).length
      };
    }
    function label() {
      const { add, record } = plan();
      const parts = [];
      if (record) parts.push(`record ${record} reading${record === 1 ? '' : 's'}`);
      if (add) parts.push(`add ${add} standpipe${add === 1 ? '' : 's'}`);
      saveBtn.textContent = parts.length ? 'Import: ' + parts.join(', ') : 'Nothing to import';
      saveBtn.disabled = !parts.length;
    }
    rows.forEach((_, i) => paint(i, true));
    label();
    form$.addEventListener('input', (e) => {
      const tr = e.target.closest('tr[data-i]');
      if (tr && !e.target.matches('[data-inc]')) {
        const i = +tr.dataset.i, a = paint(i, false), u = ui(i);
        // Fixing a reading ticks it again; one that's now a problem or a duplicate is unticked.
        if (!u.inc.disabled) u.inc.checked = !a.problem && !a.dup;
      }
      label();
    });
    form$.addEventListener('change', label);

    saveBtn.onclick = async () => {
      errBox.textContent = '';
      const { chosen } = plan();
      const bad = chosen.find((x) => x.a.problem);
      if (bad) { errBox.textContent = `${bad.r.meter}: ${bad.a.problem}. Correct it or untick it.`; ui(bad.i).reading.focus(); return; }
      const nextDue = form$.elements.nextDue.value;
      saveBtn.disabled = true; saveBtn.textContent = 'Importing…';
      let added = 0, recorded = 0;
      const dates = new Set();
      try {
        for (const { r, i, a } of chosen) {
          const u = ui(i);
          const write = a.hasReading && !a.dup;
          let pipe = r.pipe;
          if (!pipe) {
            const vehicleId = (u.truck && u.truck.value) || null;
            pipe = await AD.store.insert('standpipes', { meterNumber: r.meter, permit: form.permit || '', status: 'In use', vehicleId, nextReadingDue: (write && nextDue) || null, notes: '' }, 'SP');
            if (vehicleId) await AD.store.insert('standpipe_moves', { standpipeId: pipe.id, movedAt: today, fromVehicleId: null, toVehicleId: vehicleId }, 'SPM');
            added++;
          }
          if (write) {
            if (a.same) await AD.store.update('standpipe_readings', a.same.id, { reading: a.value, vehicleId: pipe.vehicleId || null });
            else await AD.store.insert('standpipe_readings', { standpipeId: pipe.id, readDate: a.date, reading: a.value, vehicleId: pipe.vehicleId || null, note: 'Sydney Water form' }, 'SPR');
            recorded++;
            dates.add(a.date);
          }
          // Fill a missing permit, and move the due date on, but never back for an older form.
          const latest = S.latest(pipe.id);
          const patch = {};
          if (r.pipe && !r.pipe.permit && form.permit) patch.permit = form.permit;
          if (r.pipe && write && nextDue && (!latest || String(latest.readDate).slice(0, 10) <= a.date)) patch.nextReadingDue = nextDue;
          if (Object.keys(patch).length) await AD.store.update('standpipes', pipe.id, patch);
        }
        const when = [...dates].sort().map((d) => T.fmtKey(d)).join(', ');
        const summary = [recorded ? `${recorded} reading${recorded === 1 ? '' : 's'}${when ? ' for ' + when : ''}` : '', added ? `${added} standpipe${added === 1 ? '' : 's'} added` : ''].filter(Boolean).join(', ');
        try { await AD.store.log(`Sydney Water standpipe form imported: ${summary}`); } catch (e) { /* best-effort */ }
        toast(`Imported: ${summary}`);
      } catch (e) {
        errBox.textContent = (S.missingTable(e) ? 'Run supabase/create-standpipes.sql in Supabase first.' : 'Could not finish the import: ' + ((e && (e.message || e.details)) || e))
          + (added || recorded ? ' Some rows were saved. Close this and import the form again; anything already saved shows as already recorded.' : '');
        saveBtn.hidden = true;
        onSaved && onSaved();
        return;
      }
      close();
      onSaved && onSaved();
    };
  }
};

AD.views.standpipes = (function () {
  const { esc, pageHeader, dash, modal, toast } = AD.ui;
  const S = AD.standpipes, T = AD.time, I = AD.icons;
  let root = null;

  /**
   * Days until the next reading, as the same coloured chip the fleet register
   * uses for rego and service: green when well clear, amber within 30 days,
   * red within 7 days or overdue.
   */
  function countdown(key) {
    if (!key) return '';
    const days = T.daysBetween(T.todayKey(), String(key).slice(0, 10));
    const tone = days <= 7 ? 'red' : days <= 30 ? 'amber' : 'green';
    const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
    const text = days < 0 ? `${plural(-days)} overdue` : days === 0 ? 'Due today' : `${plural(days)} to go`;
    return `<span class="attn-chip attn-${tone}" style="margin-top:4px" title="Readings due ${esc(T.fmtKey(String(key).slice(0, 10)))}"><span class="attn-chip-ico">${I.calendar}</span><span class="attn-chip-txt">${text}</span></span>`;
  }
  const truckCell = (vid) => {
    if (!vid) return '<span class="muted">Depot</span>';
    return `<a href="#/vehicle/${encodeURIComponent(vid)}">${esc(S.truck(vid))}</a>`;
  };

  function render(el) {
    root = el;
    draw();
  }

  function draw() {
    if (!AD.store.available('standpipes')) {
      root.innerHTML = `${pageHeader({ title: 'Standpipe register', sub: 'Sydney Water metered standpipes for the vac trucks' })}
        <p class="empty">The standpipe register isn’t set up yet. Run <b>supabase/create-standpipes.sql</b> in the Supabase SQL Editor, then reload.</p>`;
      return;
    }
    const pipes = S.all();
    const live = pipes.filter((p) => p.status !== 'Returned');
    const permits = [...new Set(pipes.map((p) => p.permit).filter(Boolean))];
    // The latest reading round: the most recent reading date, and the water used since the round before.
    const lastDates = live.map((p) => S.latest(p.id)).filter(Boolean).map((r) => String(r.readDate).slice(0, 10)).sort();
    const lastRound = lastDates[lastDates.length - 1] || '';
    const roundUsed = live.reduce((n, p) => { const l = S.latest(p.id); return l && String(l.readDate).slice(0, 10) === lastRound && l.used != null ? n + l.used : n; }, 0);
    const sub = pipes.length
      ? `${live.length} standpipe${live.length === 1 ? '' : 's'} in use or spare${permits.length ? ` · permit ${permits.map(esc).join(', ')}` : ''}${lastRound ? ` · last readings ${T.fmtKey(lastRound)}${roundUsed ? `, ${S.num(roundUsed)} used since the round before` : ''}` : ''}`
      : 'Sydney Water metered standpipes for the vac trucks';

    root.innerHTML = `
      ${pageHeader({
        title: 'Standpipe register',
        sub,
        actions: `<button class="btn btn-secondary" id="sp-add">${I.plus} Add standpipe</button>
          <button class="btn btn-secondary" id="sp-read"${live.length ? '' : ' disabled'}>${I.edit} Add readings</button>
          <button class="btn btn-primary" id="sp-import">${I.file} Import Sydney Water form</button>`
      })}
      ${pipes.length ? `<div class="table-wrap"><table class="data">
        <thead><tr>
          <th style="width:150px">Meter</th>
          <th class="col-opt">Currently on</th>
          <th>Status</th>
          <th>Last reading</th>
          <th class="col-opt">Used since previous</th>
          <th style="min-width:150px">Next reading due</th>
          <th class="col-action col-opt"><span class="hide">Actions</span></th>
        </tr></thead>
        <tbody>
          ${pipes.map((p) => {
            const last = S.latest(p.id), due = p.status === 'Returned' ? '' : countdown(p.nextReadingDue);
            return `<tr${p.status === 'Returned' ? ' class="muted"' : ''}>
              <td><span class="id">${esc(p.meterNumber)}</span>${p.permit ? `<span class="t2">Permit ${esc(p.permit)}</span>` : ''}</td>
              <td class="col-opt">${p.status === 'Returned' ? dash : truckCell(p.vehicleId)}</td>
              <td>${esc(p.status || 'In use')}</td>
              <td>${last ? `${S.num(last.reading)}<span class="t2">${T.fmtKey(String(last.readDate).slice(0, 10))}</span>` : '<span class="muted">None yet</span>'}</td>
              <td class="col-opt">${last && last.used != null ? S.num(last.used) : dash}</td>
              <td>${p.nextReadingDue ? `${T.fmtKey(String(p.nextReadingDue).slice(0, 10))}${due ? `<div>${due}</div>` : ''}` : dash}</td>
              <td class="col-action col-opt" style="white-space:nowrap">
                <button class="btn btn-sm btn-ghost" data-hist="${esc(p.id)}">History</button>
                <button class="btn btn-sm btn-ghost" data-edit="${esc(p.id)}">Edit</button>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
      <p class="section-foot muted small">Each reading is the meter’s running total, like an odometer; “used” is the difference from the reading before, which is what Sydney Water bills. Readings are due every 3 months.</p>`
      : `<p class="empty">No standpipes yet. Use <b>Import Sydney Water form</b> and drop in the reading form PDF: every meter on it is added and its readings recorded. You can also add standpipes one at a time.</p>`}`;

    root.querySelector('#sp-add').onclick = () => AD.standpipeForm(null, () => draw());
    root.querySelector('#sp-import').onclick = () => AD.standpipeImport(() => draw());
    const readBtn = root.querySelector('#sp-read');
    if (readBtn) readBtn.onclick = () => AD.standpipeReadingsForm(() => draw());
    root.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => AD.standpipeForm(AD.store.get('standpipes', b.dataset.edit), () => draw())));
    root.querySelectorAll('[data-hist]').forEach((b) => (b.onclick = () => showHistory(b.dataset.hist)));
  }

  /** Every reading (with water used) and every move between trucks, newest first. */
  function showHistory(id) {
    const p = AD.store.get('standpipes', id);
    if (!p) return;
    const rows = S.history(id).slice().reverse();
    const mv = S.moves(id);
    modal({
      title: `${p.meterNumber} · history`,
      wide: true,
      body: `
        <h3 class="section-title" style="margin:0 0 8px">Readings</h3>
        ${rows.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th>Date</th><th>Reading</th><th>Used since previous</th><th class="col-opt">On truck</th><th class="col-action"><span class="hide">Delete</span></th></tr></thead>
          <tbody>${rows.map((r) => `<tr>
            <td>${T.fmtKey(String(r.readDate).slice(0, 10))}</td>
            <td>${S.num(r.reading)}</td>
            <td>${r.used != null ? S.num(r.used) : '<span class="muted">First reading</span>'}</td>
            <td class="col-opt">${r.vehicleId ? esc(S.truck(r.vehicleId)) : '<span class="muted">Depot</span>'}</td>
            <td class="col-action"><button class="btn btn-sm btn-ghost" data-del="${esc(r.id)}">Delete</button></td>
          </tr>`).join('')}</tbody></table></div>` : '<p class="muted">No readings yet.</p>'}
        <h3 class="section-title" style="margin:18px 0 8px">Moves between trucks</h3>
        ${mv.length ? `<ul class="plain-list">${mv.map((m) => `<li>${T.fmtKey(String(m.movedAt).slice(0, 10))} · ${esc(S.truck(m.fromVehicleId) || 'Depot')} → <b>${esc(S.truck(m.toVehicleId) || 'Depot')}</b></li>`).join('')}</ul>` : '<p class="muted">No moves recorded.</p>'}
        <div class="form-actions"><button class="btn btn-primary" data-close type="button">Done</button></div>`,
      onMount(el, close) {
        el.querySelector('[data-close]').onclick = close;
        el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
          const r = (AD.store.all('standpipe_readings') || []).find((x) => x.id === b.dataset.del);
          if (!r) return;
          const ok = await AD.ui.confirm({ title: 'Delete this reading?', message: `${p.meterNumber}: ${S.num(r.reading)} on ${T.fmtKey(String(r.readDate).slice(0, 10))}. Use this for a reading entered by mistake.`, confirmText: 'Delete reading', danger: true });
          if (!ok) return;
          try {
            await AD.store.remove('standpipe_readings', r.id);
            try { await AD.store.log(`Standpipe ${p.meterNumber}: reading of ${S.num(r.reading)} on ${T.fmtKey(String(r.readDate).slice(0, 10))} deleted`); } catch (e) { /* best-effort */ }
          } catch (e) { toast('Could not delete the reading: ' + ((e && e.message) || e), 'error'); return; }
          close(); draw(); showHistory(id);
        }));
      }
    });
  }

  return { title: 'Standpipe register', render, refresh: () => root && draw() };
})();
