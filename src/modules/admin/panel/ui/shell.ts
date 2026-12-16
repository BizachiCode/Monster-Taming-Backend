// src/modules/admin/panel/ui/shell.ts
//
// Shared shell for every Monster Taming operator page: grouped collapsible sidebar, topbar
// (breadcrumbs, global player search, server status, theme toggle, moderator
// menu), auth gate and the client core (`window.Admin`: api, toasts,
// formatters, poller, icons, overlays, charts, tables, pickers). Pages inject
// only their body HTML + page script, so the panel stays visually consistent
// and each response is one self-contained HTML document — no external
// assets, no build step, built per request as a template string (cheap on a
// 1 GB host). Design tokens / components: AdminUiStyles. Client core:
// AdminUiCore + AdminUiWidgets. Icons: AdminUiIcons. Loading skeletons +
// top progress bar: AdminUiSkeleton. Per-operator card layout (drag to
// reorder, collapse, restore default; SortableJS inlined): AdminUiLayout.

import crypto from "node:crypto";
import zlib from "node:zlib";
import { Request, Response } from "express";
import { ADMIN_UI_CORE_JS } from "./core.js";
import { svgIcon } from "./icons.js";
import { ADMIN_UI_LAYOUT_CSS, ADMIN_UI_LAYOUT_JS, SORTABLE_JS } from "./layout.js";
import { ADMIN_UI_PROGRESS_JS, ADMIN_UI_SKELETON_CSS, ADMIN_UI_SKELETON_JS } from "./skeleton.js";
import { ADMIN_UI_CSS } from "./styles.js";
import { ADMIN_UI_WIDGETS_JS } from "./widgets.js";
import { PAGE_PERMISSIONS } from "../auth/permissions.js";

/** Strict CSP shared by every admin page (inline style/script only, same-origin images). */
export const adminUiCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export type AdminNavKey = "dashboard" | "gm" | "reports" | "anticheat" | "chat" | "mail" | "server" | "audit" | "team";

/** A UI string: English (default) + Brazilian Portuguese. A plain string is shown as-is in both. */
export type I18nText = string | { en: string; pt: string };

export interface AdminPageOptions {
  /** Browser tab + page title. */
  title: I18nText;
  /** One-line description under the title. */
  subtitle: I18nText;
  /** Which sidebar item is highlighted. */
  active: AdminNavKey;
  /** Optional HTML injected on the right side of the page header. */
  headerActions?: string;
  /** Page body HTML (cards/panels). */
  body: string;
  /** Page script. Runs AFTER the shared core; use `Admin.onAuthed(fn)`. */
  script: string;
}

interface NavItem {
  key?: AdminNavKey;
  href: string;
  icon: string;
  label: { en: string; pt: string };
  badgeId?: string;
  external?: boolean;
}

const NAV: Array<{ group: { en: string; pt: string }; items: NavItem[] }> = [
  {
    group: { en: "Overview", pt: "Visão geral" },
    items: [
      { key: "dashboard", href: "/admin/dashboard", icon: "dashboard", label: { en: "Dashboard", pt: "Dashboard" } },
    ],
  },
  {
    group: { en: "Players", pt: "Jogadores" },
    items: [
      { key: "gm", href: "/admin/gm", icon: "users", label: { en: "Players (GM)", pt: "Jogadores (GM)" } },
      {
        key: "reports",
        href: "/admin/moderation",
        icon: "flag",
        label: { en: "Reports", pt: "Denúncias" },
        badgeId: "nav-reports-badge",
      },
      { key: "anticheat", href: "/admin/anticheat", icon: "shield", label: { en: "Anti-cheat", pt: "Anti-cheat" } },
      {
        key: "chat",
        href: "/admin/chat",
        icon: "message",
        label: { en: "Chat & announcements", pt: "Chat e anúncios" },
      },
    ],
  },
  {
    group: { en: "Live ops", pt: "Live ops" },
    items: [
      { key: "mail", href: "/admin/mailbox", icon: "mail", label: { en: "Mail & gifts", pt: "Correio e presentes" } },
    ],
  },
  {
    group: { en: "System", pt: "Sistema" },
    items: [
      { key: "server", href: "/admin/system/server", icon: "server", label: { en: "Server", pt: "Servidor" } },
      { key: "audit", href: "/admin/system/audit", icon: "list", label: { en: "Audit log", pt: "Auditoria" } },
    ],
  },
  {
    group: { en: "Administration", pt: "Administração" },
    items: [{ key: "team", href: "/admin/team", icon: "key", label: { en: "Team & access", pt: "Equipe e acessos" } }],
  },
];

function escHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** "<span data-pt=...>EN</span>": the client core swaps it when the operator picked Portuguese. */
export function t(text: I18nText): string {
  if (typeof text === "string") return escHtml(text);
  return `<span class="i18n" data-pt="${escHtml(text.pt)}">${escHtml(text.en)}</span>`;
}

function plain(text: I18nText): string {
  return typeof text === "string" ? text : text.en;
}

function navLink(item: NavItem, active: AdminNavKey): string {
  const isActive = item.key === active;
  const badge = item.badgeId ? `<span class="nb" id="${item.badgeId}" hidden>0</span>` : "";
  const ext = item.external ? `<span class="ext">${svgIcon("external", 13)}</span>` : "";
  // The nav only HIDES what the signed-in role cannot use; the server is the authority.
  const perm = PAGE_PERMISSIONS[item.href] ?? (item.external ? "system.view" : "");
  return `<a href="${item.href}"${item.external ? ' target="_blank" rel="noopener"' : ""}${isActive ? ' class="active" aria-current="page"' : ""}${perm ? ` data-perm="${perm}"` : ""} title="${escHtml(item.label.en)}" data-pt-title="${escHtml(item.label.pt)}">${svgIcon(item.icon, 18)}<span class="lbl" data-pt="${escHtml(item.label.pt)}">${escHtml(item.label.en)}</span>${ext}${badge}</a>`;
}

function groupOf(active: AdminNavKey): { en: string; pt: string } | null {
  for (const group of NAV) if (group.items.some(item => item.key === active)) return group.group;
  return null;
}

function hrefOf(active: AdminNavKey): string {
  for (const group of NAV) for (const item of group.items) if (item.key === active) return item.href;
  return "";
}

/** Sends one admin HTML page with the shared CSP (setHeader calls NOT chained — uws shim). */
export function sendAdminHtml(res: Response, html: string): void {
  res.status(200);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", adminUiCsp);
  res.send(html);
}

/**
 * Admin pages carry no per-request data (the key gate and every fetch run
 * client-side), so each page is rendered ONCE per process and kept with a
 * gzip copy + ETag: a navigation costs a 304 or ~40 KB instead of
 * rebuilding and sending ~150 KB. Memory: ~11 pages x (raw + gzip) < 2 MB.
 */
const pageCache = new Map<string, { html: Buffer; gz: Buffer; etag: string }>();

export function sendAdminPage(req: Request, res: Response, key: string, render: () => string): void {
  let hit = pageCache.get(key);
  if (!hit) {
    const html = Buffer.from(render(), "utf-8");
    hit = {
      html,
      gz: zlib.gzipSync(html, { level: 6 }),
      etag: '"' + crypto.createHash("sha1").update(html).digest("base64url").slice(0, 22) + '"',
    };
    pageCache.set(key, hit);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Security-Policy", adminUiCsp);
  res.setHeader("ETag", hit.etag);
  res.setHeader("Vary", "Accept-Encoding");
  if (req.headers["if-none-match"] === hit.etag) {
    res.status(304);
    res.end();
    return;
  }
  res.status(200);
  if (String(req.headers["accept-encoding"] ?? "").includes("gzip")) {
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", String(hit.gz.length));
    res.end(hit.gz);
    return;
  }
  res.setHeader("Content-Length", String(hit.html.length));
  res.end(hit.html);
}

/** CSS: drop comments, collapse whitespace (selectors keep their spaces). */
function compactCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};])\s*/g, "$1")
    .trim();
}

/**
 * JS: trim indentation, drop blank and whole-line // comments. Line breaks
 * are kept (ASI-safe). Valid because the client code never uses template
 * literals or multi-line strings.
 */
function compactJs(js: string): string {
  return js
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith("//"))
    .join("\n");
}

const SHELL_CSS = compactCss(ADMIN_UI_CSS + "\n" + ADMIN_UI_SKELETON_CSS + "\n" + ADMIN_UI_LAYOUT_CSS);
const SHELL_JS = compactJs(ADMIN_UI_CORE_JS) + "\n" + compactJs(ADMIN_UI_WIDGETS_JS);
// Own <script> tags: a failure in the loading feedback can never take the core down.
const PROGRESS_JS = compactJs(ADMIN_UI_PROGRESS_JS);
const SKELETON_JS = compactJs(ADMIN_UI_SKELETON_JS);
const LAYOUT_JS = compactJs(ADMIN_UI_LAYOUT_JS);
// Third-party build injected verbatim (already minified, MIT header kept) — never through compactJs.
const SORTABLE_TAG = SORTABLE_JS ? "<script>" + SORTABLE_JS + "</script>" : "";

/** Builds the full HTML document for one admin page. */
export function renderAdminPage(opts: AdminPageOptions): string {
  const nav = NAV.map(
    group =>
      `<div class="nav-group"><div class="grp" data-pt="${escHtml(group.group.pt)}">${escHtml(group.group.en)}</div>${group.items.map(item => navLink(item, opts.active)).join("")}</div>`,
  ).join("");
  const group = groupOf(opts.active);
  const pagePerm = PAGE_PERMISSIONS[hrefOf(opts.active)] ?? "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <meta name="color-scheme" content="light" />
  <link rel="icon" href="data:," />
  <title>${escHtml(plain(opts.title))} · Monster Taming Ops</title>
  <script>try{var t=localStorage.getItem("mt_theme");if(t)document.documentElement.setAttribute("data-theme",t);if(localStorage.getItem("mt_side_collapsed")==="1")document.documentElement.setAttribute("data-side","collapsed");var l=localStorage.getItem("mt_admin_lang");if(l==="pt"){document.documentElement.setAttribute("lang","pt-BR");document.documentElement.setAttribute("data-lang","pt");}}catch(e){}</script>
  <style>${SHELL_CSS}</style>
</head>
<body data-page-perm="${pagePerm}" class="booting">
  <a class="skip" href="#main" data-pt="Pular para o conteúdo">Skip to content</a>
  <div class="app" id="app">
    <aside class="side" aria-label="Main navigation" data-pt-aria-label="Navegação principal">
      <div class="brand">
        <div class="mark">${svgIcon("paw", 17)}</div>
        <div class="name">Monster Taming<small data-pt="Painel de operações">Operations console</small></div>
      </div>
      <nav class="nav">${nav}</nav>
      <div class="side-foot"><span data-pt="Atalho: / busca jogador">Shortcut: / finds a player</span></div>
    </aside>
    <div class="side-scrim" id="side-scrim"></div>

    <div class="main-wrap">
      <header class="topbar">
        <button type="button" class="icon-btn" id="side-toggle" aria-label="Collapse/expand menu" data-pt-aria-label="Recolher/expandir menu">${svgIcon("menu", 18)}</button>
        <nav class="crumbs" aria-label="You are here" data-pt-aria-label="Você está em">
          ${group ? `<span data-pt="${escHtml(group.pt)}">${escHtml(group.en)}</span>${svgIcon("chevronRight", 14)}` : ""}<strong>${t(opts.title)}</strong>
        </nav>
        <div class="gsearch" role="search" data-perm="players.view">
          ${svgIcon("search", 16)}
          <input id="gsearch" type="search" placeholder="Find a player by tamer name, e-mail or #account" data-pt-placeholder="Buscar jogador por nome do tamer, e-mail ou #conta" aria-label="Find a player" data-pt-aria-label="Buscar jogador" autocomplete="off" />
          <kbd>/</kbd>
          <div class="gsearch-pop" id="gsearch-pop" role="listbox" hidden></div>
        </div>
        <div class="top-actions">
          <div id="shell-conn" class="conn" role="status"><i class="dot"></i><span class="txt">Offline</span><span class="sep"></span><span id="shell-online"></span></div>
          <button type="button" class="icon-btn" id="lang-toggle" aria-label="Language" data-pt-aria-label="Idioma"><span id="lang-label">EN</span></button>
          <button type="button" class="icon-btn" id="theme-toggle" aria-label="Toggle theme" data-pt-aria-label="Alternar tema"></button>
          <div class="menu-wrap">
            <button type="button" class="user-btn" id="user-btn" aria-haspopup="true" aria-expanded="false" aria-controls="user-menu">
              <span class="avatar" id="user-avatar">?</span>
              <span class="who"><b id="user-name">—</b><small id="user-sub"></small></span>
              ${svgIcon("chevronDown", 14)}
            </button>
            <div class="menu" id="user-menu" hidden></div>
          </div>
        </div>
      </header>

      <main class="main" id="main" tabindex="-1">
        <div class="page-head">
          <div>
            <p class="greet" id="shell-greet"></p>
            <h1>${t(opts.title)}</h1>
            <p class="sub">${t(opts.subtitle)}</p>
          </div>
          <div class="page-actions">
            ${opts.headerActions ?? ""}
            <button type="button" class="btn lay-edit-btn" id="lay-edit" aria-pressed="false" aria-controls="lay-bar" hidden title="Reorder and collapse the cards of this page (saved for you)" data-pt-title="Reorganize e recolha os cards desta página (fica salvo para você)">${svgIcon("sliders", 15)} <span data-pt="Personalizar layout">Customize layout</span></button>
            <span id="shell-updated" class="updated"></span>
          </div>
        </div>
        <div id="page-body">${opts.body}</div>
        <div id="no-access" class="no-access" hidden>
          <div class="mark">${svgIcon("shield", 28)}</div>
          <h2 data-pt="Sem acesso a esta página">You don't have access to this page</h2>
          <p data-pt="Seu perfil não inclui esta área. Peça a um admin para liberar a permissão.">Your role doesn't include this area. Ask an admin to grant the permission.</p>
          <p class="mono" id="no-access-perm"></p>
          <a class="btn primary" href="/admin/dashboard" id="no-access-home" data-pt="Ir para o início">Go to start page</a>
        </div>
      </main>
      <div class="lay-bar" id="lay-bar" role="region" aria-label="Layout editor" data-pt-aria-label="Editor de layout" hidden>
        <span class="lay-bar-ic">${svgIcon("sliders", 17)}</span>
        <div class="lay-bar-txt"><b data-pt="Personalizando esta página">Customizing this page</b><small data-pt="Arraste os cards pelo cabeçalho · a seta recolhe · Esc conclui">Drag cards by their header · the arrow collapses · Esc finishes</small></div>
        <span class="lay-bar-state" id="lay-state" aria-live="polite"></span>
        <button type="button" class="btn sm ghost" id="lay-reset">${svgIcon("undo", 14)} <span data-pt="Restaurar padrão">Restore default</span></button>
        <button type="button" class="btn sm primary" id="lay-done">${svgIcon("check", 14)} <span data-pt="Concluir">Done</span></button>
      </div>
    </div>
  </div>

  <div id="toasts" aria-live="polite"></div>
  <div id="tip" hidden></div>

  <div id="gate" hidden>
    <div class="gate-card" role="dialog" aria-modal="true" aria-labelledby="gate-title">
      <div class="gate-brand"><div class="mark">${svgIcon("paw", 22)}</div><div><b>Monster Taming</b><small data-pt="Painel de operações">Operations console</small></div></div>
      <h2 id="gate-title" data-pt="Entrar">Sign in</h2>
      <p class="gate-sub" data-pt="Use a conta que um admin criou para você.">Use the account an admin created for you.</p>
      <form id="gate-login" autocomplete="on">
        <label class="f"><span data-pt="Usuário">Username</span><input id="gate-user" class="in" autocomplete="username" spellcheck="false" autocapitalize="off" /></label>
        <label class="f"><span data-pt="Senha">Password</span><input id="gate-pass" class="in" type="password" autocomplete="current-password" /></label>
        <label class="switch"><input type="checkbox" id="gate-remember" /><span class="track"></span><span data-pt="Manter conectado neste dispositivo (12 h)">Keep me signed in on this device (12 h)</span></label>
        <button type="submit" id="gate-enter" class="btn primary w100" data-pt="Entrar">Sign in</button>
        <button type="button" id="gate-use-key" class="link-btn" data-pt="Entrar com a chave mestra do servidor">Use the server master key</button>
      </form>
      <form id="gate-master" hidden autocomplete="off">
        <label class="f"><span data-pt="Chave mestra (ADMIN_API_KEY)">Master key (ADMIN_API_KEY)</span><input id="gate-key" class="in" type="password" autocomplete="off" /></label>
        <p class="hint" data-pt="Acesso total. Use só para criar a primeira conta de admin ou em emergência.">Full access. Use it only to create the first admin account or in an emergency.</p>
        <button type="submit" id="gate-key-enter" class="btn primary w100" data-pt="Entrar com a chave">Unlock with key</button>
        <button type="button" id="gate-use-login" class="link-btn" data-pt="Voltar ao login com usuário">Back to username sign-in</button>
      </form>
      <div id="gate-err" class="gate-err" role="alert"></div>
    </div>
  </div>

  <script>document.getElementById("app").classList.toggle("collapsed", document.documentElement.getAttribute("data-side") === "collapsed");</script>
  <script>${PROGRESS_JS}</script>
  <script>${SHELL_JS}</script>
  ${SORTABLE_TAG}
  <script>${LAYOUT_JS}</script>
  <script>${SKELETON_JS}</script>
  <script>${compactJs(opts.script)}</script>
</body>
</html>`;
}
