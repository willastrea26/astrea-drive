/*
 * Archive a vehicle that has left the fleet (sold, written off, returned),
 * and restore it. Nothing is deleted: the vehicle drops out of the current
 * fleet everywhere (AD.store.all('vehicles') leaves archived ones out), while
 * its profile, costs, documents, services, defects and photos stay, under
 * Fleet register > Archived. Needs update-vehicles-archive.sql.
 */
window.AD = window.AD || {};

AD.vehicleArchive = (function () {
  const REASONS = ['Sold', 'Written off', 'Returned (end of lease or hire)', 'Other'];
  const esc = (s) => AD.ui.esc(s);
  const missingColumns = (ex) => /archived|pgrst204|42703|schema cache|could not find/i.test(String((ex && (ex.message || ex.details || ex.hint)) || ex));

  /** "Sold · 4 Dec 2026 · to Smith Motors" for lists and the profile banner. */
  function label(v) {
    const when = v.archivedAt ? AD.time.fmtKey(String(v.archivedAt).slice(0, 10)) : '';
    return [v.archivedReason || 'Archived', when, v.archivedNote || ''].filter(Boolean).join(' · ');
  }

  function archive(v, done) {
    if (!v) return;
    const today = AD.time.todayKey();
    const openDefects = AD.store.all('defects').filter((d) => d.vehicleId === v.id && d.status !== 'Resolved').length;
    const future = (AD.store.all('bookings') || []).filter((b) => b.truckId === v.id && b.status !== 'cancelled' && Date.parse(b.end) > Date.now()).length;
    const notes = [
      openDefects ? `It has ${openDefects} open defect${openDefects === 1 ? '' : 's'}; they stay on its record.` : '',
      future ? `It has ${future} upcoming booking${future === 1 ? '' : 's'}. Move or cancel ${future === 1 ? 'it' : 'them'} in the Calendar.` : ''
    ].filter(Boolean);
    AD.ui.modal({
      title: `Archive ${v.id} · ${v.rego || ''}`,
      body: `
        <form id="va-form" novalidate>
          <p class="rep-lede">It moves to <b>Fleet register › Archived</b>: out of the fleet lists, dashboard, registers, tracker and pickers. Nothing is deleted. Its costs, documents, services, defects and photos stay on its profile, its past spend still counts in the Cost sheet, and you can restore it any time.</p>
          <div class="form-grid">
            <div class="field"><label for="va-reason">Reason <span class="req">*</span></label>
              <select id="va-reason" name="reason">
                <option value="">Choose a reason</option>
                ${REASONS.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
              </select></div>
            <div class="field"><label for="va-date">Left the fleet on <span class="req">*</span></label>
              <input type="date" id="va-date" name="date" value="${today}" max="${today}"></div>
            <div class="field full"><label for="va-note">Details <span class="muted" id="va-opt">(optional)</span></label>
              <textarea id="va-note" name="note" rows="2" maxlength="300" placeholder="e.g. Sold to Smith Motors for $32,000, or insurance claim number"></textarea></div>
          </div>
          ${notes.length ? `<div class="note" style="margin-top:14px">${notes.map(esc).join('<br>')}</div>` : ''}
          <p class="field-error" id="va-err" role="alert"></p>
          <div class="form-actions">
            <button type="button" class="btn btn-secondary" data-close>Cancel</button>
            <button type="submit" class="btn btn-primary">Archive vehicle</button>
          </div>
        </form>`,
      onMount(m, close) {
        const form = m.querySelector('#va-form'), err = m.querySelector('#va-err');
        const reason = form.elements.reason, note = form.elements.note, date = form.elements.date;
        m.querySelector('[data-close]').onclick = close;
        reason.onchange = () => { err.textContent = ''; m.querySelector('#va-opt').textContent = reason.value === 'Other' ? '(required for Other)' : '(optional)'; };
        form.onsubmit = async (e) => {
          e.preventDefault();
          err.textContent = '';
          const why = reason.value, more = note.value.trim(), when = date.value;
          if (!why) { err.textContent = 'Choose a reason.'; reason.focus(); return; }
          if (!when || when > today) { err.textContent = 'Enter the date it left the fleet (not in the future).'; date.focus(); return; }
          if (why === 'Other' && !more) { err.textContent = 'Add a few words on why.'; note.focus(); return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            await AD.store.update('vehicles', v.id, { archived: true, archivedReason: why === 'Other' ? more : why, archivedAt: when, archivedNote: why === 'Other' ? '' : more });
          } catch (ex) {
            console.error('Vehicle archive failed:', ex);
            err.textContent = missingColumns(ex)
              ? 'Archiving needs a one-off database update first: run supabase/update-vehicles-archive.sql in the Supabase SQL Editor.'
              : 'Could not archive the vehicle. Check your connection and try again.';
            btn.disabled = false;
            return;
          }
          try { await AD.store.log(`Vehicle archived: ${v.id} ${v.rego || ''} (${why}${more ? ': ' + more : ''})`, v.id); } catch (ex) { /* log is best-effort */ }
          close();
          AD.ui.toast(`${v.id} archived. Find it under Fleet register › Archived.`);
          if (done) done();
        };
      }
    });
  }

  async function restore(v, done) {
    if (!v) return;
    const ok = await AD.ui.confirm({
      title: `Restore ${v.id}?`,
      message: `${v.id} · ${v.rego || ''} goes back into the ${v.hired ? 'hired' : 'owned'} fleet, with everything it had.`,
      confirmText: 'Restore vehicle'
    });
    if (!ok) return;
    try {
      await AD.store.update('vehicles', v.id, { archived: false, archivedReason: '', archivedAt: null, archivedNote: '' });
    } catch (ex) {
      console.error('Vehicle restore failed:', ex);
      AD.ui.toast(missingColumns(ex) ? 'Run supabase/update-vehicles-archive.sql in Supabase, then try again.' : 'Could not restore the vehicle. Please try again.', 'error');
      return;
    }
    try { await AD.store.log(`Vehicle restored: ${v.id} ${v.rego || ''}`, v.id); } catch (ex) { /* best-effort */ }
    AD.ui.toast(`${v.id} restored to the fleet.`);
    if (done) done();
  }

  return { archive, restore, label, REASONS };
})();
