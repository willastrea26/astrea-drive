/*
 * Pre starts, office side:
 *   - the Pre starts tab on a heavy vehicle / excavator page, and each
 *     pre start opened in full (photos, signatures, the defects it raised)
 *   - a pre start as a PDF, for a client or an audit
 *   - QR code stickers that open a machine's pre start on the phone
 *   - Fleet register › Pre starts: who's done today's, and who may do them
 *
 * The store holds the last 120 days of pre starts without their photos and
 * signatures; a pre start's full row is fetched when it's opened.
 */
window.AD = window.AD || {};

AD.prestartAdmin = (function () {
  const { esc, toast } = AD.ui;
  const I = AD.icons;
  const T = AD.time;
  const F = AD.prestartForms;
  const JSPDF_SRC = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  const LOGO = 'assets/astrea-logo-blue.png';
  const BLUE = [31, 111, 222], NAVY = [16, 29, 53], INK = [21, 32, 51], MUTED = [90, 102, 121], RULE = [203, 211, 222];
  const GREEN = [20, 122, 85], RED = [196, 36, 43], AMBER = [168, 90, 6];

  const fmtNum = (n) => Number(n).toLocaleString('en-AU');
  const setUp = () => AD.store.available('prestarts');
  const forVehicle = (id) => (AD.store.all('prestarts') || []).filter((p) => p.vehicleId === id)
    .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  // A vehicle by id, archived ones included (an old pre start's machine may have gone since).
  const vehicleAny = (id) => AD.store.get('vehicles', id)
    || (AD.store.withArchived ? AD.store.withArchived('vehicles').find((x) => x.id === id) : null) || null;
  const machines = () => AD.store.all('vehicles').filter((v) => F.has(v.type))
    .sort((a, b) => F.TYPES.indexOf(a.type) - F.TYPES.indexOf(b.type) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));

  // Which version of the excavator form a pre start was done on (prestart-forms.js): 1 before 16 Dec 2026,
  // 2 on 16 Dec (the JR checks on the long Astrea form), 3 from 17 Dec (the JR form itself). 0 if not an excavator's.
  const exVersion = (p) => (p.form === 'excavator' ? Number((p.readings || {}).formVersion) || 1 : 0);
  // How the JR form (version 3) words the answers saved as Check and Damaged.
  const JR_WORDS = { Check: 'OK', Damaged: 'Fault' };
  // The operator said a fault is a safety hazard or needs immediate repair (the excavator form's fault questions).
  const parkIt = (p) => { const r = p.readings || {}; return r.faultHazard === 'Yes' || r.faultRepair === 'Yes'; };
  function resultBadge(p) {
    if (p.unfit) return AD.ui.badge('Unfit for duty', 'red');
    if (parkIt(p)) return AD.ui.badge('Park the machine', 'red');
    if (p.damagedCount > 0) return AD.ui.badge(`${p.damagedCount} damaged`, 'amber');
    return AD.ui.badge('All OK', 'green');
  }
  function readingText(p) {
    const r = p.readings || {};
    if (r.hours != null) return `${fmtNum(r.hours)} hrs`;
    if (r.odometer != null) return `${fmtNum(r.odometer)} km`;
    return '';
  }
  const notSetUpNote = `<div class="note note-warn"><b>Pre starts aren't switched on yet.</b> Run <code>supabase/create-prestarts.sql</code> in the Supabase SQL Editor, then reload.</div>`;

  // ---------------------------------------------------------------- loaders
  const scriptCache = {};
  function loadScript(src, ready) {
    if (ready()) return Promise.resolve();
    if (!scriptCache[src]) {
      scriptCache[src] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => (ready() ? resolve() : reject(new Error('a PDF tool did not load')));
        s.onerror = () => { delete scriptCache[src]; reject(new Error('a PDF tool could not load (no internet?)')); };
        document.head.appendChild(s);
      });
    }
    return scriptCache[src];
  }
  const loadJsPDF = () => loadScript(JSPDF_SRC, () => !!(window.jspdf && window.jspdf.jsPDF)).then(() => window.jspdf.jsPDF);
  const loadQr = () => loadScript(QR_SRC, () => typeof window.qrcode === 'function').then(() => window.qrcode);
  let logoData = null;
  async function loadLogo() {
    if (logoData) return logoData;
    const blob = await (await fetch(LOGO)).blob();
    logoData = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
    return logoData;
  }
  // jsPDF's Helvetica is CP1252: swap the usual typographic characters, drop the rest.
  const pdfText = (s) => String(s == null ? '' : s)
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ]/g, '');
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const safeFile = (s) => String(s).replace(/[\\/:*?"<>|]+/g, '-');

  async function fetchFull(id) {
    const { data, error } = await AD.sb.from('prestarts').select('*').eq('id', id).single();
    if (error) throw error;
    return data;
  }

  // ---------------------------------------------------------------- vehicle tab
  function tabHtml(v) {
    if (!setUp()) return notSetUpNote;
    const list = forVehicle(v.id);
    const today = T.todayKey();
    const doneToday = list.find((p) => p.checkDate === today);
    return `
      <div class="tab-tools"><span class="t2">${doneToday ? `Done today at ${esc(T.fmtTime(doneToday.submittedAt))} by ${esc(doneToday.operatorName)}` : 'No pre start yet today'} · last 120 days, newest first</span>
        <button class="btn btn-sm btn-secondary" data-ps-qr>${I.qr} QR sticker</button>
        <a class="btn btn-sm btn-secondary" href="#/prestart/${encodeURIComponent(v.id)}">${I.plus} Do a pre start</a></div>
      ${list.length ? `<div class="table-wrap"><table class="data ps-table"><thead><tr><th>Date</th><th>Operator</th><th class="col-opt">Location</th><th class="num col-opt">Reading</th><th>Result</th></tr></thead><tbody>
        ${list.map((p) => `<tr class="row-link" data-ps-open="${esc(p.id)}" tabindex="0">
          <td class="nowrap">${esc(T.fmtKey(p.checkDate))}<span class="t2">${esc(T.fmtTime(p.submittedAt))}</span></td>
          <td>${esc(p.operatorName)}${p.otherOperators ? `<span class="t2">+ ${esc(p.otherOperators)}</span>` : ''}</td>
          <td class="col-opt">${esc(p.location)}</td>
          <td class="num col-opt">${esc(readingText(p))}</td>
          <td>${resultBadge(p)}</td></tr>`).join('')}
        </tbody></table></div>`
      : `<div class="empty-state ps-empty"><p><b>No pre starts in the last 120 days.</b></p><p>Print the QR sticker and put it in the cab. Operators scan it with their phone camera to do the pre start; it shows up here, and anything marked Damaged becomes a defect.</p></div>`}`;
  }

  function wireTab(el, v) {
    el.querySelectorAll('[data-ps-open]').forEach((tr) => {
      const open = () => openRecord(tr.dataset.psOpen);
      tr.onclick = open;
      tr.onkeydown = (e) => { if (e.key === 'Enter') open(); };
    });
    const qr = el.querySelector('[data-ps-qr]');
    if (qr) qr.onclick = () => qrStickers([v], qr);
  }

  // ---------------------------------------------------------------- one pre start
  // `known`: the pre start's summary when it isn't in the store (older than 120 days).
  function openRecord(id, known) {
    const brief = known || (AD.store.all('prestarts') || []).find((p) => p.id === id);
    let v = brief && vehicleAny(brief.vehicleId);
    AD.ui.modal({
      title: brief ? `Pre start · ${brief.vehicleId} · ${T.fmtKey(brief.checkDate)}` : 'Pre start',
      wide: true,
      body: '<p class="ps-loading">Loading photos and signatures…</p>',
      async onMount(m, close) {
        const body = m.querySelector('.modal-body');
        let p;
        try { p = await fetchFull(id); } catch (e) { body.innerHTML = `<div class="note note-danger">Couldn't load this pre start: ${esc(e.message || e)}</div>`; return; }
        if (!v) v = vehicleAny(p.vehicleId);
        const form = F.byKey(p.form) || F.forType(v && v.type);
        const photos = p.photos || {};
        const thumbs = (list) => (list && list.length) ? `<div class="ps-rec-photos">${list.map((src, i) => `<img src="${esc(src)}" alt="Photo ${i + 1}" data-ps-zoom>`).join('')}</div>` : '';
        const SNAP = { standpipeMeter: ['Standpipe', ''], nextServiceHours: ['Next service due', 'hrs'], nextServiceKm: ['Next service due', 'km'], attachments: ['Attachments fitted', ''] };
        const r0 = p.readings || {};
        const FAULT_KEYS = ['faultHazard', 'faultRepair', 'faultReportedTo', 'faultPosition'];
        const readings = Object.entries(r0).filter(([k]) => k !== 'formVersion' && !FAULT_KEYS.includes(k)).map(([k, x]) => {
          const r = form && form.readings.find((y) => y.key === k);
          const ex = form && form.extras.find((y) => y.key === k);
          const unit = r ? r.unit : SNAP[k] ? SNAP[k][1] : '';
          const label = r ? r.label : ex ? ex.label : SNAP[k] ? SNAP[k][0] : k;
          return [label, typeof x === 'number' ? `${fmtNum(x)}${unit ? ' ' + unit : ''}` : x];
        });
        const defects = (p.defectIds || []).map((did) => AD.store.get('defects', did)).filter(Boolean);
        // The fault questions, when the operator reported a fault on a form that asks them.
        const faultQs = [['faultHazard', 'Does the fault constitute a safety hazard?'], ['faultRepair', 'Does the machine require immediate repair?']]
          .filter(([k]) => r0[k]).map(([k, q]) => `<li><span>${esc(q)}</span><b class="${r0[k] === 'Yes' ? 'ps-bad' : ''}">${esc(r0[k])}</b></li>`).join('');
        const reported = r0.faultReportedTo ? `<p class="t2">Fault reported to ${esc(r0.faultReportedTo)}${r0.faultPosition ? ` (${esc(r0.faultPosition)})` : ''}</p>` : '';
        const faultsTitle = exVersion(p) >= 2 ? 'Faults and defects' : 'Other comments';
        body.innerHTML = `
          <div class="ps-rec-top">${resultBadge(p)} <span class="t2">Sent ${esc(T.fmtDateTime(p.submittedAt))}</span>
            <button class="btn btn-sm btn-primary" data-ps-pdf>${I.download} Download PDF</button></div>
          ${p.unfit ? `<div class="note note-danger"><b>Operator unfit for duty.</b> They answered Yes to one of the first ${F.UNFIT_COUNT} fit for duty questions.</div>` : ''}
          ${parkIt(p) ? `<div class="note note-danger"><b>Park the machine.</b> The operator said the fault ${[r0.faultHazard === 'Yes' ? 'is a safety hazard' : '', r0.faultRepair === 'Yes' ? 'needs immediate repair' : ''].filter(Boolean).join(' and ')}. It shouldn't be used until the supervisor or plant operator gives clearance.</div>` : ''}
          <dl class="ps-rec-dl">
            <div><dt>Operator</dt><dd>${esc(p.operatorName)}${p.operatorEmail && p.operatorEmail !== p.operatorName ? ` <span class="t2">${esc(p.operatorEmail)}</span>` : ''}</dd></div>
            ${p.otherOperators ? `<div><dt>Additional operator(s)</dt><dd>${esc(p.otherOperators)}</dd></div>` : ''}
            <div><dt>${exVersion(p) >= 2 ? 'Job site' : 'Location'}</dt><dd>${esc(p.location)}</dd></div>
            ${readings.map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('')}
          </dl>
          ${(p.fit || []).length ? `<h3 class="ps-rec-h">Fit for duty</h3>
          <ul class="ps-rec-list">${p.fit.map((f, i) => {
            // An excavator pre start's questions were version 2's (the current form has none)
            const q = (form && form.fit[i]) || (exVersion(p) && F.EXCAVATOR_FIT[i]);
            const bad = q && f.answer === q.bad;
            return `<li><span>${esc(f.q)}</span><b class="${bad ? 'ps-bad' : ''}">${esc(f.answer || '—')}</b></li>`;
          }).join('')}</ul>` : ''}
          <h3 class="ps-rec-h">Checks</h3>
          <ul class="ps-rec-list">${(p.items || []).map((it) => `<li class="${it.result === 'Damaged' ? 'ps-rec-bad' : ''}">
              <span><b>${esc(it.n)}. ${esc(it.label)}</b>${it.detail ? `<small>${esc(it.detail)}</small>` : ''}
                ${it.note ? `<em>${esc(it.note)}</em>` : ''}${thumbs(photos[it.n])}</span>
              <b class="${it.result === 'Damaged' ? 'ps-bad' : it.result === 'Check' ? 'ps-ok' : ''}">${esc((exVersion(p) >= 3 && JR_WORDS[it.result]) || it.result || '—')}</b></li>`).join('')}</ul>
          ${p.comments || (photos.comments || []).length || faultQs || reported ? `<h3 class="ps-rec-h">${faultsTitle}</h3>${p.comments ? `<p>${esc(p.comments)}</p>` : ''}${thumbs(photos.comments)}
            ${faultQs ? `<ul class="ps-rec-list">${faultQs}</ul>` : ''}${reported}` : ''}
          ${defects.length || (p.defectIds || []).length ? `<h3 class="ps-rec-h">Defects raised</h3><ul class="ps-rec-defects">${defects.map((d) =>
            `<li>${AD.ui.defectBadge ? AD.ui.defectBadge(d.status) : esc(d.status)} ${esc(d.description)}</li>`).join('') || `<li>${(p.defectIds || []).length} raised (reload to see them)</li>`}</ul>
            <a class="btn btn-sm btn-secondary" href="#/vehicle/${encodeURIComponent(p.vehicleId)}?tab=defects">Open defects</a>` : ''}
          <div class="ps-rec-sigs">
            ${p.declarationSignature ? `<figure><img src="${esc(p.declarationSignature)}" alt="Declaration signature"><figcaption>Declaration</figcaption></figure>` : ''}
            ${p.signature ? `<figure><img src="${esc(p.signature)}" alt="Sign-off signature"><figcaption>Sign off</figcaption></figure>` : ''}
          </div>`;
        body.querySelectorAll('[data-ps-zoom]').forEach((img) => { img.onclick = () => img.classList.toggle('big'); });
        const pdfBtn = body.querySelector('[data-ps-pdf]');
        pdfBtn.onclick = async () => {
          pdfBtn.disabled = true;
          try { await formPdf(p, v); } catch (e) { toast(`Couldn't make the PDF: ${e.message || e}`, 'error'); }
          pdfBtn.disabled = false;
        };
        body.querySelectorAll('a[href^="#/"]').forEach((a) => a.addEventListener('click', () => close()));
      }
    });
  }

  // ---------------------------------------------------------------- the paper form, filled in
  // A pre start sent from the phone, written onto the same PDF forms as the
  // vehicle page's "Paper form" (assets/forms): boxes ticked, answers in their
  // rows, photo thumbnails and signatures in their boxes. Full-size photos,
  // and any note too long for its row, go on extra pages at the end.
  //
  // Positions are PDF points from the bottom-left of each page, measured from
  // the forms: label baselines, and the baselines of the tick boxes. If a form
  // is ever re-made, re-measure them.
  const PDFLIB_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';
  const loadPdfLib = () => loadScript(PDFLIB_SRC, () => !!window.PDFLib).then(() => window.PDFLib);
  const BOX = { Check: 252.1, Yes: 252.1, No: 295.1, Damaged: 305.7, NA: 373.5 };   // x of each tick box's glyph
  const VAL_X = 252, VAL_W = 300, COL_RIGHT = 559.3;
  const hrs = (x) => (x != null && x !== '' ? `${fmtNum(x)} hrs` : '');
  const km = (x) => (x != null && x !== '' ? `${fmtNum(x)} km` : '');
  const commonFields = [
    [666.5, (p) => `${T.fmtKey(p.checkDate)}   (sent ${T.fmtTime(p.submittedAt)})`],      // Date
    [639.0, (p) => p.operatorName],                                                       // Operator Name
    [611.5, (p) => (p.otherOperators ? 'Yes' : 'No')],                                    // Additional Operator (if applicable)
    [584.0, (p) => p.otherOperators],                                                     // Name/s
    [528.9, (p) => p.location]                                                            // Location
  ];
  const modelOf = (v) => String((v && v.model) || '').split(' — ')[0];
  // The JR form's Plant Description: the plant number, then what it is (e.g. "AEX03 - Excavator (5.5T)").
  const plantDescription = (id, v) => [id, [(v && v.type) || 'Excavator', v && v.capacity ? `(${v.capacity})` : ''].filter(Boolean).join(' ')].filter(Boolean).join(' - ');
  const TEMPLATES = {
    // Version 3 of the excavator form (from 17 Dec 2026): the JR Safety "Daily Plant Inspection Check
    // List" itself, on one page with a column per day of the week. Its own filler: fillJr below.
    excavatorJr: {
      pdf: 'assets/forms/excavator-pre-start-checklist-3.pdf',
      layout: 'jr',
      // [x, label baseline, room] of each underlined field, then its value
      fields: [
        [122, 751.2, 161, (p) => T.fmtKey(p.checkDate)],                                              // Date
        [122, 731.7, 161, (p, v, r) => r.workingFor],                                                 // Working For
        [122, 712.2, 161, (p, v) => plantDescription(p.vehicleId, v)],                                // Plant Description
        [122, 692.7, 161, (p, v) => (v ? [v.make, modelOf(v)].filter(Boolean).join(' ') : '')],       // Make & Model
        [122, 673.2, 161, (p, v) => (v && v.vin) || ''],                                              // Serial No (the vehicle's VIN field)
        [395.6, 751.2, 161, (p, v, r) => r.company],                                                  // Company Name
        [395.6, 731.7, 161, (p) => p.location],                                                       // Job Site
        [395.6, 712.2, 161, (p, v) => (v && v.rego && v.rego !== v.id ? v.rego : '')],                // Registration
        [395.6, 692.7, 161, (p, v, r) => hrs(r.hours)]                                                // Hour Meter
      ],
      days: [402.9, 426.9, 450.9, 474.9, 498.9, 522.9, 546.9],   // centre of each day's column, Sunday first
      dayW: 24,
      table: [593.3, 364.7],                                     // top of the heading row, bottom of the last check
      // Centre of each check's row: checks 1 to 15
      rows: [570.4, 556.2, 542.0, 527.9, 513.7, 499.5, 485.3, 471.1, 456.9, 442.7, 428.5, 414.3, 400.1, 385.9, 371.8],
      // Operator's Name and Operator's Initial: the bottom of each row, where names start, the initial cell
      operators: { rows: [318.9, 300.9, 282.9, 264.9], nameX: 41.7, nameW: 343, signX: 394.9, signW: 160 },
      // Details of faults or defects and action taken: [x, baseline, room] of each line
      details: [[228.2, 241.2, 329], [38, 223.2, 519], [38, 205.2, 519], [38, 187.2, 519], [38, 169.2, 519]],
      reportedTo: [113.7, 147.4, 129], position: [298.3, 147.4, 129], date: [469.3, 147.4, 88],
      // Centre and half-width of YES and NO, for circling
      yesNo: { faultHazard: [[256.0, 129.2, 13.2], [290.0, 129.2, 11.2]], faultRepair: [[256.0, 111.2, 13.2], [290.0, 111.2, 11.2]] },
      sent: [559.3, 20.7]                                        // right end of the footer's second line
    },
    // Version 2 of the excavator form (16 Dec 2026): the JR Safety checks on the long Astrea form.
    excavator2: {
      title: 'Excavator Pre Start Checklist',
      pdf: 'assets/forms/excavator-pre-start-checklist-2.pdf',
      fields: [
        commonFields[0], commonFields[1],                                                             // Date, Operator Name
        [611.5, (p) => p.otherOperators],                                                             // Additional Operator/s (if applicable)
        [584.0, (p, v, r) => r.company],                                                              // Company Name
        [556.5, (p, v, r) => r.workingFor],                                                           // Working For
        [528.9, (p) => p.location],                                                                   // Job Site
        [501.4, (p) => p.vehicleId],                                                                  // Plant Number
        [473.9, (p, v) => [(v && v.type) || 'Excavator', v && v.capacity ? `(${v.capacity})` : ''].filter(Boolean).join(' ')],  // Plant Description
        [446.5, (p, v) => (v ? [v.make, modelOf(v)].filter(Boolean).join(' ') : '')],                 // Make & Model
        [419.0, (p, v) => (v && v.vin) || ''],                                                        // Serial No (the vehicle's VIN field)
        [391.5, (p, v) => (v && v.rego && v.rego !== v.id ? v.rego : '')],                            // Registration
        [363.9, (p, v, r) => hrs(r.hours)],                                                           // Hour Meter Reading
        [336.4, (p, v, r) => hrs(r.nextServiceHours)]                                                 // Next Service Due at how many hours?
      ],
      fit: [[0, 272.9], [0, 242.3], [0, 206.9], [0, 166.7], [0, 131.3], [0, 100.8]],
      items: {
        1: [1, 755.5, 723.9, 693.5], 2: [1, 636.5, 604.9, 574.4], 3: [1, 517.5, 485.9, 455.5],
        4: [1, 398.4, 366.9, 336.4], 5: [1, 279.4, 247.8, 217.3], 6: [1, 160.5, 128.9, 98.4],
        7: [2, 791.5, 759.9, 729.5], 8: [2, 672.5, 641.0, 610.5], 9: [2, 553.5, 522.0, 491.5],
        10: [2, 434.5, 402.9, 372.4], 11: [2, 315.4, 284.0, 253.5], 12: [2, 196.5, 164.9, 134.4],
        13: [3, 791.5, 759.9, 729.5], 14: [3, 672.5, 641.0, 610.5], 15: [3, 553.5, 522.0, 491.5],
        16: [3, 418.6, 371.3, 293.3, 330.8]
      },
      comments: [4, 790.4, 717.9],       // Details of faults or defects and action taken
      commentsTitle: 'Faults and defects',
      commentPhoto: [4, 700.4],
      // Fault reported to, Position, Date reported (label baselines); the two Yes/No questions (tick box baselines)
      faults: { reportedTo: [4, 672.9], position: [4, 645.3], date: [4, 617.9], hazard: [4, 588.4], repair: [4, 557.8] },
      signOff: [4, 451.4]
    },
    // Version 1 (to 16 Dec 2026): Astrea's own 14 excavator checks.
    excavator: {
      title: 'Excavator Pre Start Checklist',
      pdf: 'assets/forms/excavator-pre-start-checklist.pdf',
      fields: commonFields.concat([
        [501.4, (p) => p.vehicleId],                                                                  // Plant Number
        [446.5, (p, v) => (v ? [v.make, String(v.model || '').split(' — ')[0], v.capacity ? `(${v.capacity})` : ''].filter(Boolean).join(' ') : '')],  // Make / Model
        [419.0, (p, v, r) => hrs(r.hours)],                                                           // Hour Meter Reading
        [391.5, (p, v, r) => hrs(r.nextServiceHours)],                                                // Next Service Due at how many hours?
        [363.0, (p, v, r) => r.attachments]                                                           // Attachments Fitted
      ]),
      fit: [[0, 298.5], [0, 268.0], [0, 232.6], [0, 192.4], [0, 157.0], [0, 126.5]],
      // n: [page, tick box baseline, Note label, Photo label, Signature label (declarations)]
      items: {
        1: [1, 766.1, 729.6, 699.1], 2: [1, 642.1, 610.7, 580.0], 3: [1, 518.2, 481.8, 451.3],
        4: [1, 389.4, 353.0, 322.5], 5: [1, 265.6, 234.0, 203.5], 6: [2, 791.5, 759.9, 729.5],
        7: [2, 672.5, 641.0, 610.5], 8: [2, 553.5, 522.0, 491.5], 9: [2, 434.5, 402.9, 372.4],
        10: [2, 315.4, 284.0, 253.5], 11: [2, 186.1, 144.3, 113.7], 12: [3, 791.5, 759.9, 729.5],
        13: [3, 672.5, 641.0, 610.5], 14: [3, 537.7, 490.4, 412.4, 449.8]
      },
      comments: [3, 340.9, 268.1],       // page, top and bottom of the box
      commentPhoto: [3, 250.7],
      signOff: [3, 171.6]
    },
    heavy: {
      pdf: 'assets/forms/heavy-vehicle-pre-start-checklist.pdf',
      fields: commonFields.concat([
        [501.4, (p, v) => (v && v.rego) || p.vehicleId],                                              // Vehicle Rego
        [446.5, (p, v, r) => km(r.odometer)],                                                         // Vehicle Odometer
        [419.0, (p, v, r) => km(r.nextServiceKm)],                                                    // Next service due at how many KMs?
        [391.5, (p, v, r) => hrs(r.truckHours)],                                                      // Truck Hours
        [363.9, (p, v, r) => hrs(r.nextServiceHours)],                                                // Next Service Due at how many hours?
        [336.4, (p, v, r, vac) => (vac ? hrs(r.vacHours) : 'N/A')],                                   // Vac Unit Hours
        [308.9, (p, v, r, vac) => (vac ? hrs(r.vacServiceDue) : 'N/A')],                              // Vac Unit Service due at how many hours?
        [281.4, (p, v, r, vac) => (vac ? r.standpipeMeter : 'N/A')],                                  // Stand Pipe Meter Number
        [253.9, (p, v, r, vac) => (vac ? (r.standpipeReading != null ? fmtNum(r.standpipeReading) : '') : 'N/A')]  // Standpipe Meter Reading
      ]),
      fit: [[0, 190.3], [0, 159.9], [0, 124.5], [0, 84.1], [1, 791.5]],
      items: {
        1: [1, 700.5, 669.0, 638.5], 2: [1, 581.6, 550.0, 519.5], 3: [1, 462.6, 431.0, 400.5],
        4: [1, 343.5, 311.9, 281.4], 5: [1, 224.5, 193.0, 162.5], 6: [2, 791.5, 759.9, 729.5],
        7: [2, 672.5, 641.0, 610.5], 8: [2, 553.5, 522.0, 491.5], 9: [2, 434.5, 402.9, 372.4],
        10: [2, 305.1, 263.2, 185.2, 222.7], 11: [3, 791.5, 759.9, 729.5], 12: [3, 672.5, 641.0, 610.5]
      },
      comments: [3, 538.9, 466.4],
      commentPhoto: [3, 448.9],
      signOff: [3, 369.8]
    }
  };

  // Helvetica here is WinAnsi: swap the usual typographic characters, drop anything else it can't show.
  const winAnsi = (s) => String(s == null ? '' : s)
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/\s+/g, ' ').replace(/[^\x20-\x7E -ÿ]/g, '').trim();
  function wrapText(font, size, text, width) {
    const out = [];
    String(text == null ? '' : text).split(/\r?\n/).forEach((para) => {
      let line = '';
      winAnsi(para).split(' ').filter(Boolean).forEach((word) => {
        let w = word;
        const t = line ? `${line} ${w}` : w;
        if (font.widthOfTextAtSize(t, size) <= width) { line = t; return; }
        if (line) out.push(line);
        while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {   // a very long word: break it
          let k = w.length;
          while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
          out.push(w.slice(0, k)); w = w.slice(k);
        }
        line = w;
      });
      if (line) out.push(line);
    });
    return out;
  }
  // A signature cropped to its ink, so it fills a small box (the JR form's Operator's Initial cell)
  // rather than shrinking the whole signing box, white space and all, into it.
  function trimInk(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
          let x0 = width, y0 = height, x1 = -1, y1 = -1;
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const i = (y * width + x) * 4;
              if (data[i + 3] > 40 && (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200)) {
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
              }
            }
          }
          if (x1 < 0) { resolve(src); return; }
          x0 = Math.max(0, x0 - 3); y0 = Math.max(0, y0 - 3); x1 = Math.min(width - 1, x1 + 3); y1 = Math.min(height - 1, y1 + 3);
          const out = document.createElement('canvas');
          out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
          out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
          resolve(out.toDataURL('image/png'));
        } catch (e) { resolve(src); }
      };
      img.onerror = () => resolve(src);
      img.src = src;
    });
  }
  function dataBytes(src) {
    const b64 = String(src).split(',')[1] || '';
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  const templateBytes = {};
  const loadTemplate = (path) => (templateBytes[path] = templateBytes[path]
    || fetch(path).then((r) => { if (!r.ok) throw new Error(`the form didn't load (${r.status})`); return r.arrayBuffer(); })
      .catch((e) => { delete templateBytes[path]; throw e; }));

  /** One pre start written onto its paper form: the pdf-lib document, not yet saved. */
  async function buildForm(p, v) {
    // Each pre start goes on the form it was done on: an excavator's by its form version (exVersion).
    const ver = exVersion(p);
    const tpl = ver >= 3 ? TEMPLATES.excavatorJr : ver === 2 ? TEMPLATES.excavator2
      : TEMPLATES[p.form] || TEMPLATES[v && v.type === 'Excavator' ? 'excavator' : 'heavy'];
    const formDef = F.byKey(p.form) || F.forType(v && v.type) || { title: 'Pre Start Checklist' };
    const [lib, bytes] = await Promise.all([loadPdfLib(), loadTemplate(tpl.pdf)]);
    const { rgb, StandardFonts, LineCapStyle } = lib;
    const pdf = await lib.PDFDocument.load(bytes);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const pages = pdf.getPages();
    const INKC = rgb(0.08, 0.1, 0.16), REDC = rgb(0.77, 0.14, 0.17), MUTEDC = rgb(0.42, 0.46, 0.53), WHITE = rgb(1, 1, 1);
    const r = p.readings || {};
    const vac = p.form !== 'heavy' || (v ? v.type === 'Vac truck' : (p.items || []).some((it) => String(it.n) === '10'));
    const photos = p.photos || {};
    const extras = [];   // { title, note, photos } for the pages at the end

    const text = (page, s, x, y, size = 9.5, f = font, color = INKC) => { const t = winAnsi(s); if (t) page.drawText(t, { x, y, size, font: f, color }); };
    const oneLine = (s, size, width, f = font) => {
      let t = winAnsi(s);
      while (t.length > 1 && f.widthOfTextAtSize(t, size) > width) t = t.slice(0, -4).trimEnd() + '...';
      return t;
    };
    // The last line shown of a cut-short note: as much as fits, then a pointer to the full text.
    const MORE = '... (full note on the last page)';
    const cutLine = (s, size, width, more = MORE) => {
      let t = winAnsi(s);
      while (t.length && font.widthOfTextAtSize(t + more, size) > width) t = t.slice(0, -1);
      return t.trimEnd().replace(/[.,;:]+$/, '') + more;
    };
    const tick = (page, boxX, y, color) => {
      const cx = boxX + 4.15, cy = y + 3.4;
      const line = (a, b) => page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: 1.4, color, lineCap: LineCapStyle.Round });
      line([cx - 2.7, cy + 0.1], [cx - 0.7, cy - 2.4]);
      line([cx - 0.7, cy - 2.4], [cx + 3.6, cy + 3.9]);
    };
    const images = {};
    async function embed(src) {
      if (!src) return null;
      if (!(src in images)) {
        try { images[src] = /^data:image\/png/i.test(src) ? await pdf.embedPng(dataBytes(src)) : await pdf.embedJpg(dataBytes(src)); }
        catch (e) { images[src] = null; }
      }
      return images[src];
    }
    async function drawFit(page, src, x, y, maxW, maxH) {
      const img = await embed(src);
      if (!img) return 0;
      const s = Math.min(maxW / img.width, maxH / img.height);
      page.drawImage(img, { x, y, width: img.width * s, height: img.height * s });
      return img.width * s;
    }
    // Note text in a Note row (label baseline n): up to 3 lines; the rest goes to the extra pages.
    function noteRow(page, n, note, color = INKC) {
      const lines = wrapText(font, 8.5, note, VAL_W);
      if (!lines.length) return false;
      const over = lines.length > 3;
      const shown = over ? lines.slice(0, 3) : lines;
      if (over) shown[2] = cutLine(shown[2], 8.5, VAL_W);
      const first = n + (shown.length - 1) * 5;
      shown.forEach((l, i) => page.drawText(l, { x: VAL_X, y: first - i * 10, size: 8.5, font, color }));
      return over;
    }
    async function thumbs(page, labelY, list) {
      let x = VAL_X;
      for (const src of (list || []).slice(0, 6)) {
        if (x > COL_RIGHT - 20) break;
        const w = await drawFit(page, src, x, labelY - 8.2, 60, 23);
        if (w) x += w + 4;
      }
    }

    // The long Astrea-layout forms: heavy vehicles, and excavator pre starts before 17 Dec 2026.
    async function fillAstrea() {
      // Title bar: when it was sent
      const sent = winAnsi(`Sent ${T.fmtDateTime(p.submittedAt)} on Astrea Drive`);
      pages[0].drawText(sent, { x: COL_RIGHT - 8 - font.widthOfTextAtSize(sent, 8.5), y: 726.3, size: 8.5, font, color: WHITE });

      // Details
      tpl.fields.forEach(([y, fn]) => {
        const val = fn(p, v, r, vac);
        if (val != null && val !== '') text(pages[0], oneLine(val, 9.5, VAL_W), VAL_X, y, 9.5, font, val === 'N/A' ? MUTEDC : INKC);
      });

      // Fit for duty
      (p.fit || []).forEach((f, i) => {
        const at = tpl.fit[i];
        const q = (formDef.fit && formDef.fit[i]) || (ver && F.EXCAVATOR_FIT[i]);
        if (!at || !BOX[f.answer]) return;
        tick(pages[at[0]], BOX[f.answer], at[1], q && f.answer === q.bad ? REDC : INKC);
      });

      // Checks
      const byN = {};
      (p.items || []).forEach((it) => { byN[String(it.n)] = it; });
      for (const [n, at] of Object.entries(tpl.items)) {
        const page = pages[at[0]];
        const it = byN[n];
        if (!it) { noteRow(page, at[2], 'N/A: not part of this machine\'s pre start', MUTEDC); continue; }
        const res = String(it.result || '');
        const boxX = res === 'Check' ? BOX.Check : res === 'Damaged' ? BOX.Damaged : /^N\/A/i.test(res) ? BOX.NA : null;
        if (boxX != null) tick(page, boxX, at[1], res === 'Damaged' ? REDC : INKC);
        else if (res) text(page, oneLine(res, 8.5, 180), 373.5, at[1], 8.5);
        const over = it.note ? noteRow(page, at[2], it.note) : false;
        const list = photos[it.n] || [];
        await thumbs(page, at[3], list);
        if (at[4] && p.declarationSignature && res === 'Check') {
          const bottom = at[4] - 19.9;
          await drawFit(page, p.declarationSignature, VAL_X, bottom + 3.5, 280, 40);
        }
        if (list.length || over) extras.push({ title: `${it.n}. ${it.label || ''}: ${res || '-'}`, note: it.note, photos: list, red: res === 'Damaged' });
      }

      // Other comments (on the excavator form: faults and defects), their photos, the fault questions, sign off
      const last = pages[tpl.comments[0]];
      const commentsTitle = tpl.commentsTitle || 'Other comments';
      if (p.comments) {
        const lines = wrapText(font, 8.5, p.comments, VAL_W);
        const max = Math.floor((tpl.comments[1] - tpl.comments[2] - 6) / 10);
        const shown = lines.length > max ? lines.slice(0, max) : lines;
        if (lines.length > max) shown[max - 1] = cutLine(shown[max - 1], 8.5, VAL_W);
        shown.forEach((l, i) => last.drawText(l, { x: VAL_X, y: tpl.comments[1] - 12 - i * 10, size: 8.5, font, color: INKC }));
        if (lines.length > max || (photos.comments || []).length) extras.push({ title: commentsTitle, note: p.comments, photos: photos.comments || [] });
      } else if ((photos.comments || []).length) {
        extras.push({ title: commentsTitle, note: '', photos: photos.comments });
      }
      await thumbs(last, tpl.commentPhoto[1], photos.comments);
      if (tpl.faults) {
        const fz = tpl.faults;
        if (r.faultReportedTo) {
          text(pages[fz.reportedTo[0]], oneLine(r.faultReportedTo, 9.5, VAL_W), VAL_X, fz.reportedTo[1]);
          text(pages[fz.date[0]], T.fmtKey(p.checkDate), VAL_X, fz.date[1]);      // reported on the day: it's on the pre start
        }
        if (r.faultPosition) text(pages[fz.position[0]], oneLine(r.faultPosition, 9.5, VAL_W), VAL_X, fz.position[1]);
        [['faultHazard', fz.hazard], ['faultRepair', fz.repair]].forEach(([k, at]) => {
          if (BOX[r[k]] && (r[k] === 'Yes' || r[k] === 'No')) tick(pages[at[0]], BOX[r[k]], at[1], r[k] === 'Yes' ? REDC : INKC);
        });
      }
      if (p.signature) await drawFit(pages[tpl.signOff[0]], p.signature, VAL_X, tpl.signOff[1] - 26.8 + 4, 300, 54);
    }

    // The JR Safety daily plant inspection check list (excavators from 17 Dec 2026): one page, a column
    // per day. Photos, and fault details too long for the lines, go on the extra pages.
    async function fillJr() {
      const pg = pages[0];
      tpl.fields.forEach(([x, y, w, fn]) => {
        const val = fn(p, v, r);
        if (val != null && val !== '') text(pg, oneLine(val, 9.5, w), x, y);
      });

      // Checks: a tick, a red cross or N/A in the column for the day of the pre start, which is shaded
      const [yy, mm, dd] = String(p.checkDate).split('-').map(Number);
      const cx = tpl.days[new Date(yy, mm - 1, dd).getDay()];
      if (cx) {
        pg.drawRectangle({ x: cx - tpl.dayW / 2, y: tpl.table[1], width: tpl.dayW, height: tpl.table[0] - tpl.table[1], color: rgb(0.12, 0.44, 0.87), opacity: 0.1 });
        const stroke = (a, b, color) => pg.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: 1.5, color, lineCap: LineCapStyle.Round });
        (p.items || []).forEach((it) => {
          const cy = tpl.rows[Number(it.n) - 1];
          const res = String(it.result || '');
          if (!cy) return;
          if (res === 'Check') { stroke([cx - 3.4, cy + 0.1], [cx - 1, cy - 2.6], INKC); stroke([cx - 1, cy - 2.6], [cx + 3.8, cy + 3.6], INKC); }
          else if (res === 'Damaged') { stroke([cx - 3, cy - 3], [cx + 3, cy + 3], REDC); stroke([cx - 3, cy + 3], [cx + 3, cy - 3], REDC); }
          else if (/^N\/A/i.test(res)) pg.drawText('N/A', { x: cx - bold.widthOfTextAtSize('N/A', 6.5) / 2, y: cy - 2.3, size: 6.5, font: bold, color: MUTEDC });
        });
      }

      // Operators: the operator signs in their Initial cell; anyone else who operated it is listed below
      const op = tpl.operators;
      const others = String(p.otherOperators || '').split(/\s*(?:[,;/&\n]|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean);
      let names = [p.operatorName].concat(others).filter(Boolean);
      if (names.length > op.rows.length) names = names.slice(0, op.rows.length - 1).concat(names.slice(op.rows.length - 1).join(', '));
      names.forEach((nm, i) => text(pg, oneLine(nm, 9.5, op.nameW), op.nameX, op.rows[i] + 5.8));
      if (p.signature) await drawFit(pg, await trimInk(p.signature), op.signX, op.rows[0] + 2, op.signW, 14);

      // Details of faults or defects and action taken: each damaged check and its note, then the comments
      const paras = (p.items || []).filter((it) => it.result === 'Damaged')
        .map((it) => `${it.label || `Check ${it.n}`}: ${it.note || 'damaged'}`)
        .concat(String(p.comments || '').split(/\r?\n/));
      const lines = [];
      paras.forEach((para) => {
        let line = '';
        const room = () => tpl.details[Math.min(lines.length, tpl.details.length - 1)][2];
        winAnsi(para).split(' ').filter(Boolean).forEach((word) => {
          const t = line ? `${line} ${word}` : word;
          if (font.widthOfTextAtSize(t, 9) <= room()) { line = t; return; }
          if (line) lines.push(line);
          line = word;
        });
        if (line) lines.push(line);
      });
      const over = lines.length > tpl.details.length;
      lines.slice(0, tpl.details.length).forEach((l, i) => {
        const [x, y, w] = tpl.details[i];
        text(pg, over && i === tpl.details.length - 1 ? cutLine(l, 9, w, '... (in full on page 2)') : oneLine(l, 9, w), x, y, 9);
      });
      if (over) extras.push({ title: 'Details of faults or defects and action taken', note: paras.filter(Boolean).join('\n'), photos: [] });
      (p.items || []).forEach((it) => {
        const list = photos[it.n] || [];
        if (list.length) extras.push({ title: `${it.n}. ${it.label || ''}: ${JR_WORDS[it.result] || it.result || '-'}`, note: it.note, photos: list, red: it.result === 'Damaged' });
      });
      if ((photos.comments || []).length) extras.push({ title: 'Faults and defects', note: p.comments, photos: photos.comments });

      // Fault reported to, Position, Date (reported on the day: it's on the pre start); YES or NO circled
      if (r.faultReportedTo) {
        text(pg, oneLine(r.faultReportedTo, 9.5, tpl.reportedTo[2]), tpl.reportedTo[0], tpl.reportedTo[1]);
        text(pg, T.fmtKey(p.checkDate), tpl.date[0], tpl.date[1]);
      }
      if (r.faultPosition) text(pg, oneLine(r.faultPosition, 9.5, tpl.position[2]), tpl.position[0], tpl.position[1]);
      Object.entries(tpl.yesNo).forEach(([k, at]) => {
        const i = r[k] === 'Yes' ? 0 : r[k] === 'No' ? 1 : -1;
        if (i < 0) return;
        pg.drawEllipse({ x: at[i][0], y: at[i][1], xScale: at[i][2], yScale: 7.2, borderColor: i === 0 ? REDC : INKC, borderWidth: 1.2 });
      });

      // Footer: when it was sent, and whether there's more on the pages after
      const sent = oneLine(`Sent ${T.fmtDateTime(p.submittedAt)} on Astrea Drive${extras.length ? ' - more on page 2' : ''}`, 7.4, 230);
      pg.drawText(sent, { x: tpl.sent[0] - font.widthOfTextAtSize(sent, 7.4), y: tpl.sent[1], size: 7.4, font, color: MUTEDC });
    }

    if (tpl.layout === 'jr') await fillJr(); else await fillAstrea();

    // Extra pages: full-size photos and long notes
    if (extras.length) {
      const W = 595.32, H = 841.92, M = 40, CW = W - 2 * M;
      let page = null, y = 0, count = 0;
      const head = `${tpl.title || formDef.title} - ${p.vehicleId} - ${T.fmtKey(p.checkDate)}`;
      const newPage = () => {
        page = pdf.addPage([W, H]); count++;
        page.drawText(winAnsi(head), { x: M, y: H - M - 4, size: 12, font: bold, color: INKC });
        page.drawText('Photos and notes', { x: M, y: H - M - 20, size: 9.5, font, color: MUTEDC });
        page.drawLine({ start: { x: M, y: H - M - 28 }, end: { x: W - M, y: H - M - 28 }, thickness: 0.6, color: rgb(0.12, 0.44, 0.87) });
        y = H - M - 44;
      };
      newPage();
      for (const ex of extras) {
        const noteLines = ex.note ? wrapText(font, 9.5, ex.note, CW) : [];
        // Keep the heading with its note and first row of photos.
        const needTop = 19 + Math.min(noteLines.length, 20) * 12 + (ex.photos.length ? 210 : 0);
        if (y - needTop < M + 20 && y < H - M - 44) newPage();
        page.drawText(oneLine(ex.title, 11, CW, bold), { x: M, y, size: 11, font: bold, color: ex.red ? REDC : INKC });
        y -= 15;
        for (const l of noteLines) {
          if (y < M + 20) newPage();
          page.drawText(l, { x: M, y, size: 9.5, font, color: INKC }); y -= 12;
        }
        y -= 4;
        // Two photos to a row, as large as fits
        const pw = (CW - 12) / 2, ph = 200;
        for (let i = 0; i < ex.photos.length; i += 2) {
          const row = [];
          for (const src of ex.photos.slice(i, i + 2)) { const img = await embed(src); if (img) row.push(img); }
          if (!row.length) continue;
          const sizes = row.map((img) => { const s = Math.min(pw / img.width, ph / img.height); return [img.width * s, img.height * s]; });
          const rh = Math.max(...sizes.map((s) => s[1]));
          if (y - rh < M + 20) newPage();
          row.forEach((img, j) => page.drawImage(img, { x: M + j * (pw + 12), y: y - sizes[j][1], width: sizes[j][0], height: sizes[j][1] }));
          y -= rh + 10;
        }
        y -= 10;
      }
      const total = pdf.getPageCount();
      for (let i = total - count; i < total; i++) {
        pdf.getPage(i).drawText(`Astrea Pty Ltd - attachment ${i - (total - count) + 1} of ${count}`, { x: M, y: 21.6, size: 8.5, font, color: MUTEDC });
      }
    }

    pdf.setTitle(`${p.vehicleId} ${tpl.title || formDef.title} ${T.fmtKey(p.checkDate)}`);
    return pdf;
  }

  async function formPdf(p, v) {
    const pdf = await buildForm(p, v);
    saveBlob(new Blob([await pdf.save()], { type: 'application/pdf' }), safeFile(`${p.vehicleId} Pre Start ${p.checkDate} ${T.fmtTime(p.submittedAt).replace(':', '')}.pdf`));
  }

  // Where the downloads below get each pre start in full and its machine. The
  // office reads the table and its own vehicle list; the QR page passes its
  // own (prestart_record() and the machine it loaded: see prestart.js).
  const OFFICE = { fetch: fetchFull, vehicle: vehicleAny };

  /** Fetch one pre start in full and download it as the filled-in paper form. */
  async function downloadForm(id, btn, src = OFFICE) {
    const label = btn ? btn.innerHTML : '';
    if (btn) btn.disabled = true;
    try {
      if (btn && src !== OFFICE) btn.textContent = 'Making…';
      const p = await src.fetch(id);
      await formPdf(p, src.vehicle(p.vehicleId));
    } catch (e) {
      toast(`Couldn't make the PDF: ${e.message || e}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; if (src !== OFFICE) btn.innerHTML = label; }
    }
  }

  /**
   * Several pre starts as one PDF, one filled-in form after another (in the
   * order given). Fetched one at a time: each carries its photos.
   */
  async function downloadForms(ids, fileName, btn, src = OFFICE) {
    if (!ids.length) return;
    if (ids.length === 1) { await downloadForm(ids[0], btn, src); return; }
    const label = btn ? btn.innerHTML : '';
    if (btn) btn.disabled = true;
    try {
      const lib = await loadPdfLib();
      const out = await lib.PDFDocument.create();
      for (let i = 0; i < ids.length; i++) {
        if (btn) btn.textContent = `Making ${i + 1} of ${ids.length}…`;
        const p = await src.fetch(ids[i]);
        const one = await buildForm(p, src.vehicle(p.vehicleId));
        (await out.copyPages(one, one.getPageIndices())).forEach((pg) => out.addPage(pg));
      }
      out.setTitle(fileName.replace(/\.pdf$/, ''));
      saveBlob(new Blob([await out.save()], { type: 'application/pdf' }), safeFile(fileName));
    } catch (e) {
      toast(`Couldn't make the PDF: ${e.message || e}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = label; }
    }
  }

  // ---------------------------------------------------------------- QR stickers
  // The link in a machine's sticker. The code (k) is what lets someone who
  // isn't signed in do that machine's pre start; the database checks it.
  function prestartUrl(id, key) {
    const base = location.href.split('#')[0].split('?')[0];
    return `${base}#/prestart/${encodeURIComponent(id)}${key ? `?k=${encodeURIComponent(key)}` : ''}`;
  }

  /** Each machine's sticker code, made the first time it's asked for. */
  async function stickerKeys(ids) {
    const { data, error } = await AD.sb.rpc('prestart_qr_keys', { p_ids: ids });
    if (error) {
      throw new Error(/PGRST202|42883|schema cache|could not find the function/i.test(`${error.code} ${error.message}`)
        ? "pre starts aren't switched on yet: run supabase/create-prestarts.sql in Supabase first"
        : error.message);
    }
    return data || {};
  }
  const isLocal = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === 'file:';

  /**
   * The QR code as one crisp black-and-white image. Drawn square by square as
   * PDF rectangles it showed hairline seams between the squares in PDF viewers
   * (and can on some printers), enough to stop some scans.
   */
  function qrImage(qr) {
    const n = qr.getModuleCount(), px = 16;
    const c = document.createElement('canvas');
    c.width = c.height = n * px;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect(k * px, r * px, px, px);
    return c.toDataURL('image/png');
  }

  /** A4 sheet(s) of stickers, 4 to a page: logo, QR code, plant number. */
  async function qrStickers(vehicles, btn) {
    if (!vehicles.length) return;
    if (btn) btn.disabled = true;
    try {
      const [keys, JsPDF, qrcode, logo] = await Promise.all([stickerKeys(vehicles.map((v) => v.id)), loadJsPDF(), loadQr(), loadLogo().catch(() => null)]);
      const missing = vehicles.filter((v) => !keys[v.id]);
      if (missing.length) throw new Error(`no code for ${missing.map((v) => v.id).join(', ')}`);
      const doc = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
      const SW = 90, SH = 130, GAP = 8;
      const x0 = (210 - 2 * SW - GAP) / 2, y0 = (297 - 2 * SH - GAP) / 2;
      vehicles.forEach((v, i) => {
        if (i && i % 4 === 0) doc.addPage();
        const k = i % 4, x = x0 + (k % 2) * (SW + GAP), y = y0 + Math.floor(k / 2) * (SH + GAP);
        doc.setDrawColor(NAVY[0], NAVY[1], NAVY[2]); doc.setLineWidth(0.5); doc.roundedRect(x, y, SW, SH, 4, 4, 'S');
        if (logo) doc.addImage(logo, 'PNG', x + (SW - 40) / 2, y + 6, 40, 40 * 282 / 1200);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(BLUE[0], BLUE[1], BLUE[2]);
        doc.text('PRE START', x + SW / 2, y + 21.5, { align: 'center' });
        const qr = qrcode(0, 'M');
        qr.addData(prestartUrl(v.id, keys[v.id]));
        qr.make();
        // 56 mm leaves the code a clear margin of at least 4 of its squares on
        // every side (scanners need it); the text sits outside that.
        const size = 56, qx = x + (SW - size) / 2, qy = y + 29;
        doc.addImage(qrImage(qr), 'PNG', qx, qy, size, size);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(26); doc.setTextColor(NAVY[0], NAVY[1], NAVY[2]);
        doc.text(pdfText(v.id), x + SW / 2, y + 103, { align: 'center' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(MUTED[0], MUTED[1], MUTED[2]);
        const sub = [v.rego && v.rego !== v.id ? v.rego : '', v.make, String(v.model || '').split(' — ')[0]].filter(Boolean).join(' · ');
        doc.text(doc.splitTextToSize(pdfText(sub), SW - 12).slice(0, 1), x + SW / 2, y + 110, { align: 'center' });
        doc.setFontSize(8.5); doc.setTextColor(INK[0], INK[1], INK[2]);
        doc.text('Scan with your phone camera to do the pre start', x + SW / 2, y + 120, { align: 'center' });
      });
      doc.setProperties({ title: 'Pre start QR codes' });
      saveBlob(doc.output('blob'), vehicles.length === 1 ? safeFile(`${vehicles[0].id} Pre Start QR.pdf`) : 'Pre Start QR Codes.pdf');
      toast(isLocal() ? 'QR codes downloaded. Printed from this preview, they point to it, not the live site.' : `QR code${vehicles.length === 1 ? '' : 's'} downloaded`, isLocal() ? 'warn' : 'ok');
    } catch (e) {
      toast(`Couldn't make the QR codes: ${e.message || e}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- vehicle page "Pre start" button
  function menu(v, downloadBlank) {
    const form = F.forType(v.type);
    AD.ui.modal({
      title: `Pre start · ${v.id}`,
      body: `<p class="rep-lede">Whoever's operating ${esc(v.id)} scans the QR sticker in the cab with their phone and does the ${esc(form.label.toLowerCase())} there: no login, and they can't see anything else. It comes through here, and anything marked Damaged becomes a defect on ${esc(v.id)}.</p>
        <div class="ps-menu">
          <a class="ps-menu-item" href="#/prestart/${encodeURIComponent(v.id)}">${I.checkCircle}<span><b>Do a pre start now</b><small>Fill it in on this device</small></span></a>
          <button type="button" class="ps-menu-item" data-ps-qr>${I.qr}<span><b>Print the QR sticker</b><small>A4 PDF to print and stick in the cab</small></span></button>
          <button type="button" class="ps-menu-item" data-ps-blank>${I.file}<span><b>Paper form</b><small>The ${esc(form.title.toLowerCase())} as a PDF, with ${esc(v.id)}'s details filled in</small></span></button>
          <a class="ps-menu-item" href="#/vehicle/${encodeURIComponent(v.id)}?tab=prestarts">${I.list || I.file}<span><b>Past pre starts</b><small>${setUp() ? `${forVehicle(v.id).length} in the last 120 days` : 'Not switched on yet'}</small></span></a>
          <button type="button" class="ps-menu-item" data-ps-rekey>${I.alert}<span><b>Replace the QR code</b><small>If the sticker is lost, damaged or has been shared: the old one stops working</small></span></button>
        </div>`,
      onMount(m, close) {
        m.querySelector('[data-ps-qr]').onclick = (e) => qrStickers([v], e.currentTarget);
        m.querySelector('[data-ps-blank]').onclick = (e) => downloadBlank(e.currentTarget);
        m.querySelector('[data-ps-rekey]').onclick = async (e) => {
          const b = e.currentTarget;
          const ok = await AD.ui.confirm({
            title: `Replace ${v.id}'s QR code?`,
            message: `${esc(v.id)}'s current sticker will stop working straight away. A new sticker downloads to print and put in the cab.`,
            confirmText: 'Replace it', danger: true
          });
          if (!ok) return;
          b.disabled = true;
          try {
            const { error } = await AD.sb.rpc('prestart_new_key', { p_id: v.id });
            if (error) throw error;
          } catch (err) {
            toast(`Couldn't replace the code: ${err.message || err}`, 'error');
            b.disabled = false;
            return;
          }
          await qrStickers([v], b);
        };
        m.querySelectorAll('a.ps-menu-item').forEach((a) => a.addEventListener('click', () => close()));
      }
    });
  }

  // ---------------------------------------------------------------- Fleet register › Pre starts
  // One day at a time (today to start with): which machines were done, each
  // one's form as a PDF, or the whole day's forms as one PDF.
  const BRIEF_COLS = 'id,vehicleId,form,checkDate,submittedAt,operatorName,otherOperators,location,readings,unfit,damagedCount';
  /** Pre starts on one date: from the store when it holds that date (the last 120 days), else from the database. */
  async function onDate(date) {
    if (date >= T.addDays(T.todayKey(), -110)) return (AD.store.all('prestarts') || []).filter((p) => p.checkDate === date);
    const { data, error } = await AD.sb.from('prestarts').select(BRIEF_COLS).eq('checkDate', date);
    if (error) throw error;
    return data || [];
  }

  function openHub() {
    AD.ui.modal({
      title: 'Pre starts',
      wide: true,
      body: '<div data-hub></div>',
      onMount(m, close) {
        const host = m.querySelector('[data-hub]');
        let date = T.todayKey();
        let drawn = 0;                      // ignores a slow load for a date that's no longer picked
        const draw = async () => {
          if (!setUp()) { host.innerHTML = notSetUpNote; return; }
          const my = ++drawn;
          const today = T.todayKey();
          const isToday = date === today;
          const top = (count, total, n) => `
            <div class="ps-hub-top">
              <div class="ps-hub-date">
                <div class="seg" role="group" aria-label="Day">
                  <button type="button" data-hub-day="-1" aria-label="Previous day" title="Previous day">${I.chevL}</button>
                  <button type="button" data-hub-day="0" class="${isToday ? 'on' : ''}" aria-pressed="${isToday}">Today</button>
                  <button type="button" data-hub-day="1" aria-label="Next day" title="Next day" ${isToday ? 'disabled' : ''}>${I.chevR}</button>
                </div>
                <input type="date" data-hub-date value="${esc(date)}" max="${esc(today)}" aria-label="Show pre starts on this date">
              </div>
              <div class="ps-hub-actions">
                <button type="button" class="btn btn-secondary" data-hub-all ${n ? '' : 'disabled'} title="Every pre start on this day, one form after another">${I.download} Download all${n ? ` (${n})` : ''}</button>
                <button type="button" class="btn btn-primary" data-hub-qr>${I.qr} Print all QR codes</button>
              </div>
            </div>
            <p class="ps-hub-day"><b>${isToday ? 'Today, ' : ''}${esc(T.fmtKeyLong(date))}</b><span class="t2">${count == null ? 'Loading…' : `${count} of ${total} machine${total === 1 ? '' : 's'} done`}</span></p>`;
          const wireTop = (list, all) => {
            host.querySelectorAll('[data-hub-day]').forEach((b) => { b.onclick = () => { const d = Number(b.dataset.hubDay); date = d === 0 ? today : T.addDays(date, d); if (date > today) date = today; draw(); }; });
            const inp = host.querySelector('[data-hub-date]');
            inp.onchange = () => { if (/^\d{4}-\d{2}-\d{2}$/.test(inp.value) && inp.value <= today) { date = inp.value; draw(); } };
            host.querySelector('[data-hub-qr]').onclick = (e) => qrStickers(machines(), e.currentTarget);
            const allBtn = host.querySelector('[data-hub-all]');
            if (allBtn && all) allBtn.onclick = () => downloadForms(all.map((p) => p.id), `Pre Starts ${date}.pdf`, allBtn);
          };

          // The machines in the fleet now, plus any that did a pre start that day and have gone since.
          const fleet = machines();
          if (!isToday) { host.innerHTML = top(null, fleet.length, 0); wireTop(fleet, null); }
          let day;
          try { day = await onDate(date); } catch (e) {
            if (my !== drawn) return;
            host.innerHTML = `${top(null, fleet.length, 0)}<div class="note note-danger">Couldn't load the pre starts for ${esc(T.fmtKey(date))}: ${esc(e.message || e)}</div>`;
            wireTop(fleet, null);
            return;
          }
          if (my !== drawn) return;
          const list = fleet.slice();
          day.forEach((p) => { if (!list.some((v) => v.id === p.vehicleId)) list.push(vehicleAny(p.vehicleId) || { id: p.vehicleId, type: '' }); });
          const order = (id) => list.findIndex((v) => v.id === id);
          const all = day.slice().sort((a, b) => order(a.vehicleId) - order(b.vehicleId) || String(a.submittedAt).localeCompare(String(b.submittedAt)));
          const forMachine = (id) => all.filter((p) => p.vehicleId === id);
          const doneCount = list.filter((v) => forMachine(v.id).length).length;
          host.innerHTML = `${top(doneCount, list.length, all.length)}
            <p class="rep-lede">Each machine's QR sticker opens its pre start on any phone, with no login. The person can't see anything else in Astrea Drive; what they send comes through here.</p>
            ${isLocal() ? '<div class="note note-warn">You\'re on a local preview: QR codes printed from here point to it. Print them from the live Astrea Drive site.</div>' : ''}
            <div class="table-wrap"><table class="data"><thead><tr><th>Machine</th><th class="col-opt">Type</th><th>${isToday ? 'Today' : esc(T.fmtKey(date))}</th><th class="col-action"><span class="sr-only">Form</span></th></tr></thead><tbody>
              ${list.map((v) => {
                const ps = forMachine(v.id);
                const last = ps[ps.length - 1];
                const gone = !fleet.includes(v);
                return `<tr><td><a href="#/vehicle/${encodeURIComponent(v.id)}?tab=prestarts" data-hub-link><b>${esc(v.id)}</b></a>${v.hired ? '<span class="t2">Hired</span>' : ''}${gone ? '<span class="t2">No longer in the fleet</span>' : ''}</td>
                  <td class="col-opt">${esc(v.type)}</td>
                  <td>${last ? `<button type="button" class="ps-hub-open" data-hub-open="${esc(last.id)}" title="Open this pre start">${resultBadge(last)} <span class="t2">${esc(T.fmtTime(last.submittedAt))} · ${esc(last.operatorName)}${ps.length > 1 ? ` · ${ps.length} that day` : ''}</span></button>` : `<span class="muted">${isToday ? 'Not done' : 'No pre start'}</span>`}</td>
                  <td class="col-action">${last ? `<button type="button" class="btn btn-sm btn-secondary" data-hub-pdf="${esc(v.id)}" title="Download ${esc(v.id)}'s pre start${ps.length > 1 ? 's' : ''} as the filled-in form">${I.download} PDF</button>` : ''}</td></tr>`;
              }).join('') || '<tr><td colspan="4" class="muted">No excavators or heavy vehicles in the fleet.</td></tr>'}
            </tbody></table></div>`;
          wireTop(list, all);
          host.querySelectorAll('[data-hub-pdf]').forEach((b) => {
            b.onclick = () => downloadForms(forMachine(b.dataset.hubPdf).map((p) => p.id), `${b.dataset.hubPdf} Pre Starts ${date}.pdf`, b);
          });
          host.querySelectorAll('[data-hub-open]').forEach((b) => { b.onclick = () => openRecord(b.dataset.hubOpen, all.find((p) => p.id === b.dataset.hubOpen)); });
          host.querySelectorAll('[data-hub-link]').forEach((a) => a.addEventListener('click', () => close()));
        };
        draw();
      }
    });
  }
  return { tabHtml, wireTab, openRecord, formPdf, downloadForm, downloadForms, qrStickers, menu, openHub, prestartUrl };
})();
