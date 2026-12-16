// src/modules/admin/panel/pages/overview.ts
//
// Dashboard (/admin/dashboard), Server (/admin/system/server) and Audit log (/admin/system/audit).
// English by default, Portuguese via Admin.L(en, pt) / data-pt.
// NOTE: TS template strings — no backticks / dollar-brace in the client code.

import { svgIcon } from "../ui/icons.js";
import { renderAdminPage } from "../ui/shell.js";

const KPI_TILE_JS = /* js */ `
    function tile(o) {
      return '<div class="kpi' + (o.cls ? " " + o.cls : "") + '"' + (o.href ? ' data-href="' + o.href + '" role="link" tabindex="0"' : "") + ' title="' + A.esc(o.title || "") + '">' +
        '<div class="k-label">' + A.esc(o.label) + '</div><div class="k-row"><div class="k-value">' + o.value + "</div>" + (o.spark || "") + "</div>" +
        '<div class="k-sub">' + (o.sub || "") + "</div></div>";
    }
    function bindTiles(host) {
      host.querySelectorAll("[data-href]").forEach(function (el) {
        el.addEventListener("click", function () { location.href = el.dataset.href; });
        el.addEventListener("keydown", function (ev) { if (ev.key === "Enter") location.href = el.dataset.href; });
      });
    }
`;

/* ───────────────────────────────── Dashboard ───────────────────────────────── */

const DASHBOARD_BODY = /* html */ `
  <section class="kpis" id="kpis" aria-label="Key indicators" data-pt-aria-label="Indicadores principais"></section>
  <div class="g2">
    <div class="card">
      <div class="hd"><div><h2 data-pt="Novas contas por dia">New accounts per day</h2><div class="desc" data-pt="Últimos 14 dias (UTC), convidados incluídos">Last 14 days (UTC), guests included</div></div></div>
      <div class="bd"><div class="chart" id="ch-signups"></div></div>
    </div>
    <div class="card">
      <div class="hd"><div><h2 data-pt="Online por mapa">Online by map</h2><div class="desc" data-pt="Tamers conectados agora">Tamers connected now</div></div>
        <div class="hd-actions"><a class="btn sm" href="/admin/gm">${svgIcon("users", 14)} <span data-pt="Jogadores">Players</span></a></div>
      </div>
      <div class="bd"><div class="chart" id="ch-maps"></div></div>
    </div>
  </div>
  <div class="card">
    <div class="hd"><div><h2 data-pt="Tamers por nível">Tamers by level</h2><div class="desc" data-pt="Onde os jogadores estão na progressão">Where the players are in the progression</div></div></div>
    <div class="bd"><div class="chart" id="ch-levels"></div></div>
  </div>
  <div class="g2">
    <div class="card">
      <div class="hd"><h2 data-pt="Tamers mais novos">Newest tamers</h2></div>
      <div class="bd tight" id="tb-newest"></div>
    </div>
    <div class="card">
      <div class="hd"><h2 data-pt="Maiores níveis">Highest levels</h2></div>
      <div class="bd tight" id="tb-top"></div>
    </div>
  </div>
`;

const DASHBOARD_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    function $(id) { return document.getElementById(id); }
${KPI_TILE_JS}
    function playerLink(r) { return '<a href="/admin/gm#' + Number(r.accountId) + '"><b>' + A.esc(r.name) + "</b></a>"; }
    async function load() {
      var d = await A.api("/admin/api/dashboard");
      var k = d.kpis;
      $("kpis").innerHTML = [
        tile({ label: L("Online now", "Online agora"), value: A.fmtInt(k.online), sub: L("tamers in the world", "tamers no mundo"), cls: k.online ? "ok" : "", href: "/admin/gm" }),
        tile({ label: L("Active 24 h", "Ativos 24 h"), value: A.fmtInt(k.active24h), sub: A.fmtInt(k.active7d) + L(" in 7 days", " em 7 dias") }),
        tile({ label: L("New accounts 24 h", "Contas novas 24 h"), value: A.fmtInt(k.new24h), sub: A.fmtInt(k.new7d) + L(" in 7 days", " em 7 dias"), spark: A.chart.spark(d.signups.map(function (x) { return x.signups; })) }),
        tile({ label: L("Accounts", "Contas"), value: A.fmtInt(k.accounts), sub: A.fmtInt(k.guests) + L(" guests · ", " convidados · ") + A.fmtInt(k.tamers) + " tamers" }),
        tile({ label: L("Open reports", "Denúncias abertas"), value: A.fmtInt(k.openReports), cls: k.openReports ? "warn" : "", href: "/admin/moderation" }),
        tile({ label: L("Anti-cheat 24 h", "Anti-cheat 24 h"), value: A.fmtInt(k.cheats24h), cls: k.cheats24h ? "warn" : "", href: "/admin/anticheat" }),
        tile({ label: L("Banned", "Banidos"), value: A.fmtInt(k.banned) }),
        tile({ label: L("Gold in the economy", "Ouro na economia"), value: A.fmtCompact(k.goldInEconomy), sub: L("held by every tamer", "com todos os tamers") }),
      ].join("");
      bindTiles($("kpis"));
      A.chart.bars($("ch-signups"), { labels: d.signups.map(function (x) { return A.fmtDay(x.day); }), series: [{ name: L("New accounts", "Contas novas"), values: d.signups.map(function (x) { return x.signups; }) }], height: 230, integer: true });
      A.chart.donut($("ch-maps"), { items: d.onlineByMap.map(function (m) { return { label: m.name, value: m.count }; }), size: 190, centerLabel: "online", centerValue: A.fmtInt(k.online), emptyText: L("Nobody online.", "Ninguém online.") });
      var buckets = {};
      d.levels.forEach(function (r) { var b = r.level <= 10 ? String(r.level) : r.level <= 50 ? Math.floor((r.level - 1) / 5) * 5 + 1 + "-" + (Math.floor((r.level - 1) / 5) * 5 + 5) : "51+"; buckets[b] = (buckets[b] || 0) + r.count; });
      var keys = Object.keys(buckets).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
      A.chart.bars($("ch-levels"), { labels: keys.map(function (x) { return L("Lv ", "Nv ") + x; }), series: [{ name: "Tamers", values: keys.map(function (x) { return buckets[x]; }) }], height: 200, integer: true });
      A.table($("tb-newest"), { columns: [
        { key: "name", label: "Tamer", render: playerLink },
        { key: "level", label: L("Level", "Nível"), align: "r" },
        { key: "createdAt", label: L("Created", "Criado"), render: function (r) { return A.esc(A.fmtAgo(r.createdAt)); } },
      ], rows: d.newest, empty: L("No tamer yet.", "Nenhum tamer ainda.") });
      A.table($("tb-top"), { columns: [
        { key: "name", label: "Tamer", render: playerLink },
        { key: "level", label: L("Level", "Nível"), align: "r" },
        { key: "dexCaughtCount", label: "Monsterdex", align: "r" },
      ], rows: d.topLevel, empty: L("No tamer yet.", "Nenhum tamer ainda.") });
      A.markUpdated();
    }
    var poller = null;
    A.onAuthed(function () { if (!poller) poller = A.poll(load, 30000, { maxBackoffMs: 300000 }); else poller.now(); });
  })();
`;

export function renderAdminDashboardHtml(): string {
  return renderAdminPage({
    title: { en: "Dashboard", pt: "Dashboard" },
    subtitle: {
      en: "Players, sign-ups, moderation and the economy at a glance",
      pt: "Jogadores, cadastros, moderação e economia num relance",
    },
    active: "dashboard",
    body: DASHBOARD_BODY,
    script: DASHBOARD_SCRIPT,
  });
}

/* ────────────────────────────────── Server ─────────────────────────────────── */

const SERVER_BODY = /* html */ `
  <section class="kpis" id="kpis"></section>
  <div class="g2">
    <div class="card">
      <div class="hd"><div><h2 data-pt="Este processo">This process</h2><div class="desc" id="proc-desc"></div></div></div>
      <div class="bd"><div class="stats" id="proc-stats"></div></div>
    </div>
    <div class="card">
      <div class="hd"><div><h2 data-pt="Dados do jogo e configuração">Game data and settings</h2><div class="desc" data-pt="Exportados do Unity (Backend › Export)">Exported from Unity (Backend › Export)</div></div></div>
      <div class="bd"><dl class="kv" id="kv-data" style="display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;font-size:13px"></dl></div>
    </div>
  </div>
  <div class="card">
    <div class="hd"><div><h2 data-pt="Salas do mundo (canais)">World rooms (channels)</h2><div class="desc" data-pt="Uma sala por canal de mapa, em todos os processos">One room per map channel, on every process</div></div></div>
    <div class="bd tight" id="tb-rooms"></div>
  </div>
`;

const SERVER_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    function $(id) { return document.getElementById(id); }
${KPI_TILE_JS}
    function stat(label, value) { return '<div class="stat"><div class="s-label">' + A.esc(label) + '</div><div class="s-value">' + value + "</div></div>"; }
    async function load() {
      var s = await A.api("/admin/api/server");
      var p = s.process, players = s.rooms.reduce(function (a, r) { return a + r.clients; }, 0);
      $("kpis").innerHTML = [
        tile({ label: L("Online (cluster)", "Online (cluster)"), value: A.fmtInt(s.cluster.onlineCluster), sub: A.fmtInt(s.cluster.onlineHere) + L(" on this process", " neste processo"), cls: "ok" }),
        tile({ label: L("World rooms", "Salas do mundo"), value: A.fmtInt(s.rooms.length), sub: A.fmtInt(players) + L(" clients", " clientes") }),
        tile({ label: L("Memory (RSS)", "Memória (RSS)"), value: A.fmtInt(p.rssMb) + " MB", sub: "heap " + A.fmtInt(p.heapUsedMb) + " / " + A.fmtInt(p.heapTotalMb) + " MB" }),
        tile({ label: L("Up for", "No ar há"), value: A.fmtSecs(p.uptimeSec), sub: p.node }),
        tile({ label: L("Cluster", "Cluster"), value: s.cluster.redis ? "Redis" : L("single", "único"), sub: s.cluster.redis ? L("several processes", "vários processos") : L("one process, in-memory presence", "um processo, presença em memória") }),
      ].join("");
      $("proc-desc").textContent = p.id + " · pid " + p.pid + " · " + p.platform + " · " + p.env;
      $("proc-stats").innerHTML = [
        stat(L("Host memory free", "Memória livre do host"), A.fmtInt(p.hostFreeMb) + " / " + A.fmtInt(p.hostTotalMb) + " MB"),
        stat(L("Load (1/5/15 min)", "Carga (1/5/15 min)"), p.load.join(" · ")),
        stat(L("Chat log lines", "Linhas do chat"), A.fmtInt(s.chatLogLines)),
      ].join("");
      var g = s.gameData, st = s.settings;
      $("kv-data").innerHTML = [
        [L("Exported", "Exportado"), g.exportedAt ? A.fmtDateTime(g.exportedAt) : "-"],
        [L("Content", "Conteúdo"), A.fmtInt(g.species) + L(" monsters · ", " monstros · ") + A.fmtInt(g.items) + L(" items · ", " itens · ") + A.fmtInt(g.maps) + L(" maps · ", " mapas · ") + A.fmtInt(g.quests) + L(" quests · ", " missões · ") + A.fmtInt(g.skills) + " skills"],
        [L("Tick / patch", "Tick / patch"), st.worldTickMs + " ms / " + st.worldPatchMs + " ms"],
        [L("Saves", "Salvamentos"), L("every ", "a cada ") + st.saveIntervalSeconds + " s"],
        [L("Players per channel", "Jogadores por canal"), A.fmtInt(st.worldMaxClients)],
        [L("Reconnect window", "Janela de reconexão"), st.reconnectSeconds + " s"],
        [L("Database", "Banco de dados"), st.database],
      ].map(function (r) { return "<dt class='dim'>" + A.esc(r[0]) + "</dt><dd style='margin:0'>" + A.esc(r[1]) + "</dd>"; }).join("");
      A.table($("tb-rooms"), { columns: [
        { key: "mapId", label: L("Map", "Mapa"), render: function (r) { return "<b>" + A.esc(A.itemName("map", r.mapId)) + '</b> <span class="dim mono">' + A.esc(r.mapId) + "</span>"; } },
        { key: "clients", label: L("Players", "Jogadores"), align: "r", render: function (r) { return A.fmtInt(r.clients) + ' <span class="dim">/ ' + A.fmtInt(r.maxClients) + "</span>"; } },
        { key: "locked", label: L("State", "Estado"), render: function (r) { return r.locked ? '<span class="badge warn">' + A.esc(L("full / locked", "cheia / travada")) + "</span>" : '<span class="badge ok">' + A.esc(L("open", "aberta")) + "</span>"; } },
        { key: "processId", label: L("Process", "Processo"), render: function (r) { return '<span class="mono dim">' + A.esc(r.processId) + "</span>"; } },
        { key: "roomId", label: L("Room", "Sala"), render: function (r) { return '<span class="mono dim">' + A.esc(r.roomId) + "</span>"; } },
        { key: "createdAt", label: L("Opened", "Aberta"), render: function (r) { return r.createdAt ? A.esc(A.fmtAgo(r.createdAt)) : "-"; } },
      ], rows: s.rooms, empty: L("No world room open (nobody played since the start).", "Nenhuma sala aberta (ninguém jogou desde o início).") });
      A.markUpdated();
    }
    var poller = null;
    A.onAuthed(function () { A.catalog(); if (!poller) poller = A.poll(load, 10000, { maxBackoffMs: 120000 }); else poller.now(); });
  })();
`;

export function renderAdminServerHtml(): string {
  return renderAdminPage({
    title: { en: "Server", pt: "Servidor" },
    subtitle: {
      en: "Processes, memory, world rooms and the loaded game data",
      pt: "Processos, memória, salas do mundo e os dados do jogo carregados",
    },
    active: "server",
    body: SERVER_BODY,
    script: SERVER_SCRIPT,
  });
}

/* ────────────────────────────────── Audit ──────────────────────────────────── */

const AUDIT_BODY = /* html */ `
  <div class="card">
    <div class="toolbar">
      <input class="in" id="au-target" placeholder="Target (#account, @staff)" data-pt-placeholder="Alvo (#conta, @equipe)" style="width:200px" autocomplete="off">
      <select class="in" id="au-action" style="width:240px"></select>
      <button type="button" class="btn sm" id="au-refresh">${svgIcon("refresh", 14)} <span data-pt="Atualizar">Refresh</span></button>
    </div>
    <div class="bd tight tbl-wrap">
      <table class="tbl">
        <thead><tr><th data-pt="Quando">When</th><th data-pt="Quem">Who</th><th data-pt="Ação">Action</th><th data-pt="Alvo">Target</th><th data-pt="Detalhe">Detail</th><th>IP</th></tr></thead>
        <tbody id="au-body"><tr><td class="empty" colspan="6">Loading…</td></tr></tbody>
      </table>
    </div>
    <div class="bd" style="text-align:center"><button type="button" class="btn sm" id="au-more" hidden data-pt="Carregar mais">Load more</button></div>
  </div>
`;

const AUDIT_SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    var rows = [], last = null;
    function $(id) { return document.getElementById(id); }
    var ACTIONS = {
      "gm.grant": [L("Gave gold / items", "Deu ouro / itens"), "accent"], "gm.take_item": [L("Took items", "Tirou itens"), "warn"],
      "gm.give_monster": [L("Gave a monster", "Deu monstro"), "accent"], "gm.set_gold": [L("Set gold", "Definiu ouro"), "warn"],
      "gm.set_level": [L("Set level", "Definiu nível"), "warn"], "gm.rename": [L("Renamed", "Renomeou"), "warn"],
      "gm.edit_monster": [L("Edited a monster", "Editou monstro"), "warn"], "gm.remove_monster": [L("Released a monster", "Libertou monstro"), "bad"],
      "gm.heal_monsters": [L("Healed monsters", "Curou monstros"), ""], "gm.reset_quest": [L("Reset quests", "Resetou missões"), "warn"],
      "gm.teleport": [L("Teleported", "Teleportou"), ""], "gm.ban": [L("Banned", "Baniu"), "bad"], "gm.unban": [L("Unbanned", "Desbaniu"), "ok"],
      "gm.kick": [L("Kicked", "Derrubou"), "warn"], "gm.mute": [L("Muted", "Silenciou"), "warn"], "gm.unmute": [L("Unmuted", "Liberou chat"), "ok"],
      "gm.mail": [L("Sent mail", "Enviou correio"), "info"], "mail.everyone": [L("MAIL TO EVERYONE", "CORREIO PARA TODOS"), "bad"],
      "chat.announce": [L("Announcement", "Anúncio"), "info"], "reports.resolve": [L("Resolved a report", "Resolveu denúncia"), "ok"],
      "auth.login": [L("Signed in", "Entrou"), "ok"], "auth.login_failed": [L("Failed sign-in", "Login falhou"), "warn"], "auth.blocked": [L("Blocked (too many attempts)", "Bloqueado (tentativas)"), "bad"],
      "team.account_created": [L("Created staff account", "Criou conta da equipe"), "accent"], "team.account_locked": [L("Locked staff account", "Travou conta da equipe"), "bad"],
      "team.role_permissions": [L("Changed role permissions", "Mudou permissões"), "accent"], "team.lock_all": [L("LOCKED ALL STAFF", "TRAVOU TODA A EQUIPE"), "bad"],
    };
    function row(e) {
      var lab = ACTIONS[e.action] || [e.action, ""];
      var d = e.detail ? JSON.stringify(e.detail) : "";
      var target = e.target ? (/^#\\d+$/.test(e.target) ? '<a href="/admin/gm' + A.esc(e.target) + '">' + A.esc(e.target) + "</a>" : A.esc(e.target)) : '<span class="dim">—</span>';
      return '<tr><td title="' + A.esc(A.fmtDateTime(e.createdAt)) + '">' + A.esc(A.fmtAgo(e.createdAt)) + "</td>" +
        "<td><b>" + A.esc(e.actorName) + '</b> <span class="dim">' + A.esc(A.roleLabel(e.actorRole)) + "</span></td>" +
        '<td><span class="pill ' + lab[1] + '">' + A.esc(lab[0]) + "</span></td><td>" + target + "</td>" +
        '<td title="' + A.esc(d) + '"><span class="mono" style="font-size:11.5px">' + A.esc(d.length > 140 ? d.slice(0, 140) + "…" : d) + "</span></td>" +
        '<td class="mono">' + A.esc(e.ip || "") + "</td></tr>";
    }
    async function load(more) {
      var q = ["limit=100"];
      var target = $("au-target").value.trim();
      if (target) q.push("target=" + encodeURIComponent(target));
      if ($("au-action").value) q.push("action=" + encodeURIComponent($("au-action").value));
      if (more && last) q.push("beforeId=" + last);
      var r = await A.api("/admin/api/audit?" + q.join("&"));
      rows = more ? rows.concat(r.entries) : r.entries;
      last = rows.length ? rows[rows.length - 1].id : null;
      $("au-more").hidden = r.entries.length < 100;
      $("au-body").innerHTML = rows.length ? rows.map(row).join("") : '<tr><td class="empty" colspan="6">' + A.esc(L("Nothing yet.", "Nada ainda.")) + "</td></tr>";
      A.markUpdated();
    }
    $("au-action").innerHTML = '<option value="">' + A.esc(L("Every action", "Todas as ações")) + "</option>" + Object.keys(ACTIONS).map(function (k) { return '<option value="' + k + '">' + A.esc(ACTIONS[k][0]) + "</option>"; }).join("");
    function reload() { load(false).catch(function (e) { A.toast(e.message, "bad"); }); }
    $("au-action").addEventListener("change", reload);
    $("au-target").addEventListener("keydown", function (e) { if (e.key === "Enter") reload(); });
    $("au-refresh").addEventListener("click", reload);
    $("au-more").addEventListener("click", function () { load(true).catch(function (e) { A.toast(e.message, "bad"); }); });
    A.onAuthed(reload);
  })();
`;

export function renderAdminAuditHtml(): string {
  return renderAdminPage({
    title: { en: "Audit log", pt: "Auditoria" },
    subtitle: {
      en: "Every change the staff made, every sign-in",
      pt: "Toda mudança feita pela equipe, toda entrada no painel",
    },
    active: "audit",
    body: AUDIT_BODY,
    script: AUDIT_SCRIPT,
  });
}
