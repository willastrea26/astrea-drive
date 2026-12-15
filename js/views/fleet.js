/* Fleet register + add/edit vehicle form */
AD.views = AD.views || {};

AD.VEHICLE_TYPES = ['Vac truck', 'Ute', 'Van', 'Car', 'Tipper truck', 'Excavator', 'Trailer', 'Other'];
AD.VEHICLE_STATUSES = ['Available', 'In use', 'In workshop', 'Out of service'];

/** Add / edit vehicle modal. Calls onSaved(vehicle) after saving.
 *  If called with just { hired: true } (no id), opens the form in hired mode. */
AD.vehicleForm = function (vehicle, onSaved) {
  const { esc, options, formData, showErrors, modal, toast } = AD.ui;
  const T = AD.time, L = AD.logic;
  const seedHired = vehicle && vehicle.hired && !vehicle.id;
  const isNew = !vehicle || seedHired;
  const v = (!isNew ? vehicle : null) || {
    id: '', rego: '', make: '', model: '', year: new Date().getFullYear(), type: seedHired ? 'Vac truck' : 'Ute', driverId: '', odometer: 0,
    status: seedHired ? 'In use' : 'Available', regoExpiry: T.addDays(T.todayKey(), 365), nextServiceDate: T.addDays(T.todayKey(), 180),
    nextServiceKm: 10000, serviceIntervalKm: 10000, serviceIntervalMonths: 6, notes: '',
    engineHours: '', nextServiceHours: '', serviceIntervalHours: 250,
    hired: !!seedHired, hireCompany: ''
  };
  // Current / default notification triggers for this vehicle.
  const trig = L.serviceTriggers(v);
  const drivers = AD.store.all('drivers').map((d) => [d.id, d.name]);
  const hiredMode = !!v.hired;
  const companies = [...new Set(AD.store.all('vehicles').filter((x) => x.hired && x.hireCompany).map((x) => x.hireCompany))].sort();

  modal({
    title: isNew ? 'Add vehicle' : `Edit ${v.id}`,
    wide: true,
    body: `
      <form class="form-grid" novalidate>
        <div class="form-section-title full"><b>Vehicle details</b><span>Identification and assignment</span></div>
        <div class="field"><label>Fleet ID <span class="req">*</span></label>
          <input type="text" name="id" value="${esc(v.id)}" ${isNew ? '' : 'disabled'} placeholder="e.g. UTE-03" maxlength="12">
          ${isNew ? '<div class="help">Unique short code, e.g. UTE-03.</div>' : ''}</div>
        <div class="field"><label>Registration <span class="req">*</span></label>
          <input type="text" name="rego" value="${esc(v.rego)}" maxlength="10"></div>
        <div class="field"><label>Make <span class="req">*</span></label><input type="text" name="make" value="${esc(v.make)}"></div>
        <div class="field"><label>Model <span class="req">*</span></label><input type="text" name="model" value="${esc(v.model)}"></div>
        <div class="field"><label>Vehicle type</label><select name="type">${options(AD.VEHICLE_TYPES, v.type)}</select></div>
        <div class="field"><label>Capacity</label><input type="text" name="capacity" value="${esc(v.capacity || '')}" maxlength="20" placeholder="e.g. 5t, 20t">
          <div class="help">Size of the asset — payload for trucks, operating weight for excavators. Helps non-plant staff tell a 5t tipper from a 20t one at a glance.</div></div>
        <div class="field"><label>Year</label><input type="number" name="year" value="${esc(v.year)}" min="1980" max="2100"></div>
        ${!hiredMode ? `<div class="field"><label>Unit cost ($)</label><input type="number" name="unitCost" value="${v.unitCost != null && v.unitCost !== '' ? esc(v.unitCost) : ''}" min="0" step="1" placeholder="e.g. 85000">
          <div class="help">Purchase price of this vehicle or plant. Shown on its Costs tab — not counted in running-cost totals.</div></div>` : ''}
        ${hiredMode
          ? `<div class="field"><label>Hire company <span class="req">*</span></label>
               <input type="text" name="hireCompany" value="${esc(v.hireCompany)}" list="hired-co-list" placeholder="e.g. Quinnex">
               <datalist id="hired-co-list">${companies.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>`
          : `<div class="field"><label>Assigned driver</label><select name="driverId">${options(drivers, v.driverId, 'Unassigned')}</select></div>`}
        <div class="form-section-title full"><b>Fleet status and servicing</b><span>Current operating and compliance information</span></div>
        <div class="field"><label>Status</label><select name="status">${options(AD.VEHICLE_STATUSES, v.status)}</select></div>
        <div class="field"><label>Odometer (km) <span class="req">*</span></label><input type="number" name="odometer" value="${esc(v.odometer)}" min="0" step="1"></div>
        <div class="field"><label>Engine hours</label><input type="number" name="engineHours" value="${v.engineHours != null && v.engineHours !== '' ? esc(v.engineHours) : ''}" min="0" step="0.1" placeholder="e.g. 1250">
          <div class="help">Current hours (for vac trucks, tippers and excavators).</div></div>
        <div class="field"><label>Registration expiry <span class="req">*</span></label><input type="date" name="regoExpiry" value="${esc(v.regoExpiry)}"></div>

        <div class="form-section-title full"><b>Next service</b><span>Tick which triggers should flag this vehicle as due. All ticked triggers are watched.</span></div>
        <div class="field full">
          <div class="trigger-ticks">
            <label class="check"><input type="checkbox" name="trackByDate" ${trig.date ? 'checked' : ''}> Date</label>
            <label class="check"><input type="checkbox" name="trackByKm" ${trig.km ? 'checked' : ''}> Kilometres</label>
            <label class="check"><input type="checkbox" name="trackByHours" ${trig.hours ? 'checked' : ''}> Engine hours</label>
          </div>
        </div>
        <div class="field"><label>Next service date</label><input type="date" name="nextServiceDate" value="${esc(v.nextServiceDate || '')}"></div>
        <div class="field"><label>Next service odometer (km)</label><input type="number" name="nextServiceKm" value="${Number(v.nextServiceKm) > 0 ? esc(v.nextServiceKm) : ''}" min="0" step="1" placeholder="e.g. ${(Number(v.odometer || 0) + 10000).toLocaleString('en-AU')}"></div>
        <div class="field"><label>Next service hours</label><input type="number" name="nextServiceHours" value="${Number(v.nextServiceHours) > 0 ? esc(v.nextServiceHours) : ''}" min="0" step="0.1" placeholder="e.g. ${(Number(v.engineHours || 0) + 250).toLocaleString('en-AU')}"></div>
        <div class="field"><label>Service interval (hours)</label><input type="number" name="serviceIntervalHours" value="${Number(v.serviceIntervalHours) > 0 ? esc(v.serviceIntervalHours) : ''}" min="0" step="1" placeholder="e.g. 250">
          <div class="help">Used to pre-fill the next service when logging one.</div></div>
        <div class="form-section-title full"><b>Identifiers and notes</b><span>Optional fleet reference details</span></div>
        <div class="field"><label>VIN</label><input type="text" name="vin" value="${esc(v.vin || '')}" maxlength="20"></div>
        <div class="field"><label>Netstar rego (if different)</label><input type="text" name="netstarRego" value="${esc(v.netstarRego || '')}" maxlength="12" placeholder="only if Netstar spells the plate differently">
          <div class="help">Leave blank unless the tracker won't match. The real plate above stays as-is.</div></div>
        <div class="field"><label>Variant / spec</label><input type="text" name="variant" value="${esc(v.variant || '')}"></div>
        <div class="field"><label>Linkt tag</label><input type="text" name="linktTag" value="${esc(v.linktTag || '')}"></div>
        <div class="field"><label>WRDT plant no.</label><input type="text" name="wrdtPlantNo" value="${esc(v.wrdtPlantNo || '')}"></div>
        <div class="field"><label>EVIE fob</label><input type="text" name="evieFob" value="${esc(v.evieFob || '')}"></div>
        <div class="field"><label>EVIE card</label><input type="text" name="evieCard" value="${esc(v.evieCard || '')}"></div>
        <div class="field full"><label>Notes</label><textarea name="notes" rows="2">${esc(v.notes)}</textarea></div>
      </form>
      <div class="form-actions">
        <button class="btn btn-ghost" data-close type="button">Cancel</button>
        <button class="btn btn-primary" data-save type="button">${isNew ? 'Add vehicle' : 'Save changes'}</button>
      </div>`,
    onMount(el, close) {
      const form = el.querySelector('form');
      el.querySelector('[data-close]').onclick = close;

      // Re-tick sensible defaults when the vehicle type changes (unless the
      // user has already overridden them this session).
      const typeSel = form.elements.type;
      const dateChk = form.elements.trackByDate;
      const kmChk = form.elements.trackByKm;
      const hrsChk = form.elements.trackByHours;
      let userTouched = false;
      [dateChk, kmChk, hrsChk].forEach((c) => c.addEventListener('change', () => { userTouched = true; }));
      typeSel.addEventListener('change', () => {
        if (userTouched) return;
        const hoursType = L.HOURS_TYPES && L.HOURS_TYPES.has(typeSel.value);
        dateChk.checked = true;
        kmChk.checked = !hoursType;
        hrsChk.checked = !!hoursType;
      });

      const saveBtn = el.querySelector('[data-save]');
      saveBtn.onclick = async () => {
        const d = formData(form);
        const err = {};
        const id = (isNew ? d.id : v.id).toUpperCase();
        if (isNew) {
          if (!/^[A-Z0-9-]{2,12}$/.test(id)) err.id = 'Use 2–12 letters, numbers or dashes.';
          else if (AD.store.get('vehicles', id)) err.id = 'That fleet ID is already in use.';
        }
        if (!d.rego) err.rego = 'Registration is required.';
        if (!hiredMode && !d.make) err.make = 'Make is required.';
        if (!hiredMode && !d.model) err.model = 'Model is required.';
        if (hiredMode && !d.hireCompany) err.hireCompany = 'Hire company is required.';
        const odo = Number(d.odometer);
        if (d.odometer === '' || !(odo >= 0)) err.odometer = 'Enter a valid odometer reading.';
        if (!d.regoExpiry) err.regoExpiry = 'Registration expiry is required.';
        if (d.trackByDate && !d.nextServiceDate) err.nextServiceDate = 'Required — Date trigger is ticked.';
        if (d.trackByKm && (d.nextServiceKm === '' || !(Number(d.nextServiceKm) >= 0))) err.nextServiceKm = 'Required — Km trigger is ticked.';
        if (d.trackByHours && (d.nextServiceHours === '' || !(Number(d.nextServiceHours) >= 0))) err.nextServiceHours = 'Required — Hours trigger is ticked.';
        if (!d.trackByDate && !d.trackByKm && !d.trackByHours) err.trackByDate = 'Tick at least one trigger.';
        if (d.engineHours !== '' && !(Number(d.engineHours) >= 0)) err.engineHours = 'Enter a valid number of hours.';
        if (d.unitCost !== undefined && d.unitCost !== '' && !(Number(d.unitCost) >= 0)) err.unitCost = 'Enter a valid dollar amount.';
        if (!showErrors(form, err)) return;

        const rec = {
          rego: d.rego.toUpperCase(), make: d.make, model: d.model, type: d.type, year: Number(d.year) || null,
          driverId: hiredMode ? '' : d.driverId, status: d.status, odometer: Math.round(odo), regoExpiry: d.regoExpiry,
          nextServiceDate: d.trackByDate ? d.nextServiceDate : (d.nextServiceDate || null),
          nextServiceKm: d.trackByKm && d.nextServiceKm !== '' ? Math.round(Number(d.nextServiceKm)) : null,
          nextServiceHours: d.trackByHours && d.nextServiceHours !== '' ? Number(d.nextServiceHours) : null,
          engineHours: d.engineHours === '' ? null : Number(d.engineHours),
          serviceIntervalHours: d.serviceIntervalHours === '' ? null : Number(d.serviceIntervalHours),
          trackByDate: !!d.trackByDate, trackByKm: !!d.trackByKm, trackByHours: !!d.trackByHours,
          notes: d.notes,
          capacity: d.capacity ? d.capacity.trim() : null,
          unitCost: d.unitCost !== undefined && d.unitCost !== '' ? Math.round(Number(d.unitCost)) : null,
          vin: d.vin || null, variant: d.variant || null, netstarRego: d.netstarRego ? d.netstarRego.toUpperCase() : null, linktTag: d.linktTag || null,
          wrdtPlantNo: d.wrdtPlantNo || null, evieFob: d.evieFob || null, evieCard: d.evieCard || null,
          hired: hiredMode, hireCompany: hiredMode ? (d.hireCompany || '') : ''
        };
        // A status picked by hand is no longer the GPS geofence's to manage.
        if (!isNew && v.statusSource && d.status !== v.status) rec.statusSource = '';
        saveBtn.disabled = true;
        let saved;
        try {
          if (isNew) {
            const seed = Object.assign({ id, serviceIntervalKm: 10000, serviceIntervalMonths: 6, lastServiceDate: null, lastServiceKm: rec.odometer }, rec);
            saved = await stripUnknownColumns((row) => AD.store.insert('vehicles', row), seed);
            await AD.store.log(`${id} added to the fleet register`, id);
            toast(`${id} added`);
          } else {
            saved = await stripUnknownColumns((patch) => AD.store.update('vehicles', v.id, patch), rec);
            await AD.store.log(`${v.id} details updated`, v.id);
            toast(`${v.id} saved`);
          }
        } catch (err2) {
          saveBtn.disabled = false;
          toast('Could not save vehicle: ' + err2.message, 'error');
          return;
        }
        close();
        onSaved && onSaved(saved);
      };
    }
  });
};

/** Retry a vehicle write without engine-hours columns when the migration
 *  update-vehicles-engine-hours.sql has not been run yet. */
async function stripUnknownColumns(fn, rec) {
  const extras = ['engineHours', 'nextServiceHours', 'serviceIntervalHours', 'trackByDate', 'trackByKm', 'trackByHours', 'capacity', 'unitCost'];
  try {
    return await fn(rec);
  } catch (e) {
    const msg = String((e && (e.message || e.details || e.hint)) || e);
    if (!/pgrst204|42703|schema cache|could not find/i.test(msg)) throw e;
    const stripped = Object.assign({}, rec);
    extras.forEach((k) => delete stripped[k]);
    return fn(stripped);
  }
}

AD.views.fleet = (function () {
  const { esc, options, vehicleBadge, stateBadge } = AD.ui;
  const L = AD.logic, I = AD.icons;
  const TYPE_ORDER = ['Vac truck', 'Tipper truck', 'Excavator', 'Trailer', 'Van', 'Car', 'Ute', 'Other'];
  const TYPE_LABEL = { 'Vac truck': 'Vac trucks', 'Tipper truck': 'Tipper trucks', Excavator: 'Excavators', Trailer: 'Trailers', Van: 'Vans', Car: 'Cars', Ute: 'Utes', Other: 'Other vehicles' };
  const groupType = (v) => v.type || 'Other';
  let st = {};
  let root = null;

  function render(el, params) {
    root = el;
    st = { section: ['hired', 'archived'].includes(params.section) ? params.section : 'own', q: params.q || '', type: params.type || '', status: params.status || '', flag: params.flag || '', company: params.company || '' };
    draw();
  }

  const archivedList = () => (AD.store.withArchived ? AD.store.withArchived('vehicles') : []).filter((v) => v.archived);

  /** Owned / Hired / Archived switch, shared by both layouts. */
  function sectionTabs(owned, hired, archived) {
    const b = (key, label, n) => `<button role="tab" data-sec="${key}" class="${st.section === key ? 'on' : ''}" aria-selected="${st.section === key}">${label} <span class="t2">${n}</span></button>`;
    return `<div class="seg" role="tablist" aria-label="Fleet section" style="margin-bottom:18px">
        ${b('own', 'Owned fleet', owned)}${b('hired', 'Hired fleet', hired)}${b('archived', 'Archived', archived)}
      </div>`;
  }
  function bindSections() {
    root.querySelectorAll('[data-sec]').forEach((b) => b.addEventListener('click', () => {
      st = { section: b.dataset.sec, q: '', type: '', status: '', flag: '', company: '' };
      AD.setParams(st); draw();
    }));
  }

  /**
   * Sold, written-off and returned vehicles: kept with their costs and
   * documents, out of the current fleet. Search, open the profile, or restore.
   */
  function drawArchived() {
    const all = AD.store.all('vehicles');
    const arch = archivedList().sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')) || a.id.localeCompare(b.id));
    const costOf = (v) => L.vehicleCostsFor(v).reduce((n, r) => n + (Number(r.amount) || 0), 0);
    const docsOf = (v) => AD.store.all('documents').filter((d) => d.vehicleId === v.id && !d.placeholder).length;
    root.innerHTML = `
      ${AD.ui.pageHeader({ title: 'Archived vehicles', sub: `${arch.length} vehicle${arch.length === 1 ? '' : 's'} sold, written off or returned · costs, documents and history kept` })}
      ${sectionTabs(all.filter((v) => !v.hired).length, all.filter((v) => v.hired).length, arch.length)}
      ${arch.length ? `
      <div class="toolbar">
        <div class="search">${I.search}<input type="search" id="f-q" placeholder="Search ID, rego, make, model or reason" value="${esc(st.q)}" aria-label="Search archived vehicles"></div>
        <span class="count" id="f-count"></span>
      </div>
      <div class="table-wrap"><table class="data fleet-table fleet-table-archived">
        <colgroup>
          <col class="fleet-col-thumb"><col class="fleet-col-id"><col class="fleet-col-rego col-opt"><col class="fleet-col-model">
          <col class="fleet-col-left"><col class="fleet-col-cost col-opt"><col class="fleet-col-ndocs col-opt"><col class="fleet-col-restore">
        </colgroup>
        <thead><tr>
          <th class="col-thumb" aria-hidden="true"></th>
          <th class="fleet-head-id">Fleet ID</th><th class="col-opt fleet-head-rego">Registration</th><th class="col-model">Make / model</th>
          <th>Left the fleet</th><th class="num col-opt">Costs on record</th><th class="num col-opt">Documents</th>
          <th><span class="hide">Actions</span></th>
        </tr></thead>
        <tbody id="f-body"></tbody>
      </table></div>`
      : `<p class="empty">No archived vehicles. When a vehicle is sold, written off or returned, open it and choose <b>Archive vehicle</b>: it leaves the fleet lists but keeps its costs, documents and history here.</p>`}`;
    bindSections();
    const fill = () => {
      const q = st.q.trim().toLowerCase();
      const shown = arch.filter((v) => !q || [v.id, v.rego, v.make, v.model, v.archivedReason, v.archivedNote, v.hireCompany].join(' ').toLowerCase().includes(q));
      const body = root.querySelector('#f-body');
      if (!body) return;
      root.querySelector('#f-count').textContent = `${shown.length} of ${arch.length}`;
      body.innerHTML = shown.map((v) => {
        // Same picture and model line as the Fleet register.
        const [model, spec] = (v.model || '').split(' — ');
        const art = (AD.art && AD.art.forVehicle(v, 52)) || `<span class="fleet-thumb-icon">${I.truck}</span>`;
        return `
        <tr class="row-link" data-href="#/vehicle/${encodeURIComponent(v.id)}" title="Open ${esc(v.id)}">
          <td class="col-thumb"><span class="fleet-thumb">${art}</span></td>
          <td class="fleet-cell-id"><a class="id" href="#/vehicle/${encodeURIComponent(v.id)}">${esc(v.id)}</a><span class="t2 only-mobile">${esc(v.rego || '')}</span>${v.hired ? '<span class="t2">Hired</span>' : ''}</td>
          <td class="col-opt fleet-cell-rego">${esc(v.rego || '')}</td>
          <td class="fleet-cell-model">${esc(v.make || '')} ${esc(model || '')}<span class="t2">${esc(v.year || '')}${spec ? ' · ' + esc(spec) : ''}</span></td>
          <td>${esc(AD.vehicleArchive.label(v))}</td>
          <td class="num col-opt">${L.fmtAUD(costOf(v))}</td>
          <td class="num col-opt">${docsOf(v)}</td>
          <td><button type="button" class="btn btn-ghost btn-sm" data-restore="${esc(v.id)}">Restore</button></td>
        </tr>`;
      }).join('') || `<tr><td colspan="8" class="empty">No archived vehicle matches “${esc(st.q)}”.</td></tr>`;
      body.querySelectorAll('[data-restore]').forEach((b) => (b.onclick = (e) => {
        e.stopPropagation();
        AD.vehicleArchive.restore(AD.store.get('vehicles', b.dataset.restore), () => draw());
      }));
      body.querySelectorAll('tr[data-href]').forEach((tr) => (tr.onclick = (e) => { if (!e.target.closest('a,button')) location.hash = tr.dataset.href; }));
    };
    const qIn = root.querySelector('#f-q');
    if (qIn) qIn.addEventListener('input', (e) => { st.q = e.target.value; AD.setParams(st); fill(); });
    fill();
  }

  function draw() {
    if (st.section === 'archived') { drawArchived(); return; }
    const all = AD.store.all('vehicles');
    const owned = all.filter((v) => !v.hired);
    const hired = all.filter((v) => v.hired);
    const isHired = st.section === 'hired';
    const vac = owned.filter((v) => v.type === 'Vac truck').length;
    const companies = [...new Set(hired.map((v) => v.hireCompany).filter(Boolean))].sort();

    const title = isHired ? 'Hired fleet' : 'Fleet register';
    const sub = isHired
      ? `${hired.length} hired vehicle${hired.length === 1 ? '' : 's'} across ${companies.length} compan${companies.length === 1 ? 'y' : 'ies'}`
      : `${owned.length} vehicles · ${vac} vac trucks, ${owned.length - vac} support vehicles`;

    const actions = isHired
      ? `<button class="btn btn-secondary" id="import-docs">${I.file} Import documents from folder</button><button class="btn btn-secondary" id="prestarts-hub" title="Today's pre starts, QR codes and operators">${I.qr} Pre starts</button><button class="btn btn-primary" id="add-veh">${I.plus} Add hired vehicle</button>`
      : `<button class="btn btn-secondary" id="sync-odo">${I.gauge} Sync GPS data</button><button class="btn btn-link" id="sync-full" title="Pulls the full 30-day history instead of just the last few days — takes up to about a minute">${I.gauge} Full 30-day resync</button><button class="btn btn-secondary" id="prestarts-hub" title="Today's pre starts, QR codes and operators">${I.qr} Pre starts</button><button class="btn btn-primary" id="add-veh">${I.plus} Add vehicle</button>`;
    const tableColumns = isHired
      ? `<colgroup>
          <col class="fleet-col-thumb"><col class="fleet-col-id"><col class="fleet-col-rego col-opt">
          <col class="fleet-col-model"><col class="fleet-col-type col-opt col-wide"><col class="fleet-col-capacity col-opt col-wide">
          <col class="fleet-col-company col-opt col-wide">
          <col class="fleet-col-status"><col class="fleet-col-docs col-opt"><col class="fleet-col-action col-opt col-wide">
        </colgroup>`
      : `<colgroup>
          <col class="fleet-col-thumb"><col class="fleet-col-id"><col class="fleet-col-rego col-opt">
          <col class="fleet-col-model"><col class="fleet-col-type col-opt col-wide"><col class="fleet-col-capacity col-opt col-wide">
          <col class="fleet-col-driver col-opt">
          <col class="fleet-col-odo col-opt col-wide"><col class="fleet-col-status"><col class="fleet-col-attn col-opt">
          <col class="fleet-col-action col-opt col-wide">
        </colgroup>`;

    root.innerHTML = `
      ${AD.ui.pageHeader({ title, sub, actions })}
      ${sectionTabs(owned.length, hired.length, archivedList().length)}
      <div class="toolbar">
        <div class="search">${I.search}<input type="search" id="f-q" placeholder="Search ID, rego, make, model${isHired ? ' or company' : ' or driver'}" value="${esc(st.q)}" aria-label="Search vehicles"></div>
        <select id="f-type" aria-label="Vehicle type">${options(AD.VEHICLE_TYPES, st.type, 'All types')}</select>
        <select id="f-status" aria-label="Status">${options(AD.VEHICLE_STATUSES, st.status, 'All statuses')}</select>
        ${isHired
          ? `<select id="f-company" aria-label="Hire company">${options(companies, st.company, 'All companies')}</select>`
          : `<select id="f-flag" aria-label="Alerts">${options([['service', 'Service due or overdue'], ['rego', 'Rego due or expired'], ['defects', 'Has open defects']], st.flag, 'Any alerts')}</select>`}
        <span class="count" id="f-count"></span>
      </div>
      <div class="table-wrap"><table class="data fleet-table ${isHired ? 'fleet-table-hired' : 'fleet-table-owned'}">
        ${tableColumns}
        <thead><tr>
          <th class="col-thumb" aria-hidden="true"></th>
          <th class="fleet-head-id">Fleet ID</th>
          <th class="col-opt fleet-head-rego">Registration</th>
          <th class="col-model">Make / model</th>
          <th class="col-opt col-wide">Type</th>
          <th class="col-opt col-wide">Capacity</th>
          ${isHired
            ? '<th class="col-opt col-wide">Hire company</th>'
            : '<th class="col-opt">Assigned driver</th><th class="num col-opt col-wide">Odometer</th>'}
          <th>Status</th>
          ${isHired ? '<th class="col-opt">Documents</th>' : `<th class="col-opt fleet-attn-head"><span class="sr-only">Needs attention:</span><span class="fleet-attn-cols" aria-hidden="true"><span>Service</span><span>Registration</span><span>Defects</span></span></th>`}
          <th class="col-action col-opt col-wide"><span class="hide">Actions</span></th>
        </tr></thead>
        <tbody id="f-body"></tbody>
      </table></div>`;

    const bind = (id, key, ev = 'change') => { const node = root.querySelector(id); if (node) node.addEventListener(ev, (e) => { st[key] = e.target.value; sync(); }); };
    bind('#f-q', 'q', 'input'); bind('#f-type', 'type'); bind('#f-status', 'status');
    bind('#f-flag', 'flag'); bind('#f-company', 'company');
    bindSections();
    const psHub = root.querySelector('#prestarts-hub');
    if (psHub) psHub.onclick = () => AD.prestartAdmin && AD.prestartAdmin.openHub();
    root.querySelector('#add-veh').onclick = () => AD.vehicleForm(st.section === 'hired' ? { hired: true } : null, (v) => AD.go('vehicle/' + v.id));
    const imp = root.querySelector('#import-docs');
    if (imp) imp.onclick = () => AD.importHiredDocs();
    const syncBtn = root.querySelector('#sync-odo');
    if (syncBtn) syncBtn.onclick = () => syncOdometers(syncBtn, 'recent', true);
    const fullBtn = root.querySelector('#sync-full');
    if (fullBtn) fullBtn.onclick = async () => {
      const ok = await AD.ui.confirm({
        title: 'Full 30-day resync?',
        message: 'Pulls the whole month of engine-hour data from the GPS trackers instead of just the last few days. Takes up to about a minute — only use this if the usual sync looks like it missed something.',
        confirmText: 'Run full resync'
      });
      if (ok) syncOdometers(fullBtn, 'full');
    };
    rows();
  }

  function sync() { AD.setParams(st); rows(); }

  async function syncOdometers(btn, depth, quick) {
    const label = btn.innerHTML;
    const other = btn.id === 'sync-odo' ? document.getElementById('sync-full') : document.getElementById('sync-odo');
    btn.disabled = true;
    if (other) other.disabled = true;
    btn.innerHTML = depth === 'full' ? `${I.gauge} Resyncing 30 days… (up to a minute)` : `${I.gauge} Syncing…`;
    try {
      const { data, error } = await AD.sb.functions.invoke('netstar', { body: { action: 'sync-odometers', depth, quick: !!quick } });
      if (error) throw error;
      if (data && data.error) throw new Error(data.error);
      await AD.store.load();
      const n = (data && data.updated) || 0;
      draw();
      if (!Array.isArray(data && data.results)) {
        AD.ui.toast(`Updated ${n} odometers. Detailed GPS verification requires the latest server update.`, 'ok');
        return;
      }
      const results = data.results.slice();
      const key = (rego) => String(rego || '').trim().toUpperCase();
      const seen = new Set(results.map((r) => key(r.rego)));
      AD.store.all('vehicles').filter((v) => !v.hired && !seen.has(key(v.rego))).forEach((v) => {
        results.push({ rego: v.rego || v.id, status: 'notReturned' });
      });

      const STATUS = {
        accumulated: { label: 'Mileage added from GPS',     tone: 'good' },
        updated:     { label: 'Updated from GPS',           tone: 'good' },
        verified:    { label: 'GPS verified',               tone: 'mint' },
        baseline:    { label: 'GPS baseline set',           tone: 'mint' },
        lower:       { label: 'Saved reading kept',         tone: 'amber' },
        missing:     { label: 'No GPS reading',             tone: 'muted' },
        unmatched:   { label: 'Device not in fleet',        tone: 'muted' },
        notReturned: { label: 'Not on Netstar',             tone: 'muted' }
      };
      const pill = (status) => { const s = STATUS[status] || { label: 'Unknown', tone: 'muted' }; return `<span class="odo-pill odo-pill-${s.tone}"><i></i>${esc(s.label)}</span>`; };
      const verified = Number(data.verified) || 0;
      // Netstar-tracked vehicles (anything other than "no tracker") come first,
      // in a meaningful order; the long untracked list is collapsed below.
      const order = ['accumulated', 'updated', 'verified', 'baseline', 'lower', 'missing', 'unmatched'];
      const done = ['accumulated', 'updated', 'verified', 'baseline'];
      const tracked = results.filter((r) => r.status !== 'notReturned')
        .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
      const untracked = results.filter((r) => r.status === 'notReturned');
      const skipped = tracked.filter((r) => !done.includes(r.status)).length + untracked.length;

      const detail = (r) => r.status === 'accumulated'
        ? `<span class="odo-sub">+${esc(L.fmtKm(r.addedKm))} driven · now ${esc(L.fmtKm(r.savedKm))}</span>`
        : r.status === 'lower'
        ? `<span class="odo-sub">GPS ${esc(L.fmtKm(r.gpsKm))} · saved ${esc(L.fmtKm(r.savedKm))}</span>`
        : (r.gpsKm != null ? `<span class="odo-sub">GPS ${esc(L.fmtKm(r.gpsKm))}</span>` : '');

      // Telematics extras: did engine hours / daily hours / trip stats actually
      // save? Shows "not deployed" for an older server function, "skipped" for
      // a quick odometers-only run, and the raw diagnostics when something
      // actually ran but saved nothing, so empty charts can be explained.
      const wasQuick = !!(data.dailyDebug && data.dailyDebug.skipped);
      const extras = [
        { label: 'Engine hours (30-day total)', rec: data.workHoursRecorded, dbg: data.workHoursDebug },
        { label: 'Daily engine hours (chart)',  rec: data.dailyRecorded,     dbg: data.dailyDebug },
        { label: 'Trip stats (idle, trips, speed)', rec: data.tripStatsRecorded, dbg: data.tripStatsDebug }
      ];
      const extraRow = (x) => {
        const skipped = x.rec === null;
        const missing = x.rec === undefined;
        const ok = !missing && !skipped && Number(x.rec) > 0;
        const tone = ok ? 'good' : missing || skipped ? 'muted' : 'amber';
        const text = skipped ? 'Skipped — fast sync' : missing ? 'Server function not updated yet' : ok ? `${Number(x.rec)} saved` : 'Nothing saved';
        return `<div class="odo-row">
          <span class="odo-rego" style="font-size:.95em">${esc(x.label)}</span>
          <span class="odo-detail"></span>
          <span class="odo-pill odo-pill-${tone}"><i></i>${esc(text)}</span>
        </div>`;
      };
      const needsDebug = !wasQuick && extras.some((x) => x.rec !== undefined && x.rec !== null && !(Number(x.rec) > 0));
      const debugJson = JSON.stringify({ workHours: data.workHoursDebug, daily: data.dailyDebug, tripStats: data.tripStatsDebug }, null, 2);
      const depthUsed = (data.dailyDebug && data.dailyDebug.depth) || 'recent';
      const depthNote = wasQuick
        ? 'Fast sync — odometers only. Trip stats and engine hours refresh automatically overnight regardless.'
        : depthUsed === 'full'
        ? 'Full 30-day resync — pulled the whole month.'
        : 'Light sync — pulled only the last few days (fast, safe to run anytime). The 30-day totals still cover the full month, rolled up from everything ever stored.';
      const extrasHtml = `
        <h4 style="margin:18px 0 8px;font-size:.95em">Telematics data <span class="muted" style="font-weight:400;font-size:.85em">— ${esc(depthNote)}</span></h4>
        ${wasQuick ? '' : `<div class="odo-table">${extras.map(extraRow).join('')}</div>`}
        ${needsDebug ? `<details class="odo-untracked" open>
          <summary>Why nothing saved <span class="muted">— what Netstar replied</span></summary>
          <pre style="white-space:pre-wrap;word-break:break-word;font-size:.78em;margin:8px 0 0;max-height:220px;overflow:auto">${esc(debugJson)}</pre>
        </details>` : ''}`;

      AD.ui.modal({
        title: 'GPS data sync',
        wide: true,
        body: `
          <div class="odo-stats">
            <div class="odo-stat odo-stat-good"><b>${n}</b><span>Mileage added</span></div>
            <div class="odo-stat odo-stat-mint"><b>${verified}</b><span>GPS verified</span></div>
            <div class="odo-stat odo-stat-muted"><b>${skipped}</b><span>Skipped</span></div>
          </div>
          <p class="note">The tracker counts distance from when it was installed, so your saved odometer is kept as the baseline and the day-to-day GPS increase is added to it — the real mileage stays correct and grows with actual driving.</p>
          <div class="odo-table">
            ${tracked.length ? tracked.map((r) => `<div class="odo-row">
              <span class="odo-rego">${esc(r.rego || 'Unknown')}</span>
              <span class="odo-detail">${detail(r)}</span>
              ${pill(r.status)}
            </div>`).join('') : '<p class="muted" style="padding:8px 0">No Netstar-tracked vehicles returned a reading.</p>'}
          </div>
          ${extrasHtml}
          ${untracked.length ? `<details class="odo-untracked">
            <summary><b>${untracked.length}</b> vehicles aren’t on Netstar <span class="muted">— no tracker fitted, nothing to sync</span></summary>
            <div class="odo-untracked-list">${untracked.map((r) => esc(r.rego || r.id || '—')).join(', ')}</div>
          </details>` : ''}`
      });
    } catch (e) {
      AD.ui.toast('GPS sync failed: ' + ((e && e.message) || 'could not reach the tracker service'), 'error');
      btn.disabled = false;
      btn.innerHTML = label;
      if (other) other.disabled = false;
    }
  }

  function rows() {
    const isHired = st.section === 'hired';
    const q = st.q.toLowerCase();
    const base = AD.store.all('vehicles').filter((v) => !!v.hired === isHired);
    const list = base.filter((v) => {
      if (st.type && v.type !== st.type) return false;
      if (st.status && v.status !== st.status) return false;
      if (!isHired) {
        if (st.flag === 'service' && L.serviceState(v).state === 'ok') return false;
        if (st.flag === 'rego' && L.regoState(v).state === 'ok') return false;
        if (st.flag === 'defects' && !L.openDefects(v.id).length) return false;
      }
      if (isHired && st.company && v.hireCompany !== st.company) return false;
      if (q) {
        const hay = [v.id, v.rego, v.make, v.model, v.type, isHired ? v.hireCompany : L.driverName(v.driverId)].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      const aType = groupType(a), bType = groupType(b);
      const typeOrder = (TYPE_ORDER.indexOf(aType) < 0 ? TYPE_ORDER.length : TYPE_ORDER.indexOf(aType))
        - (TYPE_ORDER.indexOf(bType) < 0 ? TYPE_ORDER.length : TYPE_ORDER.indexOf(bType));
      if (typeOrder) return typeOrder;
      return a.id.localeCompare(b.id);
    });

    root.querySelector('#f-count').textContent = `${list.length} of ${base.length} vehicles`;
    const body = root.querySelector('#f-body');
    const allDocs = AD.store.all('documents') || [];
    const vehicleRow = (v) => {
      const alerts = isHired ? '' : AD.ui.attentionFlags(v);
      const [model, spec] = (v.model || '').split(' — ');
      const art = AD.art.forVehicle(v, 52) || `<span class="fleet-thumb-icon">${I.truck}</span>`;
      const docCount = allDocs.filter((d) => d.vehicleId === v.id && d.storagePath).length;
      return `<tr class="row-link" data-id="${v.id}" title="Open ${v.id}">
        <td class="col-thumb"><span class="fleet-thumb">${art}</span></td>
        <td class="fleet-cell-id"><a class="id" href="#/vehicle/${v.id}">${esc(v.id)}</a><span class="t2 only-mobile">${esc(v.rego)}</span></td>
        <td class="col-opt fleet-cell-rego">${esc(v.rego)}</td>
        <td class="fleet-cell-model">${esc(v.make || '')} ${esc(model || '')}<span class="t2">${esc(v.year || '')}${spec ? ' · ' + esc(spec) : ''}</span>${alerts ? `<span class="t2 only-mobile">${alerts}</span>` : ''}</td>
        <td class="col-opt col-wide">${esc(v.type)}</td>
        <td class="col-opt col-wide">${v.capacity ? esc(v.capacity) : '<span class="muted">—</span>'}</td>
        ${isHired
          ? `<td class="col-opt col-wide">${esc(v.hireCompany || '—')}</td>`
          : `<td class="col-opt">${v.driverId ? esc(L.driverName(v.driverId)) : '<span class="muted">Unassigned</span>'}</td>
             <td class="num col-opt col-wide">${L.fmtKm(v.odometer)}${v.odometerSource === 'telematics' ? `<span class="odo-src" title="From GPS${v.odometerSyncedAt ? ' · synced ' + new Date(v.odometerSyncedAt).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}">GPS</span>` : ''}</td>`}
        <td class="fleet-cell-status">${vehicleBadge(v.status)}</td>
        ${isHired
          ? `<td class="col-opt">${docCount ? `<span class="flag flag-muted">${docCount} file${docCount === 1 ? '' : 's'}</span>` : '<span class="muted">None</span>'}</td>`
          : `<td class="col-opt col-attn">${alerts || AD.ui.dash}</td>`}
        <td class="col-action col-opt col-wide">
          <button class="btn btn-ghost btn-sm" data-edit="${v.id}" title="Edit ${esc(v.id)}" aria-label="Edit ${esc(v.id)}">${I.edit} Edit</button>
        </td></tr>`;
    };
    const colspan = isHired ? 10 : 11;
    const grouped = [];
    TYPE_ORDER.concat([...new Set(list.map(groupType).filter((t) => !TYPE_ORDER.includes(t)))]).forEach((vehicleType) => {
      const vehicles = list.filter((v) => groupType(v) === vehicleType);
      if (!vehicles.length) return;
      grouped.push(`<tr class="fleet-group-row"><th colspan="${colspan}"><span>${esc(TYPE_LABEL[vehicleType] || vehicleType)}</span><small>${vehicles.length} vehicle${vehicles.length === 1 ? '' : 's'}</small></th></tr>`);
      grouped.push(vehicles.map(vehicleRow).join(''));
    });
    body.innerHTML = grouped.join('') || `<tr><td colspan="${colspan}" class="empty">No vehicles match these filters.</td></tr>`;

    body.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('[data-edit]')) { AD.vehicleForm(AD.store.get('vehicles', tr.dataset.id)); return; }
      if (e.target.closest('a')) return;
      AD.go('vehicle/' + tr.dataset.id);
    }));
  }

  return { title: 'Fleet register', render, refresh: () => root && draw() };
})();
