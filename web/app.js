(function () {
  "use strict";

  // =====================================================================
  // Setup
  // =====================================================================
  var cfg = window.PROFITS_CONFIG;
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

  var ROLE_LABELS = { admin: "אדמין", manager: "מנהל", staff: "עובד", viewer: "צופה" };
  var PAYMENT_TERMS = [
    { days: 0, label: "מיידי" }, { days: 30, label: "בעוד 30 יום" }, { days: 45, label: "בעוד 45 יום" },
    { days: 60, label: "בעוד 60 יום" }, { days: 90, label: "בעוד 90 יום" }
  ];
  var DEFAULT_OTHER = ["fuel", "food"];

  var me = { email: "", role: null, canEdit: false, canSalaries: false, isAdmin: false };

  var contentEl = document.getElementById("content");
  var navEl = document.getElementById("nav");
  var saveStatusEl = document.getElementById("saveStatus");

  // =====================================================================
  // Small helpers
  // =====================================================================
  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else el.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  function num(v) { var n = Number(v); return isNaN(n) ? 0 : n; }
  function fmt(n) {
    if (n === null || n === undefined) return "—";
    return Number(n).toLocaleString("he-IL", { maximumFractionDigits: 2 });
  }
  function signClass(n, invert) {
    if (n === null || n === undefined) return "";
    if (invert) return n > 0 ? "neg" : "pos";
    return n >= 0 ? "pos" : "neg";
  }
  function addDays(dateStr, days) {
    if (!dateStr) return null;
    var d = new Date(dateStr + "T00:00:00Z");
    if (isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + num(days));
    return d.toISOString().slice(0, 10);
  }
  function fmtDate(s) {
    if (!s) return "";
    var p = s.split("-");
    return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : s;
  }
  function monthKey(s) { return s && s.length >= 7 ? s.slice(0, 7) : null; }
  function monthLabel(key) {
    return new Date(key + "-01T00:00:00Z").toLocaleDateString("he-IL", { year: "numeric", month: "long", timeZone: "UTC" });
  }
  function byName(a, b) { return (a.name || "").localeCompare(b.name || "", "he"); }
  function nextPos(rows) { return rows.reduce(function (m, r) { return Math.max(m, r.position || 0); }, 0) + 1; }

  async function q(promise) {
    var res = await promise;
    if (res.error) throw res.error;
    return res.data;
  }
  function errText(err) {
    if (!err) return "שגיאה לא ידועה";
    if (err.code === "23505") return "הערך כבר קיים (שם כפול)";
    if (err.code === "42501" || /row-level security/i.test(err.message || "")) return "אין לך הרשאה לפעולה הזו";
    return err.message || String(err);
  }

  // Button that asks for a second click before doing something destructive
  function confirmButton(label, confirmLabel, onConfirm, cls) {
    var armed = false, timer = null;
    var btn = h("button", { class: "btn btn-ghost btn-small btn-danger " + (cls || ""), type: "button", text: label });
    btn.addEventListener("click", function () {
      if (!armed) {
        armed = true; btn.textContent = confirmLabel;
        timer = setTimeout(function () { armed = false; btn.textContent = label; }, 4000);
        return;
      }
      clearTimeout(timer); armed = false; btn.textContent = label;
      onConfirm();
    });
    return btn;
  }

  // =====================================================================
  // Autosave
  // =====================================================================
  var saver = {
    timers: {}, jobs: {}, running: 0, failed: false,
    // Debounced save: the latest call for the same key wins
    later: function (key, fn) {
      var self = this;
      clearTimeout(this.timers[key]);
      this.jobs[key] = fn;
      this.show("saving");
      this.timers[key] = setTimeout(function () {
        var job = self.jobs[key];
        delete self.timers[key]; delete self.jobs[key];
        self.run(job);
      }, 600);
    },
    now: function (fn) { return this.run(fn); },
    run: async function (fn) {
      this.running++; this.show("saving");
      try { var r = await fn(); this.failed = false; return r; }
      catch (err) { this.failed = true; this.show("error", errText(err)); throw err; }
      finally {
        this.running--;
        if (!this.running && !Object.keys(this.timers).length && !this.failed) this.show("saved");
      }
    },
    flush: function () {
      var self = this;
      Object.keys(this.timers).forEach(function (k) {
        clearTimeout(self.timers[k]); var job = self.jobs[k];
        delete self.timers[k]; delete self.jobs[k];
        self.run(job);
      });
    },
    busy: function () { return this.running > 0 || Object.keys(this.timers).length > 0; },
    show: function (state, msg) {
      saveStatusEl.className = "save-status " + state;
      saveStatusEl.textContent = state === "saving" ? "שומר…" : state === "error" ? "שגיאה: " + msg : "נשמר ✓";
    }
  };
  window.addEventListener("beforeunload", function (e) {
    if (saver.busy()) { saver.flush(); e.preventDefault(); e.returnValue = ""; }
  });

  function saveField(table, id, field, value, after) {
    saver.later(table + ":" + id + ":" + field, function () {
      var patch = {}; patch[field] = value;
      return q(sb.from(table).update(patch).eq("id", id)).then(after);
    });
  }

  // =====================================================================
  // Theme
  // =====================================================================
  var themeBtn = document.getElementById("themeToggle");
  function currentTheme() {
    var t = document.documentElement.getAttribute("data-theme");
    if (t) return t;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function paintThemeBtn() { themeBtn.textContent = currentTheme() === "dark" ? "☀️" : "🌙"; }
  themeBtn.addEventListener("click", function () {
    var next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("profits-theme", next); } catch (e) {}
    paintThemeBtn();
  });
  paintThemeBtn();

  // =====================================================================
  // Auth
  // =====================================================================
  document.getElementById("signOutBtn").addEventListener("click", async function () {
    saver.flush();
    await sb.auth.signOut();
    location.hash = "";
    start();
  });

  function signIn() {
    sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } }
    });
  }

  function renderLogin() {
    navEl.hidden = true;
    document.getElementById("userBox").hidden = true;
    contentEl.innerHTML = "";
    append(contentEl, h("div", { class: "login" },
      h("div", { class: "card" },
        h("h2", { text: "כניסה למערכת" }),
        h("p", { text: "הכניסה רק למשתמשים שהוזמנו על ידי מנהל המערכת." }),
        h("button", { class: "btn btn-google", onclick: signIn }, googleIcon(), "התחברות עם Google")
      )
    ));
  }
  function googleIcon() {
    var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("width", "18"); s.setAttribute("height", "18"); s.setAttribute("viewBox", "0 0 48 48");
    s.innerHTML = '<path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/>';
    return s;
  }

  function renderNoAccess(email) {
    navEl.hidden = true;
    contentEl.innerHTML = "";
    append(contentEl, h("div", { class: "login" },
      h("div", { class: "card" },
        h("h2", { text: "אין לך הרשאה" }),
        h("p", { text: "החשבון " + email + " לא נמצא ברשימת המשתמשים המורשים. אם צריך גישה, פנו למנהל המערכת." }),
        h("button", { class: "btn btn-secondary", onclick: async function () { await sb.auth.signOut(); start(); } }, "התחברות עם חשבון אחר")
      )
    ));
  }

  var starting = null;
  function start() {
    if (!starting) starting = doStart().finally(function () { starting = null; });
    return starting;
  }
  async function doStart() {
    me.role = null;
    var sess = (await sb.auth.getSession()).data.session;
    if (!sess) { renderLogin(); return; }
    me.email = (sess.user.email || "").toLowerCase();
    var rows;
    try { rows = await q(sb.from("allowed_users").select("email, role").eq("email", me.email)); }
    catch (err) { showError(err); return; }
    var role = rows && rows[0] ? rows[0].role : null;
    document.getElementById("userBox").hidden = false;
    document.getElementById("userEmail").textContent = me.email;
    document.getElementById("userRole").textContent = role ? ROLE_LABELS[role] : "";
    if (!role) { renderNoAccess(me.email); return; }
    me.role = role;
    me.isAdmin = role === "admin";
    me.canSalaries = role === "admin" || role === "manager";
    me.canEdit = role !== "viewer";
    route();
  }

  sb.auth.onAuthStateChange(function (event) {
    if (event === "SIGNED_IN" && !me.role) start();
  });

  // =====================================================================
  // Routing
  // =====================================================================
  function navItems() {
    var items = [
      { hash: "#/projects", label: "פרויקטים" },
      { hash: "#/customers", label: "לקוחות" },
      { hash: "#/summary", label: "סיכום לפי לקוח" },
      { hash: "#/monthly", label: "סיכום חודשי" },
      { hash: "#/report", label: "דוח עובד יומי" }
    ];
    if (me.canSalaries) items.push({ hash: "#/workers", label: "עובדים ושכר" });
    if (me.isAdmin) items.push({ hash: "#/users", label: "משתמשים" });
    return items;
  }
  function renderNav(active) {
    navEl.hidden = false;
    navEl.innerHTML = "";
    navItems().forEach(function (it) {
      append(navEl, h("a", { href: it.hash, class: active === it.hash ? "active" : "" , text: it.label }));
    });
  }

  window.addEventListener("hashchange", function () { if (me.role) { saver.flush(); route(); } });

  async function route() {
    var hash = location.hash || "#/projects";
    var m = hash.match(/^#\/project\/(\d+)$/);
    renderNav(m ? "#/projects" : hash.split("?")[0]);
    contentEl.innerHTML = "";
    append(contentEl, h("div", { class: "empty-state" }, h("p", { text: "טוען…" })));
    try {
      if (m) await projectView(Number(m[1]));
      else if (hash === "#/customers") await customersView();
      else if (hash === "#/summary") await summaryView();
      else if (hash === "#/monthly") await monthlyView();
      else if (hash === "#/workers" && me.canSalaries) await workersView();
      else if (hash === "#/users" && me.isAdmin) await usersView();
      else if (hash.indexOf("#/report") === 0) await reportView();
      else await projectsView();
    } catch (err) { showError(err); }
    window.scrollTo(0, 0);
  }

  function showError(err) {
    console.error(err);
    contentEl.innerHTML = "";
    append(contentEl, h("div", { class: "card" },
      h("h2", { text: "משהו השתבש" }),
      h("p", { text: errText(err) }),
      h("button", { class: "btn btn-secondary", onclick: function () { route(); } }, "לנסות שוב")
    ));
  }

  function page(title, actions) {
    contentEl.innerHTML = "";
    var head = h("div", { class: "page-head" }, h("h2", { text: title }), actions || null);
    append(contentEl, head);
    return contentEl;
  }

  // =====================================================================
  // Data loading
  // =====================================================================
  async function loadOverview() {
    var res = await Promise.all([
      q(sb.from("customers").select("id, name, tax_id, phone").order("name")),
      q(sb.from("projects").select("id, name, invoice_number, customer_id, project_date, quote_number")),
      q(sb.from("project_totals").select("*"))
    ]);
    var customers = res[0], projects = res[1], totals = res[2];
    var custById = {}; customers.forEach(function (c) { custById[c.id] = c; });
    var totById = {}; totals.forEach(function (t) { totById[t.project_id] = t; });
    projects.forEach(function (p) {
      p.customer = p.customer_id ? custById[p.customer_id] : null;
      p.t = totById[p.id] || {};
    });
    projects.sort(byName);
    return { customers: customers, projects: projects };
  }

  // =====================================================================
  // Projects list
  // =====================================================================
  async function projectsView() {
    var res = await Promise.all([loadOverview(), q(sb.from("project_work_days").select("project_id"))]);
    var data = res[0];
    var dayCount = {}; res[1].forEach(function (r) { dayCount[r.project_id] = (dayCount[r.project_id] || 0) + 1; });
    var actions = me.canEdit ? h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, newProjectForm(), quoteImportButton()) : null;
    var root = page("פרויקטים", actions);

    var search = h("input", { type: "search", placeholder: "חיפוש לפי פרויקט או לקוח…" });
    var tbody = h("tbody");
    var cols = ["פרויקט", "לקוח", "תאריך", "ימי עבודה", "הכנסות"];
    if (me.canSalaries) cols.push("רווח");
    cols.push("נותר לתשלום");

    function draw() {
      var term = search.value.trim();
      tbody.innerHTML = "";
      var list = data.projects.filter(function (p) {
        if (!term) return true;
        return p.name.indexOf(term) !== -1 || (p.customer && p.customer.name.indexOf(term) !== -1) ||
          (p.quote_number && p.quote_number.indexOf(term) !== -1);
      });
      if (!list.length) {
        append(tbody, h("tr", {}, h("td", { colspan: cols.length, class: "hint", text: data.projects.length ? "לא נמצאו פרויקטים" : "אין עדיין פרויקטים." })));
        return;
      }
      list.forEach(function (p) {
        var tr = h("tr", { class: "clickable", onclick: function () { location.hash = "#/project/" + p.id; } },
          h("td", { "data-label": "פרויקט" }, h("strong", { text: p.name }),
            p.quote_number ? h("div", { class: "hint", style: "margin:0", text: "הצעת מחיר " + p.quote_number }) : null),
          h("td", { "data-label": "לקוח", text: p.customer ? p.customer.name : "ללא לקוח" }),
          h("td", { "data-label": "תאריך", text: fmtDate(p.project_date) || "—" }),
          h("td", { class: "num", "data-label": "ימי עבודה", text: String(dayCount[p.id] || 0) }),
          h("td", { class: "num", "data-label": "הכנסות", text: fmt(p.t.total_incomes) })
        );
        if (me.canSalaries) append(tr, h("td", { class: "num " + signClass(p.t.profit), "data-label": "רווח", text: fmt(p.t.profit) }));
        append(tr, h("td", { class: "num " + signClass(p.t.amount_remaining, true), "data-label": "נותר לתשלום", text: fmt(p.t.amount_remaining) }));
        append(tbody, tr);
      });
    }
    search.addEventListener("input", draw);
    draw();

    append(root, h("div", { class: "card" },
      h("div", { class: "card-head" }, search),
      h("div", { class: "table-wrap" },
        h("table", { class: "stack" },
          h("thead", {}, h("tr", {}, cols.map(function (c, i) { return h("th", { class: i >= 3 ? "num" : "", text: c }); }))),
          tbody))
    ));
  }

  // Creates a project with the same defaults as the old app: fuel and food rows,
  // and every active worker with 0 days. Returns the new id.
  async function createProject(fields) {
    var created = await saver.now(function () {
      return q(sb.from("projects").insert(fields).select("id").single());
    });
    var workers = await q(sb.from("workers").select("id, name").eq("active", true).order("name"));
    await saver.now(function () {
      return Promise.all([
        q(sb.from("project_other_expenses").insert(DEFAULT_OTHER.map(function (n, i) { return { project_id: created.id, name: n, amount: 0, position: i + 1 }; }))),
        workers.length ? q(sb.from("project_workers").insert(workers.map(function (w, i) { return { project_id: created.id, worker_id: w.id, name: w.name, working_days: 0, position: i + 1 }; }))) : null
      ]);
    });
    return created.id;
  }

  function newProjectForm() {
    var input = h("input", { type: "text", placeholder: "שם הפרויקט החדש", maxlength: "120" });
    var btn = h("button", { class: "btn btn-primary", type: "submit", text: "+ פרויקט חדש" });
    var form = h("form", { class: "inline-form", style: "display:flex;gap:8px;flex-wrap:wrap" }, input, btn);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var name = input.value.trim();
      if (!name) { input.focus(); return; }
      btn.disabled = true;
      try {
        var newId = await createProject({ name: name });
        location.hash = "#/project/" + newId;
      } catch (err) { btn.disabled = false; }
    });
    return form;
  }

  // =====================================================================
  // New project from a price quote PDF
  // =====================================================================
  function quoteImportButton() {
    var file = h("input", { type: "file", accept: "application/pdf,.pdf", style: "display:none" });
    var btn = h("button", { class: "btn btn-secondary", type: "button", text: "📄 פרויקט מהצעת מחיר" });
    btn.addEventListener("click", function () { file.click(); });
    file.addEventListener("change", function () {
      var f = file.files && file.files[0];
      file.value = "";
      if (f) quoteImportView(f).catch(showError);
    });
    return h("span", {}, btn, file);
  }

  async function quoteImportView(file) {
    contentEl.innerHTML = "";
    append(contentEl, h("div", { class: "empty-state" }, h("p", { text: "קורא את הצעת המחיר…" })));
    var parsed, existing;
    var res = await Promise.all([
      window.QuoteParser.parseFile(file),
      q(sb.from("customers").select("id, name, tax_id").order("name")),
      q(sb.from("projects").select("id, name, quote_number"))
    ]);
    parsed = res[0]; var customers = res[1]; existing = res[2];

    var root = page("פרויקט חדש מהצעת מחיר", h("a", { class: "btn btn-secondary btn-small", href: "#/projects", text: "ביטול" }));
    append(root, h("p", { class: "hint", style: "margin-top:-8px;margin-bottom:16px",
      text: "זה מה שזוהה בקובץ " + file.name + ". אפשר לתקן כל שדה לפני היצירה. כל שורה תיכנס לפרויקט פעמיים: " +
        "כהכנסה, עם המחיר שבהצעה, וכמוצר בהוצאות, עם המחיר שבהצעה כ\"מחיר ללקוח\" ועלות 0, כדי שתזינו את העלות שלכם." }));

    var warnings = (parsed.warnings || []).slice();
    var dup = parsed.quoteNumber && existing.filter(function (p) { return p.quote_number === parsed.quoteNumber; })[0];
    if (dup) warnings.unshift("כבר יש פרויקט מהצעת מחיר " + parsed.quoteNumber + ": \"" + dup.name + "\". אם תמשיך, ייווצר פרויקט נוסף.");
    if (warnings.length) append(root, h("div", { class: "notice" }, h("ul", { style: "margin:0;padding-inline-start:18px" },
      warnings.map(function (w) { return h("li", { text: w }); }))));

    // ---- Quote header fields ----
    var cust = parsed.customer || {};
    var match = customers.filter(function (c) { return cust.taxId && c.tax_id === cust.taxId; })[0] ||
                customers.filter(function (c) { return cust.name && c.name === cust.name; })[0];
    var custSel = h("select", {},
      cust.name && !match ? h("option", { value: "new", text: "לקוח חדש: " + cust.name }) : null,
      h("option", { value: "", text: "— ללא לקוח —" }),
      customers.map(function (c) { return h("option", { value: String(c.id), text: c.name }); }));
    custSel.value = match ? String(match.id) : (cust.name ? "new" : "");

    var baseName = parsed.subject ? parsed.subject + (parsed.quoteNumber ? " (" + parsed.quoteNumber + ")" : "") :
      (parsed.quoteNumber ? "הצעת מחיר " + parsed.quoteNumber : file.name.replace(/\.pdf$/i, ""));
    var nameIn = h("input", { type: "text", value: baseName });
    var numIn = h("input", { type: "text", value: parsed.quoteNumber || "" });
    var dateIn = h("input", { type: "date", value: parsed.quoteDate || "" });

    append(root, h("div", { class: "card" }, h("div", { class: "form-grid" },
      h("div", { class: "field" }, h("label", { text: "שם הפרויקט" }), nameIn),
      h("div", { class: "field" }, h("label", { text: "לקוח" }), custSel,
        cust.taxId ? h("span", { class: "hint", style: "margin:0", text: "ח.פ " + cust.taxId + (cust.phone ? " · טלפון " + cust.phone : "") }) : null),
      h("div", { class: "field" }, h("label", { text: "מספר הצעת מחיר" }), numIn),
      h("div", { class: "field" }, h("label", { text: "תאריך (ייקבע כתאריך הפרויקט)" }), dateIn)
    )));

    // ---- Items ----
    var rows = (parsed.items || []).map(function (it) { return { title: it.title, amount: it.quantity, price: it.unitPrice }; });
    var tbody = h("tbody");
    var sumEl = h("span");
    function refreshSum() {
      var s = rows.reduce(function (a, r) { return a + num(r.amount) * num(r.price); }, 0);
      sumEl.textContent = fmt(s);
      sumEl.className = parsed.subtotal !== null && parsed.subtotal !== undefined && Math.abs(s - parsed.subtotal) > 0.01 ? "neg" : "";
    }
    function draw() {
      tbody.innerHTML = "";
      rows.forEach(function (r) {
        function inp(key, type) {
          var el = h("input", { type: type, value: r[key], step: type === "number" ? "any" : null, inputmode: type === "number" ? "decimal" : null });
          el.addEventListener("input", function () { r[key] = type === "number" ? num(el.value) : el.value; tot.textContent = fmt(num(r.amount) * num(r.price)); refreshSum(); });
          return el;
        }
        var tot = h("span", { text: fmt(num(r.amount) * num(r.price)) });
        append(tbody, h("tr", {},
          h("td", { "data-label": "פירוט" }, inp("title", "text")),
          h("td", { class: "num", "data-label": "כמות" }, inp("amount", "number")),
          h("td", { class: "num", "data-label": "מחיר ליחידה" }, inp("price", "number")),
          h("td", { class: "num", "data-label": "סה״כ" }, tot),
          h("td", { class: "actions" }, h("button", { class: "btn btn-ghost btn-small btn-danger", type: "button", text: "✕",
            onclick: function () { rows.splice(rows.indexOf(r), 1); draw(); } }))));
      });
      refreshSum();
    }
    draw();
    var totalsNote = parsed.subtotal !== null && parsed.subtotal !== undefined
      ? "בהצעה: לפני מע״מ " + fmt(parsed.subtotal) + (parsed.total !== null ? " · כולל מע״מ " + fmt(parsed.total) : "") + ". ההכנסות נשמרות לפני מע״מ."
      : "";
    append(root, h("div", { class: "card" },
      h("h2", { text: "שורות ההצעה (" + rows.length + ")" }),
      h("div", { class: "table-wrap" }, h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "פירוט" }), h("th", { class: "num", text: "כמות" }), h("th", { class: "num", text: "מחיר ליחידה" }), h("th", { class: "num", text: "סה״כ" }), h("th"))),
        tbody,
        h("tfoot", {}, h("tr", {}, h("td", { colspan: 3, text: "סה״כ שורות" }), h("td", { class: "num", colspan: 2 }, sumEl))))),
      h("button", { class: "btn btn-secondary btn-small add-row", type: "button", text: "+ הוספת שורה",
        onclick: function () { rows.push({ title: "", amount: 1, price: 0 }); draw(); } }),
      totalsNote ? h("p", { class: "hint", text: totalsNote }) : null));

    // ---- Create ----
    var createBtn = h("button", { class: "btn btn-primary", type: "button", text: "יצירת הפרויקט" });
    append(root, h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, createBtn,
      h("a", { class: "btn btn-secondary", href: "#/projects", text: "ביטול" })));
    createBtn.addEventListener("click", async function () {
      var name = nameIn.value.trim();
      if (!name) { nameIn.focus(); return; }
      createBtn.disabled = true; createBtn.textContent = "יוצר…";
      try {
        // Keep project names unique
        var names = {}; existing.forEach(function (p) { names[p.name] = true; });
        var finalName = name, n = 2;
        while (names[finalName]) finalName = name + " (" + (n++) + ")";

        var customerId = null;
        if (custSel.value === "new") {
          var c = await saver.now(function () {
            return q(sb.from("customers").insert({ name: cust.name, tax_id: cust.taxId || "", phone: cust.phone || "" }).select("id").single());
          });
          customerId = c.id;
        } else if (custSel.value) {
          customerId = Number(custSel.value);
          var chosen = customers.filter(function (x) { return x.id === customerId; })[0];
          if (chosen && !chosen.tax_id && cust.taxId) {
            await saver.now(function () { return q(sb.from("customers").update({ tax_id: cust.taxId, phone: cust.phone || "" }).eq("id", customerId)); });
          }
        }
        var newId = await createProject({
          name: finalName, customer_id: customerId, project_date: dateIn.value || null,
          quote_number: numIn.value.trim(), quote_date: dateIn.value || null, quote_subject: parsed.subject || ""
        });
        var lines = rows.filter(function (r) { return String(r.title).trim() || num(r.price); });
        if (lines.length) {
          await saver.now(function () {
            return Promise.all([
              // What the customer pays: the quote's prices
              q(sb.from("project_incomes").insert(lines.map(function (r, i) {
                return { project_id: newId, position: i + 1, title: String(r.title).trim(), amount: num(r.amount), price: num(r.price), description: "" };
              }))),
              // What we buy and install: same items and quantities, cost entered later
              q(sb.from("project_products").insert(lines.map(function (r, i) {
                return { project_id: newId, position: i + 1, title: String(r.title).trim(), amount: num(r.amount), price: 0, sale_price: num(r.price), description: "" };
              })))
            ]);
          });
        }
        // Keep the original PDF with the project
        try {
          var path = newId + "/quote-" + (numIn.value.trim() || "file") + ".pdf";
          await saver.now(async function () {
            var up = await sb.storage.from("quotes").upload(path, file, { contentType: "application/pdf", upsert: true });
            if (up.error) throw up.error;
            return q(sb.from("projects").update({ quote_pdf_path: path }).eq("id", newId));
          });
        } catch (e) { console.warn("PDF upload failed", e); }
        location.hash = "#/project/" + newId;
      } catch (err) {
        createBtn.disabled = false; createBtn.textContent = "יצירת הפרויקט";
      }
    });
  }

  async function openQuotePdf(path) {
    var w = window.open("", "_blank");
    try {
      var res = await sb.storage.from("quotes").createSignedUrl(path, 300);
      if (res.error) throw res.error;
      if (w) w.location = res.data.signedUrl; else location.href = res.data.signedUrl;
    } catch (err) { if (w) w.close(); saver.show("error", errText(err)); }
  }

  // =====================================================================
  // Single project
  // =====================================================================
  async function projectView(id) {
    var res = await Promise.all([
      q(sb.from("projects").select("*").eq("id", id).maybeSingle()),
      q(sb.from("customers").select("id, name").order("name")),
      q(sb.from("project_products").select("*").eq("project_id", id).order("position")),
      q(sb.from("project_other_expenses").select("*").eq("project_id", id).order("position")),
      q(sb.from("project_workers").select("*").eq("project_id", id).order("position")),
      q(sb.from("project_incomes").select("*").eq("project_id", id).order("position")),
      q(sb.from("project_payments").select("*").eq("project_id", id).order("position")),
      q(sb.from("workers").select("id, name, active").order("name")),
      q(sb.from("project_work_days").select("*").eq("project_id", id).order("work_date", { ascending: false }))
    ]);
    var p = res[0];
    if (!p) { page("הפרויקט לא נמצא"); return; }
    var customers = res[1];
    var d = { products: res[2], other: res[3], workers: res[4], incomes: res[5], payments: res[6] };
    var allWorkers = res[7];
    var days = res[8];
    var dayItems = days.length
      ? (await q(sb.from("project_work_day_items").select("*").in("work_day_id", days.map(function (x) { return x.id; }))))
          .filter(function (it) { return it.product_id; })
      : [];
    var dayWorkers = days.length
      ? await q(sb.from("project_work_day_workers").select("*").in("work_day_id", days.map(function (x) { return x.id; })))
      : [];
    var workerById = {}; allWorkers.forEach(function (w) { workerById[w.id] = w; });

    if (me.canSalaries && d.workers.length) {
      var sal = await q(sb.from("project_worker_salaries").select("*").in("project_worker_id", d.workers.map(function (w) { return w.id; })));
      var salBy = {}; sal.forEach(function (s) { salBy[s.project_worker_id] = s.day_salary; });
      d.workers.forEach(function (w) { w.day_salary = num(salBy[w.id]); });
    }

    var ro = !me.canEdit;
    var deleteBtn = me.canEdit ? confirmButton("מחיקת פרויקט", "ללחוץ שוב למחיקה", async function () {
      await saver.now(function () { return q(sb.from("projects").delete().eq("id", id)); });
      location.hash = "#/projects";
    }) : null;
    var root = page(p.name, h("div", { style: "display:flex;gap:8px" },
      h("a", { class: "btn btn-secondary btn-small", href: "#/projects", text: "→ כל הפרויקטים" }), deleteBtn));
    var titleEl = root.querySelector(".page-head h2");

    // ---- Header fields ----
    var quoteIn = h("input", { type: "text", value: p.quote_number || "", readonly: ro });
    quoteIn.addEventListener("input", function () { saveField("projects", id, "quote_number", quoteIn.value.trim()); });
    var pdfLink = h("a", { href: "#", hidden: !p.quote_pdf_path, text: "📄 פתיחת הצעת המחיר",
      onclick: function (e) { e.preventDefault(); openQuotePdf(p.quote_pdf_path); } });
    var pdfAttach = null;
    if (me.canEdit) {
      var pdfFile = h("input", { type: "file", accept: "application/pdf,.pdf", style: "display:none" });
      var pdfAttachText = h("span", { text: p.quote_pdf_path ? "החלפת קובץ" : "צירוף PDF של ההצעה" });
      pdfAttach = h("a", { href: "#", onclick: function (e) { e.preventDefault(); pdfFile.click(); } }, pdfAttachText, pdfFile);
      pdfFile.addEventListener("change", async function () {
        var f = pdfFile.files && pdfFile.files[0]; pdfFile.value = "";
        if (!f) return;
        var path = id + "/quote-" + (quoteIn.value.trim() || "file") + ".pdf";
        await saver.now(async function () {
          var up = await sb.storage.from("quotes").upload(path, f, { contentType: "application/pdf", upsert: true });
          if (up.error) throw up.error;
          return q(sb.from("projects").update({ quote_pdf_path: path }).eq("id", id));
        });
        p.quote_pdf_path = path; pdfLink.hidden = false; pdfAttachText.textContent = "החלפת קובץ";
      });
    }
    var nameIn = h("input", { type: "text", value: p.name, readonly: ro });
    nameIn.addEventListener("input", function () {
      var v = nameIn.value.trim(); if (!v) return;
      titleEl.textContent = v;
      saveField("projects", id, "name", v);
    });
    var invIn = h("input", { type: "text", value: p.invoice_number, readonly: ro });
    invIn.addEventListener("input", function () { saveField("projects", id, "invoice_number", invIn.value); });

    var custSel = h("select", { disabled: ro },
      h("option", { value: "", text: "— ללא לקוח —" }),
      customers.map(function (c) { return h("option", { value: String(c.id), text: c.name }); }));
    custSel.value = p.customer_id ? String(p.customer_id) : "";
    custSel.addEventListener("change", function () {
      saveField("projects", id, "customer_id", custSel.value ? Number(custSel.value) : null);
    });

    var dateIn = h("input", { type: "date", value: p.project_date || "", readonly: ro });
    dateIn.addEventListener("change", function () {
      p.project_date = dateIn.value || null;
      saveField("projects", id, "project_date", p.project_date);
      refreshPayments();
    });

    append(root, h("div", { class: "card" }, h("div", { class: "form-grid" },
      h("div", { class: "field" }, h("label", { text: "שם הפרויקט" }), nameIn),
      h("div", { class: "field" }, h("label", { text: "מספר חשבונית מס" }), invIn),
      h("div", { class: "field" }, h("label", { text: "לקוח" }), custSel,
        me.canEdit ? h("a", { href: "#/customers", class: "hint", text: "ניהול לקוחות" }) : null),
      h("div", { class: "field" }, h("label", { text: "תאריך הפרויקט" }), dateIn),
      h("div", { class: "field" }, h("label", { text: "מספר הצעת מחיר" }), quoteIn,
        h("span", { class: "hint", style: "margin:0;display:flex;gap:10px;flex-wrap:wrap" }, pdfLink, pdfAttach))
    )));

    // ---- Stats ----
    var statDefs = [
      ["products", "הוצאות מוצרים"], ["other", "הוצאות אחרות"]
    ];
    if (me.canSalaries) statDefs.push(["workers", "הוצאות עובדים"], ["expenses", "סה״כ הוצאות"]);
    statDefs.push(["incomes", "סה״כ הכנסות"]);
    if (me.canSalaries) statDefs.push(["profit", "רווח"]);
    statDefs.push(["paid", "סה״כ תשלומים"], ["remaining", "נותר לתשלום"]);
    var statEls = {};
    append(root, h("div", { class: "stats" }, statDefs.map(function (s) {
      statEls[s[0]] = h("div", { class: "value", text: "0" });
      return h("div", { class: "stat" + (s[0] === "profit" || s[0] === "remaining" ? " emph" : "") },
        h("div", { class: "label", text: s[1] }), statEls[s[0]]);
    })));

    var footEls = {};
    function totals() {
      var t = {
        products: d.products.reduce(function (s, r) { return s + num(r.amount) * num(r.price); }, 0),
        other: d.other.reduce(function (s, r) { return s + num(r.amount); }, 0),
        workers: d.workers.reduce(function (s, r) { return s + num(r.day_salary) * num(r.working_days); }, 0),
        incomes: d.incomes.reduce(function (s, r) { return s + num(r.amount) * num(r.price); }, 0),
        paid: d.payments.reduce(function (s, r) { return s + num(r.amount); }, 0),
        days: d.workers.reduce(function (s, r) { return s + num(r.working_days); }, 0)
      };
      t.expenses = t.products + t.other + t.workers;
      t.profit = t.incomes - t.expenses;
      t.remaining = t.incomes - t.paid;
      return t;
    }
    function refreshStats() {
      var t = totals();
      Object.keys(statEls).forEach(function (k) {
        statEls[k].textContent = fmt(t[k]);
        statEls[k].className = "value " + (k === "profit" ? signClass(t.profit) : k === "remaining" ? signClass(t.remaining, true) : "");
      });
      Object.keys(footEls).forEach(function (k) { footEls[k].textContent = fmt(t[k]); });
    }

    // ---- Work days ----
    function doneQty(productId, exceptDayId) {
      return dayItems.reduce(function (s, it) {
        return it.product_id === productId && it.work_day_id !== exceptDayId ? s + num(it.quantity) : s;
      }, 0);
    }
    function progressText(r) {
      var done = doneQty(r.id), planned = num(r.amount);
      if (!done) return planned ? "0 מתוך " + fmt(planned) : "—";
      var pct = planned ? Math.round(done / planned * 100) : 0;
      return fmt(done) + " מתוך " + fmt(planned) + (planned ? " · " + pct + "%" : "");
    }
    var workDays = workDaysCard();
    append(root, workDays);

    // ---- Tables ----
    var grid = h("div", { class: "tables-grid" });
    append(root, grid);

    var productsCard = editableTable({
      title: "הוצאות מוצרים", wide: true, table: "project_products", rows: d.products, projectId: id, foot: "products", footLabel: "סה״כ",
      columns: [
        { key: "title", label: "כותרת", type: "text" },
        { key: "amount", label: "כמות", type: "number" },
        { key: "price", label: "עלות ליחידה", type: "number" },
        { key: "sale_price", label: "מחיר ללקוח ליח׳", type: "number" },
        { label: "עלות כוללת", computed: function (r) { return fmt(num(r.amount) * num(r.price)); } },
        { label: "רווח גולמי", computed: function (r) { return fmt(num(r.amount) * (num(r.sale_price) - num(r.price))); } },
        { label: "בוצע", computed: function (r) { return progressText(r); } },
        { key: "description", label: "תיאור", type: "text" }
      ],
      newRow: function () { return { title: "", amount: 0, price: 0, sale_price: 0, description: "" }; },
      onRowsChanged: function () {
        var ids = {}; d.products.forEach(function (r) { ids[r.id] = true; });
        dayItems = dayItems.filter(function (it) { return ids[it.product_id]; });
        workDays.redraw();
      },
      onCellChanged: function () { workDays.redraw(true); }
    });
    append(grid, productsCard);
    workDays.setLinesCard(productsCard);

    append(grid, editableTable({
      title: "הוצאות אחרות", table: "project_other_expenses", rows: d.other, projectId: id, foot: "other", footLabel: "סה״כ",
      columns: [
        { key: "name", label: "שם", type: "text" },
        { key: "amount", label: "סכום", type: "number" }
      ],
      newRow: function () { return { name: "", amount: 0 }; }
    }));

    var workerCols = [
      { label: "שם העובד", computed: function (r) { return r.name; } },
      { key: "working_days", label: "ימי עבודה", type: "number" }
    ];
    if (me.canSalaries) {
      workerCols.push(
        { key: "day_salary", label: "שכר יומי", type: "number", save: function (r, v) {
          saver.later("pws:" + r.id, function () {
            return q(sb.from("project_worker_salaries").update({ day_salary: v }).eq("project_worker_id", r.id));
          });
        } },
        { label: "עלות", computed: function (r) { return fmt(num(r.day_salary) * num(r.working_days)); } }
      );
    }
    var workersCard = editableTable({
      title: "עובדים", table: "project_workers", rows: d.workers, projectId: id,
      foot: me.canSalaries ? "workers" : "days", footLabel: me.canSalaries ? "סה״כ עלות עובדים" : "סה״כ ימי עבודה",
      columns: workerCols,
      customAdd: workerAdder
    });
    append(grid, workersCard);

    var incomesCard = editableTable({
      title: "הכנסות", wide: true, table: "project_incomes", rows: d.incomes, projectId: id, foot: "incomes", footLabel: "סה״כ",
      columns: [
        { key: "title", label: "כותרת", type: "text" },
        { key: "amount", label: "כמות", type: "number" },
        { key: "price", label: "מחיר ליחידה", type: "number" },
        { label: "מחיר כולל", computed: function (r) { return fmt(num(r.amount) * num(r.price)); } },
        { key: "description", label: "תיאור", type: "text" }
      ],
      newRow: function () { return { title: "", amount: 0, price: 0, description: "" }; }
    });
    append(grid, incomesCard);

    var paymentsCard = editableTable({
      title: "תשלומים", table: "project_payments", rows: d.payments, projectId: id, foot: "paid", footLabel: "סה״כ",
      columns: [
        { key: "amount", label: "סכום", type: "number" },
        { key: "term_days", label: "מועד", type: "select", options: PAYMENT_TERMS.map(function (t) { return { value: t.days, label: t.label }; }) },
        { label: "תאריך לתשלום", computed: function (r) {
          return p.project_date ? fmtDate(addDays(p.project_date, r.term_days)) : "— (קבעו תאריך לפרויקט)";
        } }
      ],
      newRow: function () { return { amount: 0, term_days: 0 }; }
    });
    append(grid, paymentsCard);
    function refreshPayments() { paymentsCard.redraw(); }

    refreshStats();

    // Work days: date, hours, number of workers, notes, and how much of each quote line was done
    function workDaysCard() {
      var card = h("div", { class: "card" });
      var summary = h("p", { class: "hint", style: "margin:0 0 10px" });
      var list = h("div", { class: "day-list" });
      var openIds = {};
      var linesCard = null;
      var addBtn = me.canEdit ? h("button", { class: "btn btn-primary btn-small", type: "button", text: "+ יום עבודה" }) : null;
      append(card, [h("div", { class: "card-head" }, h("h2", { text: "ימי עבודה" }), addBtn), summary, list]);

      if (addBtn) addBtn.addEventListener("click", async function () {
        var row = await saver.now(function () {
          return q(sb.from("project_work_days").insert({ project_id: id, work_date: new Date().toISOString().slice(0, 10), hours: 0, workers_count: 0, notes: "" }).select("*").single());
        });
        days.unshift(row); openIds[row.id] = true; redraw();
      });

      function refreshSummary() {
        var hours = days.reduce(function (s, x) { return s + num(x.hours); }, 0);
        var wd = days.reduce(function (s, x) { return s + num(x.workers_count); }, 0);
        summary.textContent = days.length
          ? days.length + " ימי עבודה · " + fmt(hours) + " שעות · " + fmt(wd) + " ימי-עובד (סך העובדים בכל הימים)"
          : "עדיין לא נרשמו ימי עבודה" + (me.canEdit ? ". לחצו \"+ יום עבודה\" כדי לרשום יום." : ".");
      }
      function dayNames(x) {
        return dayWorkers.filter(function (dw) { return dw.work_day_id === x.id; })
          .map(function (dw) { return workerById[dw.worker_id] ? workerById[dw.worker_id].name : "?"; });
      }
      function dayIncome(x) {
        return dayItems.reduce(function (s, it) {
          if (it.work_day_id !== x.id) return s;
          var pr = d.products.filter(function (r) { return r.id === it.product_id; })[0];
          return s + (pr ? num(it.quantity) * num(pr.sale_price) : 0);
        }, 0);
      }
      function dayLabel(x) {
        var names = dayNames(x);
        var inc = dayIncome(x);
        var wd = x.work_date ? new Date(x.work_date + "T00:00:00Z").toLocaleDateString("he-IL", { weekday: "short", timeZone: "UTC" }) : "";
        return (wd ? wd + " " : "") + (fmtDate(x.work_date) || "ללא תאריך") + " · " + fmt(x.hours) + " שעות · " +
          (names.length ? names.join(", ") : fmt(x.workers_count) + " עובדים") + (inc ? " · הכנסה " + fmt(inc) : "");
      }
      // keepLines: redraw only the days, not the products table (used while typing in it)
      function redraw(keepLines) {
        days.sort(function (a, b) { return (b.work_date || "").localeCompare(a.work_date || "") || b.id - a.id; });
        list.innerHTML = "";
        days.forEach(function (x) { append(list, dayBlock(x)); });
        refreshSummary();
        if (linesCard && keepLines !== true) linesCard.redraw();
      }
      function dayBlock(x) {
        var det = h("details", { class: "day", open: !!openIds[x.id] });
        var sumEl = h("summary", { text: dayLabel(x) });
        det.addEventListener("toggle", function () { openIds[x.id] = det.open; });
        function relabel() { sumEl.textContent = dayLabel(x); refreshSummary(); }
        function field(label, key, type, extra) {
          var props = { type: type, value: type === "number" && !num(x[key]) ? "" : (x[key] || ""),
            placeholder: type === "number" ? "0" : "", readonly: ro, step: type === "number" ? "any" : null,
            inputmode: type === "number" ? "decimal" : null };
          Object.keys(extra || {}).forEach(function (k) { props[k] = extra[k]; });
          var el = h("input", props);
          el.addEventListener(type === "date" ? "change" : "input", function () {
            var v = type === "number" ? num(el.value) : el.value;
            if (key === "workers_count") v = Math.max(0, Math.round(v));
            if (type === "date" && !v) return;
            x[key] = v; saveField("project_work_days", x.id, key, v); relabel();
          });
          return h("div", { class: "field" }, h("label", { text: label }), el);
        }
        var ta = h("textarea", { rows: "2", readonly: ro, placeholder: "מה נעשה, בעיות, דברים לזכור…" });
        ta.value = x.notes || "";
        ta.addEventListener("input", function () { x.notes = ta.value; saveField("project_work_days", x.id, "notes", ta.value); });
        // Who worked that day: one checkbox per worker (active ones, plus anyone already marked)
        var picked = {}; dayWorkers.forEach(function (dw) { if (dw.work_day_id === x.id) picked[dw.worker_id] = true; });
        var choices = allWorkers.filter(function (w) { return w.active || picked[w.id]; });
        var chips = h("div", { class: "chips" }, choices.length ? choices.map(function (w) {
          var cb = h("input", { type: "checkbox", checked: !!picked[w.id], disabled: ro });
          cb.addEventListener("change", async function () {
            var on = cb.checked;
            try {
              if (on) {
                var row = await saver.now(function () {
                  return q(sb.from("project_work_day_workers").insert({ work_day_id: x.id, worker_id: w.id }).select("*").single());
                });
                dayWorkers.push(row);
              } else {
                await saver.now(function () {
                  return q(sb.from("project_work_day_workers").delete().eq("work_day_id", x.id).eq("worker_id", w.id));
                });
                dayWorkers = dayWorkers.filter(function (dw) { return !(dw.work_day_id === x.id && dw.worker_id === w.id); });
              }
              x.workers_count = dayWorkers.filter(function (dw) { return dw.work_day_id === x.id; }).length;
              saveField("project_work_days", x.id, "workers_count", x.workers_count);
              relabel();
            } catch (e) { cb.checked = !on; }
          });
          return h("label", { class: "chip" + (w.active ? "" : " inactive") }, cb, w.name);
        }) : h("span", { class: "hint", text: "אין עובדים ברשימה." + (me.canSalaries ? " אפשר להוסיף במסך \"עובדים ושכר\"." : "") }));
        var body = h("div", { class: "day-body" },
          h("div", { class: "form-grid" },
            field("תאריך", "work_date", "date"),
            field("שעות שהושקעו", "hours", "number")),
          h("div", { class: "field", style: "margin-top:12px" }, h("label", { text: "מי עבד ביום הזה" }), chips),
          h("div", { class: "field", style: "margin-top:12px" }, h("label", { text: "הערות" }), ta));

        // What was done that day, per product line of the project
        var lines = d.products.filter(function (r) { return String(r.title || "").trim() || num(r.amount); });
        var dayTotalEl = null;
        if (lines.length) {
          dayTotalEl = h("span", { text: fmt(dayIncome(x)) });
          var tb = h("tbody");
          lines.forEach(function (r) {
            var existing = dayItems.filter(function (it) { return it.work_day_id === x.id && it.product_id === r.id; })[0];
            var before = doneQty(r.id, x.id);
            var left = h("span");
            var incEl = h("span");
            function refreshLeft(today) {
              var rem = num(r.amount) - before - today;
              left.textContent = fmt(rem);
              left.className = rem < 0 ? "neg" : "";
              incEl.textContent = fmt(today * num(r.sale_price));
              if (dayTotalEl) dayTotalEl.textContent = fmt(dayIncome(x));
            }
            var inp = h("input", { type: "number", step: "any", inputmode: "decimal", min: "0", placeholder: "0", readonly: ro,
              value: existing && num(existing.quantity) ? existing.quantity : "" });
            inp.addEventListener("input", function () {
              var v = Math.max(0, num(inp.value));
              var it = dayItems.filter(function (z) { return z.work_day_id === x.id && z.product_id === r.id; })[0];
              if (it) it.quantity = v; else if (v) dayItems.push({ work_day_id: x.id, product_id: r.id, quantity: v });
              refreshLeft(v); relabel();
              if (linesCard) linesCard.redraw();
              saver.later("wdi:" + x.id + ":" + r.id, function () {
                return v
                  ? q(sb.from("project_work_day_items").upsert({ work_day_id: x.id, product_id: r.id, quantity: v }, { onConflict: "work_day_id,product_id" }))
                  : q(sb.from("project_work_day_items").delete().eq("work_day_id", x.id).eq("product_id", r.id));
              });
            });
            refreshLeft(existing ? num(existing.quantity) : 0);
            append(tb, h("tr", {},
              h("td", { "data-label": "מוצר", text: r.title || "(ללא כותרת)" }),
              h("td", { class: "num", "data-label": "כמות בפרויקט", text: fmt(r.amount) }),
              h("td", { class: "num", "data-label": "בוצע בימים אחרים", text: fmt(before) }),
              h("td", { class: "num", "data-label": "בוצע ביום הזה" }, inp),
              h("td", { class: "num", "data-label": "נשאר" }, left),
              h("td", { class: "num", "data-label": "הכנסה (מחיר ללקוח)" }, incEl)));
          });
          append(body, h("div", { style: "margin-top:12px" },
            h("div", { class: "hint", style: "margin:0 0 4px", text: "מה הוספק ביום הזה: כמה מכל מוצר בפרויקט. \"נשאר\" מחושב מכל ימי העבודה." }),
            h("div", { class: "table-wrap" }, h("table", { class: "stack" },
              h("thead", {}, h("tr", {}, h("th", { text: "מוצר" }), h("th", { class: "num", text: "כמות בפרויקט" }),
                h("th", { class: "num", text: "בוצע בימים אחרים" }), h("th", { class: "num", text: "בוצע ביום הזה" }), h("th", { class: "num", text: "נשאר" }),
                h("th", { class: "num", text: "הכנסה (מחיר ללקוח)" }))),
              tb,
              h("tfoot", {}, h("tr", {}, h("td", { colspan: 5, text: "הכנסה מההספק ביום הזה" }), h("td", { class: "num" }, dayTotalEl)))))));
        } else {
          append(body, h("p", { class: "hint", text: "כדי לסמן מה הוספק, הוסיפו מוצרים לטבלת \"הוצאות מוצרים\" בפרויקט." }));
        }
        if (me.canEdit) {
          append(body, h("div", { style: "margin-top:10px" }, confirmButton("מחיקת יום העבודה", "ללחוץ שוב למחיקה", async function () {
            await saver.now(function () { return q(sb.from("project_work_days").delete().eq("id", x.id)); });
            days.splice(days.indexOf(x), 1);
            dayItems = dayItems.filter(function (it) { return it.work_day_id !== x.id; });
            redraw();
          })));
        }
        append(det, [sumEl, body]);
        return det;
      }
      card.setLinesCard = function (c) { linesCard = c; };
      card.redraw = redraw;
      redraw();
      return card;
    }

    // Picker to add a worker from the managed list
    function workerAdder(rows, redraw) {
      if (!me.canEdit) return null;
      var sel = h("select", { style: "max-width:220px" });
      function fill() {
        sel.innerHTML = "";
        var used = {}; rows.forEach(function (r) { if (r.worker_id) used[r.worker_id] = true; });
        var avail = allWorkers.filter(function (w) { return w.active && !used[w.id]; });
        append(sel, h("option", { value: "", text: avail.length ? "בחירת עובד…" : "כל העובדים כבר בפרויקט" }));
        avail.forEach(function (w) { append(sel, h("option", { value: String(w.id), text: w.name })); });
      }
      fill();
      var btn = h("button", { class: "btn btn-secondary btn-small", type: "button", text: "+ הוספת עובד" });
      btn.addEventListener("click", async function () {
        var wid = Number(sel.value); if (!wid) return;
        var w = allWorkers.filter(function (x) { return x.id === wid; })[0];
        var row = await saver.now(function () {
          return q(sb.from("project_workers").insert({ project_id: id, worker_id: wid, name: w.name, working_days: 0, position: nextPos(rows) }).select("*").single());
        });
        if (me.canSalaries) {
          var s = await q(sb.from("project_worker_salaries").select("day_salary").eq("project_worker_id", row.id).maybeSingle());
          row.day_salary = s ? num(s.day_salary) : 0;
        }
        rows.push(row); redraw(); fill(); refreshStats();
      });
      return h("div", { class: "add-row", style: "display:flex;gap:8px;flex-wrap:wrap" }, sel, btn,
        me.canSalaries ? h("a", { href: "#/workers", class: "hint", style: "align-self:center", text: "ניהול רשימת העובדים" }) : null);
    }

    // Generic editable table, autosaving each cell
    function editableTable(c) {
      var card = h("div", { class: "card" + (c.wide ? " wide" : "") }, h("h2", { text: c.title }));
      var tbody = h("tbody");
      var headCells = c.columns.map(function (col) {
        return h("th", { class: col.type === "number" || col.computed ? "num" : "", text: col.label });
      });
      if (me.canEdit) headCells.push(h("th", {}));
      footEls[c.foot] = h("span", { text: "0" });
      var table = h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, headCells)),
        tbody,
        h("tfoot", {}, h("tr", {},
          h("td", { colspan: Math.max(1, c.columns.length - 1), text: c.footLabel }),
          h("td", { class: "num", colspan: me.canEdit ? 2 : 1 }, footEls[c.foot]))));

      function redraw() {
        tbody.innerHTML = "";
        if (!c.rows.length) {
          append(tbody, h("tr", {}, h("td", { colspan: c.columns.length + 1, class: "hint", text: "אין שורות" })));
        }
        c.rows.forEach(function (row, idx) {
          var tr = h("tr");
          var computedEls = [];
          c.columns.forEach(function (col) {
            var td = h("td", { "data-label": col.label, class: col.type === "number" || col.computed ? "num" : "" });
            if (col.computed) {
              var span = h("span", { text: col.computed(row), dir: "auto" });
              computedEls.push({ el: span, col: col });
              append(td, span);
            } else if (col.type === "select") {
              var sel = h("select", { disabled: ro }, col.options.map(function (o) { return h("option", { value: String(o.value), text: o.label }); }));
              sel.value = String(row[col.key] === undefined || row[col.key] === null ? col.options[0].value : row[col.key]);
              sel.addEventListener("change", function () {
                row[col.key] = Number(sel.value);
                saveField(c.table, row.id, col.key, row[col.key]);
                update();
              });
              append(td, sel);
            } else {
              var input = h("input", {
                type: col.type === "number" ? "number" : "text",
                inputmode: col.type === "number" ? "decimal" : null,
                step: col.type === "number" ? "any" : null,
                value: row[col.key] === null || row[col.key] === undefined ? "" : (col.type === "number" && num(row[col.key]) === 0 ? "" : row[col.key]),
                placeholder: col.type === "number" ? "0" : "",
                readonly: ro
              });
              input.addEventListener("input", function () {
                var v = col.type === "number" ? num(input.value) : input.value;
                row[col.key] = v;
                if (col.save) col.save(row, v); else saveField(c.table, row.id, col.key, v);
                update();
              });
              append(td, input);
            }
            append(tr, td);
          });
          function update() {
            computedEls.forEach(function (x) { x.el.textContent = x.col.computed(row); });
            refreshStats();
            if (c.onCellChanged) { clearTimeout(c._cellTimer); c._cellTimer = setTimeout(c.onCellChanged, 800); }
          }
          if (me.canEdit) {
            append(tr, h("td", { class: "actions" }, confirmButton("✕", "למחוק?", async function () {
              await saver.now(function () { return q(sb.from(c.table).delete().eq("id", row.id)); });
              c.rows.splice(c.rows.indexOf(row), 1);
              redraw(); refreshStats();
              if (c.onRowsChanged) c.onRowsChanged();
            })));
          }
          append(tbody, tr);
        });
      }
      redraw();
      append(card, h("div", { class: "table-wrap" }, table));

      if (c.customAdd) {
        var adder = c.customAdd(c.rows, redraw);
        if (adder) append(card, adder);
      } else if (me.canEdit) {
        append(card, h("button", { class: "btn btn-secondary btn-small add-row", type: "button", text: "+ הוספת שורה",
          onclick: async function () {
            var r = c.newRow(); r.project_id = c.projectId; r.position = nextPos(c.rows);
            var row = await saver.now(function () { return q(sb.from(c.table).insert(r).select("*").single()); });
            c.rows.push(row); redraw(); refreshStats();
            if (c.onRowsChanged) c.onRowsChanged();
            var inputs = tbody.querySelectorAll("tr:last-child input");
            if (inputs[0]) inputs[0].focus();
          } }));
      }
      card.redraw = redraw;
      return card;
    }
  }

  // =====================================================================
  // Customers
  // =====================================================================
  async function customersView() {
    var data = await loadOverview();
    var root = page("לקוחות");
    var tbody = h("tbody");

    function projectLinks(cid) {
      var list = data.projects.filter(function (p) { return p.customer_id === cid; });
      if (!list.length) return h("span", { class: "hint", text: "—" });
      return h("span", {}, list.map(function (p, i) {
        return [h("a", { href: "#/project/" + p.id, text: p.name }), i < list.length - 1 ? ", " : ""];
      }));
    }
    function draw() {
      tbody.innerHTML = "";
      if (!data.customers.length) append(tbody, h("tr", {}, h("td", { colspan: 5, class: "hint", text: "אין עדיין לקוחות." })));
      data.customers.forEach(function (cu) {
        var input = h("input", { type: "text", value: cu.name, readonly: !me.canEdit });
        input.addEventListener("input", function () {
          var v = input.value.trim(); if (!v) return;
          cu.name = v; saveField("customers", cu.id, "name", v);
        });
        function small(key, label) {
          var el = h("input", { type: "text", value: cu[key] || "", readonly: !me.canEdit, style: "direction:ltr;text-align:right;min-width:110px" });
          el.addEventListener("input", function () { cu[key] = el.value.trim(); saveField("customers", cu.id, key, cu[key]); });
          return h("td", { "data-label": label }, el);
        }
        append(tbody, h("tr", {},
          h("td", { "data-label": "שם הלקוח" }, input),
          small("tax_id", "ח.פ / ת.ז"),
          small("phone", "טלפון"),
          h("td", { "data-label": "פרויקטים" }, projectLinks(cu.id)),
          me.canEdit ? h("td", { class: "actions" }, confirmButton("✕", "למחוק?", async function () {
            await saver.now(function () { return q(sb.from("customers").delete().eq("id", cu.id)); });
            data.customers.splice(data.customers.indexOf(cu), 1);
            data.projects.forEach(function (p) { if (p.customer_id === cu.id) p.customer_id = null; });
            draw();
          })) : null
        ));
      });
    }
    draw();

    var card = h("div", { class: "card" }, h("div", { class: "table-wrap" },
      h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "שם הלקוח" }), h("th", { text: "ח.פ / ת.ז" }), h("th", { text: "טלפון" }), h("th", { text: "פרויקטים" }), me.canEdit ? h("th") : null)),
        tbody)));
    if (me.canEdit) {
      var nameIn = h("input", { type: "text", placeholder: "שם לקוח חדש" });
      var form = h("form", { class: "add-row", style: "display:flex;gap:8px;flex-wrap:wrap" }, nameIn,
        h("button", { class: "btn btn-secondary", type: "submit", text: "+ הוספת לקוח" }));
      form.addEventListener("submit", async function (e) {
        e.preventDefault();
        var v = nameIn.value.trim(); if (!v) return;
        var row = await saver.now(function () { return q(sb.from("customers").insert({ name: v }).select("id, name, tax_id, phone").single()); });
        data.customers.push(row); data.customers.sort(byName); nameIn.value = ""; draw();
      });
      append(card, form);
    }
    append(root, card);
  }

  // =====================================================================
  // Summary by customer
  // =====================================================================
  async function summaryView() {
    var data = await loadOverview();
    var root = page("סיכום לפי לקוח");
    var NONE = "__none__";
    var groups = {};
    data.customers.forEach(function (c) { groups[c.id] = { name: c.name, projects: [] }; });
    data.projects.forEach(function (p) {
      var k = p.customer_id || NONE;
      if (!groups[k]) groups[k] = { name: "ללא לקוח", projects: [] };
      groups[k].projects.push(p);
    });
    var keys = Object.keys(groups).filter(function (k) { return k !== NONE; })
      .sort(function (a, b) { return groups[a].name.localeCompare(groups[b].name, "he"); });
    if (groups[NONE]) keys.push(NONE);

    var cols = [
      { label: "סה״כ הכנסות", f: "total_incomes" },
      { label: "הוצאות מוצרים", f: "total_products" },
      { label: "הוצאות אחרות", f: "total_other" }
    ];
    if (me.canSalaries) cols.push({ label: "סה״כ הוצאות", f: "total_expenses" }, { label: "רווח", f: "profit", sign: true });
    cols.push({ label: "שולם", f: "amount_paid" }, { label: "נותר לתשלום", f: "amount_remaining", sign: true, invert: true });

    var grand = {}; cols.forEach(function (c) { grand[c.f] = 0; });
    var tbody = h("tbody");
    keys.forEach(function (k) {
      var g = groups[k];
      var sums = {}; cols.forEach(function (c) { sums[c.f] = g.projects.reduce(function (s, p) { return s + num(p.t[c.f]); }, 0); grand[c.f] += sums[c.f]; });
      append(tbody, h("tr", {},
        h("td", { "data-label": "לקוח" }, h("strong", { text: g.name })),
        h("td", { "data-label": "פרויקטים" }, g.projects.length ? g.projects.map(function (p, i) {
          return [h("a", { href: "#/project/" + p.id, text: p.name }), i < g.projects.length - 1 ? ", " : ""];
        }) : "—"),
        cols.map(function (c) {
          return h("td", { class: "num " + (c.sign ? signClass(sums[c.f], c.invert) : ""), "data-label": c.label, text: fmt(sums[c.f]) });
        })
      ));
    });
    append(root, h("div", { class: "card" }, h("div", { class: "table-wrap" },
      h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "לקוח" }), h("th", { text: "פרויקטים" }),
          cols.map(function (c) { return h("th", { class: "num", text: c.label }); }))),
        tbody,
        h("tfoot", {}, h("tr", {}, h("td", { colspan: 2, text: "סה״כ" }),
          cols.map(function (c) { return h("td", { class: "num " + (c.sign ? signClass(grand[c.f], c.invert) : ""), "data-label": c.label, text: fmt(grand[c.f]) }); })))
      ))));
  }

  // =====================================================================
  // Monthly summary
  // =====================================================================
  async function monthlyView() {
    var res = await Promise.all([loadOverview(), q(sb.from("project_payments").select("project_id, amount, term_days"))]);
    var data = res[0], payments = res[1];
    var root = page("סיכום חודשי");
    var pById = {}; data.projects.forEach(function (p) { pById[p.id] = p; });

    var months = {}, undated = [];
    function bucket(k) { return months[k] || (months[k] = { income: 0, direct: 0, expenses: 0, due: 0 }); }
    data.projects.forEach(function (p) {
      var k = monthKey(p.project_date);
      if (!k) { if (num(p.t.total_incomes) || num(p.t.total_products) || num(p.t.total_other)) undated.push(p); return; }
      var b = bucket(k);
      b.income += num(p.t.total_incomes);
      b.direct += num(p.t.total_products) + num(p.t.total_other);
      b.expenses += num(p.t.total_expenses);
    });
    payments.forEach(function (pay) {
      var p = pById[pay.project_id];
      if (!p || !p.project_date) return;
      var k = monthKey(addDays(p.project_date, pay.term_days));
      if (k) bucket(k).due += num(pay.amount);
    });

    if (undated.length) {
      append(root, h("div", { class: "notice" }, "לפרויקטים האלה אין תאריך, ולכן הם לא נכללים בפילוח: ",
        undated.map(function (p, i) { return [h("a", { href: "#/project/" + p.id, text: p.name }), i < undated.length - 1 ? ", " : ""]; })));
    }
    var keys = Object.keys(months).sort();
    if (!keys.length) { append(root, h("div", { class: "card" }, h("p", { class: "hint", text: "אין עדיין פרויקטים עם תאריך." }))); return; }

    var cols = [{ label: "הכנסות", f: "income" }];
    if (me.canSalaries) cols.push({ label: "הוצאות", f: "expenses" }, { label: "רווח", f: "profit", sign: true });
    else cols.push({ label: "הוצאות מוצרים ואחרות", f: "direct" });
    cols.push({ label: "לקבל באותו חודש", f: "due" });

    var grand = { income: 0, direct: 0, expenses: 0, due: 0, profit: 0 };
    var tbody = h("tbody");
    keys.forEach(function (k) {
      var b = months[k]; b.profit = b.income - b.expenses;
      Object.keys(grand).forEach(function (f) { grand[f] += b[f]; });
      append(tbody, h("tr", {}, h("td", { "data-label": "חודש" }, h("strong", { text: monthLabel(k) })),
        cols.map(function (c) { return h("td", { class: "num " + (c.sign ? signClass(b[c.f]) : ""), "data-label": c.label, text: fmt(b[c.f]) }); })));
    });
    append(root, h("div", { class: "card" }, h("div", { class: "table-wrap" },
      h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "חודש" }), cols.map(function (c) { return h("th", { class: "num", text: c.label }); }))),
        tbody,
        h("tfoot", {}, h("tr", {}, h("td", { text: "סה״כ" }),
          cols.map(function (c) { return h("td", { class: "num " + (c.sign ? signClass(grand[c.f]) : ""), "data-label": c.label, text: fmt(grand[c.f]) }); })))))));
  }

  // =====================================================================
  // Workers and default salaries (admin / manager)
  // =====================================================================
  async function workersView() {
    var res = await Promise.all([
      q(sb.from("workers").select("id, name, active, phone, notes").order("name")),
      q(sb.from("worker_salaries").select("worker_id, default_day_salary"))
    ]);
    var workers = res[0];
    var salBy = {}; res[1].forEach(function (s) { salBy[s.worker_id] = s.default_day_salary; });
    var root = page("עובדים ושכר");
    append(root, h("p", { class: "hint", style: "margin-top:-8px;margin-bottom:16px",
      text: "כל שדה נשמר מיד. שינוי שם מתעדכן בכל הפרויקטים וימי העבודה. השכר היומי הוא ברירת המחדל לפרויקטים חדשים, ושינוי שלו לא משנה פרויקטים קיימים. רק אדמין ומנהל רואים את המסך הזה." }));
    var tbody = h("tbody");
    function draw() {
      tbody.innerHTML = "";
      workers.forEach(function (w) {
        var nameIn = h("input", { type: "text", value: w.name });
        nameIn.addEventListener("input", function () { var v = nameIn.value.trim(); if (v) { w.name = v; saveField("workers", w.id, "name", v); } });
        var salIn = h("input", { type: "number", inputmode: "decimal", step: "any", value: num(salBy[w.id]) || "" , placeholder: "0" });
        salIn.addEventListener("input", function () {
          var v = num(salIn.value);
          saver.later("ws:" + w.id, function () { return q(sb.from("worker_salaries").update({ default_day_salary: v }).eq("worker_id", w.id)); });
        });
        var act = h("input", { type: "checkbox", checked: w.active, style: "width:auto;min-height:0" });
        act.addEventListener("change", function () { w.active = act.checked; saveField("workers", w.id, "active", act.checked); });
        function textCell(key, label, ltr) {
          var el = h("input", { type: ltr ? "tel" : "text", value: w[key] || "", style: ltr ? "direction:ltr;text-align:right" : null });
          el.addEventListener("input", function () { w[key] = el.value; saveField("workers", w.id, key, el.value.trim()); });
          return h("td", { "data-label": label }, el);
        }
        append(tbody, h("tr", {},
          h("td", { "data-label": "שם" }, nameIn),
          textCell("phone", "טלפון", true),
          h("td", { class: "num", "data-label": "שכר יומי (ברירת מחדל)" }, salIn),
          textCell("notes", "הערות"),
          h("td", { "data-label": "פעיל" }, h("label", { style: "display:flex;gap:6px;align-items:center" }, act, "פעיל"))
        ));
      });
    }
    draw();
    var nameNew = h("input", { type: "text", placeholder: "שם עובד חדש" });
    var salNew = h("input", { type: "number", inputmode: "decimal", step: "any", placeholder: "שכר יומי", style: "max-width:140px" });
    var form = h("form", { class: "add-row", style: "display:flex;gap:8px;flex-wrap:wrap" }, nameNew, salNew,
      h("button", { class: "btn btn-secondary", type: "submit", text: "+ הוספת עובד" }));
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var v = nameNew.value.trim(); if (!v) return;
      var row = await saver.now(function () { return q(sb.from("workers").insert({ name: v }).select("id, name, active, phone, notes").single()); });
      var s = num(salNew.value);
      if (s) await saver.now(function () { return q(sb.from("worker_salaries").update({ default_day_salary: s }).eq("worker_id", row.id)); });
      salBy[row.id] = s; workers.push(row); workers.sort(byName);
      nameNew.value = ""; salNew.value = ""; draw();
    });
    append(root, h("div", { class: "card" }, h("div", { class: "table-wrap" },
      h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "שם" }), h("th", { text: "טלפון" }), h("th", { class: "num", text: "שכר יומי (ברירת מחדל)" }), h("th", { text: "הערות" }), h("th", { text: "פעיל" }))),
        tbody)), form,
      h("p", { class: "hint", text: "עובד לא פעיל לא יופיע ברשימת הבחירה בפרויקטים חדשים, אבל נשאר בפרויקטים הישנים." })));
  }

  // =====================================================================
  // Daily report for one worker: what was done, and the income it produced
  // =====================================================================
  async function reportView() {
    var params = new URLSearchParams((location.hash.split("?")[1]) || "");
    var res = await Promise.all([
      q(sb.from("workers").select("id, name, active").order("name")),
      me.canSalaries ? q(sb.from("worker_salaries").select("worker_id, default_day_salary")) : Promise.resolve([])
    ]);
    var workers = res[0];
    var salBy = {}; res[1].forEach(function (x) { salBy[x.worker_id] = num(x.default_day_salary); });
    var nameById = {}; workers.forEach(function (w) { nameById[w.id] = w.name; });

    var root = page("דוח עובד יומי");
    var dateIn = h("input", { type: "date", value: params.get("date") || new Date().toISOString().slice(0, 10) });
    var workerSel = h("select", {}, h("option", { value: "", text: "בחירת עובד…" }),
      workers.map(function (w) { return h("option", { value: String(w.id), text: w.name + (w.active ? "" : " (לא פעיל)") }); }));
    if (params.get("worker")) workerSel.value = params.get("worker");
    var printBtn = h("button", { class: "btn btn-secondary", type: "button", text: "🖨️ הדפסה / PDF", onclick: function () { window.print(); } });
    append(root, h("div", { class: "card no-print" }, h("div", { class: "form-grid" },
      h("div", { class: "field" }, h("label", { text: "תאריך" }), dateIn),
      h("div", { class: "field" }, h("label", { text: "עובד" }), workerSel),
      h("div", { class: "field", style: "justify-content:flex-end" }, printBtn))));
    var out = h("div", { class: "report" });
    append(root, out);

    async function run() {
      var wid = Number(workerSel.value), date = dateIn.value;
      history.replaceState(null, "", "#/report?date=" + date + (wid ? "&worker=" + wid : ""));
      out.innerHTML = "";
      if (!wid || !date) { append(out, h("div", { class: "card" }, h("p", { class: "hint", text: "בחרו תאריך ועובד כדי להפיק את הדוח." }))); printBtn.disabled = true; return; }
      append(out, h("p", { class: "hint", text: "טוען…" }));

      var dayRows = await q(sb.from("project_work_days").select("id, project_id, hours, notes, workers_count").eq("work_date", date));
      var dayIds = dayRows.map(function (x) { return x.id; });
      var dws = dayIds.length ? await q(sb.from("project_work_day_workers").select("work_day_id, worker_id").in("work_day_id", dayIds)) : [];
      var mine = dayRows.filter(function (x) { return dws.some(function (dw) { return dw.work_day_id === x.id && dw.worker_id === wid; }); });
      out.innerHTML = "";
      var title = h("div", { class: "report-head" },
        h("h2", { text: "דוח עבודה: " + nameById[wid] }),
        h("div", { class: "hint", text: new Date(date + "T00:00:00Z").toLocaleDateString("he-IL", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }) }));
      append(out, title);
      if (!mine.length) {
        printBtn.disabled = true;
        append(out, h("div", { class: "card" }, h("p", { class: "hint", text: "לא נרשם יום עבודה של " + nameById[wid] + " בתאריך הזה. העובד צריך להיות מסומן ב\"מי עבד ביום הזה\" ביום העבודה של הפרויקט." })));
        return;
      }
      printBtn.disabled = false;
      var mineIds = mine.map(function (x) { return x.id; });
      var projIds = mine.map(function (x) { return x.project_id; });
      var r2 = await Promise.all([
        q(sb.from("project_work_day_items").select("work_day_id, product_id, quantity").in("work_day_id", mineIds)),
        q(sb.from("projects").select("id, name, customer_id, quote_number").in("id", projIds)),
        q(sb.from("project_products").select("id, project_id, title, sale_price, position").in("project_id", projIds)),
        q(sb.from("customers").select("id, name"))
      ]);
      var items = r2[0].filter(function (it) { return it.product_id; });
      var projById = {}; r2[1].forEach(function (p) { projById[p.id] = p; });
      var prodById = {}; r2[2].forEach(function (p) { prodById[p.id] = p; });
      var custById = {}; r2[3].forEach(function (c) { custById[c.id] = c.name; });

      var totalTeam = 0, totalShare = 0;
      var sections = mine.map(function (day) {
        var p = projById[day.project_id] || { name: "?" };
        var team = dws.filter(function (dw) { return dw.work_day_id === day.id; }).map(function (dw) { return dw.worker_id; });
        var others = team.filter(function (x) { return x !== wid; }).map(function (x) { return nameById[x] || "?"; });
        var n = Math.max(team.length, 1);
        var lines = items.filter(function (it) { return it.work_day_id === day.id && num(it.quantity) > 0; })
          .map(function (it) { var pr = prodById[it.product_id] || {}; return { title: pr.title || "?", pos: pr.position || 0, qty: num(it.quantity), price: num(pr.sale_price) }; })
          .sort(function (a, b) { return a.pos - b.pos; });
        var teamIncome = lines.reduce(function (s, l) { return s + l.qty * l.price; }, 0);
        var share = teamIncome / n;
        totalTeam += teamIncome; totalShare += share;
        var missingPrice = lines.some(function (l) { return !l.price; });
        return h("div", { class: "card report-section" },
          h("div", { class: "card-head" },
            h("h2", {}, h("a", { href: "#/project/" + day.project_id, text: p.name })),
            h("span", { class: "hint", style: "margin:0", text: (p.customer_id && custById[p.customer_id] ? custById[p.customer_id] : "") + (p.quote_number ? " · הצעת מחיר " + p.quote_number : "") })),
          h("p", { class: others.length ? "team-note" : "hint", style: "margin:0 0 10px",
            text: others.length ? "👥 עבד יחד עם: " + others.join(", ") + ". ההכנסה מחולקת שווה בין " + n + " העובדים." : "עבד לבד בפרויקט הזה." }),
          lines.length ? h("div", { class: "table-wrap" }, h("table", { class: "stack" },
            h("thead", {}, h("tr", {}, h("th", { text: "מה הוספק" }), h("th", { class: "num", text: "כמות" }), h("th", { class: "num", text: "מחיר ללקוח ליח׳" }), h("th", { class: "num", text: "הכנסה" }))),
            h("tbody", {}, lines.map(function (l) {
              return h("tr", {}, h("td", { "data-label": "מה הוספק", text: l.title }), h("td", { class: "num", "data-label": "כמות", text: fmt(l.qty) }),
                h("td", { class: "num", "data-label": "מחיר ללקוח ליח׳", text: l.price ? fmt(l.price) : "—" }), h("td", { class: "num", "data-label": "הכנסה", text: fmt(l.qty * l.price) }));
            })),
            h("tfoot", {},
              h("tr", {}, h("td", { colspan: 3, text: others.length ? "הכנסת הצוות בפרויקט" : "הכנסה מהפרויקט" }), h("td", { class: "num", text: fmt(teamIncome) })),
              others.length ? h("tr", {}, h("td", { colspan: 3, text: "החלק של " + nameById[wid] + " (1/" + n + ")" }), h("td", { class: "num", text: fmt(share) })) : null)))
            : h("p", { class: "hint", text: "לא סומן הספק ביום הזה בפרויקט." }),
          missingPrice ? h("p", { class: "hint", text: "לחלק מהמוצרים אין \"מחיר ללקוח\", ולכן הם לא נספרים בהכנסה. אפשר להשלים בטבלת הוצאות המוצרים של הפרויקט." }) : null,
          day.hours ? h("p", { class: "hint", text: "שעות שנרשמו לפרויקט ביום הזה: " + fmt(day.hours) }) : null,
          day.notes ? h("p", { class: "report-notes", text: "הערות: " + day.notes }) : null);
      });

      var stats = [["פרויקטים ביום", String(mine.length)], ["הכנסת הצוותים", fmt(totalTeam)], ["ההכנסה של " + nameById[wid], fmt(totalShare)]];
      if (me.canSalaries) {
        var sal = salBy[wid] || 0;
        stats.push(["שכר יומי", fmt(sal)], ["הכנסה פחות שכר", fmt(totalShare - sal)]);
      }
      append(out, h("div", { class: "stats" }, stats.map(function (st, i) {
        var neg = me.canSalaries && i === 4 && totalShare - salBy[wid] < 0;
        return h("div", { class: "stat" + (i === 2 ? " emph" : "") }, h("div", { class: "label", text: st[0] }),
          h("div", { class: "value" + (neg ? " neg" : ""), text: st[1] }));
      })));
      append(out, sections);
    }
    dateIn.addEventListener("change", run);
    workerSel.addEventListener("change", run);
    await run();
  }

  // =====================================================================
  // Users (admin)
  // =====================================================================
  async function usersView() {
    var users = await q(sb.from("allowed_users").select("email, role, added_at").order("added_at"));
    var root = page("משתמשים מורשים");
    append(root, h("div", { class: "card" },
      h("h2", { text: "מה כל תפקיד רואה" }),
      h("ul", { class: "hint", style: "margin:0;padding-inline-start:18px" },
        h("li", { text: "אדמין: הכול, כולל ניהול המשתמשים במסך הזה." }),
        h("li", { text: "מנהל: הכול, כולל שכר ורווח, בלי ניהול משתמשים." }),
        h("li", { text: "עובד: עורך פרויקטים ולקוחות. לא רואה שכר, עלות עובדים, סך הוצאות ורווח." }),
        h("li", { text: "צופה: כמו עובד, בקריאה בלבד." }))));

    var tbody = h("tbody");
    function roleSelect(value, disabled) {
      var s = h("select", { disabled: disabled }, Object.keys(ROLE_LABELS).map(function (r) { return h("option", { value: r, text: ROLE_LABELS[r] }); }));
      s.value = value; return s;
    }
    function draw() {
      tbody.innerHTML = "";
      users.forEach(function (u) {
        var self = u.email === me.email;
        var sel = roleSelect(u.role, self);
        sel.addEventListener("change", function () {
          u.role = sel.value;
          saver.later("au:" + u.email, function () { return q(sb.from("allowed_users").update({ role: u.role }).eq("email", u.email)); });
        });
        append(tbody, h("tr", {},
          h("td", { "data-label": "מייל", style: "direction:ltr;text-align:right" }, u.email, self ? h("span", { class: "hint", text: " (את/ה)" }) : null),
          h("td", { "data-label": "תפקיד" }, sel),
          h("td", { class: "actions" }, self ? null : confirmButton("הסרה", "ללחוץ שוב להסרה", async function () {
            await saver.now(function () { return q(sb.from("allowed_users").delete().eq("email", u.email)); });
            users.splice(users.indexOf(u), 1); draw();
          }))
        ));
      });
    }
    draw();
    var emailIn = h("input", { type: "email", placeholder: "name@gmail.com", required: true, style: "direction:ltr" });
    var roleIn = roleSelect("staff", false); roleIn.style.maxWidth = "140px";
    var form = h("form", { class: "add-row", style: "display:flex;gap:8px;flex-wrap:wrap" }, emailIn, roleIn,
      h("button", { class: "btn btn-primary", type: "submit", text: "+ הוספת משתמש" }));
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var v = emailIn.value.trim().toLowerCase(); if (!v) return;
      var row = await saver.now(function () { return q(sb.from("allowed_users").insert({ email: v, role: roleIn.value }).select("email, role, added_at").single()); });
      users.push(row); emailIn.value = ""; draw();
    });
    append(root, h("div", { class: "card" }, h("h2", { text: "רשימת המורשים" }),
      h("div", { class: "table-wrap" }, h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", { text: "מייל" }), h("th", { text: "תפקיד" }), h("th"))), tbody)),
      form,
      h("p", { class: "hint", text: "המשתמש נכנס עם חשבון Google של המייל הזה. אפשר להוסיף כל כתובת Gmail." })));
  }

  start();
})();
