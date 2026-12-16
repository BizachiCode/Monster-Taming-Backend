// src/modules/admin/panel/ui/skeleton.ts
//
// Loading feedback for every operator page, without touching the pages:
//
//   * ADMIN_UI_PROGRESS_JS — runs BEFORE the client core: wraps window.fetch
//     to count requests in flight and drives a thin progress bar at the top
//     of the viewport (shown only when a request takes > 160 ms, so the 5 s
//     pollers never blink it). Publishes window.__adminLoad for the filler.
//   * ADMIN_UI_SKELETON_JS — runs AFTER the core/widgets: on DOMContentLoaded
//     (after the i18n swap) it fills containers that are still waiting for
//     data with shimmer placeholders:
//        .kpis:empty                      -> 5 KPI tiles
//        .chart:empty                     -> bar-chart block
//        .stats:empty                     -> 4 stat chips
//        .card > .bd.tight:empty          -> table block
//        tbody with one "Loading…" td     -> 5 rows x N columns
//        h2 "Loading…" (page heroes)      -> title bar (+ .meta lines)
//     The first innerHTML/textContent a page writes replaces the
//     placeholders (a MutationObserver also drops leftovers next to appended
//     content and clears aria-busy). Fallback: once the network has been idle
//     for a while after sign-in, VISIBLE placeholders nobody filled are
//     restored to the original markup (2.5 s for empty hosts, 12 s for
//     "Loading…" ones); hidden ones (inactive tabs) wait until shown.
//   * ADMIN_UI_SKELETON_CSS — shimmer + progress bar styles (tokens
//     --sk-base / --sk-hi come from AdminUiStyles). Honors
//     prefers-reduced-motion (static placeholders, no bar animation).
//
// NOTE: TS template strings — no backticks / dollar-brace in the client code,
// every backslash doubled, no multi-line strings (compactJs keeps lines).

export const ADMIN_UI_SKELETON_CSS = /* css */ `
.sk {
  display: block; border-radius: 6px;
  background-color: var(--sk-base);
  background-image: linear-gradient(90deg, transparent 0%, var(--sk-hi) 50%, transparent 100%);
  background-size: 200% 100%; background-repeat: no-repeat; background-position: 150% 0;
  animation: sk-shimmer 1.5s ease-in-out infinite;
}
@keyframes sk-shimmer { 0% { background-position: 150% 0; } 100% { background-position: -50% 0; } }
.sk-line { height: 12px; margin: 8px 0; }
.sk-thin { height: 10px; margin: 6px 0; }
.sk-block { height: 180px; }
.sk-val { height: 28px; margin: 10px 0 8px; border-radius: 8px; }
.sk-title { display: inline-block; vertical-align: middle; width: 260px; max-width: 70vw; height: 22px; border-radius: 8px; }
.kpi.sk-kpi { pointer-events: none; gap: 0; }
.kpi.sk-kpi .sk-line:first-child { margin-top: 2px; }
/* Chart placeholder (Admin.chart.skeleton and the filler both emit .chart > .sk): faux axis + bars. */
.chart > .sk:only-child {
  position: relative; min-height: 120px; border-radius: 0; animation: none;
  background-color: transparent;
  background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 47px, var(--grid) 47px, var(--grid) 48px);
  background-size: auto; background-position: 0 6px; background-repeat: repeat;
}
.chart > .sk:only-child::before {
  content: ""; position: absolute; left: 0; top: 2px; bottom: 26px; width: 26px; border-radius: 3px;
  background: repeating-linear-gradient(to bottom, var(--sk-base) 0, var(--sk-base) 9px, transparent 9px, transparent 48px);
}
.chart > .sk:only-child::after {
  content: ""; position: absolute; left: 42px; right: 4px; top: 10px; bottom: 24px;
  background:
    linear-gradient(var(--axis), var(--axis)) 0 100% / 100% 1px no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 1% 100% / 4.6% 38% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 10% 100% / 4.6% 62% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 19% 100% / 4.6% 46% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 28% 100% / 4.6% 74% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 37% 100% / 4.6% 56% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 46% 100% / 4.6% 68% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 55% 100% / 4.6% 88% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 64% 100% / 4.6% 60% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 73% 100% / 4.6% 72% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 82% 100% / 4.6% 50% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 91% 100% / 4.6% 82% no-repeat,
    linear-gradient(var(--sk-base), var(--sk-base)) 99% 100% / 4.6% 64% no-repeat;
  animation: sk-pulse 1.4s ease-in-out infinite alternate;
}
@keyframes sk-pulse { from { opacity: 1; } to { opacity: .45; } }
.stat.sk-stat { pointer-events: none; }
.stat.sk-stat .sk { margin: 4px 0; }
.sk-table .sk-th, .sk-table .sk-tr { display: grid; grid-template-columns: minmax(0, 2fr) repeat(3, minmax(0, 1fr)); gap: 24px; align-items: center; padding: 13px 16px; border-bottom: 1px solid var(--border-soft); }
.sk-table .sk-th { background: var(--surface-2); border-bottom-color: var(--border); padding: 14px 16px; }
.sk-table .sk-th .sk { height: 9px; margin: 0; }
.sk-table .sk-tr .sk { margin: 0; }
.sk-table .sk-tr:last-child { border-bottom: none; }
.card > .bd.tight:first-child > .sk-table .sk-th { border-radius: calc(var(--radius-lg) - 1px) calc(var(--radius-lg) - 1px) 0 0; }
tr.sk-row td { padding: 14px 16px; }
tr.sk-row td .sk { margin: 0; }
.tbl tbody tr.sk-row:hover td { background: transparent; }
[aria-busy="true"] { cursor: progress; }

#nprog {
  position: fixed; top: 0; left: 0; z-index: 170; width: 0; height: 3px; opacity: 0; pointer-events: none;
  background: linear-gradient(90deg, #1f3bb3 0%, #3a7bea 60%, #52cdff 100%);
  box-shadow: 0 0 10px rgba(82, 205, 255, .55), 0 0 4px rgba(31, 59, 179, .5);
  border-radius: 0 3px 3px 0;
}
#nprog::after { content: ""; position: absolute; right: 0; top: 0; width: 90px; height: 100%; background: linear-gradient(90deg, rgba(255, 255, 255, 0), rgba(255, 255, 255, .75)); border-radius: 0 3px 3px 0; }
#nprog.on { opacity: 1; width: 82%; transition: width 7s cubic-bezier(.08, .7, .15, 1), opacity .15s ease; }
#nprog.done { opacity: 0; width: 100%; transition: width .2s ease, opacity .35s ease .18s; }

@media (prefers-reduced-motion: reduce) {
  .sk { animation: none; background-image: none; }
  .chart > .sk:only-child::after { animation: none; opacity: .8; }
  #nprog.on { width: 100%; transition: none; }
  #nprog::after { display: none; }
}
`;

/** Fetch counter + top progress bar. Must run before the core (its icon manifest fetch starts at load). */
export const ADMIN_UI_PROGRESS_JS = /* js */ `
(function () {
  var inflight = 0, bar = null, shown = false, showTimer = null, hideTimer = null;
  var hooks = { start: [], idle: [] };
  function fire(list) { for (var i = 0; i < list.length; i++) { try { list[i](); } catch (_) {} } }
  function barEl() {
    if (bar) return bar;
    if (!document.body) return null;
    bar = document.createElement("div");
    bar.id = "nprog";
    bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(bar);
    return bar;
  }
  function show() {
    showTimer = null;
    var b = barEl();
    if (!b) return;
    clearTimeout(hideTimer);
    b.classList.remove("done", "on");
    void b.offsetWidth;
    b.classList.add("on");
    shown = true;
  }
  function finish() {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    if (!shown || !bar) return;
    shown = false;
    bar.classList.remove("on");
    bar.classList.add("done");
    hideTimer = setTimeout(function () { if (bar && !shown) bar.classList.remove("done"); }, 650);
  }
  function begin() {
    inflight++;
    fire(hooks.start);
    if (!shown && !showTimer) showTimer = setTimeout(show, 160);
  }
  function end() {
    inflight = Math.max(0, inflight - 1);
    if (inflight === 0) { finish(); fire(hooks.idle); }
  }
  var nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function () {
      begin();
      var p;
      try { p = nativeFetch.apply(window, arguments); } catch (e) { end(); throw e; }
      return Promise.resolve(p).then(function (r) { end(); return r; }, function (e) { end(); throw e; });
    };
  }
  window.__adminLoad = {
    inflight: function () { return inflight; },
    onStart: function (fn) { hooks.start.push(fn); },
    onIdle: function (fn) { hooks.idle.push(fn); },
  };
})();
`;

/** Placeholder filler. Runs after the core + widgets, before the page script. */
export const ADMIN_UI_SKELETON_JS = /* js */ `
(function () {
  var LOADING = /^(loading|carregando)\\s*(…|\\.{3})?$/i;
  var WIDTHS = [72, 46, 60, 34, 54, 66, 40, 58];
  var hosts = [];
  var settleTimers = [];
  var mo = typeof MutationObserver === "function" ? new MutationObserver(onMutations) : null;
  var load = window.__adminLoad || null;

  function isLoading(el) { return LOADING.test(String(el.textContent || "").trim()); }
  function sk(cls, style) { return '<span class="sk' + (cls ? " " + cls : "") + '"' + (style ? ' style="' + style + '"' : "") + "></span>"; }
  function kpiTiles(n) {
    var h = "";
    for (var i = 0; i < n; i++) {
      h += '<div class="kpi sk-kpi skx" aria-hidden="true">' + sk("sk-line", "width:" + (44 + (i * 13) % 30) + "%") +
        sk("sk-val", "width:" + (50 + (i * 17) % 30) + "%") + sk("sk-thin", "width:" + (32 + (i * 11) % 28) + "%") + "</div>";
    }
    return h;
  }
  // Same markup as Admin.chart.skeleton, so both placeholders look alike.
  function chartBlock(height) { return '<span class="sk skx" aria-hidden="true" style="height:' + height + 'px"></span>'; }
  function statTiles(n) {
    var h = "";
    for (var i = 0; i < n; i++) h += '<div class="stat sk-stat skx" aria-hidden="true">' + sk("sk-thin", "width:" + (48 + (i * 9) % 24) + "%") + sk("", "height:16px;width:" + (60 + (i * 13) % 30) + "%") + "</div>";
    return h;
  }
  function tableBlock(n) {
    var h = '<div class="sk-table skx" aria-hidden="true"><div class="sk-th">' + sk("", "width:40%") + sk("", "width:55%") + sk("", "width:50%") + sk("", "width:45%") + "</div>";
    for (var r = 0; r < n; r++) {
      h += '<div class="sk-tr">';
      for (var c = 0; c < 4; c++) h += sk("sk-line", "width:" + WIDTHS[(r + c * 3) % WIDTHS.length] + "%");
      h += "</div>";
    }
    return h + "</div>";
  }
  function tableRows(cols, n) {
    var h = "";
    for (var r = 0; r < n; r++) {
      h += '<tr class="sk-row skx" aria-hidden="true">';
      for (var c = 0; c < cols; c++) h += "<td>" + sk("sk-line", "width:" + WIDTHS[(r + c * 3) % WIDTHS.length] + "%") + "</td>";
      h += "</tr>";
    }
    return h;
  }
  function colsOf(tb) {
    var td = tb.querySelector("td");
    var span = td ? Number(td.getAttribute("colspan")) : 0;
    if (span > 1) return Math.min(span, 8);
    var table = tb.closest ? tb.closest("table") : null;
    var ths = table ? table.querySelectorAll("thead th").length : 0;
    return Math.max(2, Math.min(ths || 4, 8));
  }

  function mark(host, kind, orig) {
    host.setAttribute("data-skx", kind);
    host.setAttribute("aria-busy", "true");
    host.__skOrig = orig;
    hosts.push(host);
    if (mo) mo.observe(host, { childList: true });
  }
  function release(host, restore) {
    var i = hosts.indexOf(host);
    if (i >= 0) hosts.splice(i, 1);
    host.removeAttribute("data-skx");
    host.removeAttribute("aria-busy");
    var orig = host.__skOrig;
    host.__skOrig = undefined;
    if (restore) host.innerHTML = orig || "";
  }
  function skChildren(host) {
    var out = [];
    for (var c = host.firstElementChild; c; c = c.nextElementSibling) if (c.classList.contains("skx")) out.push(c);
    return out;
  }
  function hasRealContent(host) {
    for (var n = host.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1 && !n.classList.contains("skx")) return true;
      if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    }
    return false;
  }
  // A page wrote into the host: drop leftovers and clear the busy state.
  function onMutations(records) {
    records.forEach(function (rec) {
      var host = rec.target;
      if (hosts.indexOf(host) < 0) return;
      var left = skChildren(host);
      if (left.length && hasRealContent(host)) { left.forEach(function (n) { n.remove(); }); left = []; }
      if (!left.length) release(host, false);
    });
  }

  function fill() {
    var root = document.getElementById("page-body") || document.body;
    root.querySelectorAll(".kpis:empty").forEach(function (el) { el.innerHTML = kpiTiles(5); mark(el, "empty", ""); });
    root.querySelectorAll(".chart:empty").forEach(function (el) { el.innerHTML = chartBlock(220); mark(el, "empty", ""); });
    root.querySelectorAll(".stats:empty").forEach(function (el) { el.innerHTML = statTiles(4); mark(el, "empty", ""); });
    root.querySelectorAll(".card > .bd.tight:empty").forEach(function (el) { el.innerHTML = tableBlock(4); mark(el, "empty", ""); });
    root.querySelectorAll("tbody").forEach(function (tb) {
      if (tb.rows.length !== 1 || tb.rows[0].cells.length !== 1) return;
      var cell = tb.rows[0].cells[0];
      if (!cell.classList.contains("empty") || !isLoading(cell)) return;
      var orig = tb.innerHTML;
      tb.innerHTML = tableRows(colsOf(tb), 5);
      mark(tb, "loading", orig);
    });
    root.querySelectorAll("h2").forEach(function (h) {
      if (h.children.length || !isLoading(h)) return;
      var orig = h.innerHTML;
      h.innerHTML = sk("sk-title skx");
      mark(h, "loading", orig);
      var meta = h.parentNode ? h.parentNode.querySelector(".meta") : null;
      if (meta && !meta.firstElementChild && !String(meta.textContent || "").trim()) {
        meta.innerHTML = sk("sk-thin skx", "width:180px") + sk("sk-thin skx", "width:120px");
        mark(meta, "empty", "");
      }
    });
  }

  // Fallback for placeholders nobody filled (hidden tab, failed request).
  function clearSettle() { settleTimers.forEach(clearTimeout); settleTimers = []; }
  function settle(kind) {
    var b = document.body;
    if (!b || (load && load.inflight() > 0) || b.classList.contains("booting") || b.classList.contains("gated")) return;
    hosts.slice().forEach(function (h) {
      if (h.getAttribute("data-skx") !== kind) return;
      if (!h.isConnected) { release(h, false); return; }
      // Hidden (inactive tab, collapsed panel): keep it until it is shown and the next idle check runs.
      if (!h.getClientRects().length) return;
      release(h, true);
      if (kind === "loading" && window.Admin && window.Admin.i18n) { try { window.Admin.i18n(h); } catch (_) {} }
    });
  }
  function scheduleSettle() {
    clearSettle();
    if (!hosts.length) return;
    settleTimers.push(setTimeout(function () { settle("empty"); }, 2500));
    settleTimers.push(setTimeout(function () { settle("loading"); }, 12000));
  }
  if (load) { load.onStart(clearSettle); load.onIdle(scheduleSettle); }

  document.addEventListener("DOMContentLoaded", function () {
    try { fill(); } catch (e) { if (window.console) console.warn("skeleton", e); }
  });
})();
`;
