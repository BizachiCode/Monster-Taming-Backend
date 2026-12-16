// src/modules/admin/panel/pages/team.ts
//
// "Team & access" (/admin/team) over auth/auth.routes.ts: staff accounts (create,
// edit, role, per-account permission overrides, lock/unlock, reset password,
// end sessions, delete, emergency "lock all staff"), the role permission
// matrix (toggles per role, reset to defaults) and the audit log.
//
// English by default, Portuguese via Admin.L(en, pt) / data-pt.
// NOTE: TS template string — no backticks or dollar-brace in the client code,
// and every backslash doubled.

import { svgIcon } from "../ui/icons.js";
import { renderAdminPage } from "../ui/shell.js";

const BODY = /* html */ `
  <style>
    .tm-kpis .kpi .k-value small { font-size: 13px; color: var(--text-3); font-weight: 600; margin-left: 4px; }
    .tm-user { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .tm-user .avatar { flex: none; }
    .tm-user b { display: block; font-weight: 650; }
    .tm-user small { color: var(--text-3); font-size: 12px; }
    .tm-flags { display: flex; gap: 4px; flex-wrap: wrap; }
    .tm-actions { display: flex; gap: 4px; justify-content: flex-end; flex-wrap: wrap; }
    .tm-matrix th.role { text-align: center; min-width: 120px; }
    .tm-matrix td.cell { text-align: center; }
    .tm-matrix tr.grp td { background: var(--surface-2, var(--surface-3)); font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--text-2); }
    .tm-perm b { font-weight: 600; }
    .tm-perm small { display: block; color: var(--text-3); font-size: 12px; }
    .tm-sens { color: var(--warn); margin-left: 4px; vertical-align: -2px; }
    .tm-col-actions { display: flex; flex-direction: column; gap: 6px; align-items: center; }
    .tm-ovr { display: grid; grid-template-columns: 1fr auto; gap: 8px 14px; align-items: center; }
    .tm-ovr .seg button { height: 26px; padding: 0 9px; font-size: 12px; }
    .tm-ovr .eff { font-size: 11.5px; }
    .tm-secret { display: flex; gap: 8px; align-items: center; padding: 12px; border-radius: 8px; background: var(--surface-3); font-family: var(--mono); font-size: 16px; letter-spacing: .04em; }
    .tm-secret b { flex: 1; user-select: all; }
    .tm-search { width: 240px; }
  </style>

  <section class="kpis tm-kpis" id="tm-kpis" aria-label="Team summary"></section>

  <div class="tabs" role="tablist" id="tm-tabs">
    <button type="button" class="on" data-tab="accounts" role="tab">${svgIcon("users", 15)} <span data-pt="Contas">Accounts</span> <span class="count" id="tm-count-accounts">0</span></button>
    <button type="button" data-tab="roles" role="tab">${svgIcon("shield", 15)} <span data-pt="Perfis e permissões">Roles & permissions</span></button>
    <button type="button" data-tab="audit" role="tab">${svgIcon("clock", 15)} <span data-pt="Atividade">Activity log</span></button>
  </div>

  <section data-pane="accounts">
    <div class="card">
      <div class="toolbar">
        <input class="in tm-search" id="tm-filter" placeholder="Filter by name, user or role" data-pt-placeholder="Filtrar por nome, usuário ou perfil" autocomplete="off" />
        <span class="grow" style="flex:1"></span>
        <button type="button" class="btn danger sm" id="tm-lock-all">${svgIcon("ban", 14)} <span data-pt="Travar toda a equipe">Lock all staff</span></button>
        <button type="button" class="btn primary" id="tm-new">${svgIcon("plus", 15)} <span data-pt="Nova conta">New account</span></button>
      </div>
      <div class="bd tight tbl-wrap">
        <table class="tbl">
          <thead><tr>
            <th data-pt="Pessoa">Person</th><th data-pt="Perfil">Role</th><th data-pt="Situação">Status</th>
            <th data-pt="Último login">Last sign-in</th><th data-pt="Visto por último">Last seen</th><th></th>
          </tr></thead>
          <tbody id="tm-accounts"><tr><td class="empty" colspan="6">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>
  </section>

  <section data-pane="roles" hidden>
    <div class="callout">${svgIcon("info", 16)}<div class="grow" data-pt="Ligue ou desligue o que cada perfil pode fazer e clique em Salvar na coluna. Vale para todas as contas do perfil em até 10 segundos (sessões abertas incluídas). Admin sempre tem tudo. Permissões com ⚠ mexem em dinheiro, banem jogadores ou mudam o jogo para todos.">Switch what each role can do, then press Save on that column. It applies to every account of the role within 10 seconds (open sessions included). Admin always has everything. Permissions marked ⚠ move money, ban players or change the game for everybody.</div></div>
    <div class="card">
      <div class="bd tight tbl-wrap">
        <table class="tbl tm-matrix">
          <thead><tr id="tm-matrix-head"></tr></thead>
          <tbody id="tm-matrix"><tr><td class="empty">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>
  </section>

  <section data-pane="audit" hidden>
    <div class="card">
      <div class="toolbar">
        <select class="in" id="au-actor" style="width:200px"></select>
        <select class="in" id="au-action" style="width:220px"></select>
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
  </section>
`;

const SCRIPT = /* js */ `
  (function () {
    var A = window.Admin, L = A.L;
    var data = null, tab = "accounts", draft = {}, audit = [], auditLast = null;
    function $(id) { return document.getElementById(id); }
    function txt(o) { return o ? L(o.en, o.pt) : ""; }
    var ERR = {
      INVALID_USERNAME: L("Username: 3–48 characters, letters, numbers, dot, dash or underscore.", "Usuário: 3–48 caracteres, letras, números, ponto, hífen ou sublinhado."),
      USERNAME_TAKEN: L("That username is already taken.", "Esse usuário já existe."),
      ONLY_ADMINS_MANAGE_ADMINS: L("Only admins can create or change admin accounts.", "Só admins podem criar ou alterar contas de admin."),
      CANNOT_CHANGE_OWN_ROLE: L("You cannot change your own role.", "Você não pode mudar o próprio perfil."),
      CANNOT_CHANGE_OWN_PERMISSIONS: L("You cannot change your own permissions.", "Você não pode mudar as próprias permissões."),
      CANNOT_LOCK_YOURSELF: L("You cannot lock your own account.", "Você não pode travar a própria conta."),
      CANNOT_DELETE_YOURSELF: L("You cannot delete your own account.", "Você não pode excluir a própria conta."),
      ADMIN_ROLE_IS_FIXED: L("The Admin role always has every permission.", "O perfil Admin sempre tem todas as permissões."),
      PASSWORD_TOO_SHORT: L("The password needs at least 10 characters.", "A senha precisa de pelo menos 10 caracteres."),
      PASSWORD_CONTAINS_USERNAME: L("The password cannot contain the username.", "A senha não pode conter o usuário."),
      VALIDATION_ERROR: L("Check the fields.", "Confira os campos."),
    };
    function errMsg(e) { var b = e && e.body; return (b && (ERR[b.error] || b.error)) || (e && e.message) || "Error"; }
    function roleName(r) { var x = data && data.roles.filter(function (o) { return o.key === r; })[0]; return x ? txt(x.label) : r; }
    function permDef(k) { return data.permissions.filter(function (p) { return p.key === k; })[0]; }
    function permLabel(k) { var p = permDef(k); return p ? txt(p.label) : k; }
    var ROLE_PILL = { admin: "accent", gm: "warn", moderator: "info", support: "ok" };
    function isMe(a) { var me = A.me(); return me && me.kind === "staff" && me.id === a.id; }
    function minutesAgo(iso) { return iso ? (Date.now() - Date.parse(iso)) / 60000 : Infinity; }

    // ── KPIs ──
    function tile(label, value, sub) {
      return '<div class="kpi"><div class="k-label">' + A.esc(label) + '</div><div class="k-value">' + value + '</div><div class="k-foot"><div class="k-sub">' + (sub || "") + "</div></div></div>";
    }
    function renderKpis() {
      var acc = data.accounts;
      var online = acc.filter(function (a) { return !a.locked && minutesAgo(a.lastSeenAt) < 15; }).length;
      var locked = acc.filter(function (a) { return a.locked; }).length;
      var by = {}; acc.forEach(function (a) { by[a.role] = (by[a.role] || 0) + 1; });
      $("tm-kpis").innerHTML = [
        tile(L("Accounts", "Contas"), A.fmtInt(acc.length), L("staff with panel access", "pessoas com acesso ao painel")),
        tile(L("Active now", "Ativos agora"), A.fmtInt(online), L("seen in the last 15 min", "vistos nos últimos 15 min")),
        tile(L("Locked", "Travadas"), A.fmtInt(locked), locked ? '<span class="warn-t">' + A.esc(L("cannot sign in", "não conseguem entrar")) + "</span>" : L("none", "nenhuma")),
        tile(L("Admins", "Admins"), A.fmtInt(by.admin || 0), L("full access", "acesso total")),
        tile("Game Masters", A.fmtInt(by.gm || 0), ""),
        tile(L("Moderators", "Moderadores"), A.fmtInt(by.moderator || 0), ""),
        tile(L("Support", "Suporte"), A.fmtInt(by.support || 0), ""),
      ].join("");
      $("tm-count-accounts").textContent = String(acc.length);
    }

    // ── accounts ──
    function statusPills(a) {
      var out = [];
      if (a.locked) out.push('<span class="pill bad" title="' + A.esc(a.lockedReason || "") + '">' + A.esc(L("Locked", "Travada")) + "</span>");
      else if (a.blockedUntil) out.push('<span class="pill warn" title="' + A.esc(A.fmtDateTime(a.blockedUntil)) + '">' + A.esc(L("Blocked 15 min", "Bloqueada 15 min")) + "</span>");
      else if (minutesAgo(a.lastSeenAt) < 15) out.push('<span class="pill ok">' + A.esc(L("Online", "Online")) + "</span>");
      else out.push('<span class="pill">' + A.esc(L("Active", "Ativa")) + "</span>");
      if (a.mustChangePassword) out.push('<span class="pill info">' + A.esc(L("Must set password", "Precisa definir senha")) + "</span>");
      if (a.overrides.allow.length || a.overrides.deny.length) out.push('<span class="pill accent" title="' + A.esc(L("Custom permissions on top of the role", "Permissões próprias além do perfil")) + '">' + A.esc(L("Custom", "Personalizada")) + "</span>");
      return '<div class="tm-flags">' + out.join("") + "</div>";
    }
    function renderAccounts() {
      var q = $("tm-filter").value.trim().toLowerCase();
      var list = data.accounts.filter(function (a) {
        return !q || (a.username + " " + a.displayName + " " + roleName(a.role) + " " + (a.email || "")).toLowerCase().indexOf(q) >= 0;
      });
      if (!data.accounts.length) {
        $("tm-accounts").innerHTML = '<tr><td class="empty" colspan="6">' + A.esc(L("No staff accounts yet — create the first admin with New account.", "Nenhuma conta ainda — crie o primeiro admin em Nova conta.")) + "</td></tr>";
        return;
      }
      $("tm-accounts").innerHTML = list.length ? list.map(function (a) {
        var me = isMe(a);
        return "<tr data-id=\\"" + a.id + "\\">" +
          '<td><div class="tm-user"><span class="avatar" data-role="' + A.esc(a.role) + '">' + A.esc(A.initials(a.displayName || a.username)) + "</span><div><b>" + A.esc(a.displayName) + (me ? ' <span class="pill id">' + A.esc(L("you", "você")) + "</span>" : "") + "</b><small>@" + A.esc(a.username) + (a.email ? " · " + A.esc(a.email) : "") + "</small></div></div></td>" +
          '<td><span class="pill ' + (ROLE_PILL[a.role] || "") + '">' + A.esc(roleName(a.role)) + "</span></td>" +
          "<td>" + statusPills(a) + "</td>" +
          "<td>" + (a.lastLoginAt ? '<span title="' + A.esc(A.fmtDateTime(a.lastLoginAt)) + (a.lastLoginIp ? " · " + A.esc(a.lastLoginIp) : "") + '">' + A.esc(A.fmtAgo(a.lastLoginAt)) + "</span>" : '<span class="dim">' + A.esc(L("never", "nunca")) + "</span>") + "</td>" +
          "<td>" + (a.lastSeenAt ? A.esc(A.fmtAgo(a.lastSeenAt)) : '<span class="dim">—</span>') + "</td>" +
          '<td><div class="tm-actions">' +
            '<button type="button" class="btn sm" data-act="edit">' + A.svg("edit", 14) + " " + A.esc(L("Edit", "Editar")) + "</button>" +
            (me ? "" :
              '<button type="button" class="btn sm" data-act="reset" title="' + A.esc(L("New temporary password", "Nova senha temporária")) + '">' + A.svg("key", 14) + "</button>" +
              '<button type="button" class="btn sm" data-act="sessions" title="' + A.esc(L("End open sessions", "Encerrar sessões abertas")) + '">' + A.svg("power", 14) + "</button>" +
              (a.locked
                ? '<button type="button" class="btn sm success" data-act="unlock">' + A.svg("check", 14) + " " + A.esc(L("Unlock", "Destravar")) + "</button>"
                : '<button type="button" class="btn sm danger" data-act="lock">' + A.svg("ban", 14) + " " + A.esc(L("Lock", "Travar")) + "</button>") +
              '<button type="button" class="btn sm ghost" data-act="delete" title="' + A.esc(L("Delete account", "Excluir conta")) + '">' + A.svg("trash", 14) + "</button>") +
          "</div></td></tr>";
      }).join("") : '<tr><td class="empty" colspan="6">' + A.esc(L("Nothing matches the filter.", "Nada corresponde ao filtro.")) + "</td></tr>";
      $("tm-accounts").querySelectorAll("button[data-act]").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = Number(b.closest("tr").dataset.id);
          var a = data.accounts.filter(function (x) { return x.id === id; })[0];
          if (a) ACTIONS[b.dataset.act](a, b);
        });
      });
    }
    function showSecret(title, a, pwd) {
      var body = document.createElement("div");
      body.className = "stack";
      body.innerHTML = '<p></p><div class="tm-secret"><b></b><button type="button" class="btn sm" data-copy>' + A.svg("copy", 14) + " " + A.esc(L("Copy", "Copiar")) + "</button></div>" +
        '<div class="callout warn">' + A.svg("alert", 16) + '<div class="grow"></div></div>';
      body.querySelector("p").textContent = L("Send these to ", "Envie para ") + a.displayName + " (@" + a.username + "). " + L("They must pick a new password on the first sign-in.", "No primeiro login a pessoa precisa escolher uma senha nova.");
      body.querySelector(".tm-secret b").textContent = pwd;
      body.querySelector(".callout .grow").textContent = L("This password is shown only once. Copy it now.", "Esta senha aparece só uma vez. Copie agora.");
      body.querySelector("[data-copy]").addEventListener("click", function () { A.copy(pwd, L("Password", "Senha")); });
      A.modal({ title: title, body: body, size: "sm", actions: [{ label: L("Done", "Pronto"), kind: "primary", value: true }] });
    }
    var ACTIONS = {
      edit: function (a) { openEditor(a); },
      reset: async function (a) {
        var ok = await A.confirm({ title: L("Reset password?", "Resetar senha?"), message: L("A new temporary password is created and every open session of @", "Uma senha temporária nova é criada e todas as sessões abertas de @") + a.username + L(" ends now.", " terminam agora."), confirmLabel: L("Reset password", "Resetar senha") });
        if (!ok) return;
        try { var r = await A.api("/admin/api/team/accounts/" + a.id + "/reset-password", { method: "POST" }); showSecret(L("Temporary password", "Senha temporária"), r.account, r.tempPassword); load(); }
        catch (e) { A.toast(errMsg(e), "bad"); }
      },
      sessions: async function (a) {
        try { await A.api("/admin/api/team/accounts/" + a.id + "/revoke-sessions", { method: "POST" }); A.toast(L("Sessions ended for @", "Sessões encerradas para @") + a.username, "ok"); load(); }
        catch (e) { A.toast(errMsg(e), "bad"); }
      },
      lock: async function (a) {
        var reason = await A.prompt({ title: L("Lock @", "Travar @") + a.username + "?", message: L("The account is signed out everywhere now and cannot sign in until unlocked.", "A conta sai de todos os dispositivos agora e não entra até ser destravada."), label: L("Reason (kept in the audit log)", "Motivo (fica na auditoria)"), maxLength: 200, confirmLabel: L("Lock account", "Travar conta"), danger: true });
        if (reason === null) return;
        try { await A.api("/admin/api/team/accounts/" + a.id + "/lock", { method: "POST", body: JSON.stringify({ locked: true, reason: reason }) }); A.toast(L("Locked.", "Travada."), "ok"); load(); }
        catch (e) { A.toast(errMsg(e), "bad"); }
      },
      unlock: async function (a) {
        try { await A.api("/admin/api/team/accounts/" + a.id + "/lock", { method: "POST", body: JSON.stringify({ locked: false }) }); A.toast(L("Unlocked.", "Destravada."), "ok"); load(); }
        catch (e) { A.toast(errMsg(e), "bad"); }
      },
      "delete": async function (a) {
        var ok = await A.confirm({ title: L("Delete @", "Excluir @") + a.username + "?", message: L("The account is removed for good. The audit log keeps its history. Prefer Lock if they may come back.", "A conta é removida de vez. A auditoria guarda o histórico. Prefira Travar se a pessoa puder voltar."), confirmLabel: L("Delete", "Excluir"), danger: true, requireText: a.username });
        if (!ok) return;
        try { await A.api("/admin/api/team/accounts/" + a.id, { method: "DELETE" }); A.toast(L("Deleted.", "Excluída."), "ok"); load(); }
        catch (e) { A.toast(errMsg(e), "bad"); }
      },
    };

    function roleOptions(selected) {
      var me = A.me();
      return data.roles.map(function (r) {
        var dis = r.key === "admin" && me && me.role !== "admin";
        return '<option value="' + r.key + '"' + (r.key === selected ? " selected" : "") + (dis ? " disabled" : "") + ">" + A.esc(txt(r.label)) + " — " + A.esc(txt(r.desc)) + "</option>";
      }).join("");
    }
    $("tm-new").addEventListener("click", function () {
      var body = document.createElement("div");
      body.className = "stack";
      body.innerHTML =
        '<label class="f">' + A.esc(L("Username", "Usuário")) + ' <span class="opt">' + A.esc(L("used to sign in · lowercase", "usado no login · minúsculas")) + '</span><input class="in" id="na-user" maxlength="48" autocomplete="off" spellcheck="false"></label>' +
        '<label class="f">' + A.esc(L("Display name", "Nome de exibição")) + '<input class="in" id="na-name" maxlength="64" autocomplete="off"></label>' +
        '<label class="f">' + A.esc(L("E-mail", "E-mail")) + ' <span class="opt">' + A.esc(L("optional", "opcional")) + '</span><input class="in" id="na-mail" type="email" maxlength="120" autocomplete="off"></label>' +
        '<label class="f">' + A.esc(L("Role", "Perfil")) + '<select class="in" id="na-role">' + roleOptions("support") + "</select></label>" +
        '<p class="hint">' + A.esc(L("A temporary password is generated and shown once. On the first sign-in the person picks their own.", "Uma senha temporária é gerada e mostrada uma vez. No primeiro login a pessoa escolhe a dela.")) + "</p>";
      A.modal({
        title: L("New staff account", "Nova conta da equipe"), body: body, size: "sm",
        actions: [
          { label: L("Cancel", "Cancelar"), value: false },
          { label: L("Create account", "Criar conta"), kind: "primary", icon: "plus", onClick: async function () {
            var payload = { username: $("na-user").value.trim().toLowerCase(), displayName: $("na-name").value.trim(), email: $("na-mail").value.trim(), role: $("na-role").value };
            try {
              var r = await A.api("/admin/api/team/accounts", { method: "POST", body: JSON.stringify(payload) });
              setTimeout(function () { showSecret(L("Account created", "Conta criada"), r.account, r.tempPassword); }, 50);
              load();
              return true;
            } catch (e) { A.toast(errMsg(e), "bad"); return false; }
          } },
        ],
      });
    });

    function openEditor(a) {
      var me = isMe(a), state = {};
      a.overrides.allow.forEach(function (k) { state[k] = "allow"; });
      a.overrides.deny.forEach(function (k) { state[k] = "deny"; });
      var body = document.createElement("div");
      body.className = "stack";
      body.innerHTML =
        '<label class="f">' + A.esc(L("Display name", "Nome de exibição")) + '<input class="in" id="ed-name" maxlength="64"></label>' +
        '<label class="f">' + A.esc(L("E-mail", "E-mail")) + '<input class="in" id="ed-mail" type="email" maxlength="120"></label>' +
        '<label class="f">' + A.esc(L("Role", "Perfil")) + '<select class="in" id="ed-role"' + (me ? " disabled" : "") + ">" + roleOptions(a.role) + "</select></label>" +
        (a.role === "admin" ? '<div class="callout">' + A.svg("info", 16) + '<div class="grow">' + A.esc(L("Admins always have every permission.", "Admins sempre têm todas as permissões.")) + "</div></div>" :
        '<h3 class="sec">' + A.esc(L("Custom permissions for this account", "Permissões próprias desta conta")) + "</h3>" +
        '<p class="hint">' + A.esc(L("Inherit = follows the role. Allow / Deny override the role for this person only.", "Herdar = segue o perfil. Liberar / Bloquear valem só para esta pessoa.")) + "</p>" +
        '<div class="tm-ovr" id="ed-ovr"></div>');
      body.querySelector("#ed-name").value = a.displayName;
      body.querySelector("#ed-mail").value = a.email || "";
      function renderOvr() {
        var host = body.querySelector("#ed-ovr");
        if (!host) return;
        var role = body.querySelector("#ed-role").value;
        var rolePerms = data.matrix[role] || [];
        host.innerHTML = data.permissions.filter(function (p) { return data.adminOnly.indexOf(p.key) < 0; }).map(function (p) {
          var st = state[p.key] || "inherit";
          var eff = st === "allow" ? true : st === "deny" ? false : rolePerms.indexOf(p.key) >= 0;
          return '<div class="tm-perm"><b>' + A.esc(txt(p.label)) + (p.sensitive ? '<span class="tm-sens" title="' + A.esc(L("Sensitive", "Sensível")) + '">⚠</span>' : "") + "</b><small>" + A.esc(txt(p.desc)) + ' · <span class="eff ' + (eff ? "ok-t" : "dim") + '">' + A.esc(eff ? L("allowed", "liberado") : L("not allowed", "não liberado")) + "</span></small></div>" +
            '<div class="seg" data-k="' + p.key + '">' +
            ["inherit", "allow", "deny"].map(function (v) { return '<button type="button" data-v="' + v + '" class="' + (st === v ? "on" : "") + '"' + (me ? " disabled" : "") + ">" + A.esc(v === "inherit" ? L("Inherit", "Herdar") : v === "allow" ? L("Allow", "Liberar") : L("Deny", "Bloquear")) + "</button>"; }).join("") +
            "</div>";
        }).join("");
        host.querySelectorAll(".seg button").forEach(function (b) {
          b.addEventListener("click", function () { state[b.closest(".seg").dataset.k] = b.dataset.v; renderOvr(); });
        });
      }
      renderOvr();
      body.querySelector("#ed-role").addEventListener("change", renderOvr);
      A.drawer({
        title: a.displayName + " · @" + a.username, body: body,
        actions: [
          { label: L("Cancel", "Cancelar"), value: false },
          { label: L("Save", "Salvar"), kind: "primary", icon: "check", onClick: async function () {
            var payload = { displayName: body.querySelector("#ed-name").value.trim(), email: body.querySelector("#ed-mail").value.trim() };
            var role = body.querySelector("#ed-role").value;
            if (!me && role !== a.role) {
              var ok = await A.confirm({ title: L("Change role?", "Mudar perfil?"), message: "@" + a.username + ": " + roleName(a.role) + " → " + roleName(role) + "\\n\\n" + L("Their open sessions end and they sign in again with the new role.", "As sessões abertas terminam e a pessoa entra de novo com o perfil novo."), confirmLabel: L("Change role", "Mudar perfil") });
              if (!ok) return false;
              payload.role = role;
            }
            if (!me && a.role !== "admin" && role !== "admin") {
              var allow = [], deny = [];
              Object.keys(state).forEach(function (k) { if (state[k] === "allow") allow.push(k); else if (state[k] === "deny") deny.push(k); });
              payload.overrides = { allow: allow, deny: deny };
            }
            try { await A.api("/admin/api/team/accounts/" + a.id, { method: "PUT", body: JSON.stringify(payload) }); A.toast(L("Saved.", "Salvo."), "ok"); load(); return true; }
            catch (e) { A.toast(errMsg(e), "bad"); return false; }
          } },
        ],
      });
    }

    $("tm-lock-all").addEventListener("click", async function () {
      var reason = await A.prompt({ title: L("Lock ALL staff accounts?", "Travar TODAS as contas da equipe?"), message: L("Emergency switch: every Game Master, Moderator and Support account is signed out and locked now. Admins keep access. Unlock them one by one afterwards.", "Botão de emergência: todas as contas de Game Master, Moderador e Suporte saem agora e ficam travadas. Admins continuam com acesso. Depois destrave uma a uma."), label: L("Reason", "Motivo"), maxLength: 200, confirmLabel: L("Lock everybody", "Travar todos"), danger: true });
      if (reason === null) return;
      try { var r = await A.api("/admin/api/team/lock-all", { method: "POST", body: JSON.stringify({ reason: reason }) }); A.toast(A.fmtInt(r.locked) + L(" account(s) locked.", " conta(s) travada(s)."), "ok"); load(); }
      catch (e) { A.toast(errMsg(e), "bad"); }
    });
    $("tm-filter").addEventListener("input", renderAccounts);

    // ── role matrix ──
    var EDITABLE = ["gm", "moderator", "support"];
    function renderMatrix() {
      $("tm-matrix-head").innerHTML = "<th>" + A.esc(L("Permission", "Permissão")) + "</th>" + data.roles.map(function (r) {
        var dirty = draft[r.key] && draft[r.key].join(",") !== (data.matrix[r.key] || []).slice().sort().join(",");
        return '<th class="role"><div class="tm-col-actions"><span class="pill ' + (ROLE_PILL[r.key] || "") + '">' + A.esc(txt(r.label)) + "</span>" +
          (EDITABLE.indexOf(r.key) >= 0
            ? '<button type="button" class="btn sm primary" data-save="' + r.key + '"' + (dirty ? "" : " disabled") + ">" + A.esc(L("Save", "Salvar")) + '</button><button type="button" class="link-btn" data-reset="' + r.key + '">' + A.esc(L("Reset to default", "Voltar ao padrão")) + "</button>"
            : '<span class="dim" style="font-size:11.5px">' + A.esc(L("always everything", "sempre tudo")) + "</span>") +
          "</div></th>";
      }).join("");
      var rows = [], lastGroup = null;
      data.permissions.forEach(function (p) {
        if (p.group !== lastGroup) { lastGroup = p.group; rows.push('<tr class="grp"><td colspan="' + (data.roles.length + 1) + '">' + A.esc(txt(data.groups[p.group])) + "</td></tr>"); }
        var adminOnly = data.adminOnly.indexOf(p.key) >= 0;
        rows.push('<tr><td class="tm-perm"><b>' + A.esc(txt(p.label)) + (p.sensitive ? '<span class="tm-sens" title="' + A.esc(L("Sensitive", "Sensível")) + '">⚠</span>' : "") + "</b><small>" + A.esc(txt(p.desc)) + (adminOnly ? " · " + A.esc(L("admins only", "só admins")) : "") + "</small></td>" +
          data.roles.map(function (r) {
            if (r.key === "admin") return '<td class="cell">' + A.svg("check", 16) + "</td>";
            if (adminOnly) return '<td class="cell"><span class="dim">—</span></td>';
            var on = (draft[r.key] || data.matrix[r.key] || []).indexOf(p.key) >= 0;
            return '<td class="cell"><label class="switch"><input type="checkbox" data-role="' + r.key + '" data-perm-key="' + p.key + '"' + (on ? " checked" : "") + '><span class="track"></span></label></td>';
          }).join("") + "</tr>");
      });
      $("tm-matrix").innerHTML = rows.join("");
      $("tm-matrix").querySelectorAll("input[data-role]").forEach(function (cb) {
        cb.addEventListener("change", function () {
          var role = cb.dataset.role, k = cb.dataset.permKey;
          var list = (draft[role] || (data.matrix[role] || []).slice()).filter(function (x) { return x !== k; });
          if (cb.checked) list.push(k);
          draft[role] = list.sort();
          renderMatrixHead();
        });
      });
      bindMatrixHead();
    }
    function renderMatrixHead() { var keep = draft; renderMatrix(); draft = keep; }
    function bindMatrixHead() {
      document.querySelectorAll("#tm-matrix-head [data-save]").forEach(function (b) {
        b.addEventListener("click", async function () {
          var role = b.dataset.save, next = draft[role] || [];
          var before = data.matrix[role] || [];
          var added = next.filter(function (k) { return before.indexOf(k) < 0; }), removed = before.filter(function (k) { return next.indexOf(k) < 0; });
          var sens = added.filter(function (k) { var d = permDef(k); return d && d.sensitive; });
          var msg = roleName(role) + "\\n\\n" +
            (added.length ? L("Adds: ", "Libera: ") + added.map(permLabel).join(", ") + "\\n" : "") +
            (removed.length ? L("Removes: ", "Remove: ") + removed.map(permLabel).join(", ") + "\\n" : "") +
            "\\n" + L("Applies to every account of this role within 10 seconds.", "Vale para todas as contas deste perfil em até 10 segundos.");
          var ok = await A.confirm({ title: L("Apply permission changes?", "Aplicar mudanças de permissão?"), message: msg, confirmLabel: L("Apply", "Aplicar"), danger: sens.length > 0 });
          if (!ok) return;
          try { var r = await A.api("/admin/api/team/roles/" + role, { method: "PUT", body: JSON.stringify({ permissions: next }) }); data.matrix = r.matrix; delete draft[role]; renderMatrix(); A.toast(L("Permissions applied.", "Permissões aplicadas."), "ok"); }
          catch (e) { A.toast(errMsg(e), "bad"); }
        });
      });
      document.querySelectorAll("#tm-matrix-head [data-reset]").forEach(function (b) {
        b.addEventListener("click", async function () {
          var role = b.dataset.reset;
          var ok = await A.confirm({ title: L("Reset to default?", "Voltar ao padrão?"), message: roleName(role) + ": " + L("the built-in permission set replaces the current one.", "o conjunto padrão de permissões substitui o atual."), confirmLabel: L("Reset", "Voltar ao padrão") });
          if (!ok) return;
          try { var r = await A.api("/admin/api/team/roles/" + role + "/reset", { method: "POST" }); data.matrix = r.matrix; delete draft[role]; renderMatrix(); A.toast(L("Back to defaults.", "Padrão restaurado."), "ok"); }
          catch (e) { A.toast(errMsg(e), "bad"); }
        });
      });
    }

    // ── audit ──
    var ACTION_LABEL = {
      "auth.login": [L("Signed in", "Entrou"), "ok"], "auth.logout": [L("Signed out", "Saiu"), ""], "auth.login_failed": [L("Failed sign-in", "Login falhou"), "warn"],
      "auth.blocked": [L("Blocked (too many attempts)", "Bloqueado (tentativas)"), "bad"], "auth.login_blocked": [L("Sign-in while blocked", "Login bloqueado"), "warn"],
      "auth.login_locked": [L("Sign-in on locked account", "Login em conta travada"), "bad"], "auth.password_changed": [L("Changed password", "Trocou a senha"), "info"],
      "team.account_created": [L("Created account", "Criou conta"), "accent"], "team.account_updated": [L("Edited account", "Editou conta"), "accent"],
      "team.account_locked": [L("Locked account", "Travou conta"), "bad"], "team.account_unlocked": [L("Unlocked account", "Destravou conta"), "ok"],
      "team.account_deleted": [L("Deleted account", "Excluiu conta"), "bad"], "team.password_reset": [L("Reset password", "Resetou senha"), "warn"],
      "team.sessions_revoked": [L("Ended sessions", "Encerrou sessões"), "warn"], "team.role_permissions": [L("Changed role permissions", "Mudou permissões do perfil"), "accent"],
      "team.lock_all": [L("LOCKED ALL STAFF", "TRAVOU TODA A EQUIPE"), "bad"],
    };
    function auditRow(e) {
      var lab = ACTION_LABEL[e.action] || [e.action, ""];
      var d = e.detail ? JSON.stringify(e.detail) : "";
      return '<tr><td title="' + A.esc(A.fmtDateTime(e.createdAt)) + '">' + A.esc(A.fmtAgo(e.createdAt)) + "</td>" +
        "<td><b>" + A.esc(e.actorName) + '</b> <span class="dim">' + A.esc(A.roleLabel(e.actorRole)) + "</span></td>" +
        '<td><span class="pill ' + lab[1] + '">' + A.esc(lab[0]) + "</span></td>" +
        "<td>" + (e.target ? A.esc(e.target) : '<span class="dim">—</span>') + "</td>" +
        '<td class="ws-detail" title="' + A.esc(d) + '"><span class="mono" style="font-size:11.5px">' + A.esc(d.length > 140 ? d.slice(0, 140) + "…" : d) + "</span></td>" +
        '<td class="mono">' + A.esc(e.ip || "") + "</td></tr>";
    }
    function fillAuditFilters() {
      var actor = $("au-actor"), action = $("au-action");
      var cur = actor.value;
      actor.innerHTML = '<option value="">' + A.esc(L("Everybody", "Todos")) + "</option>" + data.accounts.map(function (a) { return '<option value="' + a.id + '">' + A.esc(a.displayName) + " (@" + A.esc(a.username) + ")</option>"; }).join("");
      actor.value = cur;
      if (!action.options.length) {
        action.innerHTML = '<option value="">' + A.esc(L("Every action", "Todas as ações")) + "</option>" + Object.keys(ACTION_LABEL).map(function (k) { return '<option value="' + k + '">' + A.esc(ACTION_LABEL[k][0]) + "</option>"; }).join("");
      }
    }
    async function loadAudit(more) {
      var q = ["limit=100"];
      if ($("au-actor").value) q.push("actorId=" + $("au-actor").value);
      if ($("au-action").value) q.push("action=" + encodeURIComponent($("au-action").value));
      if (more && auditLast) q.push("beforeId=" + auditLast);
      var r = await A.api("/admin/api/audit?" + q.join("&"));
      audit = more ? audit.concat(r.entries) : r.entries;
      auditLast = audit.length ? audit[audit.length - 1].id : null;
      $("au-more").hidden = r.entries.length < 100;
      $("au-body").innerHTML = audit.length ? audit.map(auditRow).join("") : '<tr><td class="empty" colspan="6">' + A.esc(L("Nothing yet.", "Nada ainda.")) + "</td></tr>";
    }
    ["au-actor", "au-action"].forEach(function (id) { $(id).addEventListener("change", function () { loadAudit(false).catch(function (e) { A.toast(errMsg(e), "bad"); }); }); });
    $("au-refresh").addEventListener("click", function () { loadAudit(false).catch(function (e) { A.toast(errMsg(e), "bad"); }); });
    $("au-more").addEventListener("click", function () { loadAudit(true).catch(function (e) { A.toast(errMsg(e), "bad"); }); });

    // ── tabs ──
    document.querySelectorAll("#tm-tabs [data-tab]").forEach(function (b) {
      b.addEventListener("click", function () {
        tab = b.dataset.tab;
        document.querySelectorAll("#tm-tabs [data-tab]").forEach(function (x) { x.classList.toggle("on", x === b); });
        document.querySelectorAll("[data-pane]").forEach(function (p) { p.hidden = p.dataset.pane !== tab; });
        if (tab === "audit") loadAudit(false).catch(function (e) { A.toast(errMsg(e), "bad"); });
      });
    });

    async function load() {
      data = await A.api("/admin/api/team");
      renderKpis();
      renderAccounts();
      if (!Object.keys(draft).length) renderMatrix();
      fillAuditFilters();
      A.markUpdated();
    }
    var poller = null;
    A.onAuthed(function () { if (!poller) poller = A.poll(load, 30000, { maxBackoffMs: 120000 }); else poller.now(); });
  })();
`;

export function renderAdminTeamHtml(): string {
  return renderAdminPage({
    title: { en: "Team & access", pt: "Equipe e acessos" },
    subtitle: {
      en: "Staff accounts, what each role can do, account locks and the audit log",
      pt: "Contas da equipe, o que cada perfil pode fazer, travas e auditoria",
    },
    active: "team",
    body: BODY,
    script: SCRIPT,
  });
}
