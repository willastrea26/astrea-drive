/* Workshops & repairers: directory + map. Workshops are added, edited,
   archived and restored here (no longer seeded by SQL alone). An archived
   workshop is kept, not deleted: it leaves the booking and vehicle-status
   pickers and its GPS geofence is switched off, and it can be restored. */
AD.views = AD.views || {};

AD.views.workshops = (function () {
  const { esc, pageHeader, badge, dash } = AD.ui;
  const I = AD.icons, L = AD.logic;
  let root = null, map = null, cat = '', view = 'current';
  let markers = [];

  const CATS = [['heavy', 'Vac trucks & tippers'], ['ute', 'Utes, cars & vans'], ['excavator', 'Excavators'], ['all', 'All vehicle types']];
  const CAT_LABEL = Object.fromEntries(CATS);
  const CAT_BADGE = { ute: 'blue', heavy: 'amber', excavator: 'violet', all: 'green' };
  const CAT_COLOR = { ute: '#3b7dc9', heavy: '#d9781f', excavator: '#8a6fd8', all: '#2f9e6e' };
  const RADIUS = { min: 50, max: 1000, def: 150 };

  function render(el, params) {
    root = el;
    cat = '';
    view = params && params.view === 'archived' ? 'archived' : 'current';
    draw();
  }

  function onSite(id) {
    return AD.store.all('vehicles').filter((v) => v.status === 'In workshop' && v.workshopId === id);
  }

  const all = () => AD.store.all('workshops').slice().sort((a, b) => a.name.localeCompare(b.name));
  function shops() {
    const list = all().filter((w) => (view === 'archived' ? !!w.archived : !w.archived));
    return cat ? list.filter((w) => w.category === cat || w.category === 'all') : list;
  }

  /** The page shell, built once; update() fills in everything that changes. */
  function draw() {
    root.innerHTML = `
      ${pageHeader({
        title: 'Workshops & repairers',
        sub: '<span id="wk-sub"></span>',
        actions: `<button type="button" class="btn btn-primary" id="wk-add">${I.plus} Add workshop</button>`
      })}
      <div class="toolbar">
        <div class="seg" role="group" aria-label="Show">
          <button type="button" data-view="current"></button>
          <button type="button" data-view="archived"></button>
        </div>
        <select id="wk-cat" aria-label="Vehicle category">
          <option value="">All categories</option>
          ${CATS.filter(([k]) => k !== 'all').map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}
        </select>
        <span class="count" id="wk-count"></span>
      </div>
      <p class="help wk-arch-note" id="wk-arch-note" hidden>Workshops you no longer use. They're kept with their history, but left out of bookings, vehicle status and GPS. Restore one to use it again.</p>
      <section class="section"><div class="wk-map" id="wk-map" aria-label="Map of workshop locations"></div></section>
      <section class="section">
        <div class="table-wrap"><table class="data wk-table">
          <thead><tr><th>Workshop</th><th class="col-opt">Category</th><th class="col-opt col-wide">Address</th><th>Vehicles here now</th><th class="wk-act"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody id="wk-body"></tbody>
        </table></div>
      </section>`;

    root.querySelector('#wk-add').onclick = () => openForm(null);
    root.querySelector('#wk-cat').value = cat;
    root.querySelector('#wk-cat').onchange = (e) => { cat = e.target.value; update(); };
    root.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => {
      view = b.dataset.view;
      if (AD.setParams) AD.setParams({ view: view === 'archived' ? 'archived' : null });
      update();
    }));

    initMap();
    update();
  }

  function initMap() {
    const container = root.querySelector('#wk-map');
    map = AD.maps.create(container, container, { scrollWheelZoom: true });
    if (map) setTimeout(() => map && map.invalidateSize(), 60);
  }

  function pinIcon(color, count, muted) {
    return window.L.divIcon({
      className: 'wk-pin' + (muted ? ' wk-pin-archived' : ''),
      html: `<div class="wk-pin-inner">
        <svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 22s-7-6.4-7-12a7 7 0 0 1 14 0c0 5.6-7 12-7 12z" fill="${color}" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg>
        ${count ? `<span class="wk-pin-badge">${count}</span>` : ''}
      </div>`,
      iconSize: [30, 30], iconAnchor: [15, 29]
    });
  }

  function popupHtml(w) {
    const here = onSite(w.id);
    return `<div class="wk-pop">
      <b>${esc(w.name)}</b><br>
      ${w.archived ? `<span class="muted">${esc(archivedLine(w))}</span><br>` : ''}
      <span class="muted">${esc(w.address)}</span><br>
      ${badge(CAT_LABEL[w.category] || w.category, CAT_BADGE[w.category] || 'grey muted')}
      ${here.length
        ? `<div style="margin-top:8px"><b>${here.length} vehicle${here.length > 1 ? 's' : ''} here now:</b><br>${here.map((v) => esc(v.id)).join(', ')}</div>`
        : '<div class="muted" style="margin-top:8px">No vehicles here right now.</div>'}
    </div>`;
  }

  function update() {
    if (!root) return;
    const everything = all();
    const nCur = everything.filter((w) => !w.archived).length, nArch = everything.length - nCur;
    const parked = AD.store.all('vehicles').filter((v) => v.status === 'In workshop' && v.workshopId);
    root.querySelector('#wk-sub').textContent = `${nCur} in use${nArch ? ` · ${nArch} archived` : ''}${parked.length ? ' · ' + parked.length + ' vehicle' + (parked.length === 1 ? '' : 's') + ' at a workshop now' : ''}`;
    const segs = root.querySelectorAll('[data-view]');
    segs[0].textContent = `In use (${nCur})`;
    segs[1].textContent = `Archived (${nArch})`;
    segs.forEach((b) => { b.classList.toggle('on', b.dataset.view === view); b.setAttribute('aria-pressed', String(b.dataset.view === view)); });
    root.querySelector('#wk-arch-note').hidden = view !== 'archived';

    const list = shops();
    root.querySelector('#wk-count').textContent = `${list.length} location${list.length === 1 ? '' : 's'}`;

    if (map) {
      markers.forEach((m) => map.removeLayer(m));
      markers = [];
      const pts = [];
      list.forEach((w) => {
        if (w.lat == null || w.lng == null) return;
        const here = onSite(w.id);
        const m = window.L.marker([w.lat, w.lng], { icon: pinIcon(w.archived ? '#8a94a3' : CAT_COLOR[w.category] || '#6b7280', here.length, w.archived) });
        m.bindPopup(popupHtml(w));
        m._wid = w.id;
        m.addTo(map);
        markers.push(m);
        pts.push([w.lat, w.lng]);
      });
      if (pts.length === 1) map.setView(pts[0], 12, { animate: false });
      else if (pts.length) map.fitBounds(pts, { padding: [60, 60], maxZoom: 12, animate: false });
      else map.fitBounds(AD.maps.AU_BOUNDS, { animate: false });
    }

    const archived = view === 'archived';
    root.querySelector('#wk-body').innerHTML = list.map((w) => {
      const here = onSite(w.id);
      const geo = archived ? `<span class="t2">${esc(archivedLine(w))}</span>` : w.lat == null ? '<span class="t2">No map pin</span>' : '';
      return `<tr class="${w.lat != null ? 'link ' : ''}${archived ? 'wk-archived' : ''}" data-open="${esc(w.id)}">
        <td><span class="id">${esc(w.name)}</span>${geo}</td>
        <td class="col-opt">${badge(CAT_LABEL[w.category] || w.category, CAT_BADGE[w.category] || 'grey muted')}</td>
        <td class="col-opt col-wide">${w.address ? esc(w.address) : dash}</td>
        <td>${here.length ? `<span class="flag flag-amber">${here.length} · ${here.map((v) => esc(v.id)).join(', ')}</span>` : dash}</td>
        <td class="wk-act">
          <button type="button" class="btn btn-ghost btn-sm" data-edit="${esc(w.id)}" aria-label="Edit ${esc(w.name)}">${I.edit} Edit</button>
          ${archived
            ? `<button type="button" class="btn btn-secondary btn-sm" data-restore="${esc(w.id)}">Restore</button>`
            : `<button type="button" class="btn btn-ghost btn-sm" data-archive="${esc(w.id)}" aria-label="Archive ${esc(w.name)}">Archive</button>`}
        </td>
      </tr>`;
    }).join('') || `<tr><td colspan="5" class="empty">${archived ? 'No archived workshops.' : 'No workshops in this category.'}</td></tr>`;

    root.querySelectorAll('[data-open]').forEach((tr) => {
      tr.onclick = (e) => {
        if (e.target.closest('button')) return;
        const w = AD.store.get('workshops', tr.dataset.open);
        if (!w || w.lat == null || !map) return;
        map.setView([w.lat, w.lng], 14, { animate: false });
        const m = markers.find((mk) => mk._wid === w.id);
        if (m) m.openPopup();
      };
    });
    root.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openForm(AD.store.get('workshops', b.dataset.edit))));
    root.querySelectorAll('[data-restore]').forEach((b) => (b.onclick = () => restore(AD.store.get('workshops', b.dataset.restore))));
    root.querySelectorAll('[data-archive]').forEach((b) => (b.onclick = () => archiveForm(AD.store.get('workshops', b.dataset.archive))));
  }

  /* -------------------------------------------------------------- edit form */

  function openForm(w) {
    const isNew = !w;
    const cur = w || { name: '', category: 'heavy', address: '', lat: null, lng: null, geofenceRadius: RADIUS.def, geofenceEnabled: true };
    let pin = cur.lat != null && cur.lng != null ? { lat: Number(cur.lat), lng: Number(cur.lng) } : null;
    let fmap = null, marker = null, circle = null;

    AD.ui.modal({
      title: isNew ? 'Add workshop' : `Edit ${cur.name}`,
      wide: true,
      body: `
        <form id="wk-form" novalidate>
          <div class="form-grid">
            <div class="field"><label for="wf-name">Workshop name</label><input id="wf-name" name="name" type="text" maxlength="80" required value="${esc(cur.name)}"></div>
            <div class="field"><label for="wf-cat">Works on</label><select id="wf-cat" name="category">${CATS.map(([k, l]) => `<option value="${k}"${cur.category === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
            <div class="field full"><label for="wf-addr">Address</label>
              <div class="wf-addr">
                <input id="wf-addr" name="address" type="text" maxlength="160" value="${esc(cur.address || '')}" placeholder="Street number and name, suburb, state" autocomplete="off">
                <button type="button" class="btn btn-secondary" id="wf-find">${I.pin} Find on map</button>
              </div>
              <p class="help" id="wf-find-msg" role="status" aria-live="polite"></p>
            </div>
            <div class="field full">
              <label>Location on the map</label>
              <div class="wf-map" id="wf-map" aria-label="Click to place the workshop"></div>
              <p class="help" id="wf-pin-help"></p>
            </div>
            <div class="field full wf-geo">
              <label class="check"><input type="checkbox" id="wf-geo" ${cur.geofenceEnabled !== false ? 'checked' : ''}> Mark vehicles <b>In workshop</b> automatically when their GPS shows them parked here for 30 minutes</label>
              <div class="wf-radius"><label for="wf-radius">Geofence radius</label><input id="wf-radius" type="number" min="${RADIUS.min}" max="${RADIUS.max}" step="10" value="${Number(cur.geofenceRadius) || RADIUS.def}"><span>metres</span></div>
              <p class="help">Changes apply at the next GPS check, every 15 minutes. A vehicle that GPS marked here and is now outside the area (pin moved, smaller radius, or geofence off) goes back to its previous status; anything set by hand is left alone.</p>
            </div>
          </div>
          <p class="field-error" id="wf-err" role="alert"></p>
          <div class="form-actions">
            ${isNew ? '' : `<button type="button" class="btn btn-ghost left" id="wf-archive">${cur.archived ? 'Restore workshop' : 'Archive workshop'}</button>`}
            <button type="button" class="btn btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn btn-primary">${isNew ? 'Add workshop' : 'Save changes'}</button>
          </div>
        </form>`,
      onMount(m, close) {
        const form = m.querySelector('#wk-form');
        const help = m.querySelector('#wf-pin-help');
        const geo = m.querySelector('#wf-geo'), radius = m.querySelector('#wf-radius');
        const err = m.querySelector('#wf-err');
        const radiusVal = () => Math.min(RADIUS.max, Math.max(RADIUS.min, Math.round(Number(radius.value) || RADIUS.def)));

        const sayPin = () => {
          help.innerHTML = pin
            ? `${I.pin} Pinned at ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}. Drag the pin, or click elsewhere, to move it onto the yard. <button type="button" class="btn btn-link" id="wf-clear">Remove pin</button>`
            : `${I.pin} Click the map to drop a pin on the workshop's yard. The geofence circles this pin, so put it where vehicles park.`;
          const clr = help.querySelector('#wf-clear');
          if (clr) clr.onclick = () => { pin = null; drawPin(); };
          radius.disabled = !geo.checked;
        };
        const drawPin = () => {
          if (!fmap) { sayPin(); return; }
          if (marker) { fmap.removeLayer(marker); marker = null; }
          if (circle) { fmap.removeLayer(circle); circle = null; }
          if (pin) {
            const colour = CAT_COLOR[m.querySelector('#wf-cat').value] || '#6b7280';
            if (geo.checked) circle = window.L.circle([pin.lat, pin.lng], { radius: radiusVal(), color: colour, weight: 1.5, fillOpacity: 0.12 }).addTo(fmap);
            marker = window.L.marker([pin.lat, pin.lng], { draggable: true, icon: pinIcon(colour, 0) }).addTo(fmap);
            marker.on('drag', (e) => { const p = e.target.getLatLng(); if (circle) circle.setLatLng(p); });
            marker.on('dragend', (e) => { const p = e.target.getLatLng(); pin = { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) }; sayPin(); });
          }
          sayPin();
        };

        const mapEl = m.querySelector('#wf-map');
        fmap = AD.maps.create(mapEl, mapEl, { scrollWheelZoom: true });
        if (fmap) {
          if (pin) fmap.setView([pin.lat, pin.lng], 16, { animate: false });
          else fmap.setView([-33.8, 151.0], 10, { animate: false });   // Sydney
          fmap.on('click', (e) => { pin = { lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }; drawPin(); });
          setTimeout(() => fmap && fmap.invalidateSize(), 120);
        }
        drawPin();
        geo.onchange = drawPin;
        radius.oninput = () => { if (circle) circle.setRadius(radiusVal()); };
        m.querySelector('#wf-cat').onchange = drawPin;

        // Address lookup: drop the pin where the typed address is. Lookups
        // often match only the street or suburb (that's how Tepco Road once
        // landed in Terrey Hills village), so say how close it got and ask
        // for the pin to be dragged onto the yard when it isn't exact.
        const addrIn = m.querySelector('#wf-addr'), findBtn = m.querySelector('#wf-find'), findMsg = m.querySelector('#wf-find-msg');
        let lookedUp = addrIn.value.trim();
        const find = async () => {
          const q = addrIn.value.trim();
          if (q.length < 5) { findMsg.textContent = 'Type the street address first.'; addrIn.focus(); return; }
          lookedUp = q;
          findBtn.disabled = true;
          findMsg.textContent = 'Looking up the address…';
          const hit = await geocode(q);
          findBtn.disabled = false;
          if (addrIn.value.trim() !== q) return;   // typed on since; leave it
          if (!hit) {
            findMsg.textContent = hit === null
              ? 'Couldn’t find that address. Check the spelling, or click the map to place the pin yourself.'
              : 'The address search isn’t reachable right now. Click the map to place the pin yourself.';
            return;
          }
          pin = { lat: hit.lat, lng: hit.lng };
          drawPin();
          if (fmap) fmap.setView([pin.lat, pin.lng], hit.level === 'exact' ? 17 : hit.level === 'street' ? 16 : 14, { animate: true });
          findMsg.innerHTML = hit.level === 'exact'
            ? `${I.check} Found it. Check the pin sits on the yard where vehicles park, and drag it if not.`
            : hit.level === 'street'
              ? `${I.alert} Found the street but not the exact number. Drag the pin onto the workshop’s yard.`
              : `${I.alert} Only found the suburb, so the pin is in the middle of it. Drag it onto the workshop’s yard.`;
        };
        findBtn.onclick = find;
        addrIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } };
        // Leaving the field with a new address finds it, but never moves a pin that's already placed.
        addrIn.onchange = () => { if (!pin && addrIn.value.trim() && addrIn.value.trim() !== lookedUp) find(); };

        const arch = m.querySelector('#wf-archive');
        if (arch) arch.onclick = () => { if (cur.archived) { close(); restore(cur); } else archiveForm(cur); };

        form.onsubmit = async (e) => {
          e.preventDefault();
          err.textContent = '';
          const name = form.elements.name.value.trim();
          if (!name) { err.textContent = 'Give the workshop a name.'; form.elements.name.focus(); return; }
          const clash = all().find((x) => x.name.trim().toLowerCase() === name.toLowerCase() && (!w || x.id !== w.id));
          if (clash) { err.textContent = `There's already a workshop called ${clash.name}${clash.archived ? ' (archived)' : ''}.`; return; }
          const row = {
            name,
            category: form.elements.category.value,
            address: form.elements.address.value.trim(),
            lat: pin ? pin.lat : null,
            lng: pin ? pin.lng : null,
            geofenceRadius: radiusVal(),
            geofenceEnabled: !!(geo.checked && pin && !cur.archived)
          };
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            if (isNew) await AD.store.insert('workshops', row, 'wsp');
            else await AD.store.update('workshops', w.id, row);
            await AD.store.log(`Workshop ${isNew ? 'added' : 'updated'}: ${name}`);
            close();
            AD.ui.toast(isNew ? `Added ${name}` : `Saved ${name}`);
            update();
          } catch (ex) {
            console.error('Workshop save failed:', ex);
            err.textContent = 'Could not save the workshop. Check your connection and try again.';
            btn.disabled = false;
          }
        };
      },
      onClose() { if (fmap) { fmap.remove(); fmap = null; } }
    });
  }

  /**
   * Look an Australian address up on OpenStreetMap's Nominatim (free, no key;
   * the map tiles already come from OpenStreetMap data). Only the typed
   * address is sent. Returns { lat, lng, level } where level is 'exact',
   * 'street' or 'area'; null if nothing matched; undefined if the service
   * couldn't be reached. One lookup per click, within Nominatim's usage policy.
   */
  async function geocode(q) {
    try {
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=1&countrycodes=au&q=' + encodeURIComponent(q);
      const res = await fetch(url, { headers: { 'Accept-Language': 'en-AU' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return undefined;
      const hit = (await res.json())[0];
      if (!hit) return null;
      const a = hit.address || {};
      const kind = String(hit.addresstype || hit.type || '');
      const level = a.house_number || /^(house|building|commercial|industrial|retail|office|yes)$/.test(kind) ? 'exact'
        : a.road || /^(road|street|residential|service|tertiary|secondary|primary|unclassified)$/.test(kind) ? 'street' : 'area';
      return { lat: +Number(hit.lat).toFixed(6), lng: +Number(hit.lon).toFixed(6), level };
    } catch (e) { return undefined; }
  }

  /* ---------------------------------------------------------- archive / restore */

  const REASONS = ['No longer needed', 'Poor quality of work', 'Too slow to turn vehicles around', 'Too expensive', 'Closed down or moved', 'Replaced by another workshop', 'Other'];
  const missingColumns = (ex) => /archiv/i.test(String((ex && (ex.message || ex.details || ex.hint)) || ''));
  const longDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Sydney' }) : '');

  /** "Archived 30 Nov 2026 · Too expensive — quoted double" for the list and popups. */
  function archivedLine(w) {
    return [w.archivedAt ? `Archived ${longDate(w.archivedAt)}` : 'Archived', w.archivedReason || ''].filter(Boolean).join(' · ');
  }

  /** Ask why, then archive. The reason is kept on the workshop and in the Activity log. */
  function archiveForm(w) {
    if (!w) return;
    // What happens to vehicles marked at it: the GPS check releases the ones
    // it marked itself (no enabled geofence holds them any more), while
    // anything set by hand is left alone, as the geofence rules always do.
    const here = onSite(w.id);
    const byGps = here.filter((v) => v.statusSource === 'geofence');
    const byHand = here.filter((v) => v.statusSource !== 'geofence');
    const ids = (list) => list.map((v) => esc(v.id)).join(', ');
    const notes = [
      byGps.length ? `${ids(byGps)} ${byGps.length === 1 ? 'was' : 'were'} marked here by GPS and will go back to ${byGps.length === 1 ? 'its' : 'their'} previous status at the next check (within 15 minutes).` : '',
      byHand.length ? `${ids(byHand)} ${byHand.length === 1 ? 'was' : 'were'} marked here by hand and ${byHand.length === 1 ? 'keeps' : 'keep'} that status until changed.` : ''
    ].filter(Boolean);

    AD.ui.modal({
      title: `Archive ${w.name}`,
      body: `
        <form id="wa-form" novalidate>
          <p class="rep-lede">It moves to Archived: out of the booking and vehicle-status lists, and GPS stops marking vehicles “In workshop” there. Nothing is deleted, and you can restore it any time.</p>
          <div class="form-grid">
            <div class="field full"><label for="wa-reason">Reason</label>
              <select id="wa-reason" name="reason" required>
                <option value="">Choose a reason</option>
                ${REASONS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
              </select></div>
            <div class="field full"><label for="wa-details">Details <span class="muted" id="wa-opt">(optional)</span></label>
              <textarea id="wa-details" name="details" rows="3" maxlength="300" placeholder="e.g. Quoted double the others for a vac pump rebuild"></textarea></div>
          </div>
          ${notes.length ? `<div class="note" style="margin-top:14px">${notes.join('<br>')}</div>` : ''}
          <p class="field-error" id="wa-err" role="alert"></p>
          <div class="form-actions">
            <button type="button" class="btn btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn btn-primary">Archive workshop</button>
          </div>
        </form>`,
      onMount(m, close) {
        const form = m.querySelector('#wa-form'), err = m.querySelector('#wa-err');
        const reason = form.elements.reason, details = form.elements.details;
        reason.onchange = () => { err.textContent = ''; m.querySelector('#wa-opt').textContent = reason.value === 'Other' ? '(required for Other)' : '(optional)'; };
        details.oninput = () => { err.textContent = ''; };
        form.onsubmit = async (e) => {
          e.preventDefault();
          err.textContent = '';
          const why = reason.value, more = details.value.trim();
          if (!why) { err.textContent = 'Choose a reason.'; reason.focus(); return; }
          if (why === 'Other' && !more) { err.textContent = 'Add a few words on why.'; details.focus(); return; }
          const text = why === 'Other' ? more : more ? `${why}: ${more}` : why;
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            await AD.store.update('workshops', w.id, { archived: true, geofenceEnabled: false, archivedReason: text, archivedAt: new Date().toISOString() });
          } catch (ex) {
            console.error('Workshop archive failed:', ex);
            err.textContent = missingColumns(ex)
              ? 'Archiving needs a one-off database update first: run supabase/update-workshops-archive.sql in the Supabase SQL Editor.'
              : 'Could not archive the workshop. Check your connection and try again.';
            btn.disabled = false;
            return;
          }
          await AD.store.log(`Workshop archived: ${w.name} (${text})`);
          close();
          AD.ui.toast(`Archived ${w.name}`);
          update();
        };
      }
    });
  }

  /** Bring an archived workshop back into use. */
  async function restore(w) {
    if (!w) return;
    try {
      await AD.store.update('workshops', w.id, { archived: false, geofenceEnabled: w.lat != null && w.lng != null, archivedReason: '', archivedAt: null });
    } catch (ex) {
      console.error('Workshop restore failed:', ex);
      AD.ui.toast(missingColumns(ex) ? 'Run supabase/update-workshops-archive.sql in Supabase, then try again.' : 'Could not restore the workshop. Please try again.', 'error');
      return;
    }
    await AD.store.log(`Workshop restored: ${w.name}`);
    AD.ui.toast(`Restored ${w.name}`);
    update();
  }

  function destroy() {
    if (map) { map.remove(); map = null; }
    markers = [];
    root = null;
  }

  return { title: 'Workshops', render, refresh: () => root && update(), destroy };
})();
