// src/modules/admin/panel/ui/styles.ts
//
// Design system of the operator panel ("enterprise" look: dark navy sidebar
// with uppercase group captions and a solid royal-blue active item, clean
// white topbar, light gray canvas, white 12px cards with a hairline border
// and a soft shadow). Tokens live on :root (light = the default for everyone)
// and are re-stepped for the dark theme, which only applies when the operator
// picks it in the topbar toggle ([data-theme="dark"]; the OS preference is
// ignored). Type: Arial everywhere, monospace only for .mono / ids / code.
// Shell layout + every shared component (cards, KPI tiles, tables, badges,
// tabs, modals, drawers, toasts, item tiles, charts, login gate, user menu).
// Loading skeletons + the top progress bar live in AdminUiSkeleton.
// Pages only add small local rules. Short class names
// (.card/.hd/.bd/.kpi/.pill/.tbl/.stat/.meter/...) are styled here and
// shared by every page.
//
// NOTE: TS template string — no backticks or dollar-brace in the CSS.

export const ADMIN_UI_CSS = /* css */ `
:root {
  color-scheme: light;
  --bg: #f4f5f7;
  --surface: #ffffff;
  --surface-2: #f8f9fb;
  --surface-3: #eff1f5;
  --border: #e6e9ef;
  --border-soft: #eef0f4;
  --border-strong: #d3d8e1;
  --border-hover: #b9c0cd;
  --text: #1b1f2e;
  --text-2: #4b5468;
  --text-3: #667085;
  --accent: #1f3bb3;
  --accent-hover: #192f94;
  --accent-soft: #ebeffc;
  --accent-line: #b8c4f0;
  --accent-text: #1f3bb3;
  --accent-2: #52cdff;
  --on-accent: #ffffff;
  --accent-grad: linear-gradient(135deg, #1f3bb3 0%, #3657d6 100%);
  --brand-grad: linear-gradient(135deg, #1f3bb3 0%, #3a7bea 55%, #52cdff 100%);
  --ok: #127670;   --ok-soft: #e4f5f4;   --ok-line: #b5e3e0;   --ok-hi: #34b1aa; --ok-solid: #14807a;
  --warn: #8a5b00; --warn-soft: #fff6dc; --warn-line: #f8df9b; --warn-hi: #ffc100;
  --bad: #c8352a;  --bad-soft: #feeeec;  --bad-line: #fbcac4;  --bad-hi: #f95f53; --bad-solid: #d2392d;
  --info: #0a72a0; --info-soft: #e6f7ff; --info-line: #b9e6fb; --info-hi: #52cdff;
  --side-bg: #0f1430;
  --side-bg-2: #131a3d;
  --side-border: rgba(255, 255, 255, .07);
  --side-text: #b7bdd3;
  --side-icon: #8790b3;
  --side-strong: #ffffff;
  --side-hover: rgba(255, 255, 255, .06);
  --side-active: #1f3bb3;
  --side-caption: #7c85a8;
  --topbar-bg: rgba(255, 255, 255, .94);
  --topbar-h: 64px;
  --row-hover: #f6f8fd;
  --seg-on: #ffffff;
  --spark: #1f3bb3;
  --gate-scrim: rgba(236, 239, 245, .80);
  --grid: #edf0f4;
  --axis: #cfd5de;
  --sk-base: #eceff4;
  --sk-hi: #f8f9fc;
  --c1: #2a78d6; --c2: #eb6834; --c3: #1baf7a; --c4: #eda100;
  --c5: #e87ba4; --c6: #008300; --c7: #6250d6; --c8: #e34948;
  --r-common: #8b95a5; --r-rare: #2f80ed; --r-epic: #9b51e0; --r-legendary: #e8890c; --r-champion: #c99a00;
  --radius: 10px;
  --radius-lg: 12px;
  --radius-sm: 7px;
  --shadow-sm: 0 1px 2px rgba(16, 24, 40, .05);
  --shadow-card: 0 1px 2px rgba(16, 24, 40, .04), 0 4px 14px -6px rgba(16, 24, 40, .06);
  --shadow-md: 0 2px 4px rgba(16, 24, 40, .05), 0 10px 24px -8px rgba(16, 24, 40, .14);
  --shadow-lg: 0 16px 40px -8px rgba(16, 24, 40, .22), 0 3px 8px rgba(16, 24, 40, .06);
  --focus: 0 0 0 3px rgba(31, 59, 179, .22);
  --focus-ring: #1f3bb3;
  --font: Arial, Helvetica, sans-serif;
  --mono: ui-monospace, "Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace;
  /* Short aliases of the tokens (page-local styles). */
  --panel: var(--surface); --panel-2: var(--surface-2); --line: var(--border); --line-2: var(--border-strong);
  --txt: var(--text); --mut: var(--text-2); --dim: var(--text-3); --acc: var(--accent); --acc-2: var(--info);
  --grad: var(--accent); --r: var(--radius); --shadow: var(--shadow-sm);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0b1020; --surface: #131a2c; --surface-2: #172036; --surface-3: #1e2740;
  --border: #232d45; --border-soft: #1c2539; --border-strong: #33405e; --border-hover: #46557a;
  --text: #e6e9f2; --text-2: #a9b2c7; --text-3: #8892aa;
  --accent: #4565f0; --accent-hover: #5a78f5; --accent-soft: rgba(91, 124, 250, .16); --accent-line: rgba(122, 146, 252, .45); --accent-text: #9aaefc;
  --accent-grad: linear-gradient(135deg, #3451d8 0%, #4f6ff5 100%);
  --ok: #3cc4bc; --ok-soft: rgba(60, 196, 188, .13); --ok-line: rgba(60, 196, 188, .35); --ok-hi: #3cc4bc; --ok-solid: #14807a;
  --warn: #ffc533; --warn-soft: rgba(255, 197, 51, .12); --warn-line: rgba(255, 197, 51, .32); --warn-hi: #ffc533;
  --bad: #ff7b70; --bad-soft: rgba(255, 123, 112, .13); --bad-line: rgba(255, 123, 112, .35); --bad-hi: #ff7b70; --bad-solid: #d43c31;
  --info: #52cdff; --info-soft: rgba(82, 205, 255, .12); --info-line: rgba(82, 205, 255, .32); --info-hi: #52cdff;
  --side-bg: #080c1a; --side-bg-2: #0c1124; --side-border: rgba(255, 255, 255, .06); --side-active: #3451d8;
  --topbar-bg: rgba(19, 26, 44, .92);
  --row-hover: rgba(255, 255, 255, .03);
  --seg-on: #2a3554;
  --spark: #7f98ff;
  --gate-scrim: rgba(6, 9, 20, .80);
  --grid: #222b42; --axis: #36415d;
  --sk-base: #1b2339; --sk-hi: #27324e;
  --c1: #3987e5; --c2: #d95926; --c3: #199e70; --c4: #c98500;
  --c5: #d55181; --c6: #008300; --c7: #9085e9; --c8: #e66767;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, .35);
  --shadow-card: 0 1px 2px rgba(0, 0, 0, .3), 0 6px 18px -8px rgba(0, 0, 0, .45);
  --shadow-md: 0 2px 6px rgba(0, 0, 0, .35), 0 12px 28px -8px rgba(0, 0, 0, .55);
  --shadow-lg: 0 20px 48px -8px rgba(0, 0, 0, .65), 0 3px 8px rgba(0, 0, 0, .35);
  --focus: 0 0 0 3px rgba(91, 124, 250, .35);
  --focus-ring: #7f98ff;
}

* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { height: 100%; }
body {
  font-family: var(--font);
  font-size: 14px;
  line-height: 1.45;
  background: var(--bg);
  color: var(--text);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
a { color: var(--accent-text); text-decoration: none; }
a:hover { text-decoration: underline; }
button, input, select, textarea { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
svg.i { flex: none; display: inline-block; vertical-align: middle; }
[hidden] { display: none !important; }
::selection { background: rgba(82, 205, 255, .35); }
.skip { position: absolute; left: -9999px; top: 8px; z-index: 200; background: var(--surface); color: var(--text); padding: 10px 14px; border-radius: 8px; box-shadow: var(--shadow-lg); font-weight: 600; }
.skip:focus { left: 8px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.i18n { display: inline; }

/* ── Shell: sidebar ─────────────────────────────────────────────────── */
.app { display: grid; grid-template-columns: 252px minmax(0, 1fr); min-height: 100vh; }
.app.collapsed { grid-template-columns: 76px minmax(0, 1fr); }
.side {
  position: sticky; top: 0; height: 100vh; overflow-y: auto; overflow-x: hidden;
  display: flex; flex-direction: column;
  background: linear-gradient(180deg, var(--side-bg) 0%, var(--side-bg-2) 100%);
  color: var(--side-text);
  scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, .14) transparent;
}
.side :focus-visible { outline-color: var(--accent-2); }
.brand { display: flex; align-items: center; gap: 12px; height: var(--topbar-h); padding: 0 20px; border-bottom: 1px solid var(--side-border); flex: none; }
.brand .mark { width: 36px; height: 36px; border-radius: 11px; background: var(--brand-grad); color: #fff; display: grid; place-items: center; flex: none; box-shadow: 0 6px 16px -4px rgba(58, 123, 234, .55), inset 0 1px 0 rgba(255, 255, 255, .25); }
.brand .name { font-weight: 700; color: var(--side-strong); font-size: 15px; letter-spacing: -.01em; white-space: nowrap; line-height: 1.15; }
.brand .name small { display: block; font-weight: 500; color: var(--side-caption); font-size: 11.5px; letter-spacing: 0; margin-top: 2px; }
.nav { display: flex; flex-direction: column; padding: 16px 14px 18px; gap: 18px; flex: 1; transition: opacity .25s ease; }
.nav-group { display: flex; flex-direction: column; gap: 2px; }
.nav .grp { margin: 0 12px 6px; font-size: 10.5px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: var(--side-caption); white-space: nowrap; }
.nav a {
  position: relative; display: flex; align-items: center; gap: 12px;
  height: 40px; padding: 0 12px; border-radius: 10px;
  color: var(--side-text); font-weight: 500; font-size: 13.5px; white-space: nowrap;
  transition: background .15s ease, color .15s ease, box-shadow .15s ease;
}
.nav a svg.i { color: var(--side-icon); transition: color .15s ease; }
.nav a:hover { background: var(--side-hover); color: var(--side-strong); text-decoration: none; }
.nav a:hover svg.i { color: var(--side-strong); }
.nav a.active { background: var(--accent-grad); color: #fff; font-weight: 600; box-shadow: 0 8px 18px -8px rgba(52, 81, 216, .9), inset 0 1px 0 rgba(255, 255, 255, .12); }
.nav a.active svg.i { color: #fff; }
.nav a .lbl { overflow: hidden; text-overflow: ellipsis; }
.nav a .ext { margin-left: auto; opacity: .5; display: inline-flex; }
.nav a .nb {
  margin-left: auto; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px;
  background: var(--bad-solid); color: #fff; font-size: 11px; font-weight: 700; line-height: 20px; text-align: center;
  box-shadow: 0 0 0 2px var(--side-bg);
}
.nav a.active .nb { background: #fff; color: #1f3bb3; box-shadow: none; }
.side-foot { margin: 0 14px 16px; padding: 11px 14px; border-radius: 12px; background: rgba(255, 255, 255, .04); border: 1px solid var(--side-border); font-size: 12px; color: var(--side-caption); display: flex; flex-direction: column; gap: 4px; flex: none; }
.app.collapsed .brand .name, .app.collapsed .nav .grp, .app.collapsed .nav a .lbl, .app.collapsed .nav a .ext, .app.collapsed .side-foot { display: none; }
.app.collapsed .brand { justify-content: center; padding: 0; }
.app.collapsed .nav { padding: 16px 14px; gap: 0; }
.app.collapsed .nav-group + .nav-group { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--side-border); }
.app.collapsed .nav a { justify-content: center; padding: 0; }
.app.collapsed .nav a .nb { position: absolute; top: 3px; right: 3px; min-width: 16px; height: 16px; line-height: 16px; font-size: 10px; padding: 0 4px; }
.side-scrim { display: none; }

/* ── Shell: topbar ──────────────────────────────────────────────────── */
.main-wrap { min-width: 0; display: flex; flex-direction: column; }
.topbar {
  position: sticky; top: 0; z-index: 40;
  height: var(--topbar-h); display: flex; align-items: center; gap: 14px;
  padding: 0 24px 0 16px;
  background: var(--topbar-bg); border-bottom: 1px solid var(--border);
  -webkit-backdrop-filter: saturate(1.4) blur(10px); backdrop-filter: saturate(1.4) blur(10px);
}
.icon-btn {
  appearance: none; border: 1px solid transparent; background: transparent; color: var(--text-2);
  width: 38px; height: 38px; border-radius: 10px; display: inline-grid; place-items: center; cursor: pointer; flex: none;
  transition: background .15s ease, color .15s ease, border-color .15s ease;
}
.icon-btn:hover { background: var(--surface-3); color: var(--text); }
#lang-toggle { width: auto; min-width: 42px; padding: 0 10px; border-color: var(--border); font-size: 11.5px; font-weight: 700; letter-spacing: .08em; color: var(--text-2); }
#lang-toggle:hover { border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent-text); }
.crumbs { display: flex; align-items: center; gap: 6px; color: var(--text-3); font-size: 13px; white-space: nowrap; min-width: 0; }
.crumbs svg.i { color: var(--border-hover); }
.crumbs strong { color: var(--text); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.gsearch { position: relative; flex: 1; max-width: 460px; margin-left: auto; min-width: 0; }
.gsearch > svg.i { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); color: var(--text-3); pointer-events: none; }
.gsearch input {
  width: 100%; height: 40px; padding: 0 40px 0 40px;
  border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); font-size: 13.5px;
  transition: border-color .15s ease, box-shadow .15s ease, background .15s ease;
}
.gsearch input::placeholder { color: var(--text-3); }
.gsearch input:hover { border-color: var(--border-strong); }
.gsearch input:focus { outline: none; border-color: var(--accent); box-shadow: var(--focus); background: var(--surface); }
.gsearch kbd { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); font: 600 11px var(--mono); color: var(--text-3); border: 1px solid var(--border-strong); border-bottom-width: 2px; border-radius: 5px; padding: 0 6px; background: var(--surface); line-height: 17px; }
.gsearch-pop {
  position: absolute; top: 46px; left: 0; right: 0; z-index: 60;
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow-lg);
  padding: 6px; max-height: 380px; overflow: auto; animation: pop .12s ease;
}
.gsearch-pop .opt { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 8px; cursor: pointer; }
.gsearch-pop .opt svg.i { color: var(--text-3); }
.gsearch-pop .opt:hover, .gsearch-pop .opt.on { background: var(--accent-soft); }
.gsearch-pop .opt.on svg.i { color: var(--accent-text); }
.gsearch-pop .opt .meta { margin-left: auto; color: var(--text-3); font-size: 12px; }
.gsearch-pop .hint { padding: 10px; color: var(--text-3); font-size: 12.5px; }
.top-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.gsearch + .top-actions { margin-left: 0; }
.conn { display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px; border: 1px solid var(--border); border-radius: 16px; font-size: 12px; font-weight: 500; color: var(--text-2); white-space: nowrap; background: var(--surface); }
.conn .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); flex: none; }
.conn.live .dot { background: var(--ok-hi); box-shadow: 0 0 0 3px var(--ok-soft); }
.conn.err .dot { background: var(--bad-hi); box-shadow: 0 0 0 3px var(--bad-soft); }
.conn.paused .dot { background: var(--warn-hi); box-shadow: 0 0 0 3px var(--warn-soft); }
.conn .sep { width: 1px; height: 14px; background: var(--border); }
.conn #shell-online:empty { display: none; }
.conn .sep:has(+ #shell-online:empty) { display: none; }
/* Maintenance-mode alert (shell status heartbeat toggles it on every page). */
.maint-pill { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 16px; background: var(--bad-solid); color: #fff; font-size: 11.5px; font-weight: 700; letter-spacing: .05em; white-space: nowrap; animation: maint-pulse 2s ease-in-out infinite; }
.maint-pill:hover { color: #fff; text-decoration: none; filter: brightness(.94); }
@keyframes maint-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(210, 57, 45, .45); } 50% { box-shadow: 0 0 0 6px rgba(210, 57, 45, 0); } }
.user-btn { appearance: none; display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 10px 0 4px; border: 1px solid transparent; border-radius: 22px; background: transparent; cursor: pointer; color: var(--text); transition: background .15s ease, border-color .15s ease; }
.user-btn:hover, .user-btn[aria-expanded="true"] { background: var(--surface-3); }
.user-btn > svg.i { color: var(--text-3); }
.avatar {
  width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; flex: none;
  background: linear-gradient(135deg, #64748b 0%, #334155 100%); color: #fff;
  font-weight: 700; font-size: 12.5px; letter-spacing: .02em; line-height: 1;
  box-shadow: 0 0 0 2px var(--surface), 0 2px 6px rgba(16, 24, 40, .18);
}
.avatar[data-role="admin"] { background: linear-gradient(135deg, #1f3bb3 0%, #4f6ff0 100%); }
.avatar[data-role="gm"] { background: linear-gradient(135deg, #0f6f69 0%, #2aa39c 100%); }
.avatar[data-role="moderator"] { background: linear-gradient(135deg, #0a5f8a 0%, #2593c9 100%); }
.avatar[data-role="support"] { background: linear-gradient(135deg, #c2342a 0%, #ef6a4c 100%); }
.avatar.lg { width: 46px; height: 46px; font-size: 15.5px; }
.user-btn .who { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.2; text-align: left; }
.user-btn .who b { font-size: 13px; font-weight: 650; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user-btn .who small { font-size: 11.5px; color: var(--text-3); }
.user-btn.warn .who small { color: var(--warn); }
.user-btn.warn .avatar { box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--warn-hi); }
.menu-wrap { position: relative; }
.menu {
  position: absolute; right: 0; top: calc(100% + 8px); z-index: 70; width: 304px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 14px; box-shadow: var(--shadow-lg); padding: 8px;
  display: flex; flex-direction: column; gap: 2px; animation: pop .14s ease;
}
.menu > label.f { padding: 8px 10px 2px; }
.menu > .hint { padding: 2px 10px 8px; font-size: 12px; color: var(--text-3); }
.um-head { display: flex; align-items: center; gap: 12px; padding: 10px 10px 14px; margin-bottom: 4px; border-bottom: 1px solid var(--border-soft); }
.um-head > div { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.um-head b { font-size: 14.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.um-head small { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.um-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; font-size: 13px; font-weight: 500; color: var(--text-2); }
.um-sep { height: 1px; background: var(--border-soft); margin: 4px 2px; }
.um-item {
  appearance: none; border: none; background: transparent; width: 100%;
  display: flex; align-items: center; gap: 10px; height: 38px; padding: 0 10px; border-radius: 8px;
  font-size: 13.5px; font-weight: 500; color: var(--text); text-align: left; cursor: pointer;
  transition: background .12s ease, color .12s ease;
}
.um-item svg.i { color: var(--text-3); }
.um-item:hover { background: var(--surface-3); }
.um-item:hover svg.i { color: var(--text); }
.um-item.danger, .um-item.danger svg.i { color: var(--bad); }
.um-item.danger:hover { background: var(--bad-soft); }

/* ── Shell: page ────────────────────────────────────────────────────── */
.main { padding: 28px 32px 72px; max-width: 1640px; width: 100%; outline: none; }
.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px 24px; margin-bottom: 24px; flex-wrap: wrap; }
.greet { font-size: 14px; font-weight: 500; color: var(--text-3); margin-bottom: 4px; }
.greet b { color: var(--text); font-weight: 700; }
.greet:empty { display: none; }
.page-head h1 { font-size: 26px; font-weight: 700; letter-spacing: -.02em; line-height: 1.2; color: var(--text); }
.page-head .sub { color: var(--text-3); font-size: 14px; margin-top: 4px; max-width: 780px; }
.page-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
/* short names shared by the pages */
.top { display: flex; justify-content: space-between; gap: 12px; }
.top-right { display: flex; gap: 8px; align-items: center; }
.updated { font-size: 12px; color: var(--text-3); white-space: nowrap; }
.updated:empty { display: none; }

/* Before /admin/auth/me answers: hide what the role check may still remove. */
body.booting .nav { opacity: 0; }
body.booting .topbar [data-perm], body.booting #page-body [data-perm] { visibility: hidden; }
body.booting #user-avatar { color: transparent; background: var(--sk-base); box-shadow: none; }
body.booting #user-name { color: transparent; background: var(--sk-base); border-radius: 6px; min-width: 88px; }
body.booting .greet:empty { display: block; width: 168px; height: 14px; margin: 3px 0 9px; border-radius: 7px; background: var(--sk-base); }

/* Sign-in open: the app behind is blurred and inert. */
body.gated { overflow: hidden; }
body.gated .app { filter: blur(5px) saturate(.85); pointer-events: none; user-select: none; }

/* No permission for this page. */
.no-access {
  max-width: 540px; margin: 32px auto; padding: 44px 32px 36px; text-align: center;
  background: var(--surface); border: 1px solid var(--border); border-radius: 18px; box-shadow: var(--shadow-card);
  display: flex; flex-direction: column; align-items: center; gap: 10px;
}
.no-access .mark { width: 68px; height: 68px; border-radius: 50%; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent-text); margin-bottom: 8px; box-shadow: 0 0 0 10px var(--surface-2); }
.no-access h2 { font-size: 20px; font-weight: 700; letter-spacing: -.01em; }
.no-access p { color: var(--text-2); font-size: 14px; max-width: 420px; }
.no-access .mono { font-size: 12px; color: var(--text-3); background: var(--surface-3); padding: 4px 10px; border-radius: 6px; }
.no-access .mono:empty { display: none; }
.no-access .btn { margin-top: 12px; }

/* ── Cards / grid ────────────────────────────────────────────────────── */
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card); margin-bottom: 24px; min-width: 0;
}
.card > .hd {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  min-height: 60px; padding: 14px 22px; border-bottom: 1px solid var(--border-soft);
}
.card > .hd h2 { font-size: 16px; font-weight: 650; color: var(--text); letter-spacing: -.01em; text-transform: none; line-height: 1.3; }
.card > .hd .desc { font-size: 12.5px; color: var(--text-3); font-weight: 400; margin-top: 2px; }
.card > .hd .hd-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.card > .bd { padding: 20px 22px; }
.card > .bd.tight, .bd.tight { padding: 0; }
.card .foot-note { padding: 12px 22px 16px; color: var(--text-3); font-size: 12px; }
.card.flush { box-shadow: none; }
.bd.sep { border-top: 1px solid var(--border-soft); }
.g2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 24px; margin-bottom: 24px; }
.g2 > .card, .g3 > .card, .g4 > .card, .gx > .card { margin-bottom: 0; }
.g3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; margin-bottom: 24px; }
.g4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px; margin-bottom: 24px; }
.gx { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 24px; margin-bottom: 24px; }
.span-2 { grid-column: span 2; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.row.end { align-items: flex-end; }
.stack { display: flex; flex-direction: column; gap: 12px; }
.spacer { flex: 1; }
.mt8 { margin-top: 8px; } .mt12 { margin-top: 12px; } .mt16 { margin-top: 16px; } .mb0 { margin-bottom: 0 !important; }
.w100 { width: 100%; }

/* ── KPI tiles ───────────────────────────────────────────────────────── */
.kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(196px, 1fr)); gap: 16px; margin-bottom: 24px; }
.kpi {
  position: relative; display: flex; flex-direction: column; gap: 2px; min-width: 0;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
  padding: 16px 18px 14px; box-shadow: var(--shadow-card);
  transition: border-color .15s ease, box-shadow .15s ease, transform .15s ease;
}
.kpi .k-label { font-size: 12.5px; font-weight: 500; color: var(--text-3); letter-spacing: 0; text-transform: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kpi .k-value { font-size: 26px; font-weight: 700; letter-spacing: -.02em; line-height: 1.15; margin-top: 6px; color: var(--text); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kpi .k-sub { font-size: 12px; color: var(--text-3); min-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kpi .k-foot { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; margin-top: 4px; min-height: 26px; }
.kpi .k-spark { flex: none; color: var(--spark); }
.kpi .k-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; min-width: 0; }
.kpi .k-row .k-spark { margin-bottom: 4px; }
.kpi > .k-sub { margin-top: 6px; }
.kpi.ok .k-value { color: var(--ok); }
.kpi.warn .k-value { color: var(--warn); }
.kpi.bad .k-value { color: var(--bad); }
.kpi.ok { box-shadow: inset 0 3px 0 var(--ok-hi), var(--shadow-card); }
.kpi.warn { box-shadow: inset 0 3px 0 var(--warn-hi), var(--shadow-card); }
.kpi.bad { box-shadow: inset 0 3px 0 var(--bad-hi), var(--shadow-card); }
.kpi[data-href] { cursor: pointer; }
.kpi[data-href]:hover { border-color: var(--accent-line); box-shadow: var(--shadow-md); transform: translateY(-1px); }
.delta { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 650; white-space: nowrap; }
.delta.up { color: var(--ok); }
.delta.down { color: var(--bad); }
.delta.flat { color: var(--text-3); }
.delta .vs { color: var(--text-3); font-weight: 400; }

/* ── Controls ────────────────────────────────────────────────────────── */
.btn {
  appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  height: 36px; padding: 0 16px; border-radius: 8px;
  border: 1px solid var(--border-strong); background: var(--surface); color: var(--text);
  font-size: 13px; font-weight: 600; line-height: 1; cursor: pointer; white-space: nowrap; text-decoration: none;
  box-shadow: 0 1px 1px rgba(16, 24, 40, .04);
  transition: background .15s ease, border-color .15s ease, color .15s ease, box-shadow .15s ease, filter .15s ease;
}
.btn:hover { border-color: var(--accent); color: var(--accent-text); background: var(--surface); text-decoration: none; }
.btn:active { transform: translateY(.5px); }
.btn:disabled, .btn[aria-disabled="true"] { opacity: .5; cursor: not-allowed; box-shadow: none; transform: none; }
.btn:disabled:hover, .btn[aria-disabled="true"]:hover { border-color: var(--border-strong); color: var(--text); }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); box-shadow: 0 1px 2px rgba(31, 59, 179, .25), inset 0 1px 0 rgba(255, 255, 255, .12); }
.btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); box-shadow: 0 4px 12px -4px rgba(31, 59, 179, .55); }
.btn.primary:disabled:hover { background: var(--accent); border-color: var(--accent); color: var(--on-accent); box-shadow: none; }
.btn.danger { background: var(--bad-solid); border-color: var(--bad-solid); color: #fff; }
.btn.danger:hover { filter: brightness(.93); color: #fff; border-color: var(--bad-solid); }
.btn.success { background: var(--ok-solid); border-color: var(--ok-solid); color: #fff; }
.btn.success:hover { filter: brightness(.93); color: #fff; border-color: var(--ok-solid); }
.btn.danger:disabled:hover, .btn.success:disabled:hover { filter: none; color: #fff; }
.btn.danger-ghost { color: var(--bad); border-color: var(--bad-line); background: var(--surface); }
.btn.danger-ghost:hover { background: var(--bad-soft); border-color: var(--bad); color: var(--bad); }
.btn.ghost { background: transparent; border-color: transparent; color: var(--text-2); box-shadow: none; }
.btn.ghost:hover { background: var(--surface-3); border-color: transparent; color: var(--text); }
.btn.link { background: transparent; border-color: transparent; color: var(--accent-text); padding: 0 6px; box-shadow: none; }
.btn.link:hover { text-decoration: underline; background: transparent; border-color: transparent; }
.btn.sm { height: 30px; padding: 0 12px; font-size: 12.5px; border-radius: 7px; gap: 6px; }
.btn.xs { height: 24px; padding: 0 8px; font-size: 12px; border-radius: 6px; gap: 4px; }
.btn.icon { width: 36px; padding: 0; }
.btn.sm.icon { width: 30px; }
.btn.busy { position: relative; color: transparent !important; pointer-events: none; }
.btn.busy::after { content: ""; position: absolute; width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--text-3); border-color: var(--text-3) transparent var(--text-3) transparent; animation: spin .7s linear infinite; }
.btn.primary.busy::after, .btn.danger.busy::after, .btn.success.busy::after { border-color: #fff transparent #fff transparent; }
@keyframes spin { to { transform: rotate(360deg); } }
.link-btn { appearance: none; border: none; background: none; padding: 4px 6px; border-radius: 6px; color: var(--accent-text); font-size: 12.5px; font-weight: 600; cursor: pointer; text-align: center; }
.link-btn:hover { text-decoration: underline; }

.in {
  height: 36px; padding: 0 12px; min-width: 0;
  background: var(--surface); color: var(--text);
  border: 1px solid var(--border-strong); border-radius: 8px; font-size: 13px; font-weight: 400;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.in::placeholder { color: var(--text-3); }
.in:hover { border-color: var(--border-hover); }
textarea.in { height: auto; min-height: 84px; padding: 9px 12px; resize: vertical; line-height: 1.5; }
.in:focus { outline: none; border-color: var(--accent); box-shadow: var(--focus); }
.in:focus-visible { outline: none; }
.in:disabled { background: var(--surface-2); color: var(--text-3); cursor: not-allowed; }
.in.sm { height: 30px; padding: 0 9px; font-size: 12.5px; border-radius: 7px; }
.in[aria-invalid="true"] { border-color: var(--bad); box-shadow: 0 0 0 3px var(--bad-soft); }
select.in { padding-right: 8px; cursor: pointer; }
label.f { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--text-2); }
label.f .opt { font-weight: 400; color: var(--text-3); font-size: 11.5px; margin-top: -4px; }
.help { font-size: 12px; color: var(--text-3); font-weight: 400; }
.hint { color: var(--text-3); }
.field-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; }
.check { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
.check input { width: 16px; height: 16px; accent-color: var(--accent); }
.switch { position: relative; display: inline-flex; align-items: center; gap: 10px; cursor: pointer; font-size: 13px; }
.switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.switch .track { width: 38px; height: 22px; border-radius: 11px; background: var(--border-strong); position: relative; transition: background .15s ease; flex: none; }
.switch .track::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(16, 24, 40, .3); transition: transform .15s ease; }
.switch input:checked + .track { background: var(--accent); }
.switch input:checked + .track::after { transform: translateX(16px); }
.switch input:focus-visible + .track { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.seg { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-3); flex: none; }
.seg button { appearance: none; border: none; border-radius: 7px; background: transparent; color: var(--text-2); height: 28px; padding: 0 12px; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: background .12s ease, color .12s ease, box-shadow .12s ease; }
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--seg-on); color: var(--accent-text); box-shadow: 0 1px 2px rgba(16, 24, 40, .1), 0 0 0 1px var(--border); }
.seg.sm { padding: 2px; border-radius: 8px; }
.seg.sm button { height: 24px; padding: 0 10px; font-size: 12px; border-radius: 6px; }

.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); margin-bottom: 20px; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }
.tabs button { appearance: none; border: none; background: transparent; padding: 12px 14px; font-size: 13.5px; font-weight: 600; color: var(--text-3); border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer; white-space: nowrap; display: inline-flex; gap: 7px; align-items: center; transition: color .12s ease, border-color .12s ease; }
.tabs button:hover { color: var(--text); }
.tabs button.on { color: var(--accent-text); border-bottom-color: var(--accent); }
.tabs .count { font-size: 11px; font-weight: 700; color: var(--text-3); background: var(--surface-3); border-radius: 9px; padding: 1px 7px; }
.tabs button.on .count { background: var(--accent-soft); color: var(--accent-text); }

/* ── Badges ──────────────────────────────────────────────────────────── */
.pill, .badge {
  display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 999px;
  font-size: 11.5px; font-weight: 600; white-space: nowrap; line-height: 1;
  background: var(--surface-3); color: var(--text-2); border: 1px solid transparent;
}
.pill.ok, .badge.ok { background: var(--ok-soft); color: var(--ok); }
.pill.warn, .badge.warn { background: var(--warn-soft); color: var(--warn); }
.pill.bad, .badge.bad { background: var(--bad-soft); color: var(--bad); }
.pill.info, .badge.info { background: var(--info-soft); color: var(--info); }
.pill.accent, .badge.accent { background: var(--accent-soft); color: var(--accent-text); }
.pill.id { font-family: var(--mono); font-size: 11.5px; background: var(--surface-3); color: var(--text-2); border-radius: 6px; }
.badge .bdot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }

/* ── Tables ──────────────────────────────────────────────────────────── */
.tbl-wrap { overflow-x: auto; }
table.tbl { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; font-variant-numeric: tabular-nums; }
.tbl thead th {
  position: sticky; top: 0; z-index: 1;
  text-align: left; padding: 10px 16px; height: 42px;
  font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-3);
  background: var(--surface-2); border-bottom: 1px solid var(--border); white-space: nowrap;
}
.tbl thead th.r, .tbl td.r { text-align: right; }
.tbl thead th.c, .tbl td.c { text-align: center; }
.tbl thead th .sort { appearance: none; border: none; background: none; font: inherit; letter-spacing: inherit; text-transform: inherit; color: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; padding: 0; }
.tbl thead th .sort:hover { color: var(--text); }
.tbl thead th .sort .arr { opacity: .4; font-size: 9px; }
.tbl thead th[aria-sort] { color: var(--text-2); }
.tbl thead th[aria-sort] .sort .arr { opacity: 1; color: var(--accent-text); }
.tbl tbody td { padding: 12px 16px; border-bottom: 1px solid var(--border-soft); vertical-align: middle; transition: background .12s ease; }
.tbl tbody tr:last-child td { border-bottom: none; }
.tbl tbody tr:hover td { background: var(--row-hover); }
.tbl tr.click { cursor: pointer; }
.tbl tr.sel td { background: var(--accent-soft) !important; }
.tbl tr.sel td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.tbl .empty { color: var(--text-3); text-align: center; padding: 36px 16px; }
.tbl tbody tr:hover td.empty { background: transparent; }
.tbl tr.totals td { background: var(--surface-2); font-weight: 700; border-bottom: 1px solid var(--border-strong); }
.tbl .cell-item { display: flex; align-items: center; gap: 10px; min-width: 0; }
.tbl .cell-item .t { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.tbl .cell-item .t small { color: var(--text-3); font-size: 11.5px; }
.tbl .num { font-variant-numeric: tabular-nums; }
.card > .bd.tight:first-child .tbl thead th:first-child, .card > .tbl-wrap:first-child .tbl thead th:first-child { border-top-left-radius: calc(var(--radius-lg) - 1px); }
.card > .bd.tight:first-child .tbl thead th:last-child, .card > .tbl-wrap:first-child .tbl thead th:last-child { border-top-right-radius: calc(var(--radius-lg) - 1px); }
.card > .bd.tight:last-child .tbl tbody tr:last-child td:first-child { border-bottom-left-radius: calc(var(--radius-lg) - 1px); }
.card > .bd.tight:last-child .tbl tbody tr:last-child td:last-child { border-bottom-right-radius: calc(var(--radius-lg) - 1px); }
.share { display: flex; align-items: center; gap: 8px; min-width: 120px; }
.share .bar { flex: 1; height: 6px; }
.share span { width: 44px; text-align: right; color: var(--text-2); font-size: 12px; }
.pager { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); flex-wrap: wrap; }
.pager .row { gap: 6px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 14px 22px; border-bottom: 1px solid var(--border-soft); }
.searchbox { position: relative; }
.searchbox svg.i { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--text-3); pointer-events: none; }
.searchbox .in { padding-left: 34px; }

/* ── Meters / bars ───────────────────────────────────────────────────── */
.meter { margin-bottom: 16px; }
.meter .m-label { display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 500; color: var(--text-2); margin-bottom: 7px; }
.bar { height: 8px; border-radius: 999px; background: var(--surface-3); overflow: hidden; }
/* Width always comes inline from the page; 0 until then (no fake "full" bar while loading). */
.bar-fill { width: 0; height: 100%; border-radius: 999px; background: var(--accent); transition: width .5s cubic-bezier(.2, .8, .2, 1); }
.bar-fill.ok { background: var(--ok-hi); }
.bar-fill.warn { background: var(--warn-hi); }
.bar-fill.bad { background: var(--bad-hi); }

/* ── Stat chips / key-value ──────────────────────────────────────────── */
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 12px; }
.stat { background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: 10px; padding: 11px 14px; min-width: 0; }
.stat .s-label { font-size: 11.5px; font-weight: 600; color: var(--text-3); }
.stat .s-value { font-size: 17px; font-weight: 700; letter-spacing: -.01em; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
h3.sec { font-size: 13.5px; font-weight: 650; color: var(--text); margin-bottom: 10px; display: flex; align-items: center; gap: 8px; }
h3.sec.bad { color: var(--bad); }
h3.sec .help { font-weight: 400; }
.kv { display: grid; grid-template-columns: max-content 1fr; gap: 7px 18px; font-size: 13px; }
.kv dt { color: var(--text-3); }
.kv dd { min-width: 0; word-break: break-word; }
.quote { white-space: pre-wrap; word-break: break-word; background: var(--surface-2); border-left: 3px solid var(--accent-line); padding: 9px 13px; border-radius: 6px; font-size: 13px; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.muted { color: var(--text-2); }
.dim { color: var(--text-3); }
.ok-t { color: var(--ok); } .bad-t { color: var(--bad); } .warn-t { color: var(--warn); }
.nowrap { white-space: nowrap; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── Callouts / empty ────────────────────────────────────────────────── */
.callout { display: flex; gap: 12px; align-items: flex-start; padding: 12px 16px; border-radius: 10px; border: 1px solid var(--info-line); background: var(--info-soft); color: var(--text); font-size: 13px; line-height: 1.5; margin-bottom: 18px; }
.callout svg.i { color: var(--info); margin-top: 2px; }
.callout.warn { border-color: var(--warn-line); background: var(--warn-soft); }
.callout.warn svg.i { color: var(--warn); }
.callout.bad { border-color: var(--bad-line); background: var(--bad-soft); }
.callout.bad svg.i { color: var(--bad); }
.callout.ok { border-color: var(--ok-line); background: var(--ok-soft); }
.callout.ok svg.i { color: var(--ok); }
.callout .grow { flex: 1; min-width: 0; }
/* Block flow (not flex): inline bits like <kbd> or <b> stay inside the sentence. */
.empty-state { padding: 40px 16px; text-align: center; color: var(--text-3); font-size: 13px; line-height: 1.6; }
.empty-state > svg.i { display: block; margin: 0 auto 10px; color: var(--border-hover); }
.empty-state > strong { display: block; color: var(--text-2); font-size: 14px; margin-bottom: 2px; }
.empty-state > .btn { margin-top: 12px; }
kbd { font: 600 11px var(--mono); color: var(--text-2); border: 1px solid var(--border-strong); border-bottom-width: 2px; border-radius: 5px; padding: 0 5px; background: var(--surface); }

/* ── Item icons (WebP game art) ──────────────────────────────────────── */
.ico { display: inline-block; flex: none; object-fit: contain; vertical-align: middle; }
.ico-ph {
  display: inline-grid; place-items: center; flex: none; vertical-align: middle;
  border-radius: 7px; background: var(--surface-3); color: var(--text-3);
  font-size: 11px; font-weight: 700; border: 1px dashed var(--border-strong); overflow: hidden;
}
.item-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px 0 4px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); font-size: 12.5px; white-space: nowrap; }
.item-chip b { font-weight: 650; }
.rar { display: inline-block; width: 8px; height: 8px; border-radius: 2px; background: var(--r-common); flex: none; }
.rar.rare { background: var(--r-rare); } .rar.epic { background: var(--r-epic); } .rar.legendary { background: var(--r-legendary); } .rar.champion { background: var(--r-champion); }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 10px; }
.tile {
  appearance: none; position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 10px 6px 8px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface);
  cursor: pointer; text-align: center; font-size: 12px; line-height: 1.2; color: var(--text); min-width: 0;
  transition: border-color .12s ease, background .12s ease, box-shadow .12s ease;
}
.tile:hover { border-color: var(--accent); background: var(--accent-soft); }
.tile.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--accent-soft); }
.tile .nm { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.tile .sub { color: var(--text-3); font-size: 11px; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile .corner { position: absolute; top: 6px; right: 6px; }
.tile.r-common { border-bottom: 3px solid var(--r-common); }
.tile.r-rare { border-bottom: 3px solid var(--r-rare); }
.tile.r-epic { border-bottom: 3px solid var(--r-epic); }
.tile.r-legendary { border-bottom: 3px solid var(--r-legendary); }
.tile.r-champion { border-bottom: 3px solid var(--r-champion); }
.inv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 8px; }
.inv { position: relative; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 4px 6px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); cursor: pointer; font-size: 11.5px; min-width: 0; transition: border-color .12s ease, background .12s ease; }
.inv:hover { border-color: var(--border-hover); background: var(--surface-2); }
.inv.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.inv .nm { width: 100%; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.inv .lv { position: absolute; top: 4px; left: 4px; font-size: 10.5px; font-weight: 700; background: var(--text); color: var(--surface); border-radius: 4px; padding: 0 4px; line-height: 16px; }
.inv .tag { position: absolute; top: 4px; right: 4px; font-size: 10px; font-weight: 700; border-radius: 4px; padding: 0 4px; line-height: 16px; background: var(--ok-soft); color: var(--ok); }
.inv .tag.mega { background: var(--warn-soft); color: var(--warn); top: 22px; }
.inv .cp { color: var(--text-3); font-size: 11px; }
.cur-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(176px, 1fr)); gap: 10px; }
.cur { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); min-width: 0; }
.cur .t { display: flex; flex-direction: column; min-width: 0; line-height: 1.2; }
.cur .t small { color: var(--text-3); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cur .t b { font-size: 15px; }
.reward-list { display: flex; flex-direction: column; gap: 6px; }
.reward-row { display: grid; grid-template-columns: auto minmax(0, 1fr) 110px auto; gap: 10px; align-items: center; padding: 7px 9px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
.reward-row .t { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.reward-row .t small { color: var(--text-3); font-size: 11.5px; }

/* ── Charts ──────────────────────────────────────────────────────────── */
.chart { position: relative; width: 100%; min-height: 120px; }
.chart svg { display: block; overflow: visible; }
.chart svg text { font-family: var(--font); font-size: 11px; fill: var(--text-3); font-variant-numeric: tabular-nums; }
.chart svg text.lbl-strong { fill: var(--text); font-weight: 650; }
.chart .hit { cursor: crosshair; }
.chart .hit:focus { outline: none; }
.chart-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--text-3); font-size: 13px; border: 1px dashed var(--border-strong); border-radius: 10px; background: var(--surface-2); }
.chart-empty svg.i { color: var(--border-hover); }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12.5px; color: var(--text-2); margin-bottom: 12px; }
.legend .k { display: inline-flex; align-items: center; gap: 6px; }
.legend .sw { width: 10px; height: 10px; border-radius: 3px; flex: none; }
.legend .ln { width: 14px; height: 3px; border-radius: 2px; flex: none; }
.donut-wrap { display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
.donut-legend { flex: 1; min-width: 180px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.donut-legend .k { display: grid; grid-template-columns: 10px auto minmax(0, 1fr) auto 48px; gap: 8px; align-items: center; padding: 4px 0; border-bottom: 1px dashed var(--border-soft); }
.donut-legend .k:last-child { border-bottom: none; }
.donut-legend .k .sw { width: 10px; height: 10px; border-radius: 3px; }
.donut-legend .k .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.donut-legend .k .v { font-weight: 650; text-align: right; font-variant-numeric: tabular-nums; }
.donut-legend .k .p { text-align: right; color: var(--text-3); font-variant-numeric: tabular-nums; }
#tip {
  position: fixed; z-index: 120; pointer-events: none; min-width: 150px; max-width: 290px;
  background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 10px;
  box-shadow: var(--shadow-lg); padding: 9px 12px; font-size: 12.5px;
}
#tip .tt { font-weight: 650; margin-bottom: 5px; }
#tip .tr { display: flex; align-items: center; gap: 8px; padding: 1px 0; }
#tip .tr .sw { width: 10px; height: 10px; border-radius: 3px; flex: none; }
#tip .tr .v { margin-left: auto; font-weight: 650; padding-left: 12px; font-variant-numeric: tabular-nums; }
#tip .tr.tot { border-top: 1px solid var(--border); margin-top: 5px; padding-top: 5px; }

/* ── Overlays: modal / drawer ────────────────────────────────────────── */
.overlay { position: fixed; inset: 0; z-index: 100; background: rgba(9, 13, 30, .5); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; padding: 20px; animation: fade .14s ease; }
.overlay.right { justify-content: flex-end; padding: 0; align-items: stretch; }
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
.modal { width: min(560px, 100%); max-height: calc(100vh - 40px); display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; box-shadow: var(--shadow-lg); animation: pop .16s ease; }
.modal.lg { width: min(880px, 100%); }
.modal.xl { width: min(1100px, 100%); }
.modal.sm { width: min(440px, 100%); }
@keyframes pop { from { transform: translateY(6px) scale(.99); opacity: .5; } to { transform: none; opacity: 1; } }
.modal-hd, .drawer-hd { display: flex; align-items: center; gap: 10px; padding: 16px 22px; border-bottom: 1px solid var(--border-soft); }
.modal-hd h2, .drawer-hd h2 { font-size: 17px; font-weight: 700; letter-spacing: -.01em; flex: 1; min-width: 0; }
.modal-bd, .drawer-bd { padding: 20px 22px; overflow: auto; flex: 1; }
.modal-ft, .drawer-ft { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 22px; border-top: 1px solid var(--border-soft); background: var(--surface-2); border-radius: 0 0 16px 16px; flex-wrap: wrap; }
.drawer { width: min(560px, 100vw); height: 100%; display: flex; flex-direction: column; background: var(--surface); border-left: 1px solid var(--border); box-shadow: var(--shadow-lg); animation: slide .18s ease; }
.drawer .drawer-ft { border-radius: 0; }
.drawer.lg { width: min(820px, 100vw); }
@keyframes slide { from { transform: translateX(24px); opacity: .6; } to { transform: none; opacity: 1; } }

/* ── Toasts ──────────────────────────────────────────────────────────── */
#toasts { position: fixed; top: calc(var(--topbar-h) + 12px); right: 20px; z-index: 130; display: flex; flex-direction: column; gap: 10px; }
.toast {
  display: flex; align-items: flex-start; gap: 10px; min-width: 280px; max-width: 420px;
  background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--info-hi);
  border-radius: 10px; padding: 12px 16px; font-size: 13px; box-shadow: var(--shadow-lg); animation: tin .18s ease;
}
.toast svg.i { color: var(--info); margin-top: 1px; }
.toast.ok { border-left-color: var(--ok-hi); } .toast.ok svg.i { color: var(--ok); }
.toast.bad { border-left-color: var(--bad-hi); } .toast.bad svg.i { color: var(--bad); }
.toast.warn { border-left-color: var(--warn-hi); } .toast.warn svg.i { color: var(--warn); }
@keyframes tin { from { opacity: 0; transform: translateX(12px); } to { opacity: 1; transform: none; } }

/* ── Sign-in gate ────────────────────────────────────────────────────── */
#gate {
  position: fixed; inset: 0; z-index: 150; display: grid; place-items: center; padding: 24px; overflow-y: auto;
  background:
    radial-gradient(900px 520px at 12% -8%, rgba(31, 59, 179, .28), transparent 62%),
    radial-gradient(760px 480px at 108% 108%, rgba(82, 205, 255, .22), transparent 60%),
    var(--gate-scrim);
  -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px);
}
.gate-card {
  position: relative; width: min(420px, 100%); background: var(--surface); border: 1px solid var(--border);
  border-radius: 18px; padding: 32px 32px 24px; box-shadow: var(--shadow-lg), 0 40px 80px -24px rgba(16, 24, 64, .35); animation: pop .22s ease;
}
.gate-card::before { content: ""; position: absolute; left: 28px; right: 28px; top: -1px; height: 3px; border-radius: 0 0 3px 3px; background: var(--brand-grad); }
.gate-brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
.gate-brand .mark { width: 44px; height: 44px; border-radius: 12px; background: var(--brand-grad); color: #fff; display: grid; place-items: center; flex: none; box-shadow: 0 8px 20px -6px rgba(58, 123, 234, .6), inset 0 1px 0 rgba(255, 255, 255, .25); }
.gate-brand b { display: block; font-size: 16px; font-weight: 700; letter-spacing: -.01em; color: var(--text); line-height: 1.2; }
.gate-brand small { display: block; font-size: 12.5px; color: var(--text-3); }
.gate-card h2 { font-size: 22px; font-weight: 700; letter-spacing: -.02em; margin-bottom: 6px; }
.gate-sub { color: var(--text-2); font-size: 13.5px; margin-bottom: 22px; }
#gate-login, #gate-master { display: flex; flex-direction: column; gap: 14px; }
.gate-card label.f { font-size: 13px; }
.gate-card .in { width: 100%; height: 42px; font-size: 14px; border-radius: 9px; }
.gate-card .switch { color: var(--text-2); }
.gate-card .btn.primary { height: 44px; font-size: 14px; border-radius: 9px; margin-top: 2px; }
.gate-card .hint { font-size: 12.5px; margin-top: -4px; }
.gate-card .link-btn { align-self: center; font-size: 13px; }
.gate-err { color: var(--bad); font-size: 13px; margin-top: 14px; }
.gate-err:empty { display: none; }
.gate-err:not(:empty) { padding: 10px 12px; border-radius: 10px; background: var(--bad-soft); border: 1px solid var(--bad-line); }

/* ── Phone preview (news) ────────────────────────────────────────────── */
.phone { width: 300px; border: 10px solid #1c1f26; border-radius: 34px; background: #0e1424; color: #f3f5fa; overflow: hidden; box-shadow: var(--shadow-lg); flex: none; }
.phone .scr { height: 560px; overflow: auto; padding: 14px 12px; display: flex; flex-direction: column; gap: 10px; }

/* ── Responsive ──────────────────────────────────────────────────────── */
@media (max-width: 1280px) {
  .g4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .gx { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 1100px) {
  .g3 { grid-template-columns: minmax(0, 1fr); }
  .span-2 { grid-column: auto; }
}
/* Same breakpoint as the sidebar toggle in AdminUiCore (drawer below it). */
@media (max-width: 1024px) {
  .app, .app.collapsed { grid-template-columns: minmax(0, 1fr); }
  .side { position: fixed; left: 0; top: 0; z-index: 90; width: 272px; max-width: 86vw; transform: translateX(-100%); transition: transform .22s cubic-bezier(.2, .8, .2, 1); }
  .app.nav-open .side { transform: none; box-shadow: 0 24px 64px rgba(0, 0, 0, .45); }
  .app.nav-open .side-scrim { display: block; position: fixed; inset: 0; z-index: 85; background: rgba(8, 12, 26, .5); -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }
  .app.collapsed .brand .name, .app.collapsed .nav .grp, .app.collapsed .nav a .lbl, .app.collapsed .nav a .ext, .app.collapsed .side-foot { display: revert; }
  .app.collapsed .brand { justify-content: flex-start; padding: 0 20px; }
  .app.collapsed .nav { padding: 16px 14px 18px; gap: 18px; }
  .app.collapsed .nav-group + .nav-group { margin-top: 0; padding-top: 0; border-top: none; }
  .app.collapsed .nav a { justify-content: flex-start; padding: 0 12px; }
  .app.collapsed .nav a .nb { position: static; min-width: 20px; height: 20px; line-height: 20px; font-size: 11px; padding: 0 6px; }
  .topbar { padding: 0 16px 0 12px; gap: 10px; }
  .main { padding: 22px 20px 56px; }
  .g2 { grid-template-columns: minmax(0, 1fr); }
  .crumbs { display: none; }
  .gsearch { margin-left: 0; }
}
@media (max-width: 720px) {
  .conn .txt, .user-btn .who, .user-btn > svg.i, .gsearch kbd, .maint-pill span { display: none; }
  .conn { gap: 6px; padding: 0 10px; }
  .maint-pill { padding: 0 9px; }
  .user-btn { padding: 0 4px; }
  .gsearch input { padding-right: 12px; }
  .g4 { grid-template-columns: minmax(0, 1fr); }
  .kpis { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
  .main { padding: 18px 16px 48px; }
  .page-head { margin-bottom: 18px; }
  .page-head h1 { font-size: 22px; }
  .card { margin-bottom: 16px; }
  .g2, .g3, .g4, .gx { gap: 16px; margin-bottom: 16px; }
  .card > .hd { padding: 12px 16px; min-height: 54px; }
  .card > .bd { padding: 16px; }
  .toolbar { padding: 12px 16px; }
  .reward-row { grid-template-columns: auto minmax(0, 1fr) 90px auto; }
  #toasts { left: 16px; right: 16px; }
  .toast { min-width: 0; max-width: none; }
}
@media (max-width: 560px) {
  .topbar { gap: 6px; padding: 0 12px 0 8px; }
  .top-actions { gap: 4px; }
  .icon-btn { width: 34px; height: 34px; }
  #lang-toggle { min-width: 34px; padding: 0 6px; }
  .conn .sep, .conn #shell-online { display: none; }
  .conn { padding: 0; width: 32px; justify-content: center; }
  .gsearch input { height: 36px; font-size: 13px; padding-left: 34px; }
  .gsearch > svg.i { left: 11px; }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .kpi { padding: 13px 14px 12px; }
  .kpi .k-value { font-size: 21px; }
  .kpi .k-row .k-spark { display: none; }
  .gate-card { padding: 28px 22px 20px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
`;
