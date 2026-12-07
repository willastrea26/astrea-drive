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

AD.views.standpipes = (function () {
  const { esc, pageHeader, dash, modal, toast } = AD.ui;
  const S = AD.standpipes, T = AD.time, I = AD.icons;
  const SOON_DAYS = 14;
  let root = null;

  function dueState(key) {
    if (!key) return null;
    const days = T.daysBetween(T.todayKey(), String(key).slice(0, 10));
    if (days < 0) return { tone: 'red', text: `Overdue · ${Math.abs(days)}d ago` };
    if (days <= SOON_DAYS) return { tone: 'amber', text: days === 0 ? 'Due today' : `Due in ${days}d` };
    return null;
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
          <button class="btn btn-primary" id="sp-read"${live.length ? '' : ' disabled'}>${I.edit} Add readings</button>`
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
            const last = S.latest(p.id), due = p.status === 'Returned' ? null : dueState(p.nextReadingDue);
            return `<tr${p.status === 'Returned' ? ' class="muted"' : ''}>
              <td><span class="id">${esc(p.meterNumber)}</span>${p.permit ? `<span class="t2">Permit ${esc(p.permit)}</span>` : ''}</td>
              <td class="col-opt">${p.status === 'Returned' ? dash : truckCell(p.vehicleId)}</td>
              <td>${esc(p.status || 'In use')}</td>
              <td>${last ? `${S.num(last.reading)}<span class="t2">${T.fmtKey(String(last.readDate).slice(0, 10))}</span>` : '<span class="muted">None yet</span>'}</td>
              <td class="col-opt">${last && last.used != null ? S.num(last.used) : dash}</td>
              <td>${p.nextReadingDue ? `${T.fmtKey(String(p.nextReadingDue).slice(0, 10))}${due ? ` <span class="flag flag-${due.tone}">· ${due.text}</span>` : ''}` : dash}</td>
              <td class="col-action col-opt" style="white-space:nowrap">
                <button class="btn btn-sm btn-ghost" data-hist="${esc(p.id)}">History</button>
                <button class="btn btn-sm btn-ghost" data-edit="${esc(p.id)}">Edit</button>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
      <p class="section-foot muted small">Each reading is the meter’s running total, like an odometer; “used” is the difference from the reading before, which is what Sydney Water bills. Readings are due every 3 months.</p>`
      : `<p class="empty">No standpipes yet. Add each one on your Sydney Water permit, using the meter numbers on the reading form (e.g. YFPM0006), then use <b>Add readings</b> each time the form comes round.</p>`}`;

    root.querySelector('#sp-add').onclick = () => AD.standpipeForm(null, () => draw());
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
