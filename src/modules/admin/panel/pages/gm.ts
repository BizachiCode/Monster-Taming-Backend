// src/modules/admin/panel/pages/gm.ts
//
// Players (GM) page (/admin/gm): find a player (tamer name, e-mail, #account), see the account and the tamer
// (monsters, bag, warehouse, quests, mail, reports) and change it. While the player is online every change is
// applied by the room hosting them, in real time, and the page refreshes the live tamer every few seconds.
// Deep links: /admin/gm#<accountId> opens a player, /admin/gm#q=<text> searches (the topbar search uses both).
//
// English by default, Portuguese via Admin.L(en, pt) / data-pt.
// NOTE: TS template string — no backticks / dollar-brace in the client code.

import { svgIcon } from "../ui/icons.js";
import { renderAdminPage } from "../ui/shell.js";

const BODY = /* html */ `
  <style>
    .gm-grid { display: grid; grid-template-columns: 340px minmax(0, 1fr); gap: 20px; align-items: start; }
    @media (max-width: 1280px) { .gm-grid { grid-template-columns: minmax(0, 1fr); } }
    .p-head { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
    .p-head .who { flex: 1; min-width: 220px; }
    .p-head h2 { font-size: 20px; font-weight: 650; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .p-head .meta { color: var(--text-3); font-size: 12.5px; margin-top: 4px; display: flex; gap: 14px; flex-wrap: wrap; }
    .res-list .r { display: flex; align-items: center; gap: 10px; padding: 9px 14px; border-bottom: 1px solid var(--border); cursor: pointer; }
    .res-list .r:hover { background: var(--surface-2); }
    .res-list .r.sel { background: var(--accent-soft); }
    .res-list .r .t { flex: 1; min-width: 0; line-height: 1.25; }
    .res-list .r .t small { color: var(--text-3); }
    .mon-grid, .itm-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
    .mon, .itm { position: relative; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 12px 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); cursor: pointer; text-align: center; min-width: 0; }
    .mon:hover, .itm:hover { border-color: var(--accent-line); }
    .mon.on, .itm.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
    .mon .nm, .itm .nm { font-weight: 650; font-size: 13px; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mon .sub, .itm .sub { font-size: 11.5px; color: var(--text-3); width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mon .lv { position: absolute; top: 6px; left: 8px; font-size: 11px; font-weight: 700; color: var(--text-2); }
    .mon .sh { position: absolute; top: 6px; right: 8px; color: var(--warn); }
    .itm .qty { position: absolute; top: 6px; right: 8px; font-size: 11.5px; font-weight: 700; color: var(--text-2); }
    .hpbar { width: 100%; height: 5px; border-radius: 3px; background: var(--surface-3); overflow: hidden; }
    .hpbar i { display: block; height: 100%; background: var(--ok); }
    .sel-box { display: flex; gap: 12px; align-items: center; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); margin-bottom: 12px; }
    .sel-box .t { flex: 1; min-width: 0; }
    .sel-box .t b { display: block; font-size: 15px; }
    .live-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
    .kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; font-size: 13px; }
    .kv dt { color: var(--text-3); }
    .kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  </style>

  <div class="gm-grid">
    <div>
      <div class="card">
        <div class="hd"><h2 data-pt="Buscar jogador">Find player</h2></div>
        <div class="bd">
          <div class="row">
            <div class="searchbox" style="flex:1">${svgIcon("search", 15)}<input id="search-q" class="in w100" placeholder="Tamer name, e-mail or #account" data-pt-placeholder="Nome do tamer, e-mail ou #conta" aria-label="Find player" data-pt-aria-label="Buscar jogador"></div>
            <button type="button" id="search-btn" class="btn primary" data-pt="Buscar">Search</button>
          </div>
        </div>
        <div class="res-list" id="search-body"><div class="empty-state" data-pt="Digite e pressione Buscar.">Type and press Search.</div></div>
      </div>

      <div class="card">
        <div class="hd"><h2 data-pt="Online agora">Online now</h2>
          <div class="hd-actions"><span id="online-pill" class="badge ok"><span class="bdot"></span>0</span><button type="button" id="online-refresh" class="btn ghost sm icon" aria-label="Refresh list" data-pt-aria-label="Atualizar lista">${svgIcon("refresh", 14)}</button></div>
        </div>
        <div class="res-list" id="online-body"><div class="empty-state" data-pt="Ninguém online.">Nobody online.</div></div>
      </div>

      <div class="card">
        <div class="hd"><div><h2 data-pt="Para todos os jogadores">For every player</h2><div class="desc" data-pt="Anúncio no chat ou correio com presentes para todos">Chat announcement or mail with gifts to everyone</div></div></div>
        <div class="bd row">
          <a class="btn" href="/admin/chat" data-perm="chat.announce">${svgIcon("announce", 15)} <span data-pt="Anunciar">Announce</span></a>
          <a class="btn" href="/admin/mailbox" data-perm="players.grantAll">${svgIcon("gift", 15)} <span data-pt="Correio para todos">Mail everyone</span></a>
        </div>
      </div>
    </div>

    <div>
      <div class="card" id="p-empty">
        <div class="empty-state" style="padding:60px 16px">${svgIcon("user", 32)}<strong data-pt="Nenhum jogador selecionado">No player selected</strong><br><span data-pt="Busque à esquerda, clique em alguém online ou use a busca do topo (atalho /).">Search on the left, click someone online or use the top search (shortcut /).</span></div>
      </div>

      <div id="p-body" hidden>
        <div class="card">
          <div class="bd">
            <div class="p-head">
              <span class="avatar" id="p-avatar" style="width:64px;height:64px;font-size:22px;border-radius:12px">?</span>
              <div class="who">
                <h2><span id="p-name">—</span> <span id="p-id" class="pill id">#0</span> <span id="p-status" class="chips"></span></h2>
                <div class="meta" id="p-meta"></div>
              </div>
              <div class="row">
                <button type="button" id="btn-reload" class="btn sm" title="Reload the player" data-pt-title="Recarregar o jogador">${svgIcon("refresh", 14)} <span data-pt="Recarregar">Reload</span></button>
                <a id="lnk-reports" class="btn sm" href="/admin/moderation">${svgIcon("flag", 14)} <span data-pt="Denúncias">Reports</span></a>
              </div>
            </div>
            <div class="callout mt16" id="p-live" hidden>${svgIcon("zap", 16)}<div class="grow" id="p-live-text"></div></div>
            <div class="stats mt16" id="p-stats"></div>
          </div>
        </div>

        <div class="tabs" id="tabs" role="tablist">
          <button type="button" role="tab" data-tab="over" class="on">${svgIcon("user", 15)} <span data-pt="Visão geral">Overview</span></button>
          <button type="button" role="tab" data-tab="mons">${svgIcon("paw", 15)} <span data-pt="Monstros">Monsters</span> <span class="count" id="cnt-mons">0</span></button>
          <button type="button" role="tab" data-tab="items">${svgIcon("box", 15)} <span data-pt="Itens e ouro">Items & gold</span> <span class="count" id="cnt-items">0</span></button>
          <button type="button" role="tab" data-tab="prog">${svgIcon("trophy", 15)} <span data-pt="Progresso">Progress</span></button>
          <button type="button" role="tab" data-tab="mod">${svgIcon("shield", 15)} <span data-pt="Moderação">Moderation</span> <span class="count" id="cnt-reports">0</span></button>
          <button type="button" role="tab" data-tab="mail">${svgIcon("mail", 15)} <span data-pt="Correio">Mail</span> <span class="count" id="cnt-mails">0</span></button>
        </div>

        <section data-panel="over">
          <div class="g2">
            <div class="card">
              <div class="hd"><h2 data-pt="Conta">Account</h2></div>
              <div class="bd"><dl class="kv" id="kv-account"></dl></div>
            </div>
            <div class="card">
              <div class="hd"><h2 data-pt="Tamer">Tamer</h2></div>
              <div class="bd"><dl class="kv" id="kv-tamer"></dl></div>
            </div>
          </div>
          <div class="card">
            <div class="hd"><div><h2 data-pt="Equipe">Party</h2><div class="desc" data-pt="Os monstros que o tamer leva">The monsters the tamer carries</div></div></div>
            <div class="bd"><div class="mon-grid" id="over-party"></div></div>
          </div>
        </section>

        <section data-panel="mons" hidden>
          <div class="card">
            <div class="hd"><div><h2 data-pt="Monstro escolhido">Chosen monster</h2><div class="desc" data-pt="Clique num monstro da equipe ou do depósito">Click a monster of the party or the storage</div></div>
              <div class="hd-actions"><button type="button" id="btn-heal" class="btn sm" data-perm="players.edit">${svgIcon("heart", 14)} <span data-pt="Curar todos">Heal all</span></button></div>
            </div>
            <div class="bd">
              <div class="sel-box" id="sel-mon"></div>
              <div class="row end" data-perm="players.edit">
                <label class="f"><span data-pt="Nível">Level</span><input id="in-mon-level" class="in" type="number" min="1" value="1" style="width:90px"></label>
                <button type="button" id="btn-mon-level" class="btn" data-pt="Definir nível">Set level</button>
                <label class="f"><span data-pt="Apelido">Nickname</span><input id="in-mon-nick" class="in" maxlength="24" style="width:180px"></label>
                <button type="button" id="btn-mon-nick" class="btn" data-pt="Renomear">Rename</button>
                <button type="button" id="btn-mon-remove" class="btn danger-ghost" data-pt="Libertar">Release</button>
              </div>
            </div>
            <div class="bd sep" data-perm="players.grant">
              <h3 class="sec" data-pt="Dar um monstro">Give a monster</h3>
              <div class="row end">
                <label class="f"><span data-pt="Espécie">Species</span><button type="button" class="btn" id="btn-pick-species" style="min-width:200px;justify-content:flex-start">${svgIcon("paw", 15)} <span id="pick-species-lbl" data-pt="Escolher…">Pick…</span></button></label>
                <label class="f"><span data-pt="Nível">Level</span><input id="in-give-level" class="in" type="number" min="1" value="5" style="width:90px"></label>
                <label class="switch" style="margin-bottom:8px"><input type="checkbox" id="in-give-shiny"><span class="track"></span><span>Shiny</span></label>
                <button type="button" id="btn-give-mon" class="btn primary">${svgIcon("plus", 15)} <span data-pt="Dar">Give</span></button>
              </div>
            </div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Equipe">Party</h2></div>
            <div class="bd"><div class="mon-grid" id="mon-party"></div></div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Depósito">Storage</h2><div class="hd-actions"><div class="searchbox">${svgIcon("search", 14)}<input id="mon-filter" class="in sm" placeholder="Filter" data-pt-placeholder="Filtrar" style="width:180px"></div></div></div>
            <div class="bd"><div class="mon-grid" id="mon-storage"></div></div>
          </div>
        </section>

        <section data-panel="items" hidden>
          <div class="card">
            <div class="hd"><div><h2 data-pt="Ouro">Gold</h2><div class="desc" id="gold-desc"></div></div></div>
            <div class="bd row end" data-perm="players.grant">
              <label class="f"><span data-pt="Somar">Add</span><input id="in-gold-add" class="in" type="number" min="1" value="1000" style="width:140px"></label>
              <button type="button" id="btn-gold-add" class="btn primary">${svgIcon("plus", 15)} <span data-pt="Dar ouro">Give gold</span></button>
              <label class="f"><span data-pt="Definir exatamente">Set exactly</span><input id="in-gold-set" class="in" type="number" min="0" style="width:140px"></label>
              <button type="button" id="btn-gold-set" class="btn" data-pt="Definir">Set</button>
            </div>
          </div>
          <div class="card" data-perm="players.grant">
            <div class="hd"><div><h2 data-pt="Dar itens">Give items</h2><div class="desc" data-pt="Vão direto para a bolsa (pode passar do limite de espaços)">Go straight to the bag (may exceed the slots)</div></div></div>
            <div class="bd"><div id="grant-editor"></div><button type="button" id="btn-grant" class="btn primary mt12">${svgIcon("gift", 15)} <span data-pt="Entregar">Deliver</span></button></div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Bolsa">Bag</h2><div class="hd-actions"><span class="help" id="bag-slots"></span></div></div>
            <div class="bd"><div class="itm-grid" id="itm-bag"></div></div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Armazém">Warehouse</h2><div class="hd-actions"><span class="help" id="wh-slots"></span></div></div>
            <div class="bd"><div class="itm-grid" id="itm-warehouse"></div></div>
          </div>
        </section>

        <section data-panel="prog" hidden>
          <div class="card" data-perm="players.edit">
            <div class="hd"><h2 data-pt="Identidade e nível">Identity and level</h2></div>
            <div class="bd">
              <div class="row end">
                <label class="f"><span data-pt="Nome do tamer">Tamer name</span><input id="in-name" class="in" maxlength="24" style="width:220px"></label>
                <button type="button" id="btn-rename" class="btn" data-pt="Renomear">Rename</button>
              </div>
              <div class="row end mt12">
                <label class="f"><span data-pt="Nível">Level</span><input id="in-level" class="in" type="number" min="1" style="width:100px"></label>
                <label class="f">Exp<input id="in-exp" class="in" type="number" min="0" style="width:130px"></label>
                <button type="button" id="btn-level" class="btn" data-pt="Definir nível">Set level</button>
              </div>
            </div>
          </div>
          <div class="card" data-perm="players.edit">
            <div class="hd"><div><h2 data-pt="Teleporte">Teleport</h2><div class="desc" data-pt="Online: o tamer aparece lá na hora (outro mapa: o jogo carrega o mapa)">Online: the tamer appears there at once (another map: the game loads it)</div></div></div>
            <div class="bd row end">
              <label class="f"><span data-pt="Mapa">Map</span><select id="in-map" class="in" style="width:220px"></select></label>
              <label class="f"><span data-pt="Ponto de spawn">Spawn point</span><select id="in-spawn" class="in" style="width:200px"></select></label>
              <button type="button" id="btn-teleport" class="btn primary">${svgIcon("map", 15)} <span data-pt="Teleportar">Teleport</span></button>
            </div>
          </div>
          <div class="card">
            <div class="hd"><div><h2 data-pt="Missões">Quests</h2><div class="desc" data-pt="Resetar apaga o progresso: a missão pode ser aceita de novo">Reset deletes the progress: the quest can be taken again</div></div>
              <div class="hd-actions"><button type="button" id="btn-quests-reset" class="btn sm danger-ghost" data-perm="players.edit" data-pt="Resetar todas">Reset all</button></div>
            </div>
            <div class="bd tight" id="tb-quests"></div>
          </div>
        </section>

        <section data-panel="mod" hidden>
          <div class="card" data-perm="players.ban">
            <div class="hd"><h2 data-pt="Banimento">Ban</h2><div class="hd-actions"><span id="ban-state" class="help"></span></div></div>
            <div class="bd">
              <div class="row end">
                <label class="f"><span data-pt="Motivo (o jogador vê)">Reason (the player sees it)</span><input id="in-ban-reason" class="in" maxlength="200" style="width:240px" placeholder="Rules violation" data-pt-placeholder="Violação das regras"></label>
                <label class="f"><span data-pt="Duração">Duration</span>
                  <select id="in-ban-dur" class="in">
                    <option value="1" data-pt="1 hora">1 hour</option>
                    <option value="24" selected data-pt="24 horas">24 hours</option>
                    <option value="72" data-pt="3 dias">3 days</option>
                    <option value="168" data-pt="7 dias">7 days</option>
                    <option value="720" data-pt="30 dias">30 days</option>
                    <option value="perm" data-pt="Permanente">Permanent</option>
                  </select>
                </label>
                <button type="button" id="btn-ban" class="btn danger">${svgIcon("ban", 15)} <span data-pt="Banir">Ban</span></button>
                <button type="button" id="btn-unban" class="btn ghost" data-pt="Desbanir">Unban</button>
                <button type="button" id="btn-kick" class="btn" data-pt="Derrubar">Kick</button>
              </div>
            </div>
          </div>
          <div class="card" data-perm="players.mute">
            <div class="hd"><h2 data-pt="Chat">Chat</h2><div class="hd-actions"><span id="mute-state" class="help"></span></div></div>
            <div class="bd row end">
              <label class="f"><span data-pt="Silenciar por">Mute for</span>
                <select id="in-mute" class="in">
                  <option value="15" data-pt="15 minutos">15 minutes</option>
                  <option value="60" selected data-pt="1 hora">1 hour</option>
                  <option value="1440" data-pt="24 horas">24 hours</option>
                  <option value="10080" data-pt="7 dias">7 days</option>
                </select>
              </label>
              <label class="f"><span data-pt="Motivo">Reason</span><input id="in-mute-reason" class="in" maxlength="200" style="width:220px"></label>
              <button type="button" id="btn-mute" class="btn">${svgIcon("message", 15)} <span data-pt="Silenciar">Mute</span></button>
              <button type="button" id="btn-unmute" class="btn ghost" data-pt="Liberar">Unmute</button>
            </div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Denúncias contra este jogador">Reports against this player</h2></div>
            <div class="bd tight" id="tb-reports"></div>
          </div>
          <div class="g2">
            <div class="card">
              <div class="hd"><h2 data-pt="Anti-cheat">Anti-cheat</h2></div>
              <div class="bd tight" id="tb-cheats"></div>
            </div>
            <div class="card">
              <div class="hd"><div><h2 data-pt="Histórico do GM">GM history</h2><div class="desc" data-pt="O que a equipe fez nesta conta">What the staff did to this account</div></div></div>
              <div class="bd tight" id="tb-history"></div>
            </div>
          </div>
        </section>

        <section data-panel="mail" hidden>
          <div class="card" data-perm="mail.send">
            <div class="hd"><div><h2 data-pt="Enviar correio">Send mail</h2><div class="desc" data-pt="Chega na caixa de correio do jogo (anexos precisam da permissão de dar itens)">Arrives in the game's mailbox (attachments need the give items permission)</div></div></div>
            <div class="bd">
              <div class="row end">
                <label class="f"><span data-pt="De">From</span><input id="in-mail-from" class="in" maxlength="24" value="Game Master" style="width:170px"></label>
                <label class="f" style="flex:1"><span data-pt="Assunto">Subject</span><input id="in-mail-subject" class="in w100" maxlength="60"></label>
              </div>
              <label class="f mt12"><span data-pt="Texto">Text</span><textarea id="in-mail-body" class="in" maxlength="500" rows="3"></textarea></label>
              <div class="row end mt12"><label class="f"><span data-pt="Ouro anexado">Gold attached</span><input id="in-mail-gold" class="in" type="number" min="0" value="0" style="width:140px"></label></div>
              <div class="mt12" id="mail-editor"></div>
              <button type="button" id="btn-mail" class="btn primary mt12">${svgIcon("send", 15)} <span data-pt="Enviar">Send</span></button>
            </div>
          </div>
          <div class="card">
            <div class="hd"><h2 data-pt="Caixa de correio">Mailbox</h2></div>
            <div class="bd tight" id="tb-mails"></div>
          </div>
        </section>
      </div>
    </div>
  </div>
`;

const SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    var active = null, catalog = null, selPet = null, giveSpecies = null, livePoller = null, busyOp = false;
    var REASON = { spam: "Spam", abuse: L("Abuse", "Abuso"), cheating: L("Cheating", "Trapaça"), name: L("Offensive name", "Nome ofensivo"), other: L("Other", "Outro") };
    function $(id) { return document.getElementById(id); }
    function esc(v) { return A.esc(v); }

    // ── tabs ──
    var tabBtns = document.querySelectorAll("#tabs [data-tab]");
    function showTab(name) {
      tabBtns.forEach(function (b) { var on = b.dataset.tab === name; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
      document.querySelectorAll("[data-panel]").forEach(function (p) { p.hidden = p.dataset.panel !== name; });
      try { sessionStorage.setItem("mt_gm_tab", name); } catch (_) {}
      if (name === "mod" && active) loadModeration(active.accountId);
      if (name === "mail" && active) loadMails(active.accountId);
    }
    tabBtns.forEach(function (b) { b.addEventListener("click", function () { showTab(b.dataset.tab); }); });

    // ── lists ──
    function badges(p) {
      var out = [];
      if (p.online) out.push('<span class="badge ok"><span class="bdot"></span>online</span>');
      if (p.banned) out.push('<span class="badge bad">' + esc(L("banned", "banido")) + "</span>");
      if (p.muted) out.push('<span class="badge warn">' + esc(L("muted", "silenciado")) + "</span>");
      if (p.guest) out.push('<span class="badge">' + esc(L("guest", "convidado")) + "</span>");
      return out.join(" ");
    }
    function listRow(p) {
      var sub = p.name ? L("Lv ", "Nv ") + A.fmtInt(p.level) + (p.mapId ? " · " + A.itemName("map", p.mapId) : "") : L("no tamer yet", "ainda sem tamer");
      return '<div class="r' + (active && active.accountId === p.accountId ? " sel" : "") + '" data-id="' + Number(p.accountId) + '" role="button" tabindex="0">' +
        '<span class="avatar" style="width:30px;height:30px">' + esc(A.initials(p.name || "?")) + "</span>" +
        '<div class="t"><b>' + esc(p.name || (p.email || L("(no tamer)", "(sem tamer)"))) + '</b> <span class="dim">#' + Number(p.accountId) + "</span><br><small>" + esc(sub) + "</small></div>" + badges(p) + "</div>";
    }
    function bindRows(host) {
      host.querySelectorAll("[data-id]").forEach(function (el) {
        var go = function () { loadPlayer(Number(el.dataset.id)); };
        el.addEventListener("click", go);
        el.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
      });
    }
    async function runSearch(qOverride) {
      var q = qOverride != null ? qOverride : $("search-q").value.trim();
      if (qOverride != null) $("search-q").value = q;
      var body = $("search-body");
      if (!q) { body.innerHTML = '<div class="empty-state">' + esc(L("Type and press Search.", "Digite e pressione Buscar.")) + "</div>"; return; }
      body.innerHTML = '<div style="padding:14px"><span class="sk sk-line"></span><span class="sk sk-line"></span></div>';
      try {
        var hits = (await A.api("/admin/api/gm/search?q=" + encodeURIComponent(q))).hits || [];
        body.innerHTML = hits.length ? hits.map(listRow).join("") : '<div class="empty-state">' + esc(L("No player found.", "Nenhum jogador encontrado.")) + "</div>";
        bindRows(body);
        if (hits.length === 1 && !active) loadPlayer(hits[0].accountId);
      } catch (e) { body.innerHTML = ""; A.toast(e.message, "bad"); }
    }
    $("search-btn").addEventListener("click", function () { runSearch(); });
    $("search-q").addEventListener("keydown", function (e) { if (e.key === "Enter") runSearch(); });

    var onlinePoller = null;
    async function refreshOnline() {
      var players = (await A.api("/admin/api/gm/online")).players || [];
      $("online-pill").innerHTML = '<span class="bdot"></span>' + A.fmtInt(players.length);
      var body = $("online-body");
      body.innerHTML = players.length ? players.slice(0, 200).map(listRow).join("") : '<div class="empty-state">' + esc(L("Nobody online.", "Ninguém online.")) + "</div>";
      bindRows(body);
      A.markUpdated();
    }
    $("online-refresh").addEventListener("click", function () { if (onlinePoller) onlinePoller.now(); });

    // ── player ──
    async function loadPlayer(accountId, quiet) {
      try {
        var res = await A.api("/admin/api/gm/player/" + accountId);
        var first = !active || active.accountId !== res.player.accountId;
        active = res.player;
        if (first) { selPet = null; try { history.replaceState(null, "", "#" + active.accountId); } catch (_) {} }
        render();
        document.querySelectorAll(".res-list .r").forEach(function (r) { r.classList.toggle("sel", Number(r.dataset.id) === active.accountId); });
        if (first) {
          var tab = document.querySelector("#tabs .on");
          if (tab && tab.dataset.tab === "mod") loadModeration(active.accountId);
          if (tab && tab.dataset.tab === "mail") loadMails(active.accountId);
        }
        startLive();
      } catch (e) { if (!quiet) A.toast(e.message, "bad"); throw e; }
    }
    // While the player is online the page follows the live tamer (gold earned, catches, level ups...).
    function startLive() {
      var on = !!(active && active.online);
      if (on && !livePoller) livePoller = A.poll(function () { return busyOp || !active ? Promise.resolve() : loadPlayer(active.accountId, true); }, 5000, { immediate: false, maxBackoffMs: 60000 });
      if (!on && livePoller) { livePoller.stop(); livePoller = null; }
    }
    function useView(view) { if (active && view) { active.tamer = view; render(); } }
    function kv(rows) { return rows.map(function (r) { return "<dt>" + esc(r[0]) + "</dt><dd>" + r[1] + "</dd>"; }).join(""); }
    function stat(label, value) { return '<div class="stat"><div class="s-label">' + esc(label) + '</div><div class="s-value">' + value + "</div></div>"; }
    function render() {
      var p = active, t = p.tamer, c = t ? t.character : null;
      $("p-empty").hidden = true;
      $("p-body").hidden = false;
      $("p-name").textContent = p.name || L("(no tamer)", "(sem tamer)");
      $("p-id").textContent = "#" + p.accountId;
      $("p-avatar").textContent = A.initials(p.name || "?");
      var st = [];
      if (p.online) st.push('<span class="badge ok"><span class="bdot"></span>online' + (p.onlineMapId ? " · " + esc(A.itemName("map", p.onlineMapId)) : "") + "</span>");
      else st.push('<span class="badge">offline</span>');
      if (p.banned) st.push('<span class="badge bad">' + A.svg("ban", 12) + esc(L(" banned", " banido")) + "</span>");
      if (p.mutedUntil) st.push('<span class="badge warn">' + esc(L("muted", "silenciado")) + "</span>");
      if (p.guest) st.push('<span class="badge">' + esc(L("guest", "convidado")) + "</span>");
      if (p.deleteAfter) st.push('<span class="badge bad">' + esc(L("deletion requested", "exclusão pedida")) + "</span>");
      $("p-status").innerHTML = st.join(" ");
      $("p-meta").innerHTML = [
        A.svg("mail", 13) + " " + esc(p.email || L("no e-mail (guest)", "sem e-mail (convidado)")),
        A.svg("clock", 13) + " " + esc(L("account ", "conta ")) + esc(A.fmtDate(p.createdAt)),
        A.svg("eye", 13) + " " + esc(p.online ? L("playing now", "jogando agora") : p.lastSeenAt ? L("seen ", "visto ") + A.fmtAgo(p.lastSeenAt) : L("never played", "nunca jogou")),
      ].map(function (x) { return "<span>" + x + "</span>"; }).join("");
      $("lnk-reports").href = "/admin/moderation#target=" + encodeURIComponent(p.name || "");
      $("p-live").hidden = !p.online;
      $("p-live-text").innerHTML = "<b>" + esc(L("Live", "Ao vivo")) + "</b> — " + esc(L("the player is online: every change here reaches the game at once.", "o jogador está online: cada mudança aqui chega no jogo na hora."));
      $("cnt-reports").textContent = String(p.counts.openReports || 0);
      $("cnt-mails").textContent = String(p.counts.mails || 0);
      if (!c) {
        $("p-stats").innerHTML = '<div class="empty-state">' + esc(L("This account has not created a tamer yet.", "Esta conta ainda não criou um tamer.")) + "</div>";
        $("kv-account").innerHTML = accountKv(p); $("kv-tamer").innerHTML = "";
        ["over-party", "mon-party", "mon-storage", "itm-bag", "itm-warehouse"].forEach(function (id) { $(id).innerHTML = ""; });
        return;
      }
      $("p-stats").innerHTML = [
        stat(L("Level", "Nível"), A.esc(L("Lv ", "Nv ")) + A.fmtInt(c.level) + ' <small class="dim">' + A.fmtInt(c.exp) + " / " + A.fmtInt(c.expToNext) + " exp</small>"),
        stat(L("Gold", "Ouro"), A.fmtInt(c.gold)),
        stat(L("Monsters", "Monstros"), A.fmtInt(t.party.length + t.storage.length) + ' <small class="dim">' + A.fmtInt(t.party.length) + L(" in party", " na equipe") + "</small>"),
        stat("Monsterdex", A.fmtInt(t.dex.caught) + ' <small class="dim">/ ' + A.fmtInt(t.dex.seen) + L(" seen", " vistos") + "</small>"),
        stat(L("Captures", "Capturas"), A.fmtInt(t.stats.captures)),
        stat(L("Duels", "Duelos"), A.fmtInt(t.stats.duelWins) + " / " + A.fmtInt(t.stats.duelLosses)),
      ].join("");
      $("kv-account").innerHTML = accountKv(p);
      $("kv-tamer").innerHTML = kv([
        [L("Map", "Mapa"), esc(c.mapName) + ' <span class="dim mono">(' + Math.round(c.pos.x) + ", " + Math.round(c.pos.z) + ")</span>"],
        [L("Guild", "Guilda"), t.guild ? esc(t.guild.name) + " [" + esc(t.guild.tag) + "]" : '<span class="dim">' + esc(L("none", "nenhuma")) + "</span>"],
        [L("Bag", "Bolsa"), A.fmtInt(t.bag.length) + " / " + A.fmtInt(c.inventorySlots) + L(" slots", " espaços")],
        [L("Warehouse", "Armazém"), A.fmtInt(t.warehouse.length) + " / " + A.fmtInt(c.warehouseSlots) + L(" slots", " espaços")],
        [L("Quests", "Missões"), A.fmtInt(t.quests.filter(function (q) { return q.status === "active"; }).length) + L(" active, ", " ativas, ") + A.fmtInt(t.quests.filter(function (q) { return q.status === "completed"; }).length) + L(" done", " feitas")],
        [L("Daily streak", "Sequência diária"), A.fmtInt(t.daily.streak)],
        [L("Achievements", "Conquistas"), A.fmtInt(t.achievements)],
        [L("Created", "Criado"), esc(A.fmtDateTime(p.createdTamerAt))],
      ]);
      if (t.party.length) $("p-avatar").innerHTML = A.icon("monster", String(t.party[0].speciesId), 64, { name: t.party[0].speciesName });
      $("over-party").innerHTML = t.party.length ? t.party.map(monTile).join("") : '<div class="empty-state">' + esc(L("No monster in the party.", "Nenhum monstro na equipe.")) + "</div>";
      renderMonsters(); renderItems(); renderProgress();
      $("in-ban-reason").value = p.banReason || "";
      $("ban-state").textContent = p.banned ? L("Banned ", "Banido ") + (p.bannedUntil ? L("until ", "até ") + A.fmtDateTime(p.bannedUntil) : L("permanently", "permanentemente")) + (p.banReason ? " — " + p.banReason : "") : L("Not banned", "Não banido");
      $("mute-state").textContent = p.mutedUntil ? L("muted until ", "silenciado até ") + A.fmtDateTime(p.mutedUntil) : L("chat free", "chat liberado");
    }
    function accountKv(p) {
      return kv([
        [L("Account", "Conta"), '<span class="mono">#' + p.accountId + "</span>"],
        ["E-mail", p.email ? esc(p.email) + (p.emailVerified ? ' <span class="badge ok">' + esc(L("verified", "verificado")) + "</span>" : "") : '<span class="dim">' + esc(L("guest", "convidado")) + "</span>"],
        [L("Created", "Criada"), esc(A.fmtDateTime(p.createdAt))],
        [L("Last seen", "Visto por último"), p.online ? '<span class="live-dot"></span> ' + esc(L("now", "agora")) : esc(p.lastSeenAt ? A.fmtDateTime(p.lastSeenAt) : "-")],
        [L("Data", "Dados"), p.source === "live" ? '<span class="badge ok">' + esc(L("live (from the game)", "ao vivo (do jogo)")) + "</span>" : '<span class="badge">' + esc(L("saved", "salvos")) + "</span>"],
        [L("Anti-cheat", "Anti-cheat"), A.fmtInt(p.counts.cheatReports) + L(" event(s)", " evento(s)")],
      ]);
    }

    // ── monsters ──
    function monTile(m) {
      var hp = m.maxHp > 0 ? Math.round((m.hp / m.maxHp) * 100) : 0;
      return '<div class="mon' + (selPet === m.uid ? " on" : "") + '" data-pet="' + esc(m.uid) + '" role="button" tabindex="0" title="' + esc(m.speciesName + " · " + m.nature) + '">' +
        '<span class="lv">' + esc(L("Lv ", "Nv ")) + m.level + "</span>" + (m.shiny ? '<span class="sh" title="Shiny">' + A.svg("sparkle", 14) + "</span>" : "") +
        A.icon("monster", String(m.speciesId), 56, { name: m.speciesName, title: "" }) +
        '<span class="nm">' + esc(m.nickname || m.speciesName) + '</span><span class="sub">' + esc(m.nickname ? m.speciesName : (m.rarity || "")) + "</span>" +
        '<span class="hpbar"><i style="width:' + hp + '%"></i></span><span class="sub">HP ' + A.fmtInt(m.hp) + " / " + A.fmtInt(m.maxHp) + "</span></div>";
    }
    function allPets() { var t = active && active.tamer; return t ? t.party.concat(t.storage) : []; }
    function bindPets(host) {
      host.querySelectorAll("[data-pet]").forEach(function (el) {
        var go = function () { selPet = el.dataset.pet; showTab("mons"); renderMonsters(); var m = allPets().find(function (x) { return x.uid === selPet; }); if (m) { $("in-mon-level").value = m.level; $("in-mon-nick").value = m.nickname || ""; } };
        el.addEventListener("click", go);
        el.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
      });
    }
    function renderMonsters() {
      var t = active && active.tamer;
      if (!t) return;
      $("cnt-mons").textContent = String(t.party.length + t.storage.length);
      $("mon-party").innerHTML = t.party.length ? t.party.map(monTile).join("") : '<div class="empty-state">' + esc(L("Empty party.", "Equipe vazia.")) + "</div>";
      var q = $("mon-filter").value.trim().toLowerCase();
      var storage = t.storage.filter(function (m) { return !q || (m.speciesName + " " + m.nickname).toLowerCase().indexOf(q) >= 0; });
      $("mon-storage").innerHTML = storage.length ? storage.map(monTile).join("") : '<div class="empty-state">' + esc(L("Empty storage.", "Depósito vazio.")) + "</div>";
      bindPets($("mon-party")); bindPets($("mon-storage")); bindPets($("over-party"));
      var m = allPets().find(function (x) { return x.uid === selPet; });
      $("sel-mon").innerHTML = m
        ? A.icon("monster", String(m.speciesId), 48, { name: m.speciesName }) + '<div class="t"><b>' + esc(m.nickname || m.speciesName) + (m.shiny ? " ✦" : "") + '</b><span class="help">' + esc(m.speciesName) + " · " + esc(L("Lv ", "Nv ")) + m.level + " · " + esc(m.location === "party" ? L("party", "equipe") : L("storage", "depósito")) + (m.nature ? " · " + esc(m.nature) : "") + "</span></div>" +
          '<span class="badge">IV ' + m.ivs.hp + "/" + m.ivs.damage + "/" + m.ivs.defense + "</span>" + '<span class="badge">ATK ' + A.fmtInt(m.damage) + " · DEF " + A.fmtInt(m.defense) + "</span>"
        : '<span class="ico ico-ph" style="width:48px;height:48px">?</span><div class="t"><b>' + esc(L("No monster chosen", "Nenhum monstro escolhido")) + "</b></div>";
    }
    $("mon-filter").addEventListener("input", renderMonsters);

    // ── items ──
    function itmTile(it, container) {
      return '<div class="itm" data-item="' + esc(it.itemId) + '" data-container="' + container + '" role="button" tabindex="0" title="' + esc(A.itemName("item", it.itemId) + " (" + it.itemId + ")") + '">' +
        '<span class="qty">×' + A.fmtInt(it.quantity) + "</span>" + A.icon("item", it.itemId, 44, { title: "" }) +
        '<span class="nm">' + esc(A.itemName("item", it.itemId)) + '</span><span class="sub mono">' + esc(it.itemId) + "</span></div>";
    }
    function renderItems() {
      var t = active && active.tamer;
      if (!t) return;
      var c = t.character;
      $("cnt-items").textContent = String(t.bag.length + t.warehouse.length);
      $("gold-desc").textContent = A.fmtInt(c.gold) + L(" gold now · limit ", " de ouro agora · limite ") + A.fmtInt(c.maxGold);
      $("in-gold-set").value = c.gold;
      $("bag-slots").textContent = t.bag.length + " / " + c.inventorySlots + L(" slots", " espaços");
      $("wh-slots").textContent = t.warehouse.length + " / " + c.warehouseSlots + L(" slots", " espaços");
      $("itm-bag").innerHTML = t.bag.length ? t.bag.map(function (it) { return itmTile(it, "bag"); }).join("") : '<div class="empty-state">' + esc(L("Empty bag.", "Bolsa vazia.")) + "</div>";
      $("itm-warehouse").innerHTML = t.warehouse.length ? t.warehouse.map(function (it) { return itmTile(it, "warehouse"); }).join("") : '<div class="empty-state">' + esc(L("Empty warehouse.", "Armazém vazio.")) + "</div>";
      document.querySelectorAll(".itm[data-item]").forEach(function (el) {
        el.addEventListener("click", function () { takeItem(el.dataset.container, el.dataset.item); });
      });
    }
    async function takeItem(container, itemId) {
      if (!A.can("players.grant")) return;
      var owned = 0;
      (active.tamer[container] || []).forEach(function (it) { if (it.itemId === itemId) owned = it.quantity; });
      var v = await A.prompt({ title: L("Remove ", "Remover ") + A.itemName("item", itemId), message: L("How many to take from the ", "Quantos tirar da ") + (container === "bag" ? L("bag", "bolsa") : L("warehouse", "armazém")) + L(" (owned: ", " (possui: ") + owned + ")?", label: L("Quantity", "Quantidade"), value: String(owned), confirmLabel: L("Remove", "Remover"), danger: true, required: true });
      if (!v) return;
      op("take-item", { container: container, itemId: itemId, quantity: Math.max(1, Math.floor(Number(v) || 0)) });
    }

    // ── progress ──
    function renderProgress() {
      var t = active && active.tamer;
      if (!t) return;
      var c = t.character;
      if (document.activeElement !== $("in-name")) $("in-name").value = c.name;
      if (document.activeElement !== $("in-level")) { $("in-level").value = c.level; $("in-level").max = c.maxLevel; }
      if (document.activeElement !== $("in-exp")) $("in-exp").value = c.exp;
      A.table($("tb-quests"), {
        columns: [
          { key: "name", label: L("Quest", "Missão"), render: function (q) { return "<b>" + esc(q.name) + '</b> <span class="dim mono">' + esc(q.questId) + "</span>"; } },
          { key: "status", label: "Status", render: function (q) { return '<span class="badge ' + (q.status === "completed" ? "ok" : "info") + '">' + esc(q.status === "completed" ? L("done", "feita") : L("active", "ativa")) + "</span>"; } },
          { key: "progress", label: L("Progress", "Progresso"), sort: false, render: function (q) { return esc((q.progress || []).join(" / ")); } },
          { key: "completions", label: L("Times", "Vezes"), align: "r" },
          { key: "act", label: "", sort: false, render: function (q) { return A.can("players.edit") ? '<button type="button" class="btn sm ghost" data-quest="' + esc(q.questId) + '">' + esc(L("Reset", "Resetar")) + "</button>" : ""; } },
        ],
        rows: t.quests, empty: L("No quest taken.", "Nenhuma missão aceita."),
        afterRender: function (el) {
          el.querySelectorAll("[data-quest]").forEach(function (b) { b.addEventListener("click", function () { op("reset-quest", { questId: b.dataset.quest }); }); });
        },
      });
    }
    function fillMaps() {
      var maps = A.catalogList("map", catalog);
      var raw = (catalog && catalog.raw && catalog.raw.maps) || [];
      $("in-map").innerHTML = maps.map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(m.name) + "</option>"; }).join("");
      function fillSpawns() {
        var m = raw.find(function (x) { return x.id === $("in-map").value; });
        $("in-spawn").innerHTML = '<option value="">' + esc(L("(default spawn)", "(spawn padrão)")) + "</option>" + ((m && m.spawns) || []).map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + "</option>"; }).join("");
      }
      $("in-map").addEventListener("change", fillSpawns);
      fillSpawns();
    }

    // ── moderation / mail ──
    async function loadModeration(accountId) {
      try {
        var res = await Promise.all([
          A.api("/admin/api/gm/player/" + accountId + "/reports"),
          A.api("/admin/api/gm/player/" + accountId + "/cheats"),
          A.can("audit.view") || A.can("players.view") ? A.api("/admin/api/gm/player/" + accountId + "/history") : Promise.resolve({ entries: [] }),
        ]);
        if (!active || active.accountId !== accountId) return;
        A.table($("tb-reports"), {
          columns: [
            { key: "createdAt", label: L("When", "Quando"), render: function (r) { return '<span title="' + esc(A.fmtDateTime(r.createdAt)) + '">' + esc(A.fmtAgo(r.createdAt)) + "</span>"; } },
            { key: "reason", label: L("Reason", "Motivo"), render: function (r) { return esc(REASON[r.reason] || r.reason) + (r.text ? '<br><small class="dim">' + esc(r.text) + "</small>" : ""); } },
            { key: "reporter", label: L("By", "Por"), render: function (r) { return esc(r.reporter); } },
            { key: "chatLog", label: L("Reported lines", "Falas denunciadas"), sort: false, render: function (r) { return (r.chatLog || []).slice(-3).map(function (l) { return '<div class="dim" style="font-size:12px">[' + esc(l.channel) + "] " + esc(l.text) + "</div>"; }).join("") || '<span class="dim">—</span>'; } },
            { key: "status", label: "Status", render: function (r) { return '<span class="badge ' + (r.status === "open" ? "warn" : "ok") + '">' + esc(r.status === "open" ? L("open", "aberta") : L("resolved", "resolvida")) + "</span>"; } },
          ],
          rows: res[0].against || [], empty: L("No reports against this player.", "Nenhuma denúncia contra este jogador."),
        });
        A.table($("tb-cheats"), {
          columns: [
            { key: "createdAt", label: L("When", "Quando"), render: function (r) { return esc(A.fmtAgo(r.createdAt)); } },
            { key: "kind", label: L("Kind", "Tipo"), render: function (r) { return '<span class="badge warn">' + esc(r.kind) + "</span>"; } },
            { key: "score", label: "Score", align: "r", render: function (r) { return A.fmtFloat(r.score, 1); } },
            { key: "action", label: L("Action", "Ação"), render: function (r) { return '<span class="badge ' + (r.action === "kicked" ? "bad" : "") + '">' + esc(r.action) + "</span>"; } },
          ],
          rows: res[1].reports || [], empty: L("Nothing caught.", "Nada detectado."), pageSize: 8,
        });
        A.table($("tb-history"), {
          columns: [
            { key: "createdAt", label: L("When", "Quando"), render: function (h) { return '<span title="' + esc(A.fmtDateTime(h.createdAt)) + '">' + esc(A.fmtAgo(h.createdAt)) + "</span>"; } },
            { key: "action", label: L("Action", "Ação"), render: function (h) { return '<span class="badge">' + esc(h.action) + "</span>"; } },
            { key: "actorName", label: L("By", "Por"), render: function (h) { return esc(h.actorName); } },
            { key: "detail", label: L("Detail", "Detalhe"), sort: false, render: function (h) { return '<span class="dim mono" style="font-size:11.5px">' + esc(JSON.stringify(h.detail || {}).slice(0, 120)) + "</span>"; } },
          ],
          rows: res[2].entries || [], empty: L("No staff action yet.", "Nenhuma ação da equipe ainda."), pageSize: 8,
        });
      } catch (e) { A.toast(e.message, "bad"); }
    }
    async function loadMails(accountId) {
      try {
        var res = await A.api("/admin/api/gm/player/" + accountId + "/mails");
        if (!active || active.accountId !== accountId) return;
        A.table($("tb-mails"), {
          columns: [
            { key: "sentAt", label: L("Sent", "Enviado"), render: function (m) { return esc(A.fmtAgo(m.sentAt)); } },
            { key: "from", label: L("From", "De"), render: function (m) { return esc(m.from) + ' <span class="dim">' + esc(m.kind) + "</span>"; } },
            { key: "subject", label: L("Subject", "Assunto"), render: function (m) { return "<b>" + esc(m.subject) + "</b>" + (m.body ? '<br><small class="dim">' + esc(m.body.slice(0, 120)) + "</small>" : ""); } },
            { key: "gold", label: L("Attached", "Anexos"), sort: false, render: function (m) { return (m.gold ? A.svg("coins", 13) + " " + A.fmtInt(m.gold) + " " : "") + (m.items || []).map(function (i) { return A.itemChip("item", i.itemId, i.quantity); }).join(" "); } },
            { key: "read", label: "Status", render: function (m) { return m.claimed ? '<span class="badge ok">' + esc(L("claimed", "resgatado")) + "</span>" : m.read ? '<span class="badge">' + esc(L("read", "lido")) + "</span>" : '<span class="badge info">' + esc(L("new", "novo")) + "</span>"; } },
          ],
          rows: res.mails || [], empty: L("Empty mailbox.", "Caixa vazia."), pageSize: 10,
        });
      } catch (e) { A.toast(e.message, "bad"); }
    }

    // ── actions ──
    function who() { return (active.name || "") + " #" + active.accountId; }
    function liveNote(r) { return r && r.applied === "live" ? L(" · live in the game", " · ao vivo no jogo") : L(" · saved (offline)", " · salvo (offline)"); }
    async function op(path, payload, okMsg) {
      if (!active) { A.toast(L("No player selected", "Nenhum jogador selecionado"), "bad"); return null; }
      busyOp = true;
      try {
        var r = await A.api("/admin/api/gm/player/" + active.accountId + "/" + path, { method: "POST", body: JSON.stringify(payload || {}) });
        A.toast((okMsg || (r && r.summary) || L("Done", "Feito")) + (r && r.applied ? liveNote(r) : ""), "ok");
        if (r && r.view) useView(r.view); else await loadPlayer(active.accountId, true);
        return r;
      } catch (e) { A.toast(e.message === "PLAYER_BUSY" ? L("The player is leaving the game — try again in a few seconds.", "O jogador está saindo do jogo — tente de novo em alguns segundos.") : e.message, "bad"); return null; }
      finally { busyOp = false; }
    }
    async function mod(path, payload, okMsg) {
      if (!active) return;
      try {
        await A.api("/admin/api/gm/player/" + active.accountId + "/" + path, { method: "POST", body: JSON.stringify(payload || {}) });
        A.toast(okMsg, "ok");
        await loadPlayer(active.accountId, true);
      } catch (e) { A.toast(e.message, "bad"); }
    }

    // monsters
    function needPet() { if (!selPet) { A.toast(L("Pick a monster first", "Escolha um monstro primeiro"), "bad"); return false; } return true; }
    $("btn-mon-level").addEventListener("click", function () { if (needPet()) op("edit-monster", { petId: selPet, level: Number($("in-mon-level").value) }); });
    $("btn-mon-nick").addEventListener("click", function () { if (needPet()) op("edit-monster", { petId: selPet, nickname: $("in-mon-nick").value }); });
    $("btn-mon-remove").addEventListener("click", async function () {
      if (!needPet()) return;
      var m = allPets().find(function (x) { return x.uid === selPet; });
      var ok = await A.confirm({ title: L("Release this monster?", "Libertar este monstro?"), message: L("Deletes ", "Apaga ") + (m ? (m.nickname || m.speciesName) + " Lv " + m.level : "") + L(" from ", " de ") + who() + L(". There is no undo.", ". Não dá para desfazer."), confirmLabel: L("Release", "Libertar"), danger: true });
      if (ok) { var r = await op("remove-monster", { petId: selPet }); if (r) selPet = null; renderMonsters(); }
    });
    $("btn-heal").addEventListener("click", function () { op("heal-monsters", {}); });
    $("btn-pick-species").addEventListener("click", async function () {
      if (!catalog) catalog = await A.catalog();
      var r = await A.pickItem({ title: L("Pick a species", "Escolher espécie"), selected: giveSpecies, sections: [{ key: "monster", label: L("Monsters", "Monstros"), category: "monster", items: A.catalogList("monster", catalog) }] });
      if (r) { giveSpecies = r.id; $("pick-species-lbl").textContent = r.name; }
    });
    $("btn-give-mon").addEventListener("click", async function () {
      if (!giveSpecies) { A.toast(L("Pick a species first", "Escolha a espécie primeiro"), "bad"); return; }
      var r = await op("give-monster", { speciesId: Number(giveSpecies), level: Number($("in-give-level").value || 1), shiny: $("in-give-shiny").checked });
      if (r && r.petId) { selPet = r.petId; renderMonsters(); }
    });

    // gold / items
    $("btn-gold-add").addEventListener("click", function () { op("grant", { gold: Number($("in-gold-add").value || 0), items: [] }); });
    $("btn-gold-set").addEventListener("click", function () { op("set-gold", { gold: Number($("in-gold-set").value || 0) }); });
    var grantEditor = null, mailEditor = null;
    function itemTypes(c) { return { raw: c && c.raw, lists: c ? c.lists : {}, types: (c && c.types ? c.types : []).filter(function (t) { return t.rewardType === "Item"; }) }; }
    $("btn-grant").addEventListener("click", function () {
      var items = grantEditor ? grantEditor.get().map(function (r) { return { itemId: r.itemId, quantity: r.amount }; }) : [];
      if (!items.length) { A.toast(L("Add at least one item", "Adicione pelo menos um item"), "bad"); return; }
      op("grant", { gold: 0, items: items }).then(function (r) { if (r) grantEditor.set([]); });
    });

    // progress
    $("btn-rename").addEventListener("click", async function () {
      var name = $("in-name").value.trim();
      var ok = await A.confirm({ title: L("Rename the tamer?", "Renomear o tamer?"), message: who() + " → " + name, confirmLabel: L("Rename", "Renomear") });
      if (ok) op("rename", { name: name });
    });
    $("btn-level").addEventListener("click", function () { op("set-level", { level: Number($("in-level").value), exp: Number($("in-exp").value || 0) }); });
    $("btn-teleport").addEventListener("click", function () { op("teleport", { mapId: $("in-map").value, spawnId: $("in-spawn").value || null }); });
    $("btn-quests-reset").addEventListener("click", async function () {
      var ok = await A.confirm({ title: L("Reset every quest?", "Resetar todas as missões?"), message: L("Deletes the progress of every quest of ", "Apaga o progresso de todas as missões de ") + who() + ".", confirmLabel: L("Reset all", "Resetar todas"), danger: true });
      if (ok) op("reset-quest", { questId: null });
    });

    // moderation
    $("btn-ban").addEventListener("click", async function () {
      var dur = $("in-ban-dur").value;
      var label = dur === "perm" ? L("PERMANENTLY", "PERMANENTEMENTE") : L("for ", "por ") + $("in-ban-dur").options[$("in-ban-dur").selectedIndex].text;
      var ok = await A.confirm({ title: L("Ban player?", "Banir jogador?"), message: L("Ban ", "Banir ") + who() + " " + label + L("? They are disconnected now.", "? Ele é desconectado agora."), confirmLabel: L("Ban", "Banir"), danger: true });
      if (ok) mod("ban", { reason: $("in-ban-reason").value.trim(), hours: dur === "perm" ? null : Number(dur) }, L("Player banned", "Jogador banido"));
    });
    $("btn-unban").addEventListener("click", function () { mod("unban", {}, L("Player unbanned", "Jogador desbanido")); });
    $("btn-kick").addEventListener("click", async function () {
      var ok = await A.confirm({ title: L("Kick player?", "Derrubar jogador?"), message: L("Ends the game session of ", "Encerra a sessão de jogo de ") + who() + ".", confirmLabel: L("Kick", "Derrubar") });
      if (ok) mod("kick", { reason: "KICKED" }, L("Player kicked", "Jogador derrubado"));
    });
    $("btn-mute").addEventListener("click", function () { mod("mute", { minutes: Number($("in-mute").value), reason: $("in-mute-reason").value.trim() }, L("Chat muted (live)", "Chat silenciado (ao vivo)")); });
    $("btn-unmute").addEventListener("click", function () { mod("unmute", {}, L("Chat unmuted", "Chat liberado")); });

    // mail
    $("btn-mail").addEventListener("click", async function () {
      if (!active) return;
      var subject = $("in-mail-subject").value.trim();
      if (!subject) { A.toast(L("Write a subject", "Escreva um assunto"), "bad"); return; }
      var items = mailEditor ? mailEditor.get().map(function (r) { return { itemId: r.itemId, quantity: r.amount }; }) : [];
      try {
        await A.api("/admin/api/gm/player/" + active.accountId + "/mail", { method: "POST", body: JSON.stringify({ from: $("in-mail-from").value.trim(), subject: subject, body: $("in-mail-body").value, gold: Number($("in-mail-gold").value || 0), items: items }) });
        A.toast(L("Mail sent", "Correio enviado"), "ok");
        $("in-mail-subject").value = ""; $("in-mail-body").value = ""; $("in-mail-gold").value = "0"; if (mailEditor) mailEditor.set([]);
        loadMails(active.accountId);
      } catch (e) { A.toast(e.message, "bad"); }
    });
    $("btn-reload").addEventListener("click", function () { if (active) loadPlayer(active.accountId); });

    // ── deep links: #<accountId> opens, #q=<text> searches ──
    function readHash() {
      var h = decodeURIComponent((location.hash || "").replace("#", ""));
      if (h.indexOf("q=") === 0) return { q: h.slice(2) };
      var id = Number(h);
      return Number.isInteger(id) && id > 0 ? { id: id } : {};
    }
    function applyHash() {
      var h = readHash();
      if (h.id && (!active || active.accountId !== h.id)) loadPlayer(h.id).catch(function () {});
      else if (h.q) { runSearch(h.q); try { history.replaceState(null, "", active ? "#" + active.accountId : location.pathname); } catch (_) {} }
    }
    window.addEventListener("hashchange", applyHash);

    A.onAuthed(function () {
      try { var t0 = sessionStorage.getItem("mt_gm_tab"); if (t0) showTab(t0); } catch (_) {}
      A.catalog().then(function (c) {
        catalog = c;
        fillMaps();
        grantEditor = A.rewardEditor($("grant-editor"), { catalog: itemTypes(c), value: [] });
        mailEditor = A.rewardEditor($("mail-editor"), { catalog: itemTypes(c), value: [] });
        if (active) render();
      });
      if (!onlinePoller) onlinePoller = A.poll(function () { return refreshOnline().catch(function (e) { A.setLive("err"); throw e; }); }, 15000, { maxBackoffMs: 120000 });
      else onlinePoller.now();
      applyHash();
    });
  })();
`;

export function renderAdminGmHtml(): string {
  return renderAdminPage({
    title: { en: "Players (GM)", pt: "Jogadores (GM)" },
    subtitle: {
      en: "Accounts, tamers, monsters, items and moderation — live while the player is online",
      pt: "Contas, tamers, monstros, itens e moderação — ao vivo enquanto o jogador está online",
    },
    active: "gm",
    body: BODY,
    script: SCRIPT,
  });
}
