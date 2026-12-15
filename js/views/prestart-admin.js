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
  const machines = () => AD.store.all('vehicles').filter((v) => F.has(v.type))
    .sort((a, b) => F.TYPES.indexOf(a.type) - F.TYPES.indexOf(b.type) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));

  function resultBadge(p) {
    if (p.unfit) return AD.ui.badge('Unfit for duty', 'red');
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
  function openRecord(id) {
    const brief = (AD.store.all('prestarts') || []).find((p) => p.id === id);
    const v = brief && AD.store.get('vehicles', brief.vehicleId);
    AD.ui.modal({
      title: brief ? `Pre start · ${brief.vehicleId} · ${T.fmtKey(brief.checkDate)}` : 'Pre start',
      wide: true,
      body: '<p class="ps-loading">Loading photos and signatures…</p>',
      async onMount(m, close) {
        const body = m.querySelector('.modal-body');
        let p;
        try { p = await fetchFull(id); } catch (e) { body.innerHTML = `<div class="note note-danger">Couldn't load this pre start: ${esc(e.message || e)}</div>`; return; }
        const form = F.byKey(p.form) || F.forType(v && v.type);
        const photos = p.photos || {};
        const thumbs = (list) => (list && list.length) ? `<div class="ps-rec-photos">${list.map((src, i) => `<img src="${esc(src)}" alt="Photo ${i + 1}" data-ps-zoom>`).join('')}</div>` : '';
        const readings = Object.entries(p.readings || {}).map(([k, x]) => {
          const r = form && form.readings.find((y) => y.key === k);
          const ex = form && form.extras.find((y) => y.key === k);
          const label = r ? r.label : ex ? ex.label : k === 'standpipeMeter' ? 'Standpipe' : k;
          return [label, typeof x === 'number' ? `${fmtNum(x)}${r && r.unit ? ' ' + r.unit : ''}` : x];
        });
        const defects = (p.defectIds || []).map((did) => AD.store.get('defects', did)).filter(Boolean);
        body.innerHTML = `
          <div class="ps-rec-top">${resultBadge(p)} <span class="t2">Sent ${esc(T.fmtDateTime(p.submittedAt))}</span>
            <button class="btn btn-sm btn-primary" data-ps-pdf>${I.download} Download PDF</button></div>
          ${p.unfit ? `<div class="note note-danger"><b>Operator unfit for duty.</b> They answered Yes to one of the first ${F.UNFIT_COUNT} fit for duty questions.</div>` : ''}
          <dl class="ps-rec-dl">
            <div><dt>Operator</dt><dd>${esc(p.operatorName)}${p.operatorEmail && p.operatorEmail !== p.operatorName ? ` <span class="t2">${esc(p.operatorEmail)}</span>` : ''}</dd></div>
            ${p.otherOperators ? `<div><dt>Additional operator(s)</dt><dd>${esc(p.otherOperators)}</dd></div>` : ''}
            <div><dt>Location</dt><dd>${esc(p.location)}</dd></div>
            ${readings.map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('')}
          </dl>
          <h3 class="ps-rec-h">Fit for duty</h3>
          <ul class="ps-rec-list">${(p.fit || []).map((f, i) => {
            const q = form && form.fit[i];
            const bad = q && f.answer === q.bad;
            return `<li><span>${esc(f.q)}</span><b class="${bad ? 'ps-bad' : ''}">${esc(f.answer || '—')}</b></li>`;
          }).join('')}</ul>
          <h3 class="ps-rec-h">Checks</h3>
          <ul class="ps-rec-list">${(p.items || []).map((it) => `<li class="${it.result === 'Damaged' ? 'ps-rec-bad' : ''}">
              <span><b>${esc(it.n)}. ${esc(it.label)}</b>${it.detail ? `<small>${esc(it.detail)}</small>` : ''}
                ${it.note ? `<em>${esc(it.note)}</em>` : ''}${thumbs(photos[it.n])}</span>
              <b class="${it.result === 'Damaged' ? 'ps-bad' : it.result === 'Check' ? 'ps-ok' : ''}">${esc(it.result || '—')}</b></li>`).join('')}</ul>
          ${p.comments || (photos.comments || []).length ? `<h3 class="ps-rec-h">Other comments</h3><p>${esc(p.comments)}</p>${thumbs(photos.comments)}` : ''}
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
          try { await recordPdf(p, v); } catch (e) { toast(`Couldn't make the PDF: ${e.message || e}`, 'error'); }
          pdfBtn.disabled = false;
        };
        body.querySelectorAll('a[href^="#/"]').forEach((a) => a.addEventListener('click', () => close()));
      }
    });
  }

  // ---------------------------------------------------------------- record PDF
  async function recordPdf(p, v) {
    const [JsPDF, logo] = await Promise.all([loadJsPDF(), loadLogo().catch(() => null)]);
    const doc = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
    const form = F.byKey(p.form) || F.forType(v && v.type) || { title: 'Pre Start Checklist', readings: [], extras: [], fit: [] };
    const W = 210, M = 14, CW = W - 2 * M, BOTTOM = 297 - 18;
    let y = M;
    const color = (c) => doc.setTextColor(c[0], c[1], c[2]);
    const font = (style, size) => { doc.setFont('helvetica', style); doc.setFontSize(size); };
    const lines = (text, width) => doc.splitTextToSize(pdfText(text), width);
    const lh = (size) => size * 0.42;
    const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };
    const heading = (t) => { ensure(14); y += 4; font('bold', 12); color(BLUE); doc.text(pdfText(t), M, y + 4); y += 7; doc.setDrawColor(RULE[0], RULE[1], RULE[2]); doc.setLineWidth(0.2); doc.line(M, y, W - M, y); y += 2; };

    // Letterhead and title bar, as on the paper form
    if (logo) doc.addImage(logo, 'PNG', M, y, 50, 50 * 282 / 1200);
    font('normal', 9); color(MUTED);
    ['Astrea', 'ABN 17 637 658 621', 'admin@astrea.com.au', 'www.astrea.com.au'].forEach((t, i) => doc.text(t, W - M, y + 3 + i * 4, { align: 'right' }));
    y += 20;
    doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]); doc.rect(M, y, CW, 10, 'F');
    font('bold', 12); doc.setTextColor(255, 255, 255);
    doc.text(pdfText(`${form.title} - ${p.vehicleId}`), M + 4, y + 6.6);
    y += 14;

    const result = p.unfit ? ['Operator unfit for duty', RED] : p.damagedCount > 0 ? [`${p.damagedCount} item${p.damagedCount === 1 ? '' : 's'} damaged - defect${p.damagedCount === 1 ? '' : 's'} raised`, AMBER] : ['All checks OK', GREEN];
    font('bold', 11); color(result[1]); doc.text(pdfText(result[0]), M, y + 4); y += 8;

    // Details
    const kv = (k, val) => {
      const ls = lines(val || '-', CW - 58);
      ensure(lh(10) * ls.length + 3);
      font('normal', 9); color(MUTED); doc.text(pdfText(k), M, y + 3.6);
      font('normal', 10); color(INK); doc.text(ls, M + 58, y + 3.6);
      y += Math.max(6, lh(10) * ls.length + 2.4);
    };
    heading('Details');
    kv('Date', T.fmtKey(p.checkDate));
    kv('Sent', T.fmtDateTime(p.submittedAt));
    kv('Operator', p.operatorName + (p.operatorEmail && p.operatorEmail !== p.operatorName ? ` (${p.operatorEmail})` : ''));
    if (p.otherOperators) kv('Additional operator(s)', p.otherOperators);
    kv('Location', p.location);
    kv(v && v.type === 'Excavator' ? 'Plant number' : 'Vehicle', [p.vehicleId, v && v.rego && v.rego !== p.vehicleId ? v.rego : ''].filter(Boolean).join(' · '));
    if (v) kv('Make / model', [v.make, String(v.model || '').split(' — ')[0], v.capacity].filter(Boolean).join(' '));
    Object.entries(p.readings || {}).forEach(([k, x]) => {
      const r = form.readings.find((z) => z.key === k), ex = (form.extras || []).find((z) => z.key === k);
      kv(r ? r.label : ex ? ex.label : k === 'standpipeMeter' ? 'Standpipe meter number' : k, typeof x === 'number' ? `${fmtNum(x)}${r && r.unit ? ' ' + r.unit : ''}` : String(x));
    });

    // Fit for duty
    heading('Fit for duty');
    (p.fit || []).forEach((f, i) => {
      const q = form.fit[i];
      const ls = lines(f.q, CW - 30);
      ensure(lh(10) * ls.length + 3);
      font('normal', 10); color(INK); doc.text(ls, M, y + 3.6);
      font('bold', 10); color(q && f.answer === q.bad ? RED : INK); doc.text(pdfText(f.answer || '-'), W - M, y + 3.6, { align: 'right' });
      y += lh(10) * ls.length + 2.6;
    });
    if (p.unfit) { ensure(8); font('bold', 9.5); color(RED); doc.text(pdfText(`Answered Yes to one of the first ${F.UNFIT_COUNT} questions: unfit for duty.`), M, y + 3.6); y += 7; }

    // Checks, with notes and photos
    heading('Checks');
    const photos = p.photos || {};
    const photoRow = (list) => {
      const gap = 4, pw = (CW - 2 * gap) / 3;
      for (let i = 0; i < list.length; i += 3) {
        const row = list.slice(i, i + 3).map((src) => {
          let w = pw, h = pw * 0.75;
          try { const ip = doc.getImageProperties(src); h = Math.min(pw * ip.height / ip.width, 60); w = h * ip.width / ip.height; } catch (e) { /* default size */ }
          return { src, w, h };
        });
        const rh = Math.max(...row.map((r) => r.h));
        ensure(rh + 3);
        row.forEach((r, j) => { try { doc.addImage(r.src, 'JPEG', M + j * (pw + gap), y, r.w, r.h); } catch (e) { /* skip a bad image */ } });
        y += rh + 3;
      }
    };
    (p.items || []).forEach((it) => {
      const title = lines(`${it.n}. ${it.label}`, CW - 32);
      const det = it.detail ? lines(it.detail, CW - 32) : [];
      // Keep a damaged item's title, note and first row of photos on one page.
      const noteH = it.note ? lh(9.5) * lines(`Note: ${it.note}`, CW - 32).length + 1 : 0;
      const photoH = (photos[it.n] || []).length ? 48 : 0;
      ensure(lh(10) * title.length + lh(8.5) * det.length + 4 + noteH + photoH);
      font('bold', 10); color(INK); doc.text(title, M, y + 3.6);
      const resColor = it.result === 'Damaged' ? RED : it.result === 'Check' ? GREEN : MUTED;
      font('bold', 10); color(resColor); doc.text(pdfText(it.result || '-'), W - M, y + 3.6, { align: 'right' });
      y += lh(10) * title.length + 0.6;
      if (det.length) { font('normal', 8.5); color(MUTED); doc.text(det, M, y + 3); y += lh(8.5) * det.length + 0.6; }
      if (it.note) { const nl = lines(`Note: ${it.note}`, CW - 32); ensure(lh(9.5) * nl.length + 2); font('italic', 9.5); color(INK); doc.text(nl, M, y + 3.4); y += lh(9.5) * nl.length + 1; }
      y += 1.6;
      if ((photos[it.n] || []).length) photoRow(photos[it.n]);
      doc.setDrawColor(RULE[0], RULE[1], RULE[2]); doc.setLineWidth(0.15); doc.line(M, y, W - M, y); y += 2;
    });

    if (p.comments || (photos.comments || []).length) {
      heading('Other comments');
      if (p.comments) { const cl = lines(p.comments, CW); ensure(lh(10) * cl.length + 3); font('normal', 10); color(INK); doc.text(cl, M, y + 3.6); y += lh(10) * cl.length + 3; }
      if ((photos.comments || []).length) photoRow(photos.comments);
    }

    // Signatures
    const sigs = [p.declarationSignature ? ['Declaration signature', p.declarationSignature] : null, p.signature ? ['Sign off', p.signature] : null].filter(Boolean);
    if (sigs.length) {
      heading('Signatures');
      ensure(32);
      sigs.forEach(([label, src], i) => {
        const x = M + i * (CW / 2);
        try { const ip = doc.getImageProperties(src); const w = Math.min(70, 24 * ip.width / ip.height); doc.addImage(src, 'PNG', x, y, w, w * ip.height / ip.width); } catch (e) { /* skip */ }
        font('normal', 8.5); color(MUTED); doc.text(pdfText(label), x, y + 28);
      });
      y += 32;
    }

    // Footer on every page
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setDrawColor(BLUE[0], BLUE[1], BLUE[2]); doc.setLineWidth(0.6); doc.line(M, 297 - 13, W - M, 297 - 13);
      font('normal', 8.5); color(INK);
      doc.text(pdfText(`${form.title} · ${p.vehicleId} · ${T.fmtKey(p.checkDate)}`), M, 297 - 8.5);
      doc.text(`Page ${i} of ${pages}`, W - M, 297 - 8.5, { align: 'right' });
    }
    doc.setProperties({ title: `${p.vehicleId} pre start ${T.fmtKey(p.checkDate)}` });
    saveBlob(doc.output('blob'), safeFile(`${p.vehicleId} Pre Start ${p.checkDate}.pdf`));
  }

  // ---------------------------------------------------------------- QR stickers
  function prestartUrl(id) {
    const base = location.href.split('#')[0].split('?')[0];
    return `${base}#/prestart/${encodeURIComponent(id)}`;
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
      const [JsPDF, qrcode, logo] = await Promise.all([loadJsPDF(), loadQr(), loadLogo().catch(() => null)]);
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
        qr.addData(prestartUrl(v.id));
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
      body: `<p class="rep-lede">Operators scan the QR sticker in the cab with their phone and do the ${esc(form.label.toLowerCase())} there. Anything marked Damaged becomes a defect on ${esc(v.id)}.</p>
        <div class="ps-menu">
          <a class="ps-menu-item" href="#/prestart/${encodeURIComponent(v.id)}">${I.checkCircle}<span><b>Do a pre start now</b><small>Fill it in on this device</small></span></a>
          <button type="button" class="ps-menu-item" data-ps-qr>${I.qr}<span><b>Print the QR sticker</b><small>A4 PDF to print and stick in the cab</small></span></button>
          <button type="button" class="ps-menu-item" data-ps-blank>${I.file}<span><b>Paper form</b><small>The ${esc(form.title.toLowerCase())} as a PDF, with ${esc(v.id)}'s details filled in</small></span></button>
          <a class="ps-menu-item" href="#/vehicle/${encodeURIComponent(v.id)}?tab=prestarts">${I.list || I.file}<span><b>Past pre starts</b><small>${setUp() ? `${forVehicle(v.id).length} in the last 120 days` : 'Not switched on yet'}</small></span></a>
        </div>`,
      onMount(m, close) {
        m.querySelector('[data-ps-qr]').onclick = (e) => qrStickers([v], e.currentTarget);
        m.querySelector('[data-ps-blank]').onclick = (e) => downloadBlank(e.currentTarget);
        m.querySelectorAll('a.ps-menu-item').forEach((a) => a.addEventListener('click', () => close()));
      }
    });
  }

  // ---------------------------------------------------------------- Fleet register › Pre starts
  function openHub() {
    AD.ui.modal({
      title: 'Pre starts',
      wide: true,
      body: '<div data-hub></div>',
      onMount(m, close) {
        const host = m.querySelector('[data-hub]');
        const draw = () => {
          if (!setUp()) { host.innerHTML = notSetUpNote; return; }
          const today = T.todayKey();
          const list = machines();
          const done = (id) => forVehicle(id).filter((p) => p.checkDate === today);
          const doneCount = list.filter((v) => done(v.id).length).length;
          const ops = AD.store.all('operators') || [];
          host.innerHTML = `
            <div class="ps-hub-top"><div><b>Today, ${esc(T.fmtKeyLong(today))}</b><span class="t2">${doneCount} of ${list.length} machines done</span></div>
              <div class="ps-hub-actions"><button class="btn btn-secondary" data-hub-ops>${I.users} Operators (${ops.filter((o) => o.active).length})</button>
              <button class="btn btn-primary" data-hub-qr>${I.qr} Print all QR codes</button></div></div>
            ${isLocal() ? '<div class="note note-warn">You\'re on a local preview: QR codes printed from here point to it. Print them from the live Astrea Drive site.</div>' : ''}
            <div class="table-wrap"><table class="data"><thead><tr><th>Machine</th><th class="col-opt">Type</th><th>Today</th></tr></thead><tbody>
              ${list.map((v) => {
                const ps = done(v.id);
                const last = ps[0];
                return `<tr><td><a href="#/vehicle/${encodeURIComponent(v.id)}?tab=prestarts" data-hub-link><b>${esc(v.id)}</b></a>${v.hired ? '<span class="t2">Hired</span>' : ''}</td>
                  <td class="col-opt">${esc(v.type)}</td>
                  <td>${last ? `${resultBadge(last)} <span class="t2">${esc(T.fmtTime(last.submittedAt))} · ${esc(last.operatorName)}${ps.length > 1 ? ` · ${ps.length} today` : ''}</span>` : '<span class="muted">Not done</span>'}</td></tr>`;
              }).join('') || '<tr><td colspan="3" class="muted">No excavators or heavy vehicles in the fleet.</td></tr>'}
            </tbody></table></div>`;
          host.querySelector('[data-hub-qr]').onclick = (e) => qrStickers(list, e.currentTarget);
          host.querySelector('[data-hub-ops]').onclick = () => operators();
          host.querySelectorAll('[data-hub-link]').forEach((a) => a.addEventListener('click', () => close()));
        };
        draw();
      }
    });
  }

  function operators() {
    AD.ui.modal({
      title: 'Pre start operators',
      wide: true,
      body: '<div data-ops></div>',
      onMount(m) {
        const host = m.querySelector('[data-ops]');
        const draw = () => {
          const ops = (AD.store.all('operators') || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
          host.innerHTML = `
            <p class="rep-lede">Operators can only do pre starts: they can't see anything else in Astrea Drive. Office staff don't need adding here.</p>
            ${!AD.store.available('operators') ? notSetUpNote : ''}
            ${ops.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Email (their sign-in)</th><th>Can do pre starts</th><th class="col-action"><span class="sr-only">Remove</span></th></tr></thead><tbody>
              ${ops.map((o) => `<tr><td>${esc(o.name)}</td><td>${esc(o.email)}</td>
                <td><label class="ps-toggle"><input type="checkbox" data-op-active="${esc(o.id)}" ${o.active ? 'checked' : ''}> ${o.active ? 'Yes' : 'No'}</label></td>
                <td class="col-action"><button class="btn btn-link" data-op-rm="${esc(o.id)}">Remove</button></td></tr>`).join('')}
            </tbody></table></div>` : '<p class="muted">No operators yet.</p>'}
            <form class="ps-op-add" novalidate>
              <div class="field"><label for="op-name">Name</label><input id="op-name" name="name" maxlength="80" autocomplete="off"></div>
              <div class="field"><label for="op-email">Email</label><input id="op-email" name="email" type="email" maxlength="120" autocomplete="off" placeholder="name@astrea.com.au"></div>
              <button class="btn btn-primary" type="submit">${I.plus} Add operator</button>
            </form>
            <div class="note"><b>Then create their login in Supabase.</b> Authentication › Users › Add user › Create new user: the same email, a password, and tick <i>Auto Confirm User</i>. Give them the email and password; their phone remembers them after the first sign-in.</div>`;
          host.querySelectorAll('[data-op-active]').forEach((cb) => cb.onchange = async () => {
            cb.disabled = true;
            try { await AD.store.update('operators', cb.dataset.opActive, { active: cb.checked }); draw(); } catch (e) { toast(`Couldn't save: ${e.message || e}`, 'error'); cb.checked = !cb.checked; cb.disabled = false; }
          });
          host.querySelectorAll('[data-op-rm]').forEach((b) => b.onclick = async () => {
            const o = AD.store.get('operators', b.dataset.opRm);
            if (!o) return;
            const ok = await AD.ui.confirm({ title: 'Remove operator?', message: `${esc(o.name || o.email)} won't be able to do pre starts. Their past pre starts are kept. To stop them signing in at all, also delete their user in Supabase.`, confirmText: 'Remove', danger: true });
            if (!ok) return;
            try { await AD.store.remove('operators', o.id); draw(); } catch (e) { toast(`Couldn't remove: ${e.message || e}`, 'error'); }
          });
          const f = host.querySelector('.ps-op-add');
          f.onsubmit = async (e) => {
            e.preventDefault();
            // f.elements: on a form, f.name is the form's own name attribute, not the Name field.
            const name = f.elements.namedItem('name').value.trim(), email = f.elements.namedItem('email').value.trim().toLowerCase();
            const errors = {};
            if (!name) errors.name = 'Enter their name.';
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter the email they sign in with.';
            else if ((AD.store.all('operators') || []).some((o) => String(o.email).toLowerCase() === email)) errors.email = 'Already on the list.';
            if (!AD.ui.showErrors(f, errors)) return;
            const btn = f.querySelector('button[type=submit]');
            btn.disabled = true;
            try {
              await AD.store.insert('operators', { name, email, active: true }, 'op');
              toast(`${name} added. Now create their login in Supabase.`);
              draw();
            } catch (err) {
              toast(`Couldn't add: ${err.message || err}`, 'error');
              btn.disabled = false;
            }
          };
        };
        draw();
      }
    });
  }

  return { tabHtml, wireTab, openRecord, recordPdf, qrStickers, menu, openHub, operators, prestartUrl };
})();
