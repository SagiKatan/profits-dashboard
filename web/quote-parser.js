// Reads a price quote PDF produced by "morning" (חשבונית ירוקה) and returns its fields.
// No AI: pdf.js gives every text piece with its position, and the fixed layout does the rest.
// Works in the browser (window.QuoteParser) and in Node (module.exports) for testing.
(function (root) {
  "use strict";

  var DATE_RE = /(\d{1,2})\/(\d{1,2})\/(\d{4})/;
  var MONEY_RE = /^-?₪?\s*-?[\d,]+(\.\d+)?\s*₪?$/;

  function money(s) {
    var n = Number(String(s).replace(/[₪,\s]/g, ""));
    return isNaN(n) ? null : n;
  }
  function isMoney(s) { return MONEY_RE.test(String(s).trim()) && /\d/.test(s); }
  function isoDate(s) {
    var m = String(s).match(DATE_RE);
    if (!m) return null;
    return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
  }

  // Group text pieces into visual lines (same baseline), ordered right-to-left
  function toLines(items) {
    var pieces = items
      .filter(function (it) { return it.str && it.str.trim(); })
      .map(function (it) { return { str: it.str.trim(), x: it.x, right: it.x + (it.w || 0), y: it.y }; })
      .sort(function (a, b) { return b.y - a.y || b.right - a.right; });
    var lines = [];
    pieces.forEach(function (p) {
      var line = lines.length ? lines[lines.length - 1] : null;
      if (line && Math.abs(line.y - p.y) <= 2) line.pieces.push(p);
      else lines.push({ y: p.y, pieces: [p] });
    });
    lines.forEach(function (l) {
      l.pieces.sort(function (a, b) { return b.right - a.right; });
      l.text = l.pieces.map(function (p) { return p.str; }).join(" ").replace(/\s+/g, " ").trim();
      l.minX = Math.min.apply(null, l.pieces.map(function (p) { return p.x; }));
      l.maxX = Math.max.apply(null, l.pieces.map(function (p) { return p.right; }));
    });
    return lines;
  }

  // Text of the pieces of one line that fall between two x positions, right-to-left
  function textBetween(line, fromX, toX) {
    return line.pieces
      .filter(function (p) { var c = (p.x + p.right) / 2; return c >= fromX && c < toX; })
      .map(function (p) { return p.str; }).join(" ").replace(/\s+/g, " ").trim();
  }

  function parse(items) {
    var lines = toLines(items);
    var warnings = [];
    var out = {
      quoteNumber: "", quoteDate: null, customer: { name: "", taxId: "", phone: "" },
      subject: "", items: [], subtotal: null, vat: null, total: null, warnings: warnings
    };

    // ---- Table header: כמות | פירוט | מחיר | סה"כ ----
    var header = null;
    lines.forEach(function (l) {
      if (!header && /כמות/.test(l.text) && /פירוט/.test(l.text) && /מחיר/.test(l.text)) header = l;
    });
    if (!header) {
      warnings.push("לא נמצאה טבלת פריטים (כותרות כמות / פירוט / מחיר). ייתכן שהקובץ לא בפורמט הרגיל.");
      return out;
    }
    function colX(re) {
      var p = header.pieces.filter(function (pc) { return re.test(pc.str); })[0];
      return p ? (p.x + p.right) / 2 : null;
    }
    var xQty = colX(/כמות/), xDesc = colX(/פירוט/), xPrice = colX(/מחיר/), xTotal = colX(/סה/);
    // Column boundaries: half-way between header centres. Description is wide, so its left
    // edge sits close to the price column.
    var bQtyDesc = xQty - 12;
    var bDescPrice = xPrice + (xDesc - xPrice) * 0.25;
    var bPriceTotal = (xPrice + xTotal) / 2;

    // ---- Above the table: customer, quote number, date, subject ----
    var above = lines.filter(function (l) { return l.y > header.y + 2; });
    var lekavod = above.filter(function (l) { return /לכבוד/.test(l.text); })[0];
    if (lekavod) {
      var nameLine = above
        .filter(function (l) { return l.y < lekavod.y && l.maxX > lekavod.minX - 5 && !/ח\.פ|טלפון/.test(l.text); })
        .sort(function (a, b) { return b.y - a.y; })[0];
      if (nameLine) out.customer.name = textBetween(nameLine, lekavod.minX - 300, 10000) || nameLine.text;
    }
    above.forEach(function (l) {
      if (/ח\.פ|ת\.ז/.test(l.text)) { var m = l.text.match(/\d{6,}/); if (m) out.customer.taxId = m[0]; }
      if (/טלפון/.test(l.text)) { var t = l.text.match(/[\d-]{7,}/); if (t) out.customer.phone = t[0]; }
    });
    var quoteLine = above.filter(function (l) { return /הצעת מחיר/.test(l.text) && /\d/.test(l.text); })[0];
    if (quoteLine) { var q = quoteLine.text.match(/\d+/); if (q) out.quoteNumber = q[0]; }
    else warnings.push("לא נמצא מספר הצעת מחיר.");
    var dateLine = above.filter(function (l) { return DATE_RE.test(l.text); }).sort(function (a, b) { return b.y - a.y; })[0];
    if (dateLine) out.quoteDate = isoDate(dateLine.text);
    else warnings.push("לא נמצא תאריך הצעה.");
    // Subject: right-side text between the quote-number block and the table header
    if (quoteLine) {
      out.subject = above
        .filter(function (l) {
          return l.y < quoteLine.y - 25 && l.y > header.y && l.maxX > xDesc - 40 &&
            !/^(מקור|העתק)/.test(l.text) && l.minX > bDescPrice;
        })
        .sort(function (a, b) { return b.y - a.y; })
        .map(function (l) { return l.text; }).join(" ");
    }

    // ---- Table rows ----
    var below = lines.filter(function (l) { return l.y < header.y - 2; });
    var anchors = [], descLines = [];
    var endY = -Infinity;
    for (var i = 0; i < below.length; i++) {
      var l = below[i];
      var qty = textBetween(l, bQtyDesc, 10000);
      var desc = textBetween(l, bDescPrice, bQtyDesc);
      var price = textBetween(l, bPriceTotal, bDescPrice);
      var total = textBetween(l, -10000, bPriceTotal);
      // Totals block: a label in the price column, an amount in the total column
      if (!qty && !desc && isMoney(total)) {
        if (/לתשלום/.test(price)) { out.total = money(total); endY = l.y; break; }
        if (/מע.?מ/.test(price)) { out.vat = money(total); continue; }
        if (/סה/.test(price)) { out.subtotal = money(total); continue; }
      }
      if (out.subtotal !== null) continue; // past the item rows
      if (/^\d+(\.\d+)?$/.test(qty) && isMoney(price) && isMoney(total)) {
        anchors.push({ y: l.y, qty: Number(qty), price: money(price), total: money(total), desc: desc ? [{ y: l.y, t: desc }] : [] });
      } else if (desc) {
        descLines.push({ y: l.y, t: desc });
      }
    }
    // A wrapped description sits just above and/or below its numbers: give it to the nearest row
    descLines.forEach(function (d) {
      var best = null;
      anchors.forEach(function (a) { if (!best || Math.abs(a.y - d.y) < Math.abs(best.y - d.y)) best = a; });
      if (best && Math.abs(best.y - d.y) < 22) best.desc.push(d);
    });
    out.items = anchors.map(function (a) {
      a.desc.sort(function (x, y) { return y.y - x.y; });
      return { title: a.desc.map(function (d) { return d.t; }).join(" "), quantity: a.qty, unitPrice: a.price, total: a.total };
    });

    if (!out.items.length) warnings.push("לא זוהו שורות פריטים.");
    out.items.forEach(function (it, idx) {
      if (Math.abs(it.quantity * it.unitPrice - it.total) > 0.01)
        warnings.push("שורה " + (idx + 1) + ": כמות × מחיר לא שווה לסה״כ בשורה.");
    });
    var sum = out.items.reduce(function (s, it) { return s + it.total; }, 0);
    if (out.subtotal !== null && Math.abs(sum - out.subtotal) > 0.01)
      warnings.push("סכום השורות (" + sum.toFixed(2) + ") שונה מסה״כ בהצעה (" + out.subtotal.toFixed(2) + "). כדאי לבדוק שלא חסרה שורה.");
    return out;
  }

  // Browser helper: File -> parsed quote, loading pdf.js on first use
  var pdfjsPromise = null;
  var PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";
  async function parseFile(file) {
    if (!pdfjsPromise) {
      pdfjsPromise = import(PDFJS + "pdf.min.mjs").then(function (lib) {
        lib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
        return lib;
      });
    }
    var lib = await pdfjsPromise;
    var data = new Uint8Array(await file.arrayBuffer());
    var doc = await lib.getDocument({ data: data }).promise;
    var items = [];
    // Quotes are one page; read the first two in case a long one spills over
    for (var p = 1; p <= Math.min(doc.numPages, 2); p++) {
      var page = await doc.getPage(p);
      var tc = await page.getTextContent();
      var offset = (p - 1) * 2000; // keep page 2 below page 1
      tc.items.forEach(function (it) { items.push({ str: it.str, x: it.transform[4], y: it.transform[5] - offset, w: it.width }); });
    }
    if (!items.some(function (it) { return it.str && it.str.trim(); }))
      return { items: [], warnings: ["בקובץ אין טקסט (כנראה סריקה או תמונה), ולכן אי אפשר לקרוא אותו אוטומטית."], customer: {} };
    return parse(items);
  }

  var api = { parse: parse, parseFile: parseFile, toLines: toLines };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.QuoteParser = api;
})(typeof window !== "undefined" ? window : this);
