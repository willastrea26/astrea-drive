/*
 * Pre start on the phone: #/prestart/<vehicleId>?k=<code> is what each
 * machine's QR sticker opens. No login: the code in the link is what lets
 * someone do that one machine's pre start, and it's all they can see (the
 * app shows nothing else to someone not signed in), along with any of the
 * machine's documents the office has put on the QR code and its pre starts at
 * its current job (showExtras). Office staff signed in
 * to Drive can also do one (#/prestart/<vehicleId>, or #/prestart to pick).
 *
 * The machine's details come from prestart_machine() and the pre start goes
 * in through submit_prestart(): both check the code (or that it's office
 * staff). The database stamps the date and time, raises a defect for each
 * Damaged check with its note and photos, and logs it (see
 * supabase/create-prestarts.sql).
 *
 * Answers are kept on the phone as a draft while being filled in, so a
 * dropped signal or a closed tab doesn't lose them. Photos and signatures
 * aren't kept in the draft (too big for the phone's storage). The person's
 * name is remembered on the phone for next time.
 */
window.AD = window.AD || {};
AD.views = AD.views || {};

AD.views.prestart = (function () {
  const { esc } = AD.ui;
  const I = AD.icons;
  const T = AD.time;
  const F = AD.prestartForms;
  const MAX_PHOTOS_PER_CHECK = 3;
  const MAX_PAYLOAD_CHARS = 9e6;        // ~6 MB of photos; well past a normal pre start
  const NAME_KEY = 'ad-prestart-name';
  const EXTRA_PREFIX = 'ad-prestart-x:';  // + an extra's key, for the ones the form remembers (company)
  const DRAFT_PREFIX = 'ad-prestart-draft:';
  const draftKey = (id) => `${DRAFT_PREFIX}${id}`;
  function dropOldDrafts() {
    try {
      const today = T.todayKey();
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
        let d = null;
        try { d = JSON.parse(localStorage.getItem(k)); } catch (e) { /* unreadable: drop it */ }
        if (!d || d.date !== today) localStorage.removeItem(k);
      }
    } catch (e) { /* storage unavailable */ }
  }
  const saved = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const savedName = () => saved(NAME_KEY);
  // Which form (and which version of it) a draft was made on: a draft made on
  // an older version of the checks isn't carried over, as its numbers mean
  // different checks now.
  const formId = (form) => `${form.key}:${form.version || 1}`;
  // A reported fault (the excavator form's fault questions): a Damaged check, or anything written in the faults box.
  const hasFault = (form, A) => form.items.some((it) => (A.items[it.n] || {}).result === 'Damaged') || !!String(A.comments || '').trim();

  let session = 0;                      // guards async loads against a newer render

  const isPublic = () => AD.role === 'public';
  const fmtNum = (n) => Number(n).toLocaleString('en-AU');
  const errText = (e) => String((e && (e.message || e.details || e.code)) || e || '');
  const notSetUp = (e) => /PGRST202|PGRST205|42P01|42883|schema cache|could not find the function|does not exist/i.test(errText(e)) || /PGRST202|PGRST205|42P01|42883/.test(String(e && e.code));
  const noSignal = (e) => /failed to fetch|network|load failed|internet/i.test(errText(e));
  const NOT_ON = "Pre starts aren't switched on yet. Ask the office.";

  // ---------------------------------------------------------------- documents and earlier pre starts
  // Two fold-out lists under the header, each shown only when it has something in it:
  //  - Documents: the ones the office ticked "QR code" on (the machine's Documents
  //    tab). prestart_documents() lists them only for the sticker's code (or to
  //    office staff); each file is a public link in the 'qr-documents' bucket
  //    (supabase/create-qr-documents.sql).
  //  - Previous pre starts: the machine's pre starts at its current job (the job
  //    site on its latest one), each as its filled-in PDF or all as one, made on
  //    the phone by the office's PDF code (prestart-admin.js). prestart_history()
  //    and prestart_record() hand them out only for the sticker's code
  //    (supabase/create-prestart-history.sql).
  // If either isn't set up yet, or there's no signal, the pre start just shows without it.
  const QR_BUCKET = 'qr-documents';
  const HIST_SHOWN = 10;   // the rest behind "Show all"
  function docFileName(d) {
    const name = String(d.name || 'document').replace(/[\\/:*?"<>|]+/g, '_');
    const ext = (String(d.qrPath).match(/\.[a-z0-9]{1,8}$/i) || [''])[0];
    return /\.[a-z0-9]{1,8}$/i.test(name) ? name : name + ext;
  }
  const quietRpc = async (name, args) => {
    try { const { data, error } = await AD.sb.rpc(name, args); return error ? null : data; } catch (e) { return null; }
  };

  function docsHtml(v, docs) {
    const link = (d, download) => AD.sb.storage.from(QR_BUCKET).getPublicUrl(d.qrPath, download ? { download: docFileName(d) } : undefined).data.publicUrl;
    return `<details class="ps-docs">
      <summary>${I.file || ''}<span>Documents</span><b>${docs.length}</b></summary>
      <p class="ps-hint">${esc(v.id)}'s documents from the office. Tap one to open it, or Download to save it to your phone.</p>
      <ul>${docs.map((d) => `<li>
        <a class="ps-doc" href="${esc(link(d))}" target="_blank" rel="noopener">${AD.fileIcon ? AD.fileIcon(d.qrPath) : ''}<span><b>${esc(d.name)}</b>${d.category || d.sizeBytes ? `<small>${esc([d.category, d.sizeBytes && AD.fmtBytes ? AD.fmtBytes(d.sizeBytes) : ''].filter(Boolean).join(' · '))}</small>` : ''}</span></a>
        <a class="ps-doc-dl" href="${esc(link(d, true))}" aria-label="Download ${esc(d.name)}">${I.download || ''}<span>Download</span></a>
      </li>`).join('')}</ul>
    </details>`;
  }

  function histHtml(v, site, rows) {
    const row = (p, i) => {
      const park = p.faultHazard === 'Yes' || p.faultRepair === 'Yes';
      const jr = p.form === 'excavator' && Number(p.formVersion) >= 3;   // the JR sheet says "fault"
      const n = Number(p.damagedCount) || 0;
      const [res, tone] = p.unfit ? ['Unfit for duty', 'bad'] : park ? ['Park the machine', 'bad']
        : n ? [jr ? `${n} fault${n === 1 ? '' : 's'}` : `${n} damaged`, 'warn'] : ['All OK', 'ok'];
      return `<li${i >= HIST_SHOWN ? ' hidden' : ''}>
        <span class="ps-hist-when"><b>${esc(T.fmtKeyLong ? T.fmtKeyLong(p.checkDate) : T.fmtKey(p.checkDate))}</b>
          <small>${esc([T.fmtTime(p.submittedAt), p.operatorName].filter(Boolean).join(' · '))}</small>
          <em class="ps-res ps-res-${tone}">${esc(res)}</em></span>
        <button type="button" class="ps-doc-dl" data-hist="${esc(p.id)}" aria-label="Download the pre start from ${esc(T.fmtKey(p.checkDate))} as a PDF">${I.download || ''}<span>PDF</span></button>
      </li>`;
    };
    return `<details class="ps-docs ps-hist">
      <summary>${I.clock || I.file || ''}<span>Previous pre starts</span><b>${rows.length}</b></summary>
      <p class="ps-hint">${esc(v.id)}'s pre starts at this job${site ? `: <b>${esc(site)}</b>` : ''}. ${rows.length > 1 ? 'Download one, or all of them as one PDF.' : 'Download it as a PDF.'}</p>
      ${rows.length > 1 ? `<button type="button" class="ps-hist-all" data-hist-all>${I.download || ''}<span>Download all ${rows.length} as one PDF</span></button>` : ''}
      <ul>${rows.map(row).join('')}</ul>
      ${rows.length > HIST_SHOWN ? `<button type="button" class="ps-hist-more" data-hist-more>Show all ${rows.length}</button>` : ''}
    </details>`;
  }

  function wireHistory(box, v, key, hist) {
    const AP = AD.prestartAdmin;
    if (!AP) return;
    // The PDFs show the machine's serial number (its VIN), which prestart_machine() doesn't send.
    const machine = Object.assign({}, v, { vin: hist.vin || v.vin || '' });
    const src = {
      fetch: async (id) => {
        const { data, error } = await AD.sb.rpc('prestart_record', { p_id: v.id, p_key: key || null, p_ps: id });
        if (error) throw error;
        if (!data) throw new Error("that pre start isn't available any more");
        return data;
      },
      vehicle: () => machine
    };
    box.querySelectorAll('[data-hist]').forEach((b) => (b.onclick = () => AP.downloadForm(b.dataset.hist, b, src)));
    const all = box.querySelector('[data-hist-all]');
    if (all) all.onclick = () => {
      const rows = hist.rows.slice().reverse();   // oldest first, like pages in the book
      const span = rows.length > 1 ? `${T.fmtKey(rows[0].checkDate)} to ${T.fmtKey(rows[rows.length - 1].checkDate)}` : T.fmtKey(rows[0].checkDate);
      AP.downloadForms(rows.map((r) => r.id), `${v.id} Pre Starts ${String(hist.site || '').slice(0, 40).trim()} ${span}.pdf`.replace(/\s+/g, ' '), all, src);
    };
    const more = box.querySelector('[data-hist-more]');
    if (more) more.onclick = () => { box.querySelectorAll('.ps-hist li[hidden]').forEach((li) => { li.hidden = false; }); more.remove(); };
  }

  async function showExtras(box, v, key, onSite) {
    if (!box) return;
    const args = { p_id: v.id, p_key: key || null };
    const [docsData, hist] = await Promise.all([quietRpc('prestart_documents', args), quietRpc('prestart_history', args)]);
    if (!box.isConnected) return;
    const docs = (Array.isArray(docsData) ? docsData : []).filter((d) => d && d.qrPath);
    const rows = hist && Array.isArray(hist.rows) ? hist.rows.filter((p) => p && p.id) : [];
    box.innerHTML = (docs.length ? docsHtml(v, docs) : '') + (rows.length ? histHtml(v, hist.site, rows) : '');
    if (rows.length) wireHistory(box, v, key, Object.assign({}, hist, { rows }));
    if (hist && hist.site && onSite) onSite(String(hist.site));
  }

  // For office staff who land here without being signed in.
  const staffLink = () => (isPublic() ? '<button type="button" class="ps-staff" data-ps-staff>Office staff: sign in</button>' : '');
  function wireStaff(el) {
    const b = el.querySelector('[data-ps-staff]');
    if (b) b.onclick = () => AD.showSignIn && AD.showSignIn();
  }

  // ---------------------------------------------------------------- picker (office staff)
  async function renderPicker(el) {
    const my = ++session;
    if (isPublic()) {
      el.innerHTML = `<div class="ps"><header class="ps-head"><div class="ps-kicker">Pre start</div>
        <h1>Scan the machine's QR code</h1>
        <p class="ps-sub">Each excavator, vac truck and tipper has a QR sticker in the cab. Point your phone's camera at it to open that machine's pre start.</p></header>
        ${staffLink()}</div>`;
      wireStaff(el);
      return;
    }
    el.innerHTML = `<div class="ps"><header class="ps-head">
        <div class="ps-kicker">Pre start</div>
        <h1>Pick the machine</h1>
        <p class="ps-sub">On site, operators scan the QR sticker in the cab instead.</p>
      </header><p class="ps-loading">Loading machines…</p></div>`;
    let list;
    try {
      const { data, error } = await AD.sb.rpc('prestart_vehicles');
      if (error) throw error;
      list = data || [];
    } catch (e) {
      if (my !== session) return;
      el.querySelector('.ps-loading').outerHTML = `<div class="ps-note ps-note-bad">${esc(notSetUp(e) ? "Pre starts aren't switched on yet: run supabase/create-prestarts.sql in Supabase." : `Couldn't load the machines: ${errText(e)}`)}</div>`;
      return;
    }
    if (my !== session) return;
    const groups = F.TYPES.map((type) => [type, list.filter((v) => v.type === type)]).filter(([, vs]) => vs.length);
    const plural = { Excavator: 'Excavators', 'Vac truck': 'Vac trucks', 'Tipper truck': 'Tipper trucks' };
    el.querySelector('.ps-loading').outerHTML = list.length ? `
      <label class="ps-search">${I.search || ''}<input type="search" placeholder="Search plant number or rego" aria-label="Search machines" autocomplete="off"></label>
      ${groups.map(([type, vs]) => `
        <section class="ps-sec ps-pick-group"><h2>${esc(plural[type] || type)}</h2>
          ${vs.map((v) => `<a class="ps-pick" href="#/prestart/${encodeURIComponent(v.id)}" data-q="${esc(`${v.id} ${v.rego} ${v.make} ${v.model}`.toLowerCase())}">
            <span><b>${esc(v.id)}</b><small>${esc([v.rego && v.rego !== v.id ? v.rego : '', v.make, String(v.model || '').split(' — ')[0], v.hired ? 'Hired' : ''].filter(Boolean).join(' · '))}</small></span>${I.chevR || '›'}</a>`).join('')}
        </section>`).join('')}` : '<div class="ps-note">No machines are set up for pre starts.</div>';
    const q = el.querySelector('.ps-search input');
    if (q) q.oninput = () => {
      const s = q.value.trim().toLowerCase();
      el.querySelectorAll('.ps-pick').forEach((a) => { a.hidden = !!s && !a.dataset.q.includes(s); });
      el.querySelectorAll('.ps-pick-group').forEach((g) => { g.hidden = ![...g.querySelectorAll('.ps-pick')].some((a) => !a.hidden); });
    };
  }

  // ---------------------------------------------------------------- signature pad
  function signaturePad(host, onChange) {
    host.innerHTML = `<div class="ps-sig"><canvas aria-label="Signature box"></canvas><span class="ps-sig-hint">Sign here with your finger</span>
      <button type="button" class="ps-sig-clear">Clear</button></div>`;
    const canvas = host.querySelector('canvas');
    const hint = host.querySelector('.ps-sig-hint');
    let ctx = null, dirty = false, drawing = false, last = null, w = 0;
    function size() {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width;
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#152033';
      dirty = false; hint.hidden = false;
    }
    const pt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', (e) => {
      if (!ctx || canvas.getBoundingClientRect().width !== w) size();
      if (!ctx) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* capture is a nicety: draw anyway */ }
      drawing = true; last = pt(e);
      ctx.beginPath(); ctx.arc(last[0], last[1], 1.1, 0, Math.PI * 2); ctx.fillStyle = '#152033'; ctx.fill();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      e.preventDefault();
      const p = pt(e);
      ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
      last = p;
      if (!dirty) { dirty = true; hint.hidden = true; onChange && onChange(); }
    });
    const stop = () => { drawing = false; };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    host.querySelector('.ps-sig-clear').onclick = () => { size(); onChange && onChange(); };
    if (window.ResizeObserver) new ResizeObserver(() => { if (!dirty) size(); }).observe(canvas);
    size();
    return {
      get() {
        if (!dirty) return '';
        // Downscale to the box's on-screen size: plenty for a signature, and small.
        const out = document.createElement('canvas');
        out.width = Math.round(canvas.getBoundingClientRect().width) || 600;
        out.height = Math.round(out.width * canvas.height / canvas.width);
        out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
      },
      isEmpty: () => !dirty
    };
  }

  // ---------------------------------------------------------------- the form
  async function renderForm(el, id, key) {
    const my = ++session;
    el.innerHTML = `<div class="ps"><header class="ps-head"><div class="ps-kicker">Pre start</div><h1>${esc(id)}</h1></header><p class="ps-loading">Loading…</p></div>`;
    let v;
    try {
      const { data, error } = await AD.sb.rpc('prestart_machine', { p_id: id, p_key: key || null });
      if (error) throw error;
      v = data;
    } catch (e) {
      if (my !== session) return;
      el.querySelector('.ps-loading').outerHTML = `<div class="ps-note ps-note-bad">${esc(notSetUp(e)
        ? (isPublic() ? NOT_ON : "Pre starts aren't switched on yet: run supabase/create-prestarts.sql in Supabase.")
        : noSignal(e) ? `Couldn't load ${id}: no signal. Try again when you've got reception.` : `Couldn't load ${id}: ${errText(e)}`)}</div>${staffLink()}`;
      wireStaff(el);
      return;
    }
    if (my !== session) return;
    const form = v && F.forType(v.type);
    if (!form) {
      el.querySelector('.ps-loading').outerHTML = isPublic()
        ? `<div class="ps-note ps-note-bad"><b>This QR code isn't valid any more.</b> Ask the office for a new sticker for ${esc(id)}.</div>${staffLink()}`
        : `<div class="ps-note ps-note-bad">${esc(id)} isn't a machine that does pre starts (or it's been archived).</div>
           <a class="btn btn-secondary ps-block" href="#/prestart">Pick the machine</a>`;
      wireStaff(el);
      return;
    }
    drawForm(el, v, form, key);
  }

  function drawForm(el, v, form, key) {
    const today = T.todayKey();
    let draft = null;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey(v.id)) || 'null');
      if (d && d.date === today && (d.form || `${form.key}:1`) === formId(form)) draft = d.answers;
    } catch (e) { /* no draft */ }
    const A = Object.assign({ location: '', otherOperators: '', readings: {}, extras: {}, fit: {}, items: {}, faults: {}, comments: '', operatorName: '' }, draft || {});
    if (!A.operatorName) A.operatorName = savedName();
    if (!A.faults) A.faults = {};
    form.extras.forEach((x) => {
      if (A.extras[x.key] == null || A.extras[x.key] === '') A.extras[x.key] = (x.remember && saved(EXTRA_PREFIX + x.key)) || x.initial || '';
    });
    const locLabel = form.locationLabel || 'Location';
    const hasNA = form.items.some((it) => it.na === 'N/A');

    // The paper form's own wording and order, when the form has it (the excavator's JR sheet):
    // details, the check list, the operator's name and initial, then the fault report.
    const S = form.sheet || null;
    const model = String(v.model || '').split(' — ')[0];
    const facts = (S ? [
      // The sheet's plant details (its serial number is filled in on the PDF)
      ['Plant description', [v.type, v.capacity ? `(${v.capacity})` : ''].filter(Boolean).join(' ')],
      ['Make & model', [v.make, model].filter(Boolean).join(' ')],
      v.rego && v.rego !== v.id ? ['Registration', v.rego] : null,
      v.hired ? ['Hired', v.hireCompany || 'Yes'] : null
    ] : [
      v.type !== 'Excavator' && v.rego && v.rego !== v.id ? ['Rego', v.rego] : null,
      Number(v.nextServiceHours) > 0 ? ['Next service', `${fmtNum(v.nextServiceHours)} hrs`] : null,
      v.type !== 'Excavator' && Number(v.nextServiceKm) > 0 ? ['Next service', `${fmtNum(v.nextServiceKm)} km`] : null,
      v.type === 'Vac truck' && v.standpipes ? ['Standpipe', v.standpipes] : null,
      v.hired ? ['Hired', v.hireCompany || 'Yes'] : null
    ]).filter((f) => f && f[1]);
    const last = v.lastPrestart && v.lastPrestart.submittedAt && T.dateKey(v.lastPrestart.submittedAt) === today ? v.lastPrestart : null;
    const val = (x) => (x == null ? '' : esc(x));
    // Buttons for one answer: each option is a value, or [value, what the button says].
    const seg = (attr, opts, cur) => `<div class="ps-seg${opts.length > 2 ? ' ps-seg-3' : ''}" role="group">${opts.map((o) => {
      const [value, text] = Array.isArray(o) ? o : [o, o];
      return `<button type="button" ${attr}="${esc(value)}" class="${cur === value ? 'on' : ''}" aria-pressed="${cur === value}">${esc(text)}</button>`;
    }).join('')}</div>`;

    const nameField = `<label class="ps-field" data-need="operatorName"><span>${S ? "Operator's name" : 'Your name'}</span><input name="operatorName" value="${val(A.operatorName)}" autocomplete="name" maxlength="80"></label>`;
    const othersField = `<label class="ps-field"><span>${S ? 'Other operators' : 'Additional operator(s)'} <em>if any</em></span><input name="otherOperators" value="${val(A.otherOperators)}" placeholder="Name/s" maxlength="200"></label>`;
    const locationField = `<label class="ps-field" data-need="location"><span>${esc(locLabel)}</span><input name="location" value="${val(A.location)}" placeholder="Site or address" maxlength="200"></label>`;
    const extraFields = form.extras.map((x) => `<label class="ps-field"><span>${esc(x.label)}${x.optional ? ' <em>optional</em>' : ''}</span><input name="x-${x.key}" value="${val(A.extras[x.key])}" placeholder="${esc(x.placeholder || '')}" maxlength="200"></label>`).join('');
    const readingFields = form.readings.map((r) => `<label class="ps-field" data-need="${r.required ? 'r-' + r.key : ''}"><span>${esc(r.label)}${r.required ? '' : ' <em>optional</em>'}</span>
          <span class="ps-unit"><input name="r-${r.key}" inputmode="decimal" value="${val(A.readings[r.key])}">${r.unit ? `<i>${esc(r.unit)}</i>` : ''}</span></label>`).join('');
    const details = `<section class="ps-sec"><h2>Details</h2>
        ${S ? extraFields + locationField + readingFields : nameField + locationField + othersField + extraFields + readingFields}
      </section>`;

    const fit = form.fit.length ? `<section class="ps-sec"><h2>Fit for duty</h2>
        ${form.fit.map((f, i) => `<div class="ps-q" data-fit="${i}"><p>${esc(f.q)}</p>${seg('data-ans', ['Yes', 'No'], A.fit[i])}<p class="ps-warn" hidden></p></div>`).join('')}
        <div class="ps-note ps-note-bad" data-unfit hidden><b>Don't operate ${esc(v.id)}.</b> You've answered Yes to one of the first ${F.UNFIT_COUNT} questions: contact management now to tell them you're unfit for duty. You can still send this pre start so it's recorded.</div>
      </section>` : '';

    const items = form.items.map((it) => {
      const a = A.items[it.n] || {};
      const opts = [['Check', S ? S.results.Check : 'Check'], ['Damaged', S ? S.results.Damaged : 'Damaged']].concat(it.na ? [it.na] : []);
      return `<div class="ps-item" data-n="${esc(it.n)}">
            <div class="ps-item-head"><span class="ps-n">${esc(it.n)}</span><div><b>${esc(it.title)}</b>${it.detail ? `<span>${esc(it.detail)}</span>` : ''}</div></div>
            ${seg('data-res', opts, a.result)}
            <div class="ps-dmg" ${a.result === 'Damaged' ? '' : 'hidden'}>
              <label class="ps-field"><span>What's wrong?</span><textarea rows="2" data-note maxlength="1000">${val(a.note)}</textarea></label>
              <div data-photos></div>
            </div>
            ${it.declaration ? `<div class="ps-decl" ${a.result === 'Check' ? '' : 'hidden'}><span class="ps-decl-lbl">Sign the declaration</span><div data-decl-sig></div></div>` : ''}
          </div>`;
    }).join('');
    const checks = S
      ? `<section class="ps-sec"><h2>${esc(S.checks)}</h2>
        <p class="ps-hint">${esc(S.intro)}</p>
        <ul class="ps-key">${S.key.map(([mark, words]) => `<li><b class="${mark === '✓' ? 'ok' : mark === '✗' ? 'bad' : ''}">${esc(mark)}</b><span>${esc(words)}</span></li>`).join('')}</ul>
        <p class="ps-cap">${esc(S.head)}</p>
        ${items}
      </section>`
      : `<section class="ps-sec"><h2>Checks</h2>
        <p class="ps-hint">Tap <b>Check</b> if it's OK${hasNA ? `, or <b>N/A</b> if it doesn't apply to ${esc(v.id)}` : ''}. Tap <b>Damaged</b> to say what's wrong and add a photo; a defect is raised for the workshop.</p>
        ${items}
      </section>`;

    // Faults: the fault questions come up once a fault is reported (a check marked Damaged, or a comment).
    const faultQ = (k, q) => `<div class="ps-q" data-fq="${k}"><p>${esc(q)}</p>${seg('data-fans', ['Yes', 'No'], A.faults[k])}</div>`;
    const reportedTo = `<label class="ps-field"><span>Fault reported to <em>if you've told someone</em></span><input name="f-faultReportedTo" value="${val(A.faults.faultReportedTo)}" placeholder="Name" maxlength="80"></label>
          <label class="ps-field"><span>${S ? 'Position' : 'Their position'} <em>optional</em></span><input name="f-faultPosition" value="${val(A.faults.faultPosition)}" placeholder="e.g. Site supervisor" maxlength="80"></label>`;
    const faults = !form.faults
      ? `<section class="ps-sec"><h2>Other comments</h2>
        <label class="ps-field"><span>Any other fault or defect found during the checks or the work <em>optional</em></span><textarea rows="3" name="comments" maxlength="4000">${val(A.comments)}</textarea></label>
        <div data-comment-photos></div>
      </section>`
      : S
        ? `<section class="ps-sec"><h2>${esc(S.faults)}</h2>
        <p class="ps-hint">Faults marked in the checks above are already included. Add anything else, and the action taken.</p>
        <label class="ps-field"><textarea rows="3" name="comments" maxlength="4000" aria-label="${esc(S.faults)}" placeholder="Optional">${val(A.comments)}</textarea></label>
        <div data-comment-photos></div>
        <div data-fault-more ${hasFault(form, A) ? '' : 'hidden'}>
          <p class="ps-hint">You've reported a fault. Fill in these too.</p>
          ${reportedTo}
          ${faultQ('faultHazard', S.hazard)}${faultQ('faultRepair', S.repair)}
          <div class="ps-note" data-park><b>${esc(S.park[0])}</b> ${esc(S.park[1])}</div>
        </div>
      </section>
      <p class="ps-hint ps-foot">${esc(S.foot)}</p>`
        : `<section class="ps-sec"><h2>Faults and defects</h2>
        <label class="ps-field"><span>Details of any other fault or defect, and action taken <em>optional</em></span><textarea rows="3" name="comments" maxlength="4000">${val(A.comments)}</textarea></label>
        <div data-comment-photos></div>
        <div data-fault-more ${hasFault(form, A) ? '' : 'hidden'}>
          <p class="ps-hint">You've reported a fault. Answer these too.</p>
          ${faultQ('faultHazard', 'Does the fault constitute a safety hazard?')}${faultQ('faultRepair', 'Does the machine require immediate repair?')}
          <div class="ps-note ps-note-bad" data-park hidden><b>Park the machine.</b> Contact the hirer or supervisor and the plant operator. Don't use ${esc(v.id)} until the supervisor or plant operator gives clearance.</div>
          ${reportedTo}
        </div>
      </section>`;

    // Sign off: on the sheet, the operator's name and initial (before the fault report)
    const signOff = S
      ? `<section class="ps-sec"><h2>${esc(S.operators)}</h2>
        ${nameField}${othersField}
        <div class="ps-field"><span>Operator's initial <em>sign in the box; if 2 operators, both sign</em></span><div data-sig></div></div>
      </section>`
      : `<section class="ps-sec"><h2>Sign off</h2>
        <p class="ps-hint">If 2 operators, both sign in the box.</p>
        <div data-sig></div>
      </section>`;

    el.innerHTML = `<form class="ps" novalidate autocomplete="off">
      <header class="ps-head">
        <div class="ps-kicker">${esc(S ? form.title : form.label)}</div>
        <h1>${esc(v.id)}</h1>
        ${S ? '' : `<p class="ps-sub">${esc([v.make, model, v.capacity].filter(Boolean).join(' · '))}</p>`}
        ${facts.length ? `<dl class="ps-facts">${facts.map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('')}</dl>` : ''}
        <p class="ps-who">${I.calendar} ${esc(T.fmtKeyLong ? T.fmtKeyLong(today) : T.fmtKey(today))}</p>
      </header>
      <div data-docs></div>
      ${last ? `<div class="ps-note">Already done today at ${esc(T.fmtTime(last.submittedAt))} by ${esc(last.operatorName || 'someone')}. You can still do another, e.g. for a second operator or shift.</div>` : ''}
      ${draft ? `<div class="ps-note">Carrying on from where ${A.operatorName ? esc(A.operatorName) : 'someone'} left off on this phone. Photos and signatures need adding again.
        <button type="button" class="ps-restart" data-restart>Start again</button></div>` : ''}

      ${(S ? [details, checks, signOff, faults] : [details, fit, checks, faults, signOff]).join('\n')}

      <div class="ps-note ps-note-bad" data-error hidden></div>
      <button type="submit" class="btn btn-primary ps-submit">Send pre start</button>
      <p class="ps-progress" data-progress></p>
      ${staffLink()}
    </form>`;
    wireStaff(el);
    // Documents and previous pre starts. With them comes the job site of the
    // machine's last pre start: offered under an empty job site field, so the
    // same job keeps the same spelling (what "this job" goes by).
    showExtras(el.querySelector('[data-docs]'), v, key, (site) => {
      const inp = el.querySelector('form input[name="location"]');
      if (!inp || String(inp.value).trim() || el.querySelector('.ps-suggest')) return;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ps-suggest';
      chip.innerHTML = `<span>Same job as last time?</span> <b>${esc(site)}</b>`;
      chip.onclick = () => {
        inp.value = site;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        chip.remove();
      };
      inp.addEventListener('input', () => chip.remove(), { once: true });
      inp.closest('.ps-field').after(chip);
    });

    const formEl = el.querySelector('form');
    const restart = formEl.querySelector('[data-restart]');
    if (restart) restart.onclick = () => {
      try { localStorage.removeItem(draftKey(v.id)); } catch (e) { /* ignore */ }
      drawForm(el, v, form, key);
      window.scrollTo(0, 0);
    };
    const pickers = {};
    const photoHost = (n) => formEl.querySelector(`.ps-item[data-n="${n}"] [data-photos]`);
    const ensurePicker = (n) => {
      if (!pickers[n]) pickers[n] = AD.ui.photoPicker(photoHost(n), [], { label: 'Photo', max: MAX_PHOTOS_PER_CHECK });
      return pickers[n];
    };
    const commentPhotos = AD.ui.photoPicker(formEl.querySelector('[data-comment-photos]'), [], { label: 'Comment photo', max: 4 });
    const clearMissing = (node) => { const m = node && node.closest('.ps-missing'); if (m) m.classList.remove('ps-missing'); };
    const sig = signaturePad(formEl.querySelector('[data-sig]'), () => clearMissing(formEl.querySelector('[data-sig]')));
    const declItem = form.items.find((x) => x.declaration);
    const declSig = declItem ? signaturePad(formEl.querySelector('[data-decl-sig]'), () => clearMissing(formEl.querySelector('[data-decl-sig]'))) : null;
    Object.keys(A.items).forEach((n) => { if (A.items[n] && A.items[n].result === 'Damaged' && photoHost(n)) ensurePicker(n); });

    // --- draft
    let saveTimer = null;
    const saveDraft = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try { localStorage.setItem(draftKey(v.id), JSON.stringify({ date: today, form: formId(form), answers: A })); } catch (e) { /* storage full: carry on */ }
      }, 300);
    };

    // --- fit for duty (not on every form: the excavator's JR form has none)
    function showFit() {
      if (!form.fit.length) return;
      let unfit = false;
      form.fit.forEach((f, i) => {
        const ans = A.fit[i];
        const warn = formEl.querySelector(`[data-fit="${i}"] .ps-warn`);
        const bad = ans === f.bad;
        if (i < F.UNFIT_COUNT) { if (bad) unfit = true; warn.hidden = true; return; }
        warn.hidden = !bad;
        warn.textContent = bad ? (/trained/i.test(f.q) ? "Don't operate it until you're trained and authorised. Tell your supervisor." : 'Tell your supervisor before you start.') : '';
      });
      formEl.querySelector('[data-unfit]').hidden = !unfit;
    }
    formEl.querySelectorAll('[data-fit]').forEach((q) => {
      const i = Number(q.dataset.fit);
      q.querySelectorAll('[data-ans]').forEach((b) => b.onclick = () => {
        A.fit[i] = b.dataset.ans;
        q.querySelectorAll('[data-ans]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        q.classList.remove('ps-missing');
        showFit(); progress(); saveDraft();
      });
    });

    // --- faults (the excavator form's fault questions, once a fault is reported)
    const faultMore = formEl.querySelector('[data-fault-more]');
    const parkIt = () => A.faults.faultHazard === 'Yes' || A.faults.faultRepair === 'Yes';
    function showFaults() {
      if (!faultMore) return;
      faultMore.hidden = !hasFault(form, A);
      const park = formEl.querySelector('[data-park]');
      // The sheet's "If YES to either, PARK MACHINE" is always there with the questions, red once it applies.
      if (S) park.classList.toggle('ps-note-bad', parkIt());
      else park.hidden = faultMore.hidden || !parkIt();
    }
    if (faultMore) faultMore.querySelectorAll('[data-fq]').forEach((q) => {
      const k = q.dataset.fq;
      q.querySelectorAll('[data-fans]').forEach((b) => b.onclick = () => {
        A.faults[k] = b.dataset.fans;
        q.querySelectorAll('[data-fans]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        q.classList.remove('ps-missing');
        showFaults(); saveDraft();
      });
    });

    // --- checks
    formEl.querySelectorAll('.ps-item').forEach((card) => {
      const n = card.dataset.n;
      const dmg = card.querySelector('.ps-dmg');
      const decl = card.querySelector('.ps-decl');
      card.querySelectorAll('[data-res]').forEach((b) => b.onclick = () => {
        const r = b.dataset.res;
        A.items[n] = Object.assign({}, A.items[n], { result: r });
        card.querySelectorAll('[data-res]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        card.classList.remove('ps-missing');
        card.classList.toggle('ps-item-bad', r === 'Damaged');
        dmg.hidden = r !== 'Damaged';
        if (r === 'Damaged') { ensurePicker(n); const t = dmg.querySelector('textarea'); if (!t.value) setTimeout(() => t.focus(), 50); }
        if (decl) decl.hidden = r !== 'Check';
        progress(); showFaults(); saveDraft();
      });
      card.classList.toggle('ps-item-bad', (A.items[n] || {}).result === 'Damaged');
      const note = card.querySelector('[data-note]');
      note.oninput = () => { A.items[n] = Object.assign({}, A.items[n], { note: note.value }); note.closest('.ps-field').classList.remove('ps-missing'); saveDraft(); };
    });

    // --- text fields
    formEl.querySelectorAll('input[name], textarea[name]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.name;
        if (k.startsWith('r-')) A.readings[k.slice(2)] = inp.value;
        else if (k.startsWith('x-')) A.extras[k.slice(2)] = inp.value;
        else if (k.startsWith('f-')) A.faults[k.slice(2)] = inp.value;
        else A[k] = inp.value;
        clearMissing(inp);
        if (k === 'comments') showFaults();
        saveDraft();
      });
    });

    function progress() {
      const done = form.items.filter((it) => A.items[it.n] && A.items[it.n].result).length;
      formEl.querySelector('[data-progress]').textContent = `${done} of ${form.items.length} checks done`;
    }
    showFit(); progress(); showFaults();

    // --- submit
    const num = (s) => { const t = String(s == null ? '' : s).replace(/[,\s]/g, ''); return t === '' ? null : Number(t); };
    function validate() {
      const miss = [];
      const need = (node, msg) => { if (node) node.classList.add('ps-missing'); miss.push([node, msg]); };
      formEl.querySelectorAll('.ps-missing').forEach((x) => x.classList.remove('ps-missing'));
      if (!String(A.operatorName || '').trim()) need(formEl.querySelector('[data-need="operatorName"]'), S ? "Enter the operator's name." : 'Enter your name.');
      if (!String(A.location || '').trim()) need(formEl.querySelector('[data-need="location"]'), `Enter the ${locLabel.toLowerCase()}.`);
      form.readings.forEach((r) => {
        const x = num(A.readings[r.key]);
        const node = formEl.querySelector(`[name="r-${r.key}"]`).closest('.ps-field');
        if (x == null) { if (r.required) need(node, `Enter the ${r.label.toLowerCase()}.`); }
        else if (!Number.isFinite(x) || x < 0) need(node, `The ${r.label.toLowerCase()} must be a number.`);
      });
      const fitGap = form.fit.findIndex((f, i) => !A.fit[i]);
      if (fitGap >= 0) form.fit.forEach((f, i) => { if (!A.fit[i]) need(formEl.querySelector(`[data-fit="${i}"]`), i === fitGap ? 'Answer every fit for duty question.' : null); });
      const open = form.items.filter((it) => !(A.items[it.n] && A.items[it.n].result));
      const [ok, bad] = S ? ['OK', 'Fault'] : ['Check', 'Damaged'];
      open.forEach((it, i) => need(formEl.querySelector(`.ps-item[data-n="${it.n}"]`), i ? null : `Tap ${ok}${hasNA ? `, ${bad} or N/A` : ` or ${bad}`} for ${open.map((x) => x.n).join(', ')}.`));
      form.items.forEach((it) => {
        const a = A.items[it.n] || {};
        if (a.result === 'Damaged' && !String(a.note || '').trim()) need(formEl.querySelector(`.ps-item[data-n="${it.n}"] [data-note]`).closest('.ps-field'), `Say what's wrong with ${it.n}. ${it.title}.`);
      });
      if (declItem && (A.items[declItem.n] || {}).result === 'Check' && declSig.isEmpty()) need(formEl.querySelector('[data-decl-sig]').closest('.ps-decl'), `Sign the ${declItem.title.toLowerCase()}.`);
      if (faultMore && hasFault(form, A)) {
        const gaps = ['faultHazard', 'faultRepair'].filter((k) => !A.faults[k]);
        gaps.forEach((k, i) => need(formEl.querySelector(`[data-fq="${k}"]`), i ? null : 'Answer the fault questions: is it a safety hazard, and does it need immediate repair?'));
      }
      if (sig.isEmpty()) need(formEl.querySelector('[data-sig]'), S ? "Sign the operator's initial box." : 'Sign off at the bottom.');
      return miss;
    }

    let sending = false;
    formEl.onsubmit = async (e) => {
      e.preventDefault();
      if (sending) return;
      const errBox = formEl.querySelector('[data-error]');
      const miss = validate();
      if (miss.length) {
        errBox.innerHTML = `<b>Not sent yet:</b><ul>${miss.filter(([, m]) => m).map(([, m]) => `<li>${esc(m)}</li>`).join('')}</ul>`;
        errBox.hidden = false;
        const first = miss[0][0];
        if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      errBox.hidden = true;
      const photos = {};
      Object.keys(pickers).forEach((n) => { if ((A.items[n] || {}).result === 'Damaged') { const p = pickers[n].get(); if (p.length) photos[n] = p; } });
      const cp = commentPhotos.get();
      if (cp.length) photos.comments = cp;
      const row = {
        vehicleId: v.id,
        operatorName: String(A.operatorName || '').trim(),
        otherOperators: String(A.otherOperators || '').trim(),
        location: String(A.location || '').trim(),
        readings: Object.assign(
          Object.fromEntries(form.readings.map((r) => [r.key, num(A.readings[r.key])]).filter(([, x]) => x != null)),
          Object.fromEntries(form.extras.map((x) => [x.key, String(A.extras[x.key] || '').trim()]).filter(([, x]) => x)),
          v.type === 'Vac truck' && v.standpipes ? { standpipeMeter: v.standpipes } : {},
          // What the operator was shown, for the paper form's "next service due" rows.
          Number(v.nextServiceHours) > 0 ? { nextServiceHours: Number(v.nextServiceHours) } : {},
          v.type !== 'Excavator' && Number(v.nextServiceKm) > 0 ? { nextServiceKm: Number(v.nextServiceKm) } : {},
          // Which version of the checks this was done on, so it's printed on the right paper form.
          form.version ? { formVersion: form.version } : {},
          faultMore && hasFault(form, A)
            ? Object.fromEntries(['faultHazard', 'faultRepair', 'faultReportedTo', 'faultPosition'].map((k) => [k, String(A.faults[k] || '').trim()]).filter(([, x]) => x))
            : {}
        ),
        fit: form.fit.map((f, i) => ({ q: f.q, answer: A.fit[i] })),
        items: form.items.map((it) => {
          const a = A.items[it.n] || {};
          return { n: it.n, label: it.title, detail: it.detail, result: a.result, note: a.result === 'Damaged' ? String(a.note || '').trim() : '' };
        }),
        comments: String(A.comments || '').trim(),
        photos,
        signature: sig.get(),
        declarationSignature: declSig && (A.items[declItem.n] || {}).result === 'Check' ? declSig.get() : ''
      };
      if (JSON.stringify(row).length > MAX_PAYLOAD_CHARS) {
        errBox.innerHTML = '<b>Not sent yet:</b> too many photos to send in one go. Remove a few and try again.';
        errBox.hidden = false;
        return;
      }
      const btn = formEl.querySelector('.ps-submit');
      sending = true; btn.disabled = true; btn.textContent = 'Sending…';
      let saved;
      try {
        const { data, error } = await AD.sb.rpc('submit_prestart', { p_key: key || null, p_row: row });
        if (error) throw error;
        saved = data || {};
      } catch (err) {
        sending = false; btn.disabled = false; btn.textContent = 'Send pre start';
        errBox.innerHTML = `<b>Not sent:</b> ${esc(notSetUp(err) ? (isPublic() ? NOT_ON : "pre starts aren't switched on yet (run supabase/create-prestarts.sql).")
          : noSignal(err) ? "no signal. Your answers are kept on this phone: try again when you've got reception."
          : errText(err))}`;
        errBox.hidden = false;
        errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      try {
        localStorage.removeItem(draftKey(v.id));
        localStorage.setItem(NAME_KEY, row.operatorName);
        form.extras.forEach((x) => { if (x.remember && row.readings[x.key]) localStorage.setItem(EXTRA_PREFIX + x.key, row.readings[x.key]); });
      } catch (e) { /* ignore */ }
      if (!isPublic() && AD.store.load) AD.store.load().catch(() => {});
      drawDone(el, v, row, key);
    };
  }

  function drawDone(el, v, row, key) {
    const sheet = !!(F.forType(v.type) || {}).sheet;
    const damaged = row.items.filter((it) => it.result === 'Damaged');
    const unfit = row.fit.slice(0, F.UNFIT_COUNT).some((f) => f.answer === 'Yes');
    const park = row.readings.faultHazard === 'Yes' || row.readings.faultRepair === 'Yes';
    el.innerHTML = `<div class="ps ps-done">
      <div class="ps-done-ico ${unfit || park || damaged.length ? 'warn' : ''}">${unfit || park || damaged.length ? I.alert : I.check}</div>
      <h1>Pre start sent</h1>
      <p class="ps-sub">${esc(v.id)} · ${esc(row.operatorName)} · ${esc(T.fmtDateTime(Date.now()))}</p>
      ${unfit ? `<div class="ps-note ps-note-bad"><b>Don't operate ${esc(v.id)}.</b> You're unfit for duty: contact management now.</div>` : ''}
      ${park ? `<div class="ps-note ps-note-bad"><b>Park ${esc(v.id)}.</b> Contact the hirer or supervisor and the plant operator. Don't use it until the supervisor or plant operator gives clearance.</div>` : ''}
      ${damaged.length ? `<div class="ps-note ps-note-warn">${sheet
        ? `${damaged.length === 1 ? '1 fault' : `${damaged.length} faults`} identified`
        : `${damaged.length === 1 ? '1 item' : `${damaged.length} items`} marked damaged`} (${esc(damaged.map((it) => `${it.n}. ${it.label}`).join(', '))}). ${damaged.length === 1 ? 'A defect has' : 'Defects have'} been raised on ${esc(v.id)} for the workshop.</div>` : ''}
      ${!unfit && !park && !damaged.length ? '<p class="ps-done-ok">All checks OK. The office has it.</p>' : ''}
      ${isPublic()
        ? `<button type="button" class="btn btn-secondary ps-block" data-again>Another pre start on ${esc(v.id)}</button>`
        : `<a class="btn btn-secondary ps-block" href="#/prestart">Do another pre start</a>
           <a class="btn btn-ghost ps-block" href="#/vehicle/${encodeURIComponent(v.id)}?tab=prestarts">See ${esc(v.id)}'s pre starts</a>`}
    </div>`;
    const again = el.querySelector('[data-again]');
    // Same link as now, so the page wouldn't change: redraw it directly.
    if (again) again.onclick = () => renderForm(el, v.id, key);
    window.scrollTo(0, 0);
  }

  function render(el, params, arg) {
    dropOldDrafts();
    if (arg) renderForm(el, arg, (params && params.k) || ''); else renderPicker(el);
  }

  return {
    title: (arg) => (arg ? `Pre start ${arg}` : 'Pre start'),
    render,
    // The store reloads every 45 s for office staff: don't redraw the form
    // over what's being filled in (or the "sent" screen).
    refresh() {},
    destroy() { session++; }
  };
})();
