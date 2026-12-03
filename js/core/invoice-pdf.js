/*
 * Supplier invoices, quotes, insurance and registration documents (PDF)
 * -> one vehicle cost, saved to vehicle_costs.
 *
 * Every supplier lays its documents out differently, so this reads only what
 * a document plainly states (supplier, document number, date, the fleet
 * registration or plant number it names, the total, and whether that total
 * includes GST) and the importer shows every field for checking before
 * anything is saved. Nothing here guesses a vehicle: a registration only
 * counts if it is one of ours and is printed on the document.
 *
 * Built against a KOR Equipment Solutions project quote:
 *   Project Quote J009577 · KOR Equipment Solutions Pty Ltd
 *   Date 3 December 2026 · Registration Number XP27DS
 *   ... Total 577.55 · "All amounts shown on this quote are ex GST."
 */
window.AD = window.AD || {};

AD.invoicePdf = (function () {
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const pad = (n) => String(n).padStart(2, '0');
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const AMOUNT = /\$?\s?(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?![\d%])/g;

  const CATEGORIES = ['Servicing', 'Repairs', 'Tyres', 'Insurance', 'Registration', 'Finance', 'Other'];

  // ---- dates ------------------------------------------------------------
  function validDate(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return '';
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : '';
  }
  /** Every date in a piece of text, in order, as yyyy-mm-dd. Australian day-first. */
  function datesIn(s) {
    const out = [];
    const text = String(s || '');
    const re = /(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.]+([A-Za-z]{3,9})\.?[\s\-\/.,]+(\d{4})|(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?!\d)|(\d{4})-(\d{2})-(\d{2})/g;
    let m;
    while ((m = re.exec(text))) {
      let k = '';
      if (m[1]) {
        const mo = MONTHS[m[2].toLowerCase()] || MONTHS[m[2].toLowerCase().slice(0, 3)];
        if (mo) k = validDate(Number(m[3]), mo, Number(m[1]));
      } else if (m[4]) {
        const y = m[6].length === 2 ? 2000 + Number(m[6]) : Number(m[6]);
        k = validDate(y, Number(m[5]), Number(m[4]));
      } else if (m[7]) {
        k = validDate(Number(m[7]), Number(m[8]), Number(m[9]));
      }
      if (k) out.push(k);
    }
    return out;
  }

  // ---- amounts ----------------------------------------------------------
  function amountsIn(s) {
    const out = [];
    let m;
    AMOUNT.lastIndex = 0;
    while ((m = AMOUNT.exec(String(s || '')))) out.push(Number(m[1].replace(/,/g, '')));
    return out;
  }
  /** The last amount on a labelled line, or on the line after it (labels and values can sit apart). */
  function amountAfter(lines, i, labelRe) {
    const line = lines[i];
    const tail = line.slice(line.search(labelRe));
    const own = amountsIn(tail);
    if (own.length) return own[own.length - 1];
    const next = amountsIn(lines[i + 1] || '');
    return next.length === 1 ? next[0] : null;
  }

  // ---- parse ------------------------------------------------------------
  /**
   * pages: arrays of text lines (AD.linkt.readPages). vehicles: the fleet.
   * Returns everything found; any field may be empty.
   */
  function parse(pages, vehicles) {
    const lines = [].concat(...(pages || []).map((p) => (Array.isArray(p) ? p : String(p || '').split(/\r?\n/))))
      .map((l) => String(l || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const text = lines.join('\n');
    // Emails and web addresses mention words like "service" that aren't about the work.
    const words = text.replace(/\S+@\S+|\b(?:https?:\/\/|www\.)\S+/gi, ' ');
    const head = lines.slice(0, 12).join(' ');

    // What kind of document. A quote hasn't been charged yet, so the importer says so.
    let kind = 'document';
    if (/\btax invoice\b|\binvoice\b/i.test(head)) kind = 'invoice';
    else if (/\bquot(e|ation)\b|\bestimate\b/i.test(head)) kind = 'quote';
    else if (/certificate of registration|registration (renewal|notice)/i.test(text)) kind = 'registration';
    else if (/\bpolicy\b|certificate of currency|\binsurance\b/i.test(head)) kind = 'insurance';
    else if (/\breceipt\b/i.test(head)) kind = 'receipt';
    const isQuote = kind === 'quote' && !/\btax invoice\b/i.test(text);

    // Document number. First a labelled one ("Invoice No: 1234", "Policy number PE29..."),
    // else the first number-like token after the document's title ("Project Quote" ... "J009577"),
    // skipping phone numbers, ABNs and web addresses that print in between.
    let reference = '';
    const DOC = '(?:tax invoice|invoice|quotation|quote|estimate|policy|job|work order|purchase order|order|credit note|receipt)';
    const labelled = new RegExp(`\\b${DOC}\\s*(?:no\\.?|number|num|#|ref(?:erence)?)\\s*[:#\\-]?\\s*([A-Z0-9][A-Z0-9\\-\\/]{2,})`, 'i');
    for (const l of lines) { const m = labelled.exec(l); if (m && /\d/.test(m[1])) { reference = m[1]; break; } }
    if (!reference) {
      const titled = new RegExp(`\\b${DOC}\\b`, 'i');
      const noise = /\b(abn|acn|phone|ph|tel|fax|mobile|bsb)\b|www\.|@|https?:|\b\d{4}\s\d{3}\s\d{3}\b|\b\d{2}\s\d{4}\s\d{4}\b|\b1[38]00\b/i;
      const tokenOk = (t) => /^[A-Z]{0,6}[\-\/]?\d[A-Z0-9\-\/]{2,}$/i.test(t);
      const start = lines.findIndex((l, i) => i < 15 && titled.test(l));
      if (start >= 0) {
        const pool = [];
        for (let i = start; i < Math.min(lines.length, start + 6); i++) {
          if (noise.test(lines[i])) continue;
          const rest = i === start ? lines[i].slice(lines[i].search(titled)) : lines[i];
          rest.split(/\s+/).forEach((t) => { if (tokenOk(t) && !datesIn(t).length) pool.push(t); });
        }
        reference = pool.find((t) => /[A-Z]/i.test(t) && /\d/.test(t)) || pool.find((t) => t.replace(/\D/g, '').length >= 5) || '';
      }
    }
    reference = reference.replace(/[\-\/]+$/, '');

    // Supplier: the first company name that isn't us.
    let supplier = '';
    const company = /\b(pty\.?\s*(ltd|limited)\.?|limited|ltd\.?|incorporated|inc\.)(?=\W|$)/i;
    for (const l of lines) {
      if (!company.test(l) || /astrea/i.test(l) || /^(bill|billing|invoice|ship|deliver|customer|client|to)\b/i.test(l)) continue;
      const cut = l.search(company);
      const name = l.slice(0, cut).replace(/^.*?(?:\bfrom\b|:)\s*/i, '') + l.slice(cut).match(company)[0];
      supplier = name.replace(/\s+/g, ' ').trim().slice(0, 120);
      break;
    }

    // Date: a line labelled with a date (not a due, expiry or period date), else the first date printed.
    let date = '';
    const dateLabel = /\b(?:invoice|tax invoice|issue|document|quote|transaction|payment)?\s*date\b/i;
    const notIssue = /\b(due|expir|valid|until|period|from|to date|birth)/i;
    for (let i = 0; i < lines.length && !date; i++) {
      if (!dateLabel.test(lines[i]) || notIssue.test(lines[i])) continue;
      const after = lines[i].slice(lines[i].search(dateLabel));
      date = datesIn(after)[0] || datesIn(lines[i + 1])[0] || datesIn(lines[i + 2])[0] || '';
    }
    if (!date) date = datesIn(text)[0] || '';

    // Renewal / expiry, for insurance and registration: the end of a period of cover, or an expiry.
    let renewalDate = '';
    for (let i = 0; i < lines.length && !renewalDate; i++) {
      if (!/expir|renewal|period of (insurance|cover)|cover (ends|to)|valid (to|until)|insured until|policy period/i.test(lines[i])) continue;
      const ds = datesIn(lines[i]).concat(datesIn(lines[i + 1]));
      renewalDate = ds.length ? ds[ds.length - 1] : '';
    }

    // Totals, by label: what the document says is owed, including GST if it says so.
    const incLabel = /\b(total|amount)\s*\(?\s*(inc|incl|including)\.?\s*(of\s*)?gst\b|\bgst\s*inclusive\b|\bamount\s*(due|payable|owing)\b|\bbalance\s*(due|owing|payable)\b|\btotal\s*(due|payable)\b|\binvoice\s*total\b|\btotal\s*amount\s*due\b/i;
    const exLabel = /\bsub\s*-?\s*total\b|\btotal\s*\(?\s*(ex|excl|excluding)\.?\s*gst\b|\bex\.?\s*gst\s*total\b|\bnet\s*total\b/i;
    const gstLabel = /^(?:total\s*)?gst\b|\bgst\s*\(?10\s*%\)?|\bgst\s*(amount|payable)\b/i;
    const plainTotal = /\btotal\b/i;
    const notTotal = /\b(qty|quantity|hours|units|items|weight|km|litres|discount)\b/i;
    const inc = [], ex = [], gst = [], plain = [];
    lines.forEach((l, i) => {
      if (incLabel.test(l)) { const a = amountAfter(lines, i, incLabel); if (a != null) inc.push(a); return; }
      if (exLabel.test(l)) { const a = amountAfter(lines, i, exLabel); if (a != null) ex.push(a); return; }
      if (gstLabel.test(l) && !plainTotal.test(l.replace(/^total\s*gst/i, ''))) { const a = amountAfter(lines, i, /gst/i); if (a != null) gst.push(a); return; }
      if (plainTotal.test(l) && !notTotal.test(l)) { const a = amountAfter(lines, i, plainTotal); if (a != null) plain.push(a); }
    });
    const max = (list) => (list.length ? Math.max(...list) : null);
    const saysEx = /\b(ex|excl|excluding|plus)\.?\s*gst\b|amounts?[^.\n]{0,40}\bex(cl)?\.?\s*gst|gst\s*(not included|is extra|excluded|additional)/i.test(text);
    const saysInc = /\b(inc|incl|including)\.?\s*(of\s*)?gst\b|\bgst\s*(inc|incl|included)\b/i.test(text);
    let amount = null, gstBasis = 'unknown', gstAmount = max(gst);
    if (inc.length) { amount = max(inc); gstBasis = 'inc'; }
    else if (plain.length) {
      amount = max(plain);
      const sub = max(ex);
      if (sub != null && gstAmount != null && Math.abs(sub + gstAmount - amount) < 0.05) gstBasis = 'inc';
      else if (saysEx && !saysInc) gstBasis = 'ex';
      else if (saysInc && !saysEx) gstBasis = 'inc';
    } else if (ex.length) { amount = max(ex); gstBasis = gstAmount != null ? 'ex' : saysInc ? 'inc' : 'ex'; }

    // Line items: lines carrying money below a header that names a description and an amount.
    const items = [];
    const hdr = lines.findIndex((l) => /description/i.test(l) && /(amount|price|total|cost)/i.test(l));
    if (hdr >= 0) {
      for (let i = hdr + 1; i < lines.length && items.length < 12; i++) {
        const l = lines[i];
        if (/^(sub\s*-?total|total|gst|balance|amount due|please|payment|all amounts)/i.test(l)) break;
        if (!amountsIn(l).length) continue;
        const desc = l.replace(/(\s+-?\$?\d[\d,]*(\.\d+)?%?)+\s*$/, '')          // trailing qty / price / amount
          .replace(/^([A-Z0-9]+[\-\/][A-Z0-9\-\/]+|[A-Z]*\d[A-Z0-9]*)\s+/, '')   // a leading item code
          .trim();
        if (desc && /[a-z]/i.test(desc)) items.push(desc);
      }
    }
    const description = items.join('; ').slice(0, 300);

    // Which fleet vehicle the document names: registration first, then plant number.
    const upper = text.toUpperCase();
    const found = new Map();
    const look = (v, key, via) => {
      const k = String(key || '').toUpperCase().replace(/\s+/g, '');
      if (k.length < 4) return;
      const re = new RegExp(`(?<![A-Z0-9])${k.split('').map((c) => c.replace(/[^A-Z0-9]/g, '\\$&')).join('\\s?')}(?![A-Z0-9])`);
      if (re.test(upper) && !found.has(v.id)) found.set(v.id, { vehicle: v, via });
    };
    (vehicles || []).forEach((v) => look(v, v.rego, 'registration'));
    (vehicles || []).forEach((v) => look(v, v.id, 'plant number'));
    // An owned vehicle wins over a hired one with the same plate.
    const matches = [...found.values()].sort((a, b) => (a.via === b.via ? (a.vehicle.hired ? 1 : 0) - (b.vehicle.hired ? 1 : 0) : a.via === 'registration' ? -1 : 1));

    // Cost type, from what the document talks about.
    const score = (re) => (words.match(re) || []).length;
    const scores = {
      Insurance: score(/\binsur(ance|er|ed)\b|\bpolicy\b|\bpremium\b|\bunderwrit|certificate of currency|third party property/gi),
      Registration: score(/certificate of registration|registration (renewal|fee|charge|notice|period)|renew(al)? (of )?registration|motor vehicle tax|\bctp\b|green slip|service nsw|transport for nsw|plate fee/gi),
      Tyres: score(/\btyres?\b|\btires?\b|wheel align|puncture/gi),
      Servicing: score(/\bservic(e|ing)\b|log ?book|scheduled maintenance|oil (and|&) filter|\d{1,3},?000\s?km service/gi),
      Repairs: score(/\brepair|\bleak|\breplace|\bfault|\bdiagnos|\bbroken\b|\bdamage|\blabou?r\b|\bseal\b|\bhose\b|\bweld/gi),
      Finance: score(/\bfinance\b|\blease\b|\bloan\b|\binstal+ment\b/gi)
    };
    const order = ['Repairs', 'Servicing', 'Tyres', 'Insurance', 'Registration', 'Finance'];
    let category = 'Other', best = 0;
    order.forEach((c) => { if (scores[c] > best) { best = scores[c]; category = c; } });

    return {
      kind, isQuote, reference, supplier, date, renewalDate,
      amount: amount != null ? round2(amount) : null, gstBasis, gstAmount: gstAmount != null ? round2(gstAmount) : null,
      description, items, matches, category, hasText: lines.length > 0, lineCount: lines.length
    };
  }

  /** The amount to save: always including GST, like fuel and the manual cost form. */
  function incGst(amount, basis) {
    const a = Number(amount);
    if (!(a > 0)) return 0;
    const cents = Math.round(a * 100);
    // GST rounded to the cent, half up ($577.55 ex -> $57.76 GST -> $635.31), in whole cents to avoid float drift.
    return (basis === 'ex' ? cents + Math.round(cents / 10 + 1e-6) : cents) / 100;
  }

  /** Deterministic id: the same document imported twice updates one row instead of adding a second. */
  function costId(fields) {
    const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const key = fields.reference
      ? ['ref', norm(fields.supplier), norm(fields.reference)].join('|')
      : ['noref', norm(fields.supplier), fields.date || '', Number(fields.amount || 0).toFixed(2), fields.vehicleId || ''].join('|');
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return 'cost-pdf-' + (h >>> 0).toString(36) + '-' + key.length.toString(36);
  }

  return { parse, incGst, costId, datesIn, amountsIn, CATEGORIES };
})();
