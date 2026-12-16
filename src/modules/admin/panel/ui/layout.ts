// src/modules/admin/panel/ui/layout.ts
//
// Modular page layout for every operator page, without touching the pages:
// each operator can reorder the cards of a page (drag by the card header),
// collapse / expand them and restore the default. Built on SortableJS (MIT,
// github.com/SortableJS/Sortable) — the minified build is read ONCE from
// node_modules and inlined by the shell (the CSP only allows inline/self
// scripts; pages are cached + gzipped by sendAdminPage). Without the package
// the shell still works: collapse stays, drag is off.
//
// What is managed (generic, no page markup needed):
//   * a "card" = `.card` inside #page-body with a direct `.hd` child, not
//     nested in another card (cards without a header, e.g. the GM player
//     head, stay where they are). `data-lay="off"` opts a card/subtree out;
//     `data-wid="..."` pins its id.
//   * a "box" = the parent element of a managed card (the main flow
//     #page-body, the .g2/.gx/.g3/.g4 grids, column wrappers, tab panels).
//     Cards move inside their box and between boxes of the same scope (the
//     nearest tab panel / ancestor with an id / #page-body), but only boxes
//     and cards that came with the server-rendered page: cards a page script
//     builds later reorder inside their own box only (a re-render could
//     otherwise duplicate a card that was moved away).
//   * KPI rows (.kpis) are NOT cards and stay fixed: pages rebuild them on
//     every poll.
// Ids: card = data-wid, else "id-<element id>", else a slug of the English
// h2 text (data-en once the i18n swapped it); duplicates get -2, -3...
// Box = "main" | "#<id>" | "<anchor>>div.g2~2" (structural path from the
// nearest ancestor with an id). Children are stored as tokens: "c:<wid>" for
// cards, "x:<id|tag.classes>" for anything else (keeps a card's place
// relative to grids/callouts in the main flow).
//
// Persistence — prefs.layout[pathname] = {
//   v: 1, at: <ms>,
//   order: { "<box id>": ["x:...", "c:<wid>", ...] },   // only boxes that differ from the default
//   collapsed: ["<wid>", ...]
// }
//   staff account -> GET/PUT /admin/auth/prefs (read-modify-write, other pref
//                    keys kept; debounced 700 ms; keepalive PUT on pagehide).
//                    localStorage mt_layout_staff is only a first-paint cache.
//   master key    -> prefs is null on the server: localStorage mt_layout_local.
// The cached layout is applied before the page script runs (no jump); the
// server copy is applied as soon as /admin/auth/me answers (event
// "admin:authed" from the core, before the page callbacks). Cards a page
// renders later are adopted by a MutationObserver and laid out on arrival.
//
// NOTE: TS template strings — no backticks / dollar-brace in the client code,
// every backslash doubled, no multi-line strings (compactJs keeps lines).

import fs from "node:fs";
import { createRequire } from "node:module";

/** SortableJS UMD build (license header kept), or "" when the package is missing. */
function loadSortable(): string {
  try {
    const file = createRequire(import.meta.url).resolve("sortablejs/Sortable.min.js");
    const src = fs.readFileSync(file, "utf-8").trim();
    // Inlined verbatim in a <script>: "</script" would end it early and "<!--" changes the parser state.
    if (/<\/script|<!--|<script/i.test(src)) throw new Error("build is not safe to inline");
    return src;
  } catch (err) {
    console.warn(
      `[admin-ui] SortableJS unavailable (${(err as Error).message}): card drag is off, collapse still works.`,
    );
    return "";
  }
}

export const SORTABLE_JS = loadSortable();

export const ADMIN_UI_LAYOUT_CSS = /* css */ `
/* ── Modular layout: card tools, edit mode, drag feedback ───────────── */
/* Tools sit outside the header flex flow (pinned to the first line), so multi-line titles and
   wrapping .hd-actions keep their original layout; the right padding reserves the chevron slot. */
.card.lay-card > .hd.lay-hd { position: relative; padding-right: 50px; transition: padding-left .16s ease, background-color .16s ease; }
.lay-tools { position: absolute; top: 16px; right: 12px; display: inline-flex; align-items: center; }
.lay-col {
  appearance: none; border: none; background: transparent; color: var(--text-3);
  width: 28px; height: 28px; border-radius: 7px; display: inline-grid; place-items: center; cursor: pointer; padding: 0;
  opacity: 0; transition: opacity .15s ease, background-color .15s ease, color .15s ease;
}
.lay-col svg.i { transition: transform .2s cubic-bezier(.2, .8, .2, 1); }
.lay-card:hover .lay-col, .lay-col:focus-visible, .lay-collapsed .lay-col, .lay-editing .lay-col { opacity: 1; }
.lay-col:hover { background: var(--surface-3); color: var(--text); }
.lay-collapsed .lay-col svg.i { transform: rotate(-90deg); }
@media (hover: none) { .lay-col { opacity: .75; } }
.card.lay-collapsed { align-self: start; }
.card.lay-collapsed > :not(.hd) { display: none !important; }
.card.lay-collapsed > .hd { border-bottom-color: transparent; }
.lay-grip {
  position: absolute; left: 11px; top: 15px; width: 22px; height: 30px;
  display: none; place-items: center; border-radius: 7px; color: var(--text-3); cursor: grab;
  transition: background-color .15s ease, color .15s ease;
}
.lay-editing .lay-grip { display: grid; }
.lay-editing .lay-card { border-color: var(--accent-line); transition: border-color .15s ease, box-shadow .15s ease; }
.lay-editing .lay-card:hover { border-color: var(--accent); box-shadow: var(--shadow-md); }
.lay-editing .lay-card > .hd.lay-hd { padding-left: 42px; cursor: grab; user-select: none; background: var(--surface-2); border-radius: calc(var(--radius-lg) - 1px) calc(var(--radius-lg) - 1px) 0 0; }
.lay-editing .lay-card.lay-collapsed > .hd.lay-hd { border-radius: calc(var(--radius-lg) - 1px); }
.lay-editing .lay-card > .hd:hover .lay-grip, .lay-grip:focus-visible { color: var(--accent-text); background: var(--accent-soft); }
.lay-box.lay-empty { display: none; }
.lay-editing .lay-box.lay-empty {
  display: flex; align-items: center; justify-content: center; min-height: 96px; margin-bottom: 24px;
  border: 2px dashed var(--border-strong); border-radius: var(--radius-lg); background: var(--surface-2);
  color: var(--text-3); font-size: 13px; font-weight: 600;
}
.lay-editing .lay-box.lay-empty::before { content: attr(data-lay-empty); }
/* Placeholder left in the list while dragging (the real element). */
.card.lay-ghost {
  border: 2px dashed var(--accent) !important; background: var(--accent-soft) !important; box-shadow: none !important;
  max-height: 160px; overflow: hidden;
}
.card.lay-ghost > * { visibility: hidden; }
/* Floating copy under the pointer. */
.card.lay-fallback {
  opacity: .97 !important; border-color: var(--accent) !important; box-shadow: var(--shadow-lg) !important;
  max-height: 220px; overflow: hidden; cursor: grabbing;
  -webkit-mask-image: linear-gradient(180deg, #000 70%, transparent); mask-image: linear-gradient(180deg, #000 70%, transparent);
}
body.lay-dragging, body.lay-dragging * { cursor: grabbing !important; user-select: none !important; }
body.lay-editing .main { padding-bottom: 128px; }
.lay-edit-btn[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent-text); }

/* Floating editor bar (edit mode only). */
.lay-bar {
  position: fixed; bottom: 22px; left: calc(50% + 126px); z-index: 95;
  display: flex; align-items: center; gap: 12px; width: max-content; max-width: calc(100vw - 32px);
  transform: translateX(-50%); padding: 10px 10px 10px 12px; border-radius: 14px;
  background: var(--side-bg); color: #fff; border: 1px solid rgba(255, 255, 255, .08);
  box-shadow: 0 18px 44px -10px rgba(8, 12, 30, .55), 0 3px 8px rgba(8, 12, 30, .25);
  animation: lay-rise .22s cubic-bezier(.2, .8, .2, 1);
}
.app.collapsed .lay-bar { left: calc(50% + 38px); }
@keyframes lay-rise { from { opacity: 0; translate: 0 12px; } to { opacity: 1; translate: 0 0; } }
.lay-bar-ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; flex: none; background: var(--brand-grad); color: #fff; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .25); }
.lay-bar-txt { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; margin-right: 4px; }
.lay-bar-txt b { font-size: 13.5px; font-weight: 700; white-space: nowrap; }
.lay-bar-txt small { font-size: 12px; color: #aab2cf; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lay-bar-state { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #aab2cf; white-space: nowrap; padding: 0 4px; }
.lay-bar-state:empty { display: none; }
.lay-bar-state::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: #6b7394; flex: none; }
.lay-bar-state.ok::before { background: var(--ok-hi); }
.lay-bar-state.busy::before { background: var(--warn-hi); }
.lay-bar-state.bad { color: #ffb4ad; }
.lay-bar-state.bad::before { background: var(--bad-hi); }
.lay-bar .btn.ghost { color: #d3d8ec; }
.lay-bar .btn.ghost:hover { background: rgba(255, 255, 255, .09); color: #fff; }
.lay-bar :focus-visible { outline-color: var(--accent-2); }
@media (max-width: 1024px) {
  .lay-bar, .app.collapsed .lay-bar { left: 50%; }
}
@media (max-width: 720px) {
  .card.lay-card > .hd.lay-hd { padding-right: 44px; }
  .lay-tools { top: 13px; right: 8px; }
  .lay-grip { top: 12px; left: 8px; }
  .lay-editing .lay-card > .hd.lay-hd { padding-left: 38px; }
  /* Phone: title, save state and the two actions each on their own row. */
  .lay-bar, .app.collapsed .lay-bar { left: 12px; right: 12px; bottom: 12px; width: auto; max-width: none; transform: none; flex-wrap: wrap; gap: 6px 8px; padding: 12px; }
  .lay-bar-txt { flex: 1 1 100%; margin-right: 0; }
  .lay-bar-txt small, .lay-bar-ic { display: none; }
  .lay-bar-state { flex: 1 1 100%; padding: 0 0 4px; white-space: normal; }
  .lay-bar .btn { flex: 1 1 0; }
  .lay-edit-btn > span { display: none; }
}
`;

/** Layout client. Runs after the core + widgets, before the skeleton filler and the page script. */
export const ADMIN_UI_LAYOUT_JS = /* js */ `
(function () {
  var A = window.Admin;
  var body = document.getElementById("page-body");
  if (!A || !body) return;
  var L = A.L;
  var HAS_DRAG = typeof window.Sortable === "function";
  var PATH = (location.pathname.replace(/\\/+$/, "") || "/").slice(0, 120);
  var LS_LOCAL = "mt_layout_local", LS_STAFF = "mt_layout_staff";
  var MAX_PAGES = 30, MAX_BYTES = 20000, SAVE_MS = 700, NEAR_PX = 56;
  var GRIP = '<svg class="i" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="9" cy="5" r="1.8"/><circle cx="15" cy="5" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="19" r="1.8"/><circle cx="15" cy="19" r="1.8"/></svg>';
  var reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var boxes = [], widOwner = {}, booted = false, editing = false, dragging = false;
  var state = { order: {}, collapsed: [] };
  // "staff" = server prefs, "local" = this browser (master key), null = not signed in yet.
  var owner = null, remote = null;
  var dirty = false, saveTimer = null, saving = false, saveAgain = false;

  function $(id) { return document.getElementById(id); }
  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function lsJson(k) { try { var v = localStorage.getItem(k); var o = v ? JSON.parse(v) : null; return isObj(o) ? o : null; } catch (_) { return null; } }
  function lsPut(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }

  // ── identity: cards, boxes, tokens ──
  function headOf(card) {
    for (var c = card.firstElementChild; c; c = c.nextElementSibling) if (c.classList.contains("hd")) return c;
    return null;
  }
  function enText(el) {
    if (el.nodeType === 3) return el.nodeValue;
    if (el.nodeType !== 1 || el.classList.contains("sk") || el.classList.contains("lay-tools")) return "";
    if (el.hasAttribute("data-en")) return el.getAttribute("data-en");
    var s = "";
    for (var n = el.firstChild; n; n = n.nextSibling) s += enText(n);
    return s;
  }
  function slug(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  }
  function eligible(c) {
    if (c.__layCard || c.getAttribute("data-lay") === "off" || !headOf(c)) return false;
    var p = c.parentElement;
    if (!p || !body.contains(p)) return false;
    var up = p.closest(".card, [data-lay='off']");
    return !(up && body.contains(up));
  }
  function cardOf(wid) { var c = widOwner[wid]; return c && c.isConnected && body.contains(c) ? c : null; }
  function sigOf(el) {
    var cls = [];
    for (var i = 0; i < el.classList.length; i++) { var k = el.classList[i]; if (k.indexOf("lay-") !== 0) cls.push(k); }
    cls.sort();
    var key = el.getAttribute("data-panel") || el.getAttribute("data-pane") || "";
    return el.tagName.toLowerCase() + (cls.length ? "." + cls.join(".") : "") + (key ? "=" + key : "");
  }
  function cidOf(el) {
    if (el === body) return "main";
    var parts = [], n = el;
    while (n && n !== body && !n.id) {
      var p = n.parentElement, sig = sigOf(n), i = 0;
      for (var s = p ? p.firstElementChild : null; s && s !== n; s = s.nextElementSibling) if (sigOf(s) === sig) i++;
      parts.unshift(sig + (i ? "~" + (i + 1) : ""));
      n = p;
    }
    return (n && n !== body ? "#" + n.id : "main") + (parts.length ? ">" + parts.join(">") : "");
  }
  // Cards may move between boxes that share a scope: the nearest tab panel, ancestor with an id, or the page.
  function scopeOf(el) {
    for (var n = el; n && n !== body; n = n.parentElement) {
      if (n.hasAttribute("data-panel") || n.hasAttribute("data-pane") || n.getAttribute("role") === "tabpanel") return n;
      if (n !== el && n.id) return n;
    }
    return body;
  }
  function tokenList(box) {
    var out = [], seen = {};
    for (var c = box.firstElementChild; c; c = c.nextElementSibling) {
      if (c.__layCard) { out.push({ t: "c:" + c.__wid, el: c }); continue; }
      var k = c.id ? "#" + c.id : sigOf(c);
      seen[k] = (seen[k] || 0) + 1;
      out.push({ t: "x:" + k + (seen[k] > 1 ? "~" + seen[k] : ""), el: c });
    }
    return out;
  }
  function tokens(box) { return tokenList(box).map(function (x) { return x.t; }); }
  function sameList(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // base order first (only tokens still present), then the rest after their current predecessor.
  function mergeTokens(base, current) {
    var present = {}, inSeq = {}, seq = [], prev = null;
    current.forEach(function (t) { present[t] = true; });
    base.forEach(function (t) { if (present[t] && !inSeq[t]) { inSeq[t] = true; seq.push(t); } });
    current.forEach(function (t) {
      if (inSeq[t]) { prev = t; return; }
      seq.splice(prev === null ? 0 : seq.indexOf(prev) + 1, 0, t);
      inSeq[t] = true; prev = t;
    });
    return seq;
  }

  // ── cards ──
  function setCollapsed(c, on) {
    c.classList.toggle("lay-collapsed", !!on);
    var b = c.__layBtn;
    if (!b) return;
    var t = on ? L("Expand", "Expandir") : L("Collapse", "Recolher");
    b.setAttribute("aria-expanded", String(!on));
    b.setAttribute("aria-label", t);
    b.title = t;
  }
  function moveBy(card, dir) {
    var sib = card;
    do { sib = dir < 0 ? sib.previousElementSibling : sib.nextElementSibling; } while (sib && !sib.__layCard);
    if (!sib) return;
    card.parentElement.insertBefore(card, dir < 0 ? sib : sib.nextElementSibling);
    refreshEmpty();
    markDirty();
    if (card.__layGrip) card.__layGrip.focus();
  }
  function adopt(c) {
    var hd = headOf(c);
    var base = c.getAttribute("data-wid") || (c.id ? "id-" + c.id : "") || slug(enText(hd.querySelector("h2") || hd)) || "card";
    var wid = base, n = 2;
    while (widOwner[wid] && widOwner[wid] !== c && widOwner[wid].isConnected) wid = base + "-" + n++;
    widOwner[wid] = c;
    c.__layCard = true; c.__wid = wid; c.__layStatic = !booted;
    c.setAttribute("data-wid", wid);
    c.classList.add("lay-card");
    hd.classList.add("lay-handle", "lay-hd");
    // Both are absolutely positioned inside the header: they never join its flex layout.
    var tools = document.createElement("span");
    tools.className = "lay-tools";
    tools.innerHTML = '<button type="button" class="lay-col" aria-expanded="true">' + A.svg("chevronDown", 16) + "</button>";
    var grip = document.createElement("span");
    grip.className = "lay-grip";
    grip.setAttribute("role", "button");
    grip.innerHTML = GRIP;
    hd.appendChild(tools);
    hd.appendChild(grip);
    var btn = tools.firstChild;
    c.__layBtn = btn; c.__layGrip = grip;
    grip.setAttribute("tabindex", editing ? "0" : "-1");
    grip.setAttribute("aria-label", L("Move card (arrow keys)", "Mover card (setas)"));
    grip.title = L("Drag to move · arrow keys work too", "Arraste para mover · as setas também funcionam");
    setCollapsed(c, false);
    btn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      setCollapsed(c, !c.classList.contains("lay-collapsed"));
      markDirty();
    });
    grip.addEventListener("keydown", function (ev) {
      if (!editing) return;
      if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") { ev.preventDefault(); moveBy(c, -1); }
      else if (ev.key === "ArrowDown" || ev.key === "ArrowRight") { ev.preventDefault(); moveBy(c, 1); }
    });
  }

  // ── boxes (containers) ──
  function boxOf(el) { return el && el.__layBox && el.__layBox.el === el ? el.__layBox : null; }
  function movable(card, from, to) { return !!(card.__layStatic && from.isStatic && to.isStatic && from.scope === to.scope); }
  function canPut(to, from, dragEl) {
    if (to.el === from.el) return true;
    var a = boxOf(to.el), b = boxOf(from.el);
    return !!(a && b && movable(dragEl, b, a));
  }
  // Only move when the pointer is really near the target (the main flow would otherwise
  // jump a card to its first/last slot while the pointer is over a KPI row), and never
  // into an outer box while the pointer is over a card of an inner box that refused it.
  function nearTarget(ev) {
    var e = ev.originalEvent, r = ev.relatedRect;
    if (ev.related && ev.related !== ev.to && ev.related.parentNode !== ev.to) return false;
    if (!e || !r || typeof e.clientY !== "number") return true;
    return e.clientY >= r.top - NEAR_PX && e.clientY <= r.bottom + NEAR_PX && e.clientX >= r.left - NEAR_PX && e.clientX <= r.right + NEAR_PX;
  }
  function makeSortable(b) {
    return window.Sortable.create(b.el, {
      group: { name: "cb-layout", pull: true, put: canPut },
      draggable: ".lay-card",
      handle: ".lay-handle",
      filter: ".lay-col, .hd-actions, .hd a, .hd input, .hd select, .hd textarea, .hd label, .hd .seg",
      preventOnFilter: false,
      disabled: !editing,
      animation: reduced ? 0 : 180,
      easing: "cubic-bezier(.2, .8, .2, 1)",
      forceFallback: true, fallbackOnBody: true, fallbackTolerance: 4,
      fallbackClass: "lay-fallback", ghostClass: "lay-ghost", chosenClass: "lay-chosen", dragClass: "lay-drag",
      delay: 160, delayOnTouchOnly: true, touchStartThreshold: 5,
      swapThreshold: 0.65, emptyInsertThreshold: 24,
      scroll: true, scrollSensitivity: 90, scrollSpeed: 16, bubbleScroll: true,
      onMove: nearTarget,
      onStart: function () { dragging = true; document.body.classList.add("lay-dragging"); },
      onChange: function () { refreshEmpty(); },
      onEnd: function (ev) {
        dragging = false;
        document.body.classList.remove("lay-dragging");
        refreshEmpty();
        if (ev.from !== ev.to || ev.oldIndex !== ev.newIndex) markDirty();
      },
    });
  }
  function ensureBox(el) {
    var b = boxOf(el);
    if (b) return b;
    var cid = cidOf(el), k = cid, n = 2;
    while (boxes.some(function (x) { return x.cid === k && x.el.isConnected; })) k = cid + "~" + n++;
    b = { el: el, cid: k, isStatic: !booted, scope: scopeOf(el), def: [], sortable: null };
    el.__layBox = b;
    el.classList.add("lay-box");
    if (el !== body) el.setAttribute("data-lay-empty", L("Drop a card here", "Solte um card aqui"));
    if (HAS_DRAG) { try { b.sortable = makeSortable(b); } catch (e) { if (window.console) console.warn("layout", e); } }
    boxes.push(b);
    return b;
  }
  function pruneBoxes() {
    boxes = boxes.filter(function (b) {
      if (b.el.isConnected) return true;
      if (b.sortable) { try { b.sortable.destroy(); } catch (_) {} }
      b.el.__layBox = null;
      return false;
    });
  }
  function refreshEmpty() {
    boxes.forEach(function (b) { if (b.el !== body) b.el.classList.toggle("lay-empty", !b.el.firstElementChild); });
  }
  function countCards() {
    var n = 0;
    boxes.forEach(function (b) { for (var c = b.el.firstElementChild; c; c = c.nextElementSibling) if (c.__layCard) n++; });
    return n;
  }
  function refreshButton() {
    var btn = $("lay-edit");
    if (btn) btn.hidden = !(HAS_DRAG && owner && !body.hidden && countCards() >= 2);
    if (editing && btn && btn.hidden) setEditing(false);
  }

  // Adopts new cards (initial markup, then whatever a page renders later).
  function scan() {
    pruneBoxes();
    var touched = [];
    body.querySelectorAll(".card").forEach(function (c) {
      if (!c.__layCard) { if (!eligible(c)) return; adopt(c); }
      else if (boxOf(c.parentElement) || !c.parentElement || !body.contains(c.parentElement) || c.parentElement.closest(".lay-card")) return;
      var b = ensureBox(c.parentElement);
      if (touched.indexOf(b) < 0) touched.push(b);
    });
    if (!touched.length) return;
    touched.forEach(function (b) { b.def = mergeTokens(b.def, tokens(b.el)); });
    if (booted) applyEntry(state);
    refreshButton();
  }

  // ── apply a saved entry (or the defaults: e = null) ──
  function normalize(e) {
    var o = { order: {}, collapsed: [] };
    if (!isObj(e)) return o;
    if (isObj(e.order)) Object.keys(e.order).forEach(function (k) {
      if (Array.isArray(e.order[k])) o.order[k] = e.order[k].filter(function (t) { return typeof t === "string"; });
    });
    if (Array.isArray(e.collapsed)) o.collapsed = e.collapsed.filter(function (w) { return typeof w === "string"; });
    return o;
  }
  function applyEntry(e) {
    state = normalize(e);
    pruneBoxes();
    var target = {};
    function claim(list, b) { list.forEach(function (t) { if (t.indexOf("c:") === 0 && !target[t.slice(2)]) target[t.slice(2)] = b; }); }
    boxes.forEach(function (b) { if (state.order[b.cid]) claim(state.order[b.cid], b); });
    boxes.forEach(function (b) { claim(b.def, b); });
    boxes.forEach(function (b) {
      var desired = state.order[b.cid] || b.def, memb = [], elOf = {};
      tokenList(b.el).forEach(function (x) {
        if (x.el.__layCard) {
          var to = target[x.el.__wid];
          if (to && to !== b && movable(x.el, b, to)) return;
        }
        memb.push(x.t); elOf[x.t] = x.el;
      });
      desired.forEach(function (t) {
        if (elOf[t] || t.indexOf("c:") !== 0) return;
        var c = cardOf(t.slice(2)), from = c ? boxOf(c.parentElement) : null;
        if (!c || !from || target[c.__wid] !== b || !movable(c, from, b)) return;
        memb.push(t); elOf[t] = c;
      });
      var cursor = b.el.firstElementChild;
      mergeTokens(desired, memb).forEach(function (t) {
        var el = elOf[t];
        if (el === cursor) { cursor = cursor.nextElementSibling; return; }
        b.el.insertBefore(el, cursor);
      });
    });
    body.querySelectorAll(".lay-card").forEach(function (c) { setCollapsed(c, state.collapsed.indexOf(c.__wid) >= 0); });
    refreshEmpty();
  }
  // Current DOM -> entry (null = everything at its default). Keeps what belongs to boxes/cards not on screen.
  function snapshot() {
    pruneBoxes();
    var order = {}, live = {}, col = [];
    boxes.forEach(function (b) {
      live[b.cid] = true;
      var t = tokens(b.el);
      if (!sameList(t, b.def)) order[b.cid] = t;
    });
    Object.keys(state.order).forEach(function (k) { if (!live[k]) order[k] = state.order[k]; });
    body.querySelectorAll(".lay-card.lay-collapsed").forEach(function (c) { col.push(c.__wid); });
    state.collapsed.forEach(function (w) { if (!cardOf(w) && col.indexOf(w) < 0) col.push(w); });
    state = { order: order, collapsed: col };
    return Object.keys(order).length || col.length ? { v: 1, at: Date.now(), order: order, collapsed: col } : null;
  }

  // ── persistence ──
  function putEntry(lay, entry) {
    Object.keys(lay).forEach(function (k) { if (!isObj(lay[k])) delete lay[k]; });
    if (entry) lay[PATH] = entry; else delete lay[PATH];
    var keys = Object.keys(lay).sort(function (a, b) { return (Number(lay[b].at) || 0) - (Number(lay[a].at) || 0); });
    keys.slice(MAX_PAGES).forEach(function (k) { delete lay[k]; });
    keys = keys.slice(0, MAX_PAGES);
    while (keys.length > 1 && JSON.stringify(lay).length > MAX_BYTES) { var k = keys.pop(); if (k !== PATH) delete lay[k]; }
    return lay;
  }
  function cacheStaff(lay) { lsPut(LS_STAFF, { layout: lay }); }
  function staffCache() { var c = lsJson(LS_STAFF); return c && isObj(c.layout) ? c.layout : {}; }
  function renderState(kind, err) {
    var el = $("lay-state");
    var txt = kind === "saving" ? L("Saving…", "Salvando…")
      : kind === "error" ? L("Not saved — try again", "Não salvo — tente de novo")
      : owner === "staff" ? L("Saved to your account", "Salvo na sua conta")
      : owner === "local" ? L("Saved in this browser (master key)", "Salvo neste navegador (chave mestra)") : "";
    if (el) { el.textContent = txt; el.className = "lay-bar-state" + (kind === "error" ? " bad" : kind === "saving" ? " busy" : txt ? " ok" : ""); }
    if (kind === "error" && !editing) A.toast(L("Could not save the layout: ", "Não foi possível salvar o layout: ") + ((err && err.message) || "?"), "warn");
  }
  function markDirty() {
    var entry = snapshot();
    dirty = true;
    if (!owner) return;
    if (owner === "local") {
      lsPut(LS_LOCAL, putEntry(lsJson(LS_LOCAL) || {}, entry));
      dirty = false;
      renderState("saved");
      return;
    }
    cacheStaff(putEntry(staffCache(), entry));
    renderState("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, SAVE_MS);
  }
  // Read-modify-write: other pref keys and other pages (maybe edited in another tab) are kept.
  function flush() {
    clearTimeout(saveTimer); saveTimer = null;
    if (owner !== "staff") return;
    if (saving) { saveAgain = true; return; }
    saving = true;
    A.api("/admin/auth/prefs", { timeoutMs: 10000 }).then(function (r) {
      if (r && r.prefs === null) { owner = "local"; markDirty(); return; }
      var prefs = r && isObj(r.prefs) ? r.prefs : {};
      prefs.layout = putEntry(isObj(prefs.layout) ? prefs.layout : {}, snapshot());
      return A.api("/admin/auth/prefs", { method: "PUT", body: JSON.stringify({ prefs: prefs }), timeoutMs: 10000 }).then(function () {
        remote = prefs; dirty = false;
        cacheStaff(prefs.layout);
        renderState("saved");
      });
    }).catch(function (e) { renderState("error", e); }).then(function () {
      saving = false;
      if (saveAgain) { saveAgain = false; flush(); }
    });
  }
  // Leaving inside the debounce window: one keepalive PUT on top of the last prefs read.
  window.addEventListener("pagehide", function () {
    if (!saveTimer || owner !== "staff" || !isObj(remote)) return;
    clearTimeout(saveTimer); saveTimer = null;
    remote.layout = putEntry(isObj(remote.layout) ? remote.layout : {}, snapshot());
    try { A.api("/admin/auth/prefs", { method: "PUT", body: JSON.stringify({ prefs: remote }), keepalive: true }).catch(function () {}); } catch (_) {}
  });
  function useLayouts(lay) {
    refreshButton();
    if (dirty) { markDirty(); return; }
    if (!editing) applyEntry(lay[PATH]);
  }
  document.addEventListener("admin:authed", function () {
    var me = A.me();
    if (!me) return;
    if (me.kind !== "staff") { owner = "local"; useLayouts(lsJson(LS_LOCAL) || {}); return; }
    owner = "staff";
    refreshButton();
    A.api("/admin/auth/prefs", { timeoutMs: 10000 }).then(function (r) {
      if (r && r.prefs === null) { owner = "local"; useLayouts(lsJson(LS_LOCAL) || {}); return; }
      remote = r && isObj(r.prefs) ? r.prefs : {};
      var lay = isObj(remote.layout) ? remote.layout : {};
      cacheStaff(lay);
      useLayouts(lay);
    }).catch(function () { if (dirty) markDirty(); });
  });

  // ── edit mode ──
  function setEditing(on) {
    on = !!on && HAS_DRAG;
    if (on === editing) return;
    editing = on;
    document.body.classList.toggle("lay-editing", on);
    boxes.forEach(function (b) { if (b.sortable) b.sortable.option("disabled", !on); });
    body.querySelectorAll(".lay-grip").forEach(function (g) { g.setAttribute("tabindex", on ? "0" : "-1"); });
    var btn = $("lay-edit"), bar = $("lay-bar");
    if (btn) btn.setAttribute("aria-pressed", String(on));
    if (bar) bar.hidden = !on;
    refreshEmpty();
    if (on) renderState(dirty ? "saving" : "saved");
    else if (saveTimer) flush();
  }
  function resetLayout() {
    A.confirm({
      title: L("Restore the default layout?", "Restaurar o layout padrão?"),
      message: L("Every card of this page goes back to its original place and is expanded again.", "Todos os cards desta página voltam ao lugar original e são expandidos de novo."),
      confirmLabel: L("Restore default", "Restaurar padrão"),
    }).then(function (ok) {
      if (!ok) return;
      applyEntry(null);
      markDirty();
      A.toast(L("Default layout restored", "Layout padrão restaurado"), "ok");
    });
  }
  var editBtn = $("lay-edit"), doneBtn = $("lay-done"), resetBtn = $("lay-reset");
  if (editBtn) editBtn.addEventListener("click", function () { setEditing(!editing); });
  if (doneBtn) doneBtn.addEventListener("click", function () { setEditing(false); });
  if (resetBtn) resetBtn.addEventListener("click", resetLayout);
  document.addEventListener("keydown", function (ev) {
    if (editing && ev.key === "Escape" && !dragging && !document.querySelector(".overlay")) setEditing(false);
  });

  // ── boot: adopt the server-rendered cards, paint the cached layout, then watch ──
  try { scan(); } catch (e) { if (window.console) console.warn("layout", e); }
  booted = true;
  try {
    var tok = "", key = "";
    try { tok = sessionStorage.getItem("mt_admin_session") || localStorage.getItem("mt_admin_session") || ""; key = sessionStorage.getItem("mt_admin_key") || ""; } catch (_) {}
    var cached = tok ? staffCache() : key ? lsJson(LS_LOCAL) : null;
    if (cached && cached[PATH]) applyEntry(cached[PATH]);
  } catch (e) { if (window.console) console.warn("layout", e); }
  if (typeof MutationObserver === "function") {
    new MutationObserver(function (recs) {
      if (dragging) return;
      for (var i = 0; i < recs.length; i++) {
        var a = recs[i].addedNodes;
        for (var j = 0; j < a.length; j++) {
          var n = a[j];
          if (n.nodeType === 1 && (n.classList.contains("card") || n.querySelector(".card"))) { try { scan(); } catch (_) {} return; }
        }
      }
    }).observe(body, { childList: true, subtree: true });
  }

  A.layout = {
    edit: setEditing,
    editing: function () { return editing; },
    reset: function () { applyEntry(null); markDirty(); },
    refresh: scan,
  };
})();
`;
