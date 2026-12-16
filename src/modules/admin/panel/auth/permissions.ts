/**
 * Operator panel access: the permission catalog, the built-in roles and the route -> permission table the access
 * guard enforces.
 *
 * One file on purpose: adding an operator route means adding ONE line to ROUTE_RULES. A route without a rule is
 * DENIED to every staff account (only the master key reaches it): a forgotten rule fails closed.
 */

export type AdminRole = "admin" | "gm" | "moderator" | "support";
export const ADMIN_ROLES: readonly AdminRole[] = ["admin", "gm", "moderator", "support"];
export type EditableRole = Exclude<AdminRole, "admin">;
export const EDITABLE_ROLES: readonly EditableRole[] = ["gm", "moderator", "support"];

export interface PermissionDef {
  key: string;
  group: string;
  label: { en: string; pt: string };
  desc: { en: string; pt: string };
  /** Moves gold / items, bans players or changes the game for everybody. */
  sensitive?: boolean;
}

export const PERMISSIONS: readonly PermissionDef[] = [
  {
    key: "dashboard.view",
    group: "overview",
    label: { en: "View dashboard", pt: "Ver dashboard" },
    desc: { en: "Player counts, sign-ups, online by map", pt: "Contagem de jogadores, cadastros, online por mapa" },
  },

  {
    key: "players.view",
    group: "players",
    label: { en: "Look up players", pt: "Consultar jogadores" },
    desc: {
      en: "Search, tamer, monsters, bag, warehouse, quests, mail, who is online",
      pt: "Busca, tamer, monstros, bolsa, armazém, missões, correio, quem está online",
    },
  },
  {
    key: "players.edit",
    group: "players",
    label: { en: "Edit players", pt: "Editar jogadores" },
    desc: {
      en: "Rename, level and exp, teleport, monster levels and nicknames, quest resets",
      pt: "Renomear, nível e exp, teleporte, nível e apelido dos monstros, reset de missões",
    },
    sensitive: true,
  },
  {
    key: "players.grant",
    group: "players",
    label: { en: "Give gold, items, monsters", pt: "Dar ouro, itens, monstros" },
    desc: {
      en: "Gold, items and monsters to ONE player, items removed, mail with attachments",
      pt: "Ouro, itens e monstros para UM jogador, remover itens, correio com anexos",
    },
    sensitive: true,
  },
  {
    key: "players.grantAll",
    group: "players",
    label: { en: "Give to everybody", pt: "Dar para todos" },
    desc: {
      en: "Mail with gold / items to EVERY tamer at once",
      pt: "Correio com ouro / itens para TODOS os tamers de uma vez",
    },
    sensitive: true,
  },
  {
    key: "players.ban",
    group: "players",
    label: { en: "Ban / kick", pt: "Banir / derrubar" },
    desc: { en: "Ban, unban and kick players", pt: "Banir, desbanir e derrubar jogadores" },
    sensitive: true,
  },
  {
    key: "players.mute",
    group: "moderation",
    label: { en: "Mute chat", pt: "Silenciar chat" },
    desc: {
      en: "Mute and unmute a player's chat and whispers",
      pt: "Silenciar e liberar o chat e os sussurros de um jogador",
    },
  },

  {
    key: "reports.view",
    group: "moderation",
    label: { en: "View reports", pt: "Ver denúncias" },
    desc: { en: "Player reports with the reported chat lines", pt: "Denúncias de jogadores com as falas denunciadas" },
  },
  {
    key: "reports.moderate",
    group: "moderation",
    label: { en: "Resolve reports", pt: "Resolver denúncias" },
    desc: {
      en: "Close reports, optionally muting or banning",
      pt: "Fechar denúncias, silenciando ou banindo se preciso",
    },
  },
  {
    key: "anticheat.view",
    group: "moderation",
    label: { en: "View anti-cheat", pt: "Ver anti-cheat" },
    desc: {
      en: "Violations the server caught (speed, rate, invalid packets)",
      pt: "Violações pegas pelo servidor (velocidade, flood, pacotes inválidos)",
    },
  },
  {
    key: "chat.view",
    group: "moderation",
    label: { en: "View chat", pt: "Ver chat" },
    desc: { en: "Recent server-wide chat (global, trade)", pt: "Chat recente do servidor todo (global, comércio)" },
  },
  {
    key: "chat.announce",
    group: "moderation",
    label: { en: "Announce", pt: "Anunciar" },
    desc: { en: "System messages in every player's chat", pt: "Mensagens do sistema no chat de todos os jogadores" },
  },
  {
    key: "mail.send",
    group: "liveops",
    label: { en: "Send mail", pt: "Enviar correio" },
    desc: { en: "System mail (text only) to one tamer", pt: "Correio do sistema (só texto) para um tamer" },
  },

  {
    key: "system.view",
    group: "system",
    label: { en: "View server", pt: "Ver servidor" },
    desc: { en: "Process, memory, rooms and channels", pt: "Processo, memória, salas e canais" },
  },
  {
    key: "audit.view",
    group: "system",
    label: { en: "View audit log", pt: "Ver auditoria" },
    desc: { en: "Who did what in the panel, sign-ins", pt: "Quem fez o quê no painel, entradas" },
  },

  {
    key: "team.manage",
    group: "team",
    label: { en: "Manage team", pt: "Gerenciar equipe" },
    desc: { en: "Staff accounts, roles, permissions, locks", pt: "Contas da equipe, perfis, permissões, travas" },
    sensitive: true,
  },
];

export const PERMISSION_KEYS: ReadonlySet<string> = new Set(PERMISSIONS.map(permission => permission.key));

export const PERMISSION_GROUPS: Record<string, { en: string; pt: string }> = {
  overview: { en: "Overview", pt: "Visão geral" },
  players: { en: "Players", pt: "Jogadores" },
  moderation: { en: "Moderation", pt: "Moderação" },
  liveops: { en: "Live ops", pt: "Live ops" },
  system: { en: "System", pt: "Sistema" },
  team: { en: "Team", pt: "Equipe" },
};

export const ROLE_INFO: Record<AdminRole, { label: { en: string; pt: string }; desc: { en: string; pt: string } }> = {
  admin: {
    label: { en: "Admin", pt: "Admin" },
    desc: { en: "Everything, always. Cannot be restricted.", pt: "Tudo, sempre. Não pode ser restringido." },
  },
  gm: {
    label: { en: "Game Master", pt: "Game Master" },
    desc: {
      en: "Fixes accounts: edits, grants, bans, mail, announcements.",
      pt: "Corrige contas: edições, presentes, banimentos, correio, anúncios.",
    },
  },
  moderator: {
    label: { en: "Moderator", pt: "Moderador" },
    desc: {
      en: "Keeps the chat clean: reports, mutes, kicks, bans.",
      pt: "Cuida do chat: denúncias, silêncio, derrubar, banir.",
    },
  },
  support: {
    label: { en: "Support", pt: "Suporte" },
    desc: { en: "Looks players up and answers them by mail.", pt: "Consulta jogadores e responde por correio." },
  },
};

/** Defaults of a fresh install; admins edit them in /admin/team (admin_settings "admin_roles"). */
export const DEFAULT_ROLE_PERMISSIONS: Record<EditableRole, string[]> = {
  gm: [
    "dashboard.view",
    "players.view",
    "players.edit",
    "players.grant",
    "players.ban",
    "players.mute",
    "reports.view",
    "reports.moderate",
    "anticheat.view",
    "chat.view",
    "chat.announce",
    "mail.send",
    "system.view",
  ],
  moderator: [
    "dashboard.view",
    "players.view",
    "players.ban",
    "players.mute",
    "reports.view",
    "reports.moderate",
    "anticheat.view",
    "chat.view",
    "chat.announce",
  ],
  support: ["dashboard.view", "players.view", "reports.view", "chat.view", "mail.send"],
};

// ─────────────────────────────────────────────────────────────────────────────
//  Route -> permission
// ─────────────────────────────────────────────────────────────────────────────

/** "@any" = any signed-in staff account. "@root" = master key only. */
export type RouteRequirement = string;

interface RouteRule {
  method: "GET" | "POST" | "PUT" | "DELETE" | "*";
  /** Path regex, anchored. */
  path: RegExp;
  perm: RouteRequirement;
}

const rule = (method: RouteRule["method"], path: string, perm: RouteRequirement): RouteRule => ({
  method,
  // ":param" -> one segment; trailing "*" -> anything below.
  path: new RegExp(
    "^" +
      path
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\/:[A-Za-z]+/g, "/[^/]+")
        .replace(/\/\*$/, "(?:/.*)?") +
      "/?$",
  ),
  perm,
});

/** First match wins. */
const ROUTE_RULES: RouteRule[] = [
  // Session + panel plumbing
  rule("*", "/admin/auth/*", "@any"),
  rule("GET", "/admin/api/status", "@any"),
  rule("GET", "/admin/api/catalog", "@any"),

  // Team (accounts, roles) and audit
  rule("*", "/admin/api/team/*", "team.manage"),
  rule("GET", "/admin/api/audit", "audit.view"),

  // Dashboard + server
  rule("GET", "/admin/api/dashboard", "dashboard.view"),
  rule("GET", "/admin/api/server", "system.view"),

  // Players (GM)
  rule("GET", "/admin/api/gm/search", "players.view"),
  rule("GET", "/admin/api/gm/online", "players.view"),
  rule("GET", "/admin/api/gm/player/:id", "players.view"),
  rule("GET", "/admin/api/gm/player/:id/*", "players.view"),
  rule("POST", "/admin/api/gm/player/:id/grant", "players.grant"),
  rule("POST", "/admin/api/gm/player/:id/take-item", "players.grant"),
  rule("POST", "/admin/api/gm/player/:id/give-monster", "players.grant"),
  rule("POST", "/admin/api/gm/player/:id/set-gold", "players.grant"),
  rule("POST", "/admin/api/gm/player/:id/ban", "players.ban"),
  rule("POST", "/admin/api/gm/player/:id/unban", "players.ban"),
  rule("POST", "/admin/api/gm/player/:id/kick", "players.ban"),
  rule("POST", "/admin/api/gm/player/:id/mute", "players.mute"),
  rule("POST", "/admin/api/gm/player/:id/unmute", "players.mute"),
  rule("POST", "/admin/api/gm/player/:id/mail", "mail.send"),
  rule("POST", "/admin/api/gm/player/:id/*", "players.edit"),

  // Reports, anti-cheat
  rule("GET", "/admin/api/reports/*", "reports.view"),
  rule("POST", "/admin/api/reports/*", "reports.moderate"),
  rule("GET", "/admin/api/cheat-reports", "anticheat.view"),

  // Chat
  rule("GET", "/admin/api/chat/*", "chat.view"),
  rule("POST", "/admin/api/chat/announce", "chat.announce"),

  // Mail
  rule("GET", "/admin/api/mail/*", "players.view"),
  rule("POST", "/admin/api/mail/everyone", "players.grantAll"),

  // The operator REST API (admin.routes.ts, documented for scripts): same permissions.
  rule("GET", "/admin/players", "players.view"),
  rule("POST", "/admin/ban", "players.ban"),
  rule("POST", "/admin/unban", "players.ban"),
  rule("POST", "/admin/kick", "players.ban"),
  rule("POST", "/admin/grant", "players.grant"),
  rule("POST", "/admin/mail", "players.grant"),
  rule("POST", "/admin/mute", "players.mute"),
  rule("POST", "/admin/unmute", "players.mute"),
  rule("GET", "/admin/reports", "reports.view"),
  rule("POST", "/admin/reports/resolve", "reports.moderate"),
  rule("GET", "/admin/cheat-reports", "anticheat.view"),
];

/** Permission a request needs, or null when no rule matches (denied to staff accounts). No query string in `path`. */
export function requiredPermission(method: string, path: string): RouteRequirement | null {
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  for (const entry of ROUTE_RULES) {
    if (entry.method !== "*" && entry.method !== verb) continue;
    if (entry.path.test(path)) return entry.perm;
  }
  return null;
}

/** Page shell path -> permission needed to SEE it in the nav / open it. */
export const PAGE_PERMISSIONS: Record<string, string> = {
  "/admin/dashboard": "dashboard.view",
  "/admin/gm": "players.view",
  "/admin/moderation": "reports.view",
  "/admin/anticheat": "anticheat.view",
  "/admin/chat": "chat.view",
  "/admin/mailbox": "mail.send",
  "/admin/system/server": "system.view",
  "/admin/system/audit": "audit.view",
  "/admin/team": "team.manage",
};
