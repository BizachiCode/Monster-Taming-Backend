// src/modules/admin/panel/pages/moderation.ts
//
// Reports (/admin/moderation), Anti-cheat (/admin/anticheat), Chat & announcements (/admin/chat) and
// Mail & gifts (/admin/mailbox).
// English by default, Portuguese via Admin.L(en, pt) / data-pt.
// NOTE: TS template strings — no backticks / dollar-brace in the client code.

import { svgIcon } from "../ui/icons.js";
import { renderAdminPage } from "../ui/shell.js";

/* ───────────────────────────────── Reports ─────────────────────────────────── */

const REPORTS_BODY = /* html */ `
  <style>
    .rep { border-bottom: 1px solid var(--border); padding: 14px 18px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 18px; }
    .rep:last-child { border-bottom: none; }
    .rep .who { font-size: 14px; }
    .rep .meta { color: var(--text-3); font-size: 12px; margin-top: 2px; }
    .rep .lines { grid-column: 1 / -1; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: 8px; padding: 8px 12px; font-size: 12.5px; }
    .rep .lines div { padding: 2px 0; }
    .rep .acts { display: flex; gap: 6px; align-items: flex-start; flex-wrap: wrap; justify-content: flex-end; }
  </style>
  <div class="row" style="margin-bottom:16px"><div id="rep-status"></div><input class="in" id="rep-filter" placeholder="Filter by tamer" data-pt-placeholder="Filtrar por tamer" style="width:220px"></div>
  <div class="card"><div id="rep-list"><div class="empty-state">Loading…</div></div></div>
`;

const REPORTS_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    var status = "open", rows = [];
    function $(id) { return document.getElementById(id); }
    var REASON = { spam: "Spam", abuse: L("Abuse", "Abuso"), cheating: L("Cheating", "Trapaça"), name: L("Offensive name", "Nome ofensivo"), other: L("Other", "Outro") };
    A.segmented($("rep-status"), { value: status, options: [{ value: "open", label: L("Open", "Abertas") }, { value: "resolved", label: L("Resolved", "Resolvidas") }], onChange: function (v) { status = v; load(); } });
    function render() {
      var q = $("rep-filter").value.trim().toLowerCase();
      var list = rows.filter(function (r) { return !q || (r.target + " " + r.reporter).toLowerCase().indexOf(q) >= 0; });
      $("rep-list").innerHTML = list.length ? list.map(function (r) {
        return '<div class="rep" data-id="' + r.id + '"><div><div class="who"><b>' + A.esc(r.target) + "</b> " + A.esc(L("reported by ", "denunciado por ")) + A.esc(r.reporter) +
          ' <span class="badge warn">' + A.esc(REASON[r.reason] || r.reason) + "</span></div>" +
          '<div class="meta">' + A.esc(A.fmtDateTime(r.createdAt)) + (r.mapId ? " · " + A.esc(A.itemName("map", r.mapId)) : "") + " · #" + r.id + (r.resolution ? " · " + A.esc(L("resolution: ", "resolução: ")) + A.esc(r.resolution) : "") + "</div>" +
          (r.text ? '<div style="margin-top:6px">“' + A.esc(r.text) + "”</div>" : "") + "</div>" +
          '<div class="acts">' + (status === "open" && A.can("reports.moderate") ?
            '<button type="button" class="btn sm" data-act="dismiss">' + A.esc(L("No action", "Sem ação")) + "</button>" +
            '<button type="button" class="btn sm" data-act="mute">' + A.svg("message", 14) + " " + A.esc(L("Mute 1 h", "Silenciar 1 h")) + "</button>" +
            '<button type="button" class="btn sm danger-ghost" data-act="ban">' + A.svg("ban", 14) + " " + A.esc(L("Ban 24 h", "Banir 24 h")) + "</button>" : "") +
          '<a class="btn sm ghost" href="/admin/gm#q=' + encodeURIComponent(r.target) + '">' + A.svg("user", 14) + " " + A.esc(L("Open player", "Abrir jogador")) + "</a></div>" +
          '<div class="lines">' + ((r.chatLog || []).length ? r.chatLog.map(function (l) { return "<div><span class=\\"dim\\">" + A.esc(new Date(l.at).toLocaleTimeString()) + " [" + A.esc(l.channel) + "]</span> " + A.esc(l.text) + "</div>"; }).join("") : '<span class="dim">' + A.esc(L("No chat line kept (the reporter had not received messages from them).", "Nenhuma fala guardada (quem denunciou não tinha recebido mensagens dele).")) + "</span>") + "</div></div>";
      }).join("") : '<div class="empty-state">' + A.svg("flag", 22) + A.esc(status === "open" ? L("No open report. Nice!", "Nenhuma denúncia aberta.") : L("Nothing resolved yet.", "Nada resolvido ainda.")) + "</div>";
      $("rep-list").querySelectorAll("[data-act]").forEach(function (b) {
        b.addEventListener("click", function () { act(Number(b.closest(".rep").dataset.id), b.dataset.act); });
      });
    }
    async function act(id, kind) {
      var r = rows.find(function (x) { return x.id === id; });
      if (!r) return;
      var body = { id: id, resolution: kind === "dismiss" ? "no action" : kind === "mute" ? "muted 1 h" : "banned 24 h" };
      if (kind === "mute") body.muteMinutes = 60;
      if (kind === "ban") {
        var ok = await A.confirm({ title: L("Ban ", "Banir ") + r.target + "?", message: L("Bans the player for 24 hours and closes the report.", "Bane o jogador por 24 horas e fecha a denúncia."), confirmLabel: L("Ban", "Banir"), danger: true });
        if (!ok) return;
        body.banHours = 24;
      }
      try { await A.api("/admin/api/reports/resolve", { method: "POST", body: JSON.stringify(body) }); A.toast(L("Report closed", "Denúncia fechada"), "ok"); A.refreshReportsBadge(); load(); }
      catch (e) { A.toast(e.message, "bad"); }
    }
    async function load() {
      var r = await A.api("/admin/api/reports/list?status=" + status + "&limit=200");
      rows = r.reports || [];
      render();
      A.markUpdated();
    }
    $("rep-filter").addEventListener("input", render);
    var poller = null;
    A.onAuthed(function () {
      var h = decodeURIComponent((location.hash || "").replace("#", ""));
      if (h.indexOf("target=") === 0) $("rep-filter").value = h.slice(7);
      A.catalog();
      if (!poller) poller = A.poll(load, 30000, { maxBackoffMs: 300000 }); else poller.now();
    });
  })();
`;

export function renderAdminReportsHtml(): string {
  return renderAdminPage({
    title: { en: "Reports", pt: "Denúncias" },
    subtitle: {
      en: "What players reported, with the chat lines they received",
      pt: "O que os jogadores denunciaram, com as falas que receberam",
    },
    active: "reports",
    body: REPORTS_BODY,
    script: REPORTS_SCRIPT,
  });
}

/* ──────────────────────────────── Anti-cheat ───────────────────────────────── */

const ANTICHEAT_BODY = /* html */ `
  <div class="callout">${svgIcon("shield", 16)}<div class="grow" data-pt="O servidor é autoritativo: movimento rápido demais, flood de mensagens e pacotes inválidos somam pontos. Ao passar do limite ele registra (logged) ou derruba o jogador (kicked).">The server is authoritative: moving too fast, message floods and invalid packets add points. Past the threshold it logs the player (logged) or kicks them (kicked).</div></div>
  <section class="kpis" id="kpis"></section>
  <div class="card">
    <div class="toolbar"><input class="in" id="ac-account" placeholder="Account #" data-pt-placeholder="Conta #" style="width:140px"><button type="button" class="btn sm" id="ac-refresh">${svgIcon("refresh", 14)} <span data-pt="Atualizar">Refresh</span></button></div>
    <div class="bd tight" id="tb-cheats"></div>
  </div>
`;

const ANTICHEAT_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    function $(id) { return document.getElementById(id); }
    function tile(label, value, cls) { return '<div class="kpi' + (cls ? " " + cls : "") + '"><div class="k-label">' + A.esc(label) + '</div><div class="k-row"><div class="k-value">' + value + '</div></div><div class="k-sub"></div></div>'; }
    async function load() {
      var acc = Number($("ac-account").value.replace("#", "")) || 0;
      var rows = (await A.api("/admin/api/cheat-reports?limit=200" + (acc ? "&accountId=" + acc : ""))).reports || [];
      var day = Date.now() - 86400000, kinds = {};
      rows.forEach(function (r) { kinds[r.kind] = (kinds[r.kind] || 0) + 1; });
      $("kpis").innerHTML = [
        tile(L("Events (24 h)", "Eventos (24 h)"), A.fmtInt(rows.filter(function (r) { return Date.parse(r.createdAt) > day; }).length), "warn"),
        tile(L("Kicks", "Derrubadas"), A.fmtInt(rows.filter(function (r) { return r.action === "kicked"; }).length), "bad"),
        tile(L("Accounts", "Contas"), A.fmtInt(Object.keys(rows.reduce(function (a, r) { a[r.accountId] = 1; return a; }, {})).length)),
      ].concat(Object.keys(kinds).slice(0, 4).map(function (k) { return tile(k, A.fmtInt(kinds[k])); })).join("");
      A.table($("tb-cheats"), { columns: [
        { key: "createdAt", label: L("When", "Quando"), render: function (r) { return '<span title="' + A.esc(A.fmtDateTime(r.createdAt)) + '">' + A.esc(A.fmtAgo(r.createdAt)) + "</span>"; } },
        { key: "accountId", label: L("Account", "Conta"), render: function (r) { return '<a href="/admin/gm#' + Number(r.accountId) + '">#' + Number(r.accountId) + "</a>"; } },
        { key: "kind", label: L("Kind", "Tipo"), render: function (r) { return '<span class="badge warn">' + A.esc(r.kind) + "</span>"; } },
        { key: "score", label: "Score", align: "r", render: function (r) { return A.fmtFloat(r.score, 1); } },
        { key: "action", label: L("Action", "Ação"), render: function (r) { return '<span class="badge ' + (r.action === "kicked" ? "bad" : "") + '">' + A.esc(r.action) + "</span>"; } },
        { key: "details", label: L("Details", "Detalhes"), sort: false, render: function (r) { return '<span class="mono dim" style="font-size:11.5px">' + A.esc(JSON.stringify(r.details || {}).slice(0, 160)) + "</span>"; } },
      ], rows: rows, pageSize: 25, empty: L("Nothing caught.", "Nada detectado.") });
      A.markUpdated();
    }
    $("ac-refresh").addEventListener("click", function () { load().catch(function (e) { A.toast(e.message, "bad"); }); });
    $("ac-account").addEventListener("keydown", function (e) { if (e.key === "Enter") load().catch(function (x) { A.toast(x.message, "bad"); }); });
    var poller = null;
    A.onAuthed(function () { if (!poller) poller = A.poll(load, 30000, { maxBackoffMs: 300000 }); else poller.now(); });
  })();
`;

export function renderAdminAntiCheatHtml(): string {
  return renderAdminPage({
    title: { en: "Anti-cheat", pt: "Anti-cheat" },
    subtitle: { en: "Violations the authoritative server caught", pt: "Violações que o servidor autoritativo pegou" },
    active: "anticheat",
    body: ANTICHEAT_BODY,
    script: ANTICHEAT_SCRIPT,
  });
}

/* ─────────────────────────────────── Chat ──────────────────────────────────── */

const CHAT_BODY = /* html */ `
  <style>
    .chat-log { font-size: 13px; max-height: 620px; overflow: auto; }
    .chat-log .ln { display: grid; grid-template-columns: 64px 74px 150px minmax(0, 1fr) auto; gap: 10px; align-items: baseline; padding: 6px 18px; border-bottom: 1px solid var(--border-soft); }
    .chat-log .ln:hover { background: var(--surface-2); }
    .chat-log .ln .tm { color: var(--text-3); font-variant-numeric: tabular-nums; }
    .chat-log .ln .nm { font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chat-log .ln .tx { overflow-wrap: anywhere; }
  </style>
  <div class="card" data-perm="chat.announce">
    <div class="hd"><div><h2 data-pt="Anunciar">Announce</h2><div class="desc" data-pt="Uma linha do sistema no chat de todos os jogadores online, em todos os mapas">A system line in the chat of every online player, on every map</div></div></div>
    <div class="bd row end">
      <label class="f"><span data-pt="Assinatura">Signed as</span><input id="an-from" class="in" maxlength="24" value="Game Master" style="width:170px"></label>
      <label class="f" style="flex:1"><span data-pt="Mensagem">Message</span><input id="an-text" class="in w100" maxlength="300" placeholder="Server restart in 10 minutes" data-pt-placeholder="Reinício do servidor em 10 minutos"></label>
      <button type="button" id="an-send" class="btn primary">${svgIcon("announce", 15)} <span data-pt="Enviar a todos">Send to everyone</span></button>
    </div>
  </div>
  <div class="card">
    <div class="hd"><div><h2 data-pt="Chat recente">Recent chat</h2><div class="desc" id="chat-desc"></div></div>
      <div class="hd-actions"><div id="chat-ch"></div><div class="searchbox">${svgIcon("search", 14)}<input id="chat-q" class="in sm" placeholder="Search" data-pt-placeholder="Buscar" style="width:180px"></div></div>
    </div>
    <div class="chat-log" id="chat-log"><div class="empty-state">Loading…</div></div>
  </div>
`;

const CHAT_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    var channel = "";
    function $(id) { return document.getElementById(id); }
    var CH = { local: [L("Local", "Local"), ""], global: [L("Global", "Global"), "info"], trade: [L("Trade", "Comércio"), "ok"], group: [L("Group", "Grupo"), "accent"], guild: [L("Guild", "Guilda"), "warn"], whisper: [L("Whisper", "Sussurro"), "bad"] };
    A.segmented($("chat-ch"), { value: "", options: [{ value: "", label: L("All", "Todos") }].concat(Object.keys(CH).map(function (k) { return { value: k, label: CH[k][0] }; })), onChange: function (v) { channel = v; load(); } });
    async function load() {
      var q = ["limit=300"];
      if (channel) q.push("channel=" + channel);
      var s = $("chat-q").value.trim(); if (s) q.push("search=" + encodeURIComponent(s));
      var r = await A.api("/admin/api/chat/recent?" + q.join("&"));
      $("chat-desc").textContent = L("Newest first · kept in memory by the server process ", "Mais novas primeiro · guardado na memória do processo ") + r.process;
      $("chat-log").innerHTML = r.lines.length ? r.lines.map(function (l) {
        var ch = CH[l.channel] || [l.channel, ""];
        return '<div class="ln"><span class="tm" title="' + A.esc(A.fmtDateTime(l.at)) + '">' + A.esc(new Date(l.at).toLocaleTimeString().slice(0, 5)) + '</span><span><span class="badge ' + ch[1] + '">' + A.esc(ch[0]) + "</span></span>" +
          '<span class="nm">' + A.esc(l.name) + (l.to ? ' <span class="dim">→ ' + A.esc(l.to) + "</span>" : "") + '</span><span class="tx">' + A.esc(l.text) + "</span>" +
          '<a class="btn sm ghost" href="/admin/gm#q=' + encodeURIComponent(l.name) + '">' + A.svg("user", 13) + "</a></div>";
      }).join("") : '<div class="empty-state">' + A.svg("message", 22) + A.esc(L("No message since the server started.", "Nenhuma mensagem desde que o servidor iniciou.")) + "</div>";
      A.markUpdated();
    }
    $("chat-q").addEventListener("keydown", function (e) { if (e.key === "Enter") load(); });
    $("an-send").addEventListener("click", async function () {
      var text = $("an-text").value.trim();
      if (!text) { A.toast(L("Write the message", "Escreva a mensagem"), "bad"); return; }
      var ok = await A.confirm({ title: L("Announce to everyone?", "Anunciar para todos?"), message: "“" + text + "”", confirmLabel: L("Send", "Enviar") });
      if (!ok) return;
      try {
        var r = await A.api("/admin/api/chat/announce", { method: "POST", body: JSON.stringify({ text: text, from: $("an-from").value.trim() }) });
        A.toast(L("Sent to ", "Enviado para ") + A.fmtInt(r.online) + L(" online player(s)", " jogador(es) online"), "ok");
        $("an-text").value = "";
      } catch (e) { A.toast(e.message, "bad"); }
    });
    var poller = null;
    A.onAuthed(function () { if (!poller) poller = A.poll(load, 5000, { maxBackoffMs: 60000 }); else poller.now(); });
  })();
`;

export function renderAdminChatHtml(): string {
  return renderAdminPage({
    title: { en: "Chat & announcements", pt: "Chat e anúncios" },
    subtitle: {
      en: "What players are saying, live, and system messages to everyone",
      pt: "O que os jogadores estão falando, ao vivo, e mensagens do sistema para todos",
    },
    active: "chat",
    body: CHAT_BODY,
    script: CHAT_SCRIPT,
  });
}

/* ─────────────────────────────────── Mail ──────────────────────────────────── */

const MAIL_BODY = /* html */ `
  <div class="g2">
    <div class="card">
      <div class="hd"><div><h2 data-pt="Correio para um tamer">Mail to one tamer</h2><div class="desc" data-pt="Também dá para enviar pela página do jogador">You can also send it from the player's page</div></div></div>
      <div class="bd">
        <label class="f"><span data-pt="Tamer (nome exato)">Tamer (exact name)</span><input id="m1-name" class="in" maxlength="24"></label>
        <p class="help mt8" data-pt="Use a busca para achar a conta; o correio vai para o tamer dela.">Use the search to find the account; the mail goes to its tamer.</p>
        <button type="button" id="m1-find" class="btn mt8">${svgIcon("search", 15)} <span data-pt="Abrir jogador">Open player</span></button>
      </div>
    </div>
    <div class="card">
      <div class="hd"><div><h2 data-pt="Correio para TODOS os tamers">Mail to EVERY tamer</h2><div class="desc" data-pt="Presentes de evento, compensação depois de uma manutenção">Event gifts, compensation after maintenance</div></div></div>
      <div class="bd">
        <div class="row end">
          <label class="f"><span data-pt="De">From</span><input id="ma-from" class="in" maxlength="24" value="Game Master" style="width:170px"></label>
          <label class="f" style="flex:1"><span data-pt="Assunto">Subject</span><input id="ma-subject" class="in w100" maxlength="60"></label>
        </div>
        <label class="f mt12"><span data-pt="Texto">Text</span><textarea id="ma-body" class="in" maxlength="500" rows="3"></textarea></label>
        <div class="row end mt12">
          <label class="f"><span data-pt="Ouro anexado">Gold attached</span><input id="ma-gold" class="in" type="number" min="0" value="0" style="width:140px"></label>
          <label class="f"><span data-pt="Só quem jogou nos últimos (dias)">Only who played in the last (days)</span><input id="ma-days" class="in" type="number" min="1" placeholder="all" data-pt-placeholder="todos" style="width:120px"></label>
        </div>
        <div class="mt12" id="ma-editor"></div>
        <button type="button" id="ma-send" class="btn danger mt12">${svgIcon("users", 15)} <span data-pt="Enviar para todos">Send to everyone</span></button>
      </div>
    </div>
  </div>
`;

const MAIL_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L, editor = null;
    function $(id) { return document.getElementById(id); }
    $("m1-find").addEventListener("click", function () { var n = $("m1-name").value.trim(); if (n) location.href = "/admin/gm#q=" + encodeURIComponent(n); });
    $("ma-send").addEventListener("click", async function () {
      var subject = $("ma-subject").value.trim();
      if (!subject) { A.toast(L("Write a subject", "Escreva um assunto"), "bad"); return; }
      var items = editor ? editor.get().map(function (r) { return { itemId: r.itemId, quantity: r.amount }; }) : [];
      var gold = Number($("ma-gold").value || 0), days = Number($("ma-days").value || 0) || null;
      var ok = await A.confirm({
        title: L("Mail EVERY tamer?", "Enviar para TODOS os tamers?"),
        html: "<b>" + A.esc(subject) + "</b><br>" + A.esc(L("Attached: ", "Anexos: ")) + A.esc(A.fmtInt(gold)) + L(" gold", " de ouro") + (items.length ? ", " + items.length + L(" item(s)", " item(ns)") : "") +
          "<br>" + A.esc(days ? L("Tamers seen in the last ", "Tamers vistos nos últimos ") + days + L(" days", " dias") : L("Every tamer ever created", "Todos os tamers já criados")) + ". " + A.esc(L("There is no undo.", "Não dá para desfazer.")),
        confirmLabel: L("Send to everyone", "Enviar para todos"), danger: true, requireText: L("EVERYONE", "TODOS"),
      });
      if (!ok) return;
      try {
        var r = await A.busy(this, function () { return A.api("/admin/api/mail/everyone", { method: "POST", timeoutMs: 300000, body: JSON.stringify({ from: $("ma-from").value.trim(), subject: subject, body: $("ma-body").value, gold: gold, items: items, activeDays: days }) }); });
        A.toast(L("Mail delivered to ", "Correio entregue para ") + A.fmtInt(r.sent) + " tamers", "ok");
        $("ma-subject").value = ""; $("ma-body").value = ""; $("ma-gold").value = "0"; if (editor) editor.set([]);
      } catch (e) { A.toast(e.message, "bad"); }
    });
    A.onAuthed(function () {
      $("ma-send").hidden = !A.can("players.grantAll");
      A.catalog().then(function (c) { editor = A.rewardEditor($("ma-editor"), { catalog: { raw: c.raw, lists: c.lists, types: c.types.filter(function (t) { return t.rewardType === "Item"; }) }, value: [] }); });
    });
  })();
`;

export function renderAdminMailHtml(): string {
  return renderAdminPage({
    title: { en: "Mail & gifts", pt: "Correio e presentes" },
    subtitle: {
      en: "System mail with gold and items, to one tamer or to everyone",
      pt: "Correio do sistema com ouro e itens, para um tamer ou para todos",
    },
    active: "mail",
    body: MAIL_BODY,
    script: MAIL_SCRIPT,
  });
}
