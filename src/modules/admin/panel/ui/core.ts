// src/modules/admin/panel/ui/core.ts
//
// `window.Admin` — the client core every operator page runs before its own
// script: admin-key gate, fetch wrapper (timeout, moderator stamping, 401 ->
// gate), visibility-paused poller with back-off, toasts, locale formatters,
// theme + sidebar state, global player search, server status heartbeat,
// game-icon manifest (`Admin.icon`) and overlays (modal / confirm / prompt /
// drawer). Charts, tables and pickers live in AdminUiWidgets and extend it.
//
// NOTE: this is a TS template string — never use backticks or dollar-brace
// sequences in the client code, and double every backslash.

import { ADMIN_SVG_PATHS } from "./icons.js";

export const ADMIN_UI_CORE_JS = /* js */ `
window.Admin = (function () {
  // Credentials: a staff SESSION (username + password) or the server MASTER KEY (break-glass, Unity tools).
  var KEY = "mt_admin_key", SKEY = "mt_admin_session";
  var key = "", token = "";
  try { key = sessionStorage.getItem(KEY) || ""; token = sessionStorage.getItem(SKEY) || localStorage.getItem(SKEY) || ""; } catch (_) {}
  var me = null;

  // ── i18n: English by default, Brazilian Portuguese on demand ──
  var LANG = "en";
  try { if (localStorage.getItem("mt_admin_lang") === "pt") LANG = "pt"; } catch (_) {}
  function L(en, pt) { return LANG === "pt" && pt != null ? pt : en; }
  // Static markup carries EN text + data-pt / data-pt-placeholder / data-pt-title / data-pt-aria-label.
  function applyI18n(root) {
    if (LANG !== "pt") return;
    var scope = root || document;
    scope.querySelectorAll("[data-pt]").forEach(function (el) {
      if (!el.hasAttribute("data-en")) el.setAttribute("data-en", el.textContent);
      el.textContent = el.getAttribute("data-pt");
    });
    ["placeholder", "title", "aria-label"].forEach(function (a) {
      scope.querySelectorAll("[data-pt-" + a + "]").forEach(function (el) { el.setAttribute(a, el.getAttribute("data-pt-" + a)); });
    });
  }
  function setLang(l) { try { localStorage.setItem("mt_admin_lang", l === "pt" ? "pt" : "en"); } catch (_) {} location.reload(); }
  function authHeaders(base) {
    var h = base || {};
    if (token) h["X-Admin-Session"] = token; else if (key) h["X-Admin-Key"] = key;
    return h;
  }
  function can(perm) { return !perm || !!(me && me.permissions && me.permissions.indexOf(perm) >= 0); }
  var authedCallbacks = [];
  var lastUpdate = 0;
  var SVG = ${JSON.stringify(ADMIN_SVG_PATHS)};

  function $(id) { return document.getElementById(id); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} }

  // ── formatters (en-US / pt-BR, following the panel language) ──
  var LOCALE = LANG === "pt" ? "pt-BR" : "en-US";
  function n(v) { var x = Number(v); return Number.isFinite(x) ? x : 0; }
  function fmtInt(v) { return Math.round(n(v)).toLocaleString(LOCALE); }
  function fmtFloat(v, d) { return n(v).toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function fmtCompact(v) {
    var x = n(v);
    if (Math.abs(x) < 10000) return fmtInt(x);
    return x.toLocaleString(LOCALE, { notation: "compact", maximumFractionDigits: 1 });
  }
  function fmtRatioPct(v, d) { return fmtFloat(Math.max(0, Math.min(1, n(v))) * 100, d == null ? 1 : d) + "%"; }
  function fmtPct(v, d) { return fmtFloat(v, d == null ? 1 : d) + "%"; }
  var moneyFmts = {};
  function fmtMoney(v, cur, compact) {
    var c = cur || "BRL";
    var k = c + (compact ? "c" : "");
    if (!moneyFmts[k]) {
      try {
        moneyFmts[k] = new Intl.NumberFormat(LOCALE, compact
          ? { style: "currency", currency: c, notation: "compact", maximumFractionDigits: 1 }
          : { style: "currency", currency: c, minimumFractionDigits: 2, maximumFractionDigits: 2 });
      } catch (_) { moneyFmts[k] = { format: function (x) { return c + " " + fmtFloat(x, 2); } }; }
    }
    if (compact && Math.abs(n(v)) < 10000) return fmtMoney(v, c, false);
    return moneyFmts[k].format(n(v));
  }
  function fmtSecs(v) {
    var x = n(v);
    if (x < 60) return fmtFloat(x, 0) + " s";
    if (x < 3600) return fmtFloat(x / 60, 1) + " min";
    if (x < 86400) return fmtFloat(x / 3600, 1) + " h";
    return fmtFloat(x / 86400, 1) + " d";
  }
  function fmtBytes(v) {
    var x = n(v); if (x <= 0) return "0 B";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
    return fmtFloat(x, x >= 10 || i === 0 ? 0 : 1) + " " + u[i];
  }
  function fmtBps(v) { return fmtBytes(v) + "/s"; }
  function toDate(v) { if (!v) return null; var d = v instanceof Date ? v : new Date(v); return isNaN(d.getTime()) ? null : d; }
  function fmtDateTime(v) {
    var d = toDate(v); if (!d) return "-";
    return d.toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function fmtDate(v) {
    var d = toDate(v); if (!d) return "-";
    return d.toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric" });
  }
  // "2026-11-02" -> "02/11" (pt) / "11/02" (en), same order as fmtDate.
  // No time zone shift: keys are already local days.
  function fmtDay(key, withWeekday) {
    var p = String(key || "").split("-");
    if (p.length !== 3) return String(key || "");
    var s = LANG === "pt" ? p[2] + "/" + p[1] : p[1] + "/" + p[2];
    if (withWeekday) {
      var wd = (LANG === "pt" ? ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"])[new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()];
      s = wd + ", " + s + "/" + p[0];
    }
    return s;
  }
  function fmtAgo(v) {
    var d = toDate(v); if (!d) return "-";
    var s = Math.round((Date.now() - d.getTime()) / 1000);
    var future = s < 0; s = Math.abs(s);
    var txt = s < 60 ? s + " s" : s < 3600 ? Math.round(s / 60) + " min" : s < 86400 ? Math.round(s / 3600) + " h" : Math.round(s / 86400) + " d";
    return future ? L("in ", "em ") + txt : L(txt + " ago", "há " + txt);
  }
  // Delta between two values. goodWhenUp=false flips the colors (e.g. refunds).
  function delta(cur, prev, opts) {
    var o = opts || {};
    var c = n(cur), p = prev == null ? null : n(prev);
    if (p === null) return { cls: "flat", text: "—", pct: null };
    if (p === 0 && c === 0) return { cls: "flat", text: "0%", pct: 0 };
    if (p === 0) return { cls: o.goodWhenUp === false ? "down" : "up", text: L("new", "novo"), pct: null };
    var pct = (c - p) / Math.abs(p);
    var up = pct > 0.0005, down = pct < -0.0005;
    var good = o.goodWhenUp === false ? down : up;
    var bad = o.goodWhenUp === false ? up : down;
    return {
      cls: good ? "up" : bad ? "down" : "flat",
      text: (up ? "▲ " : down ? "▼ " : "") + fmtFloat(Math.abs(pct) * 100, Math.abs(pct) < 0.1 ? 1 : 0) + "%",
      pct: pct,
    };
  }
  function deltaHtml(cur, prev, vsLabel, opts) {
    var d = delta(cur, prev, opts);
    return '<span class="delta ' + d.cls + '">' + esc(d.text) + (vsLabel ? ' <span class="vs">' + esc(vsLabel) + "</span>" : "") + "</span>";
  }
  function esc(v) {
    return String(v == null ? "" : v)
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }
  function qs(params) {
    var out = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === "") return;
      out.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
    });
    return out.length ? "?" + out.join("&") : "";
  }
  function svg(name, size, cls) {
    var s = size || 16;
    return '<svg class="i' + (cls ? " " + cls : "") + '" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (SVG[name] || SVG.info) + "</svg>";
  }
  function initials(name) {
    var parts = String(name || "?").trim().split(" ").filter(Boolean);
    var s = parts.length > 1 ? parts[0][0] + parts[1][0] : String(parts[0] || "?").slice(0, 2);
    return s.toUpperCase();
  }

  // ── moderator label (display-only; the admin key is the credential) ──
  var MOD_KEY = "mt_moderator";
  function getModerator() {
    if (me && me.kind === "staff") return me.displayName || me.username;
    return String(lsGet(MOD_KEY) || "").trim();
  }
  function setModerator(v) { lsSet(MOD_KEY, String(v || "").trim().slice(0, 64)); renderUser(); }

  // ── toasts ──
  function toast(msg, kind) {
    var host = $("toasts");
    if (!host) return;
    var el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.setAttribute("role", kind === "bad" ? "alert" : "status");
    var ic = kind === "ok" ? "check" : kind === "bad" ? "alert" : kind === "warn" ? "alert" : "info";
    el.innerHTML = svg(ic, 16) + "<div></div>";
    el.lastChild.textContent = msg;
    host.appendChild(el);
    setTimeout(function () { el.remove(); }, kind === "bad" ? 6000 : 3500);
  }

  // ── connection / status pill ──
  var liveState = "off";
  function setLive(state) { // "live" | "err" | "off" | "paused"
    liveState = state;
    var el = $("shell-conn");
    if (!el) return;
    el.className = "conn" + (state === "live" ? " live" : state === "err" ? " err" : state === "paused" ? " paused" : "");
    var t = el.querySelector(".txt");
    if (t) t.textContent = state === "live" ? L("Connected", "Conectado") : state === "err" ? L("Error — retrying", "Erro — tentando de novo") : state === "paused" ? L("Paused (hidden tab)", "Pausado (aba oculta)") : L("Offline", "Desconectado");
  }
  document.addEventListener("visibilitychange", function () {
    if (!key && !token) return;
    setLive(document.hidden ? "paused" : "live");
  });

  // ── polling ──
  // Visibility-aware poller with exponential back-off: nothing is fetched
  // while the tab is hidden (a forgotten tab costs the server zero), a
  // failing endpoint is retried at 2x, 4x... up to maxBackoffMs, and a
  // tab coming back to the foreground refreshes at once if it is overdue.
  // fn must THROW on failure for the back-off to engage.
  function poll(fn, intervalMs, opts) {
    var o = opts || {};
    var maxMs = o.maxBackoffMs || Math.max(intervalMs * 8, 60000);
    var delay = intervalMs, timer = null, running = false, stopped = false, lastRun = 0;
    function schedule(ms) {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, Math.max(0, ms));
    }
    async function tick() {
      timer = null;
      if (stopped || document.hidden) return; // resumed by visibilitychange
      if (running) { schedule(delay); return; }
      running = true; lastRun = Date.now();
      try { await fn(); delay = intervalMs; }
      catch (_) { delay = Math.min(maxMs, Math.max(intervalMs, delay * 2)); }
      finally { running = false; }
      schedule(delay);
    }
    document.addEventListener("visibilitychange", function () {
      if (stopped || document.hidden) return;
      var since = Date.now() - lastRun;
      schedule(since >= delay ? 0 : delay - since);
    });
    if (o.immediate === false) schedule(intervalMs); else schedule(0);
    return {
      now: function () { delay = intervalMs; schedule(0); },
      stop: function () { stopped = true; if (timer) clearTimeout(timer); },
    };
  }
  function markUpdated() { lastUpdate = Date.now(); renderUpdated(); }
  function renderUpdated() {
    var el = $("shell-updated");
    if (!el) return;
    el.textContent = lastUpdate === 0 ? "" : L("updated ", "atualizado ") + fmtAgo(lastUpdate);
  }
  setInterval(renderUpdated, 5000);

  // ── api ──
  var WRITE = { POST: 1, PUT: 1, PATCH: 1, DELETE: 1 };
  async function api(path, opts) {
    var init = opts || {};
    var method = String(init.method || "GET").toUpperCase();
    init.method = method;
    var mod = getModerator();
    init.headers = Object.assign(
      authHeaders({ "Content-Type": "application/json" }),
      mod ? { "X-Moderator": encodeURIComponent(mod) } : {},
      init.headers || {},
    );
    // Stamp the moderator label on JSON writes (audit + moderation history).
    if (WRITE[method]) {
      if (init.body === undefined || init.body === null) init.body = "{}";
      if (mod && typeof init.body === "string" && init.body.length < 65536) {
        try {
          var parsed = JSON.parse(init.body);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.moderator === undefined) {
            parsed.moderator = mod;
            init.body = JSON.stringify(parsed);
          }
        } catch (_) {}
      }
    }
    // A hung request must not stall the poller forever.
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var abortTimer = ctrl ? setTimeout(function () { ctrl.abort(); }, init.timeoutMs || 20000) : null;
    if (ctrl) init.signal = ctrl.signal;
    var r;
    try { r = await fetch(path, init); }
    catch (e) { throw new Error(e && e.name === "AbortError" ? L("Timed out (the server did not answer)", "Tempo esgotado (servidor não respondeu)") : L("Network error", "Erro de rede")); }
    finally { if (abortTimer) clearTimeout(abortTimer); }
    if (init.raw) {
      if (r.status === 401) { authLost(); throw new Error("Unauthorized"); }
      if (r.status === 403) throw new Error(L("You don't have permission for this.", "Você não tem permissão para isso."));
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r;
    }
    var body = null;
    try { body = await r.json(); } catch (_) {}
    if (r.status === 401) { authLost(); throw new Error("Unauthorized"); }
    if (r.status === 403 && body && body.error === "PASSWORD_CHANGE_REQUIRED") passwordDialog(true);
    if (r.status === 403 && body && body.error === "FORBIDDEN") {
      var fe = new Error(L("You don't have permission for this", "Você não tem permissão para isso") + (body.permission ? " (" + body.permission + ")" : "") + ".");
      fe.status = 403; fe.body = body;
      throw fe;
    }
    if (!r.ok) {
      var err = new Error((body && (body.message || body.error)) || ("HTTP " + r.status));
      err.status = r.status; err.body = body;
      throw err;
    }
    return body;
  }
  // Authenticated file download (CSV export etc.): fetch with the key header,
  // then save the blob — a plain <a href> cannot carry the admin key.
  async function download(path, filename) {
    var r = await api(path, { raw: true, timeoutMs: 60000 });
    var blob = await r.blob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename || "export";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(String(text));
      toast((label || L("Copied", "Copiado")) + ": " + text, "ok");
    } catch (_) {
      var ta = document.createElement("textarea");
      ta.value = String(text); document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast((label || L("Copied", "Copiado")) + ": " + text, "ok"); } catch (__) { toast(L("Could not copy", "Não foi possível copiar"), "bad"); }
      ta.remove();
    }
  }

  // ── busy button helper ──
  async function busy(btn, fn) {
    if (btn) { btn.classList.add("busy"); btn.disabled = true; }
    try { return await fn(); }
    finally { if (btn) { btn.classList.remove("busy"); btn.disabled = false; } }
  }

  // ── game icon manifest (/admin-assets/icons/manifest.json) ──
  var MANIFEST = { categories: {} };
  var iconVer = "0";
  var iconsReady = fetch("/admin-assets/icons/manifest.json", { cache: "no-cache" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (m) {
      if (m && m.categories) { MANIFEST = m; iconVer = encodeURIComponent(String(m.generatedAt || m.version || "1")); }
    })
    .catch(function () {});
  function iconEntry(cat, id) {
    if (id === undefined || id === null || id === "") return null;
    var c = MANIFEST.categories[cat];
    if (!c) return null;
    var e = c[id];
    if (!e) {
      // Ids may differ in case between the game data and the icon export.
      var low = String(id).toLowerCase();
      for (var k in c) { if (k.toLowerCase() === low) { e = c[k]; break; } }
    }
    return e || null;
  }
  function itemName(cat, id, fallback) {
    var e = iconEntry(cat, id);
    return (e && e.name) || fallback || (id == null ? "" : String(id));
  }
  function itemRarity(cat, id) { var e = iconEntry(cat, id); return (e && e.rarity) || ""; }
  function items(cat) {
    var c = MANIFEST.categories[cat] || {};
    return Object.keys(c).map(function (id) { return { id: id, name: c[id].name || id, rarity: c[id].rarity || "", category: cat }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  // <img> for one game item, or a neutral placeholder when the art is missing.
  function icon(cat, id, size, opts) {
    var o = opts || {};
    var h = size || 32;
    var w = o.wide ? Math.round(h * 3.6) : h;
    var e = iconEntry(cat, id);
    var name = (e && e.name) || o.name || (id == null ? "?" : String(id));
    var title = o.title || (name + (e && e.rarity ? " · " + e.rarity : "") + (id != null && String(id) !== name ? " (" + id + ")" : ""));
    var style = ' style="width:' + w + "px;height:" + h + 'px"';
    if (e && e.file) {
      var src = "/admin-assets/icons/" + String(e.file).split("/").map(encodeURIComponent).join("/") + "?v=" + iconVer;
      return '<img class="ico' + (o.cls ? " " + o.cls : "") + '" src="' + src + '" alt="' + esc(name) + '" title="' + esc(title) +
        '" loading="lazy" decoding="async" width="' + w + '" height="' + h + '"' + style + ' data-ph="' + esc(initials(name)) + '">';
    }
    return '<span class="ico ico-ph' + (o.cls ? " " + o.cls : "") + '"' + style + ' role="img" aria-label="' + esc(name) + '" title="' + esc(title) + '">' + esc(initials(name).slice(0, h < 28 ? 1 : 2)) + "</span>";
  }
  // Broken image -> same placeholder as a missing manifest entry.
  document.addEventListener("error", function (ev) {
    var t = ev.target;
    if (!t || t.tagName !== "IMG" || !t.classList.contains("ico")) return;
    var ph = document.createElement("span");
    ph.className = "ico ico-ph";
    ph.style.width = t.style.width; ph.style.height = t.style.height;
    ph.title = t.title; ph.textContent = t.getAttribute("data-ph") || "?";
    t.replaceWith(ph);
  }, true);
  function rarityKey(r) { return String(r || "").toLowerCase(); }
  function itemChip(cat, id, amount, opts) {
    var o = opts || {};
    return '<span class="item-chip" title="' + esc(itemName(cat, id, o.name)) + '">' + icon(cat, id, 22, o) +
      "<span>" + esc(o.label || itemName(cat, id, o.name)) + "</span>" +
      (amount != null ? "<b>×" + fmtInt(amount) + "</b>" : "") + "</span>";
  }

  // ── overlays ──
  var openOverlays = [];
  function trapKeys(ev) {
    var top = openOverlays[openOverlays.length - 1];
    if (!top) return;
    if (ev.key === "Escape" && !top.opts.static) { ev.preventDefault(); top.close(); }
    if (ev.key === "Tab") {
      var f = top.el.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  }
  document.addEventListener("keydown", trapKeys);
  function overlay(kind, opts) {
    var o = opts || {};
    var prevFocus = document.activeElement;
    var back = document.createElement("div");
    back.className = "overlay" + (kind === "drawer" ? " right" : "");
    var box = document.createElement("div");
    var id = "ov" + Math.random().toString(36).slice(2, 8);
    box.className = (kind === "drawer" ? "drawer" : "modal") + (o.size ? " " + o.size : "");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", id);
    var pre = kind === "drawer" ? "drawer" : "modal";
    box.innerHTML =
      '<div class="' + pre + '-hd"><h2 id="' + id + '"></h2><button type="button" class="icon-btn" data-close aria-label="' + esc(L("Close", "Fechar")) + '">' + svg("x", 18) + "</button></div>" +
      '<div class="' + pre + '-bd"></div>' +
      (o.actions && o.actions.length ? '<div class="' + pre + '-ft"></div>' : "");
    box.querySelector("h2").textContent = o.title || "";
    var bd = box.querySelector("." + pre + "-bd");
    if (typeof o.body === "string") bd.innerHTML = o.body; else if (o.body) bd.appendChild(o.body);
    back.appendChild(box);
    document.body.appendChild(back);
    var api_ = {
      el: box, body: bd, opts: o, closed: false,
      close: function (result) {
        if (api_.closed) return;
        api_.closed = true;
        back.remove();
        openOverlays.splice(openOverlays.indexOf(api_), 1);
        if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch (_) {}
        if (o.onClose) o.onClose(result);
      },
      button: function (i) { return box.querySelectorAll("[data-act]")[i]; },
    };
    if (o.actions && o.actions.length) {
      var ft = box.querySelector("." + pre + "-ft");
      o.actions.forEach(function (a, i) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "btn " + (a.kind || "");
        b.setAttribute("data-act", String(i));
        b.innerHTML = (a.icon ? svg(a.icon, 15) : "") + "<span></span>";
        b.lastChild.textContent = a.label;
        b.addEventListener("click", async function () {
          if (!a.onClick) { api_.close(a.value); return; }
          try {
            b.classList.add("busy"); b.disabled = true;
            var res = await a.onClick(api_);
            if (res !== false) api_.close(a.value);
          } catch (e) { toast((e && e.message) || String(e), "bad"); }
          finally { b.classList.remove("busy"); b.disabled = false; }
        });
        ft.appendChild(b);
      });
    }
    box.querySelector("[data-close]").addEventListener("click", function () { api_.close(); });
    back.addEventListener("mousedown", function (ev) { if (ev.target === back && !o.static) api_.close(); });
    openOverlays.push(api_);
    setTimeout(function () {
      var f = box.querySelector("[autofocus]") || bd.querySelector("input, select, textarea, button") || box.querySelector("[data-close]");
      if (f) f.focus();
    }, 30);
    return api_;
  }
  function modal(opts) { return overlay("modal", opts); }
  function drawer(opts) { return overlay("drawer", Object.assign({ size: "" }, opts)); }
  // Promise<boolean>. requireText forces typing a word for fleet-wide actions.
  function confirmDlg(opts) {
    var o = typeof opts === "string" ? { message: opts } : (opts || {});
    return new Promise(function (resolve) {
      var body = document.createElement("div");
      body.className = "stack";
      var p = document.createElement("p");
      p.style.whiteSpace = "pre-wrap";
      if (o.html) p.innerHTML = o.html; else p.textContent = o.message || "";
      body.appendChild(p);
      var input = null;
      if (o.requireText) {
        var lab = document.createElement("label");
        lab.className = "f";
        lab.innerHTML = "<span>" + esc(L("Type ", "Digite ")) + '<b class="mono"></b>' + esc(L(" to confirm", " para confirmar")) + '</span><input class="in" autocomplete="off">';
        lab.querySelector("b").textContent = o.requireText;
        input = lab.querySelector("input");
        body.appendChild(lab);
      }
      var done = false;
      var m = modal({
        title: o.title || L("Confirm", "Confirmar"),
        body: body,
        size: "sm",
        onClose: function (v) { if (!done) { done = true; resolve(v === true); } },
        actions: [
          { label: o.cancelLabel || L("Cancel", "Cancelar"), kind: "", value: false },
          {
            label: o.confirmLabel || L("Confirm", "Confirmar"), kind: o.danger ? "danger" : "primary", value: true,
            onClick: function () {
              if (input && input.value.trim().toUpperCase() !== String(o.requireText).toUpperCase()) {
                input.setAttribute("aria-invalid", "true"); input.focus(); return false;
              }
              return true;
            },
          },
        ],
      });
      if (input) input.addEventListener("keydown", function (ev) { if (ev.key === "Enter") m.button(1).click(); });
    });
  }
  // Promise<string|null> — single text input (e.g. revoke reason).
  function promptDlg(opts) {
    var o = opts || {};
    return new Promise(function (resolve) {
      var body = document.createElement("div");
      body.className = "stack";
      body.innerHTML = (o.message ? '<p class="muted"></p>' : "") + '<label class="f"><span></span>' +
        (o.multiline ? '<textarea class="in" rows="3"></textarea>' : '<input class="in" autocomplete="off">') + "</label>";
      if (o.message) body.querySelector("p").textContent = o.message;
      body.querySelector("label span").textContent = o.label || "";
      var input = body.querySelector("input, textarea");
      input.value = o.value || "";
      if (o.placeholder) input.placeholder = o.placeholder;
      if (o.maxLength) input.maxLength = o.maxLength;
      var result = null;
      var m = modal({
        title: o.title || "",
        body: body, size: "sm",
        onClose: function () { resolve(result); },
        actions: [
          { label: L("Cancel", "Cancelar") },
          {
            label: o.confirmLabel || "OK", kind: o.danger ? "danger" : "primary",
            onClick: function () {
              var v = input.value.trim();
              if (o.required && !v) { input.setAttribute("aria-invalid", "true"); input.focus(); return false; }
              result = v; return true;
            },
          },
        ],
      });
      if (!o.multiline) input.addEventListener("keydown", function (ev) { if (ev.key === "Enter") m.button(1).click(); });
    });
  }

  // ── theme / sidebar ──
  // Light by default; dark only when the operator picked it in the topbar toggle
  // (saved in localStorage mt_theme). The OS color-scheme preference is ignored.
  function effectiveTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }
  function renderThemeBtn() {
    var b = $("theme-toggle");
    if (!b) return;
    var dark = effectiveTheme() === "dark";
    b.innerHTML = svg(dark ? "sun" : "moon", 18);
    b.setAttribute("aria-label", dark ? L("Use light theme", "Usar tema claro") : L("Use dark theme", "Usar tema escuro"));
    b.title = b.getAttribute("aria-label");
  }
  function toggleTheme() {
    var next = effectiveTheme() === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    lsSet("mt_theme", next);
    renderThemeBtn();
    document.dispatchEvent(new CustomEvent("admin:theme"));
  }
  function initSidebar() {
    var app = $("app"), btn = $("side-toggle"), scrim = $("side-scrim");
    if (!app || !btn) return;
    if (lsGet("mt_side_collapsed") === "1") app.classList.add("collapsed");
    btn.addEventListener("click", function () {
      if (window.matchMedia("(max-width: 1024px)").matches) {
        app.classList.toggle("nav-open");
      } else {
        app.classList.toggle("collapsed");
        lsSet("mt_side_collapsed", app.classList.contains("collapsed") ? "1" : "0");
        setTimeout(function () { window.dispatchEvent(new Event("resize")); }, 50);
      }
    });
    if (scrim) scrim.addEventListener("click", function () { app.classList.remove("nav-open"); });
  }

  // ── user menu ──
  var ROLE_LABEL = {
    admin: { en: "Admin", pt: "Admin" }, gm: { en: "Game Master", pt: "Game Master" },
    moderator: { en: "Moderator", pt: "Moderador" }, support: { en: "Support", pt: "Suporte" },
  };
  function roleLabel(r) { var x = ROLE_LABEL[r]; return x ? L(x.en, x.pt) : String(r || "?"); }
  function renderUser() {
    var av = $("user-avatar"), nm = $("user-name"), sub = $("user-sub"), btn = $("user-btn");
    var root = me && me.kind === "root";
    var name = me ? (root ? (getModerator() || L("Master key", "Chave mestra")) : (me.displayName || me.username)) : "—";
    if (av) { av.textContent = initials(name); av.setAttribute("data-role", me ? me.role : ""); }
    if (nm) nm.textContent = name;
    if (sub) sub.textContent = me ? (root ? L("Master key · full access", "Chave mestra · acesso total") : roleLabel(me.role)) : "";
    if (btn) btn.classList.toggle("warn", !!(root && !getModerator()));
    var greet = $("shell-greet");
    if (greet && me) {
      var h = new Date().getHours();
      var hello = h < 12 ? L("Good morning", "Bom dia") : h < 18 ? L("Good afternoon", "Boa tarde") : L("Good evening", "Boa noite");
      greet.innerHTML = esc(hello) + ", <b>" + esc(String(name).split(" ")[0]) + "</b>";
    }
    renderUserMenu();
  }
  function renderUserMenu() {
    var menu = $("user-menu");
    if (!menu || !me) return;
    var root = me.kind === "root";
    menu.innerHTML =
      '<div class="um-head"><span class="avatar lg" data-role="' + esc(me.role) + '">' + esc(initials(root ? (getModerator() || "MK") : (me.displayName || me.username))) + "</span>" +
      '<div><b></b><small></small></div></div>' +
      (root
        ? '<label class="f">' + esc(L("Your name (shown in the audit log)", "Seu nome (aparece na auditoria)")) + '<input id="shell-mod" class="in" maxlength="64" autocomplete="off"></label>' +
          '<p class="hint">' + esc(L("The master key is shared — create staff accounts in Team & access.", "A chave mestra é compartilhada — crie contas em Equipe e acessos.")) + "</p>"
        : "") +
      '<div class="um-row"><span>' + esc(L("Language", "Idioma")) + '</span><div class="seg sm" id="um-lang"><button type="button" data-l="en">EN</button><button type="button" data-l="pt">PT-BR</button></div></div>' +
      '<div class="um-sep"></div>' +
      (root ? "" : '<button type="button" class="um-item" id="um-pass">' + svg("key", 15) + "<span>" + esc(L("Change password", "Trocar senha")) + "</span></button>") +
      (root ? "" : '<button type="button" class="um-item" id="um-everywhere">' + svg("power", 15) + "<span>" + esc(L("Sign out on every device", "Sair de todos os dispositivos")) + "</span></button>") +
      '<button type="button" class="um-item danger" id="um-logout">' + svg("undo", 15) + "<span>" + esc(L("Sign out", "Sair")) + "</span></button>";
    menu.querySelector(".um-head b").textContent = root ? L("Master key", "Chave mestra") : (me.displayName || me.username);
    menu.querySelector(".um-head small").textContent = root ? L("Full access · shared credential", "Acesso total · credencial compartilhada") : "@" + me.username + " · " + roleLabel(me.role);
    menu.querySelectorAll("#um-lang [data-l]").forEach(function (b) {
      b.classList.toggle("on", b.dataset.l === LANG);
      b.addEventListener("click", function () { if (b.dataset.l !== LANG) setLang(b.dataset.l); });
    });
    var modIn = $("shell-mod");
    if (modIn) {
      modIn.value = String(lsGet(MOD_KEY) || "");
      modIn.addEventListener("change", function () { setModerator(modIn.value); toast(L("Name saved", "Nome salvo"), "ok"); });
    }
    var pass = $("um-pass");
    if (pass) pass.addEventListener("click", function () { closeUserMenu(); passwordDialog(false); });
    var every = $("um-everywhere");
    if (every) every.addEventListener("click", async function () {
      closeUserMenu();
      var ok = await confirmDlg({ title: L("Sign out everywhere?", "Sair de todos os dispositivos?"), message: L("Every open session of your account ends now, this one included.", "Todas as sessões abertas da sua conta terminam agora, inclusive esta."), confirmLabel: L("Sign out everywhere", "Sair de todos") });
      if (!ok) return;
      try { await api("/admin/auth/logout-everywhere", { method: "POST" }); } catch (_) {}
      logout(true);
    });
    var out = $("um-logout");
    if (out) out.addEventListener("click", function () { closeUserMenu(); logout(false); });
  }
  function closeUserMenu() { var m = $("user-menu"), b = $("user-btn"); if (m) m.hidden = true; if (b) b.setAttribute("aria-expanded", "false"); }
  function initUserMenu() {
    var btn = $("user-btn"), menu = $("user-menu");
    if (btn && menu) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        menu.hidden = !menu.hidden;
        btn.setAttribute("aria-expanded", String(!menu.hidden));
      });
      document.addEventListener("mousedown", function (ev) {
        if (!menu.hidden && !menu.contains(ev.target) && !btn.contains(ev.target)) closeUserMenu();
      });
    }
    var lt = $("lang-toggle"), ll = $("lang-label");
    if (ll) ll.textContent = LANG === "pt" ? "PT" : "EN";
    if (lt) lt.addEventListener("click", function () { setLang(LANG === "pt" ? "en" : "pt"); });
  }

  // ── sign-in / session ──
  function storeToken(t, remember) {
    token = t || "";
    try {
      sessionStorage.removeItem(SKEY); localStorage.removeItem(SKEY);
      if (token) (remember ? localStorage : sessionStorage).setItem(SKEY, token);
    } catch (_) {}
  }
  function storeKey(k) { key = k || ""; try { if (key) sessionStorage.setItem(KEY, key); else sessionStorage.removeItem(KEY); } catch (_) {} }
  async function logout(silent) {
    if (!silent) { try { await api("/admin/auth/logout", { method: "POST" }); } catch (_) {} }
    storeToken(""); storeKey(""); me = null;
    location.reload();
  }
  var authLostShown = false;
  function authLost() {
    if (authLostShown) return;
    authLostShown = true;
    storeToken(""); storeKey(""); me = null;
    showGate(L("Your session ended — sign in again.", "Sua sessão terminou — entre de novo."));
  }
  // Changing the password is forced right after the first sign-in / an admin reset.
  var passwordOpen = false;
  function passwordDialog(forced) {
    if (passwordOpen) return;
    passwordOpen = true;
    var body = document.createElement("div");
    body.className = "stack";
    body.innerHTML =
      (forced ? '<div class="callout warn">' + svg("key", 16) + '<div class="grow">' + esc(L("Pick a new password before using the panel (temporary passwords cannot be kept).", "Escolha uma senha nova antes de usar o painel (senha temporária não pode ser mantida).")) + "</div></div>" : "") +
      '<label class="f">' + esc(L("Current password", "Senha atual")) + '<input class="in" type="password" id="pw-cur" autocomplete="current-password"></label>' +
      '<label class="f">' + esc(L("New password", "Senha nova")) + ' <span class="opt">' + esc(L("at least 10 characters", "mínimo de 10 caracteres")) + '</span><input class="in" type="password" id="pw-new" autocomplete="new-password"></label>' +
      '<label class="f">' + esc(L("Repeat the new password", "Repita a senha nova")) + '<input class="in" type="password" id="pw-new2" autocomplete="new-password"></label>';
    var ERR = {
      WRONG_PASSWORD: L("The current password is wrong.", "A senha atual está errada."),
      PASSWORD_TOO_SHORT: L("The new password needs at least 10 characters.", "A senha nova precisa de pelo menos 10 caracteres."),
      PASSWORD_CONTAINS_USERNAME: L("The password cannot contain your username.", "A senha não pode conter seu usuário."),
      PASSWORD_UNCHANGED: L("Pick a password different from the current one.", "Escolha uma senha diferente da atual."),
    };
    modal({
      title: L("Change password", "Trocar senha"),
      body: body,
      size: "sm",
      static: forced,
      onClose: function () { passwordOpen = false; if (forced && me && me.mustChangePassword) logout(true); },
      actions: [
        { label: forced ? L("Sign out", "Sair") : L("Cancel", "Cancelar"), value: false },
        {
          label: L("Save password", "Salvar senha"), kind: "primary", icon: "check",
          onClick: async function () {
            var cur = $("pw-cur").value, n1 = $("pw-new").value, n2 = $("pw-new2").value;
            if (n1 !== n2) { toast(L("The new passwords don't match.", "As senhas novas não conferem."), "bad"); return false; }
            try {
              var r = await fetch("/admin/auth/password", { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ current: cur, next: n1 }) });
              var b = null; try { b = await r.json(); } catch (_) {}
              if (!r.ok) { toast((b && ERR[b.error]) || (b && b.error) || ("HTTP " + r.status), "bad"); return false; }
              var remember = false; try { remember = !!localStorage.getItem(SKEY); } catch (_) {}
              storeToken(b.token, remember);
              me = b.me;
              renderUser();
              toast(L("Password changed.", "Senha alterada."), "ok");
              if (forced) { passwordOpen = false; location.reload(); }
              return true;
            } catch (e) { toast((e && e.message) || "Error", "bad"); return false; }
          },
        },
      ],
    });
  }
  function applyAccess() {
    // Hide what this role cannot use (the server is still the authority on every call).
    document.querySelectorAll("[data-perm]").forEach(function (el) { if (el.closest && el.closest("#gate")) return; el.hidden = !can(el.getAttribute("data-perm")); });
    document.querySelectorAll(".nav-group").forEach(function (g) {
      var any = false;
      g.querySelectorAll("a[data-perm], a:not([data-perm])").forEach(function (a) { if (!a.hidden) any = true; });
      g.hidden = !any;
    });
    var need = document.body.getAttribute("data-page-perm") || "";
    var blocked = !!need && !can(need);
    var pb = $("page-body"), na = $("no-access");
    if (pb) pb.hidden = blocked;
    if (na) {
      na.hidden = !blocked;
      if (blocked) {
        var pp = $("no-access-perm"); if (pp) pp.textContent = L("Needs permission: ", "Precisa da permissão: ") + need;
        var first = document.querySelector(".nav a[href^='/admin/']:not([hidden])");
        var home = $("no-access-home"); if (home && first) home.setAttribute("href", first.getAttribute("href"));
      }
    }
    document.body.classList.remove("booting");
    return !blocked;
  }
  async function loadMe() {
    var r = await fetch("/admin/auth/me", { headers: authHeaders({}) });
    var b = null; try { b = await r.json(); } catch (_) {}
    if (r.status === 401) throw Object.assign(new Error("UNAUTHORIZED"), { status: 401 });
    if (!r.ok || !b || !b.me) throw new Error(L("Could not load your account.", "Não foi possível carregar sua conta."));
    me = b.me;
    return me;
  }

  // ── global player search (topbar) ──
  function initSearch() {
    var input = $("gsearch"), pop = $("gsearch-pop");
    if (!input || !pop) return;
    var timer = null, seq = 0, opts = [], sel = -1;
    // On the GM page only the hash changes -> its hashchange handler loads it.
    function go(url) { pop.hidden = true; input.value = ""; input.blur(); location.href = url; }
    function render() {
      pop.innerHTML = opts.length ? opts.map(function (o, i) {
        return '<div class="opt' + (i === sel ? " on" : "") + '" data-i="' + i + '" role="option">' + o.html + "</div>";
      }).join("") : '<div class="hint">' + esc(L("No players found.", "Nenhum jogador encontrado.")) + "</div>";
      pop.hidden = false;
      pop.querySelectorAll(".opt").forEach(function (el) {
        el.addEventListener("mousedown", function (ev) { ev.preventDefault(); go(opts[Number(el.dataset.i)].url); });
      });
    }
    async function lookup(q) {
      var my = ++seq;
      var id = Number(q.replace("#", ""));
      opts = [];
      if (Number.isInteger(id) && id > 0) opts.push({ url: "/admin/gm#" + id, html: svg("user", 16) + "<span>" + esc(L("Open account ", "Abrir conta ")) + "<b>#" + id + "</b></span>" });
      if ((!key && !token) || !can("players.view") || q.length < 2) { sel = opts.length ? 0 : -1; render(); return; }
      try {
        var r = await api("/admin/gm/search?q=" + encodeURIComponent(q), { timeoutMs: 8000 });
        if (my !== seq) return;
        (r.hits || []).slice(0, 7).forEach(function (h) {
          opts.push({
            url: "/admin/gm#" + Number(h.accountId),
            html: svg("user", 16) + "<span><b>" + esc(h.name || L("(no tamer)", "(sem tamer)")) + '</b> <span class="dim">#' + Number(h.accountId) + "</span></span>" +
              '<span class="meta">' + esc(L("Lv ", "Nv ")) + fmtInt(h.level) + (h.online ? esc(L(" · online", " · online")) : "") + (h.banned ? esc(L(" · banned", " · banido")) : "") + "</span>",
          });
        });
        opts.push({ url: "/admin/gm#q=" + encodeURIComponent(q), html: svg("search", 16) + "<span>" + esc(L("See all results for ", "Ver todos os resultados para ")) + "“" + esc(q) + "”</span>" });
      } catch (_) {}
      sel = opts.length ? 0 : -1;
      render();
    }
    input.addEventListener("input", function () {
      clearTimeout(timer);
      var q = input.value.trim();
      if (!q) { pop.hidden = true; return; }
      timer = setTimeout(function () { lookup(q); }, 250);
    });
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown" && opts.length) { ev.preventDefault(); sel = (sel + 1) % opts.length; render(); }
      else if (ev.key === "ArrowUp" && opts.length) { ev.preventDefault(); sel = (sel - 1 + opts.length) % opts.length; render(); }
      else if (ev.key === "Enter") {
        ev.preventDefault();
        var q = input.value.trim();
        if (sel >= 0 && opts[sel]) go(opts[sel].url);
        else if (q) go("/admin/gm#q=" + encodeURIComponent(q));
      } else if (ev.key === "Escape") { pop.hidden = true; input.blur(); }
    });
    input.addEventListener("blur", function () { setTimeout(function () { pop.hidden = true; }, 150); });
    document.addEventListener("keydown", function (ev) {
      var t = ev.target && ev.target.tagName;
      if (ev.key === "/" && t !== "INPUT" && t !== "TEXTAREA" && t !== "SELECT" && !openOverlays.length) { ev.preventDefault(); input.focus(); }
    });
  }

  // ── status heartbeat + reports badge ──
  function applyReportsCount(r) {
    var el = $("nav-reports-badge");
    if (!el || !r) return;
    var c = Number(r.open) || 0;
    el.hidden = c <= 0;
    el.textContent = c > 99 ? "99+" : String(c);
    el.title = c + L(" open reports about ", " denúncias abertas sobre ") + (Number(r.openTargets) || 0) + L(" tamers", " tamers");
  }
  async function refreshReportsBadge() { applyReportsCount(await api("/admin/api/reports/count")); }
  // Maintenance pill: { active, startedAt, endsAt } from the heartbeat (or the
  // maintenance page right after a change).
  function applyMaintenance(m) {
    var el = $("shell-maint");
    if (!el || !m) return;
    var on = !!m.active;
    el.hidden = !on;
    if (on) el.title = L("Players blocked since ", "Jogadores bloqueados desde ") + (m.startedAt ? fmtDateTime(m.startedAt) : "?") + " · " + (m.endsAt ? L("expected back ", "previsão de volta ") + fmtDateTime(m.endsAt) : L("no return estimate", "sem previsão de volta")) + L(" — click to manage", " — clique para gerenciar");
  }
  async function refreshStatus() {
    var s = await api("/admin/api/status", { timeoutMs: 10000 });
    var on = $("shell-online");
    if (on) on.textContent = s.online == null ? "" : fmtInt(s.online) + " online";
    var conn = $("shell-conn");
    if (conn) conn.title = L("Server up for ", "Servidor no ar há ") + fmtSecs(s.uptimeSec) + " · RAM " + fmtInt(s.rssMb) + " MB · " + (s.env || "");
    if (s.reports) applyReportsCount(s.reports);
    if (s.maintenance) applyMaintenance(s.maintenance);
    if (!document.hidden) setLive("live");
  }

  // ── auth gate ──
  function showGate(msg) {
    var g = $("gate");
    if (!g) return;
    g.hidden = false;
    document.body.classList.add("gated");
    $("gate-err").textContent = msg || "";
    setLive("off");
    var input = $("gate-user");
    if (input && !$("gate-login").hidden) setTimeout(function () { input.focus(); }, 50);
  }
  function hideGate() { var g = $("gate"); if (g) g.hidden = true; document.body.classList.remove("gated"); authLostShown = false; }
  var statusPoller = null;
  async function runAuthed() {
    renderUser();
    var allowed = applyAccess();
    if (me && me.mustChangePassword) { passwordDialog(true); return; }
    // Shell modules (AdminUiLayout: per-operator card layout) start right away, before the icon wait.
    try { document.dispatchEvent(new CustomEvent("admin:authed")); } catch (e) { console.error(e); }
    // Icons are cosmetic: never hold the page for more than 2.5s on them.
    await Promise.race([iconsReady, new Promise(function (r) { setTimeout(r, 2500); })]);
    // Heartbeat always; page callbacks only when this role may see the page.
    authedCallbacks.forEach(function (cb, i) { if (i > 0 && !allowed) return; try { cb(); } catch (e) { console.error(e); } });
  }
  async function enter() {
    try {
      await loadMe();
      hideGate();
      setLive("live");
      runAuthed();
    } catch (e) {
      if (e && e.status === 401) { storeToken(""); storeKey(""); showGate(L("Your session ended — sign in again.", "Sua sessão terminou — entre de novo.")); }
      else showGate((e && e.message) || "Error");
    }
  }
  var LOGIN_ERR = {
    INVALID_CREDENTIALS: L("Wrong username or password.", "Usuário ou senha errados."),
    TOO_MANY_ATTEMPTS: L("Too many attempts — this account is blocked for 15 minutes.", "Muitas tentativas — conta bloqueada por 15 minutos."),
    ACCOUNT_LOCKED: L("This account is locked. Talk to an admin.", "Esta conta está travada. Fale com um admin."),
  };

  async function boot() {
    applyI18n(document);
    try {
      var savedTheme = lsGet("mt_theme");
      if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);
    } catch (_) {}
    renderThemeBtn();
    var tb = $("theme-toggle");
    if (tb) tb.addEventListener("click", toggleTheme);
    initSidebar();
    initUserMenu();
    initSearch();

    var loginForm = $("gate-login"), masterForm = $("gate-master");
    if (loginForm) loginForm.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      var u = $("gate-user").value.trim(), pw = $("gate-pass").value;
      if (!u || !pw) return;
      var btn = $("gate-enter");
      try {
        var r = await busy(btn, function () {
          return fetch("/admin/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: u, password: pw }) });
        });
        var b = null; try { b = await r.json(); } catch (_) {}
        if (!r.ok) { $("gate-err").textContent = (b && LOGIN_ERR[b.error]) || (r.status === 429 ? LOGIN_ERR.TOO_MANY_ATTEMPTS : (b && b.error) || ("HTTP " + r.status)); return; }
        storeKey("");
        storeToken(b.token, $("gate-remember").checked);
        $("gate-pass").value = "";
        me = b.me;
        hideGate();
        setLive("live");
        runAuthed();
      } catch (e) { $("gate-err").textContent = (e && e.message) || "Error"; }
    });
    if (masterForm) masterForm.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      var candidate = $("gate-key").value.trim();
      if (!candidate) return;
      storeToken(""); storeKey(candidate);
      $("gate-key").value = "";
      await busy($("gate-key-enter"), enter);
    });
    var useKey = $("gate-use-key"), useLogin = $("gate-use-login");
    if (useKey) useKey.addEventListener("click", function () { loginForm.hidden = true; masterForm.hidden = false; $("gate-err").textContent = ""; setTimeout(function () { $("gate-key").focus(); }, 30); });
    if (useLogin) useLogin.addEventListener("click", function () { masterForm.hidden = true; loginForm.hidden = false; $("gate-err").textContent = ""; setTimeout(function () { $("gate-user").focus(); }, 30); });

    // One heartbeat per tab, shared by every page (status pill + reports
    // badge in a single cheap request). Index 0: runs even without page access.
    authedCallbacks.unshift(function () {
      if (statusPoller) { statusPoller.now(); return; }
      statusPoller = poll(function () {
        return refreshStatus().catch(function (e) { setLive("err"); throw e; });
      }, 45000, { maxBackoffMs: 300000 });
    });

    if (!key && !token) { showGate(""); return; }
    await enter();
  }

  document.addEventListener("DOMContentLoaded", boot);

  return {
    api: api, download: download, copy: copy, busy: busy,
    toast: toast, esc: esc, qs: qs, svg: svg, initials: initials,
    poll: poll, setLive: setLive, markUpdated: markUpdated,
    refreshReportsBadge: function () { refreshReportsBadge().catch(function () {}); },
    applyMaintenance: applyMaintenance,
    getModerator: getModerator,
    onAuthed: function (cb) { authedCallbacks.push(cb); },
    me: function () { return me; }, can: can, L: L, lang: function () { return LANG; }, setLang: setLang, i18n: applyI18n,
    logout: logout, roleLabel: roleLabel,
    iconsReady: iconsReady,
    icon: icon, hasIcon: function (c, id) { return !!iconEntry(c, id); }, itemName: itemName, itemRarity: itemRarity, items: items, itemChip: itemChip, rarityKey: rarityKey,
    manifest: function () { return MANIFEST; },
    modal: modal, drawer: drawer, confirm: confirmDlg, prompt: promptDlg,
    theme: effectiveTheme,
    fmtInt: fmtInt, fmtFloat: fmtFloat, fmtCompact: fmtCompact, fmtRatioPct: fmtRatioPct, fmtPct: fmtPct,
    fmtMoney: fmtMoney, fmtSecs: fmtSecs, fmtBytes: fmtBytes, fmtBps: fmtBps,
    fmtDateTime: fmtDateTime, fmtDate: fmtDate, fmtDay: fmtDay, fmtAgo: fmtAgo,
    delta: delta, deltaHtml: deltaHtml,
  };
})();
`;
