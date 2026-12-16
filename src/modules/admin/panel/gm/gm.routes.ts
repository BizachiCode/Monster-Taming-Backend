import express, { type Request } from "express";
import { z } from "zod";
import type { GmOp } from "../../../player/gm-ops.js";
import { AppError } from "../../../../shared/errors/app-error.js";
import { jsonRoute } from "../../../../shared/http/handler.js";
import { AdminService, parseGold, parseGrantItems } from "../../admin.service.js";
import { auditWrite, moderatorOf, principalOf, requirePrincipal } from "../auth/access-guard.js";
import { AdminAuth } from "../auth/auth.service.js";
import { GmService } from "./gm.service.js";
import { PanelService } from "./panel.service.js";

/**
 * JSON API of the operator panel pages (permissions per route: auth/permissions.ts, checked by the access guard).
 *
 *   GET  /admin/api/status | catalog | dashboard | server
 *   GET  /admin/api/gm/search?q=        GET /admin/api/gm/online
 *   GET  /admin/api/gm/player/:id       (+ /mails /reports /cheats /history)
 *   POST /admin/api/gm/player/:id/<grant | take-item | give-monster | set-gold | set-level | rename | edit-monster |
 *        remove-monster | heal-monsters | reset-quest | teleport | ban | unban | kick | mute | unmute | mail>
 *   GET  /admin/api/reports/list?status=open|resolved   GET /admin/api/reports/count   POST /admin/api/reports/resolve
 *   GET  /admin/api/cheat-reports?accountId=&limit=
 *   GET  /admin/api/chat/recent?channel=&characterId=&search=   POST /admin/api/chat/announce
 *   POST /admin/api/mail/everyone
 *
 * Tamer changes are applied live when the player is online (see GmService.runOp) and say so in `applied`.
 */

const itemsSchema = z
  .array(z.object({ itemId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(9999) }))
  .max(20);
const containerSchema = z.enum(["bag", "warehouse"]);
const schemas = {
  grant: z.object({ gold: z.number().int().min(0).max(100_000_000).default(0), items: itemsSchema.default([]) }),
  takeItem: z.object({
    container: containerSchema,
    itemId: z.string().min(1).max(64),
    quantity: z.number().int().min(1).max(1_000_000),
  }),
  giveMonster: z.object({
    speciesId: z.coerce.number().int().min(0),
    level: z.number().int().min(1).max(9999).default(1),
    shiny: z.boolean().default(false),
  }),
  setGold: z.object({ gold: z.number().int().min(0) }),
  setLevel: z.object({ level: z.number().int().min(1), exp: z.number().int().min(0).default(0) }),
  rename: z.object({ name: z.string().trim().min(1).max(24) }),
  editMonster: z.object({
    petId: z.string().min(1).max(64),
    level: z.number().int().min(1).optional(),
    nickname: z.string().max(24).optional(),
  }),
  petId: z.object({ petId: z.string().min(1).max(64) }),
  resetQuest: z.object({ questId: z.string().min(1).max(64).nullable().default(null) }),
  teleport: z.object({ mapId: z.string().min(1).max(64), spawnId: z.string().max(64).nullable().default(null) }),
  ban: z.object({ reason: z.string().max(200).default(""), hours: z.number().positive().nullable().default(null) }),
  kick: z.object({ reason: z.string().max(64).default("") }),
  mute: z.object({ minutes: z.number().positive().max(525_600), reason: z.string().max(200).default("") }),
  mail: z.object({
    from: z.string().trim().max(24).default("Game Master"),
    subject: z.string().trim().min(1).max(60),
    body: z.string().max(500).default(""),
    gold: z.number().int().min(0).max(100_000_000).default(0),
    items: itemsSchema.default([]),
  }),
  mailEveryone: z.object({
    from: z.string().trim().max(24).default("Game Master"),
    subject: z.string().trim().min(1).max(60),
    body: z.string().max(500).default(""),
    gold: z.number().int().min(0).max(100_000_000).default(0),
    items: itemsSchema.default([]),
    activeDays: z.number().int().min(1).max(3650).nullable().default(null),
  }),
  resolve: z.object({
    id: z.number().int().positive(),
    resolution: z.string().max(300).default("resolved"),
    muteMinutes: z.number().positive().nullable().default(null),
    banHours: z.number().positive().nullable().default(null),
  }),
  announce: z.object({
    text: z.string().trim().min(1).max(300),
    from: z.string().trim().max(24).default("Game Master"),
  }),
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", 400, { issues: parsed.error.issues.slice(0, 5) });
  return parsed.data;
}

function accountIdOf(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_ID");
  return id;
}

const num = (value: unknown) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};
const text = (value: unknown, max = 64) => (typeof value === "string" && value ? value.slice(0, max) : undefined);

export function adminPanelApiRouter() {
  const router = express.Router();
  router.use("/admin/api", requirePrincipal);

  // ── shell plumbing, overview ──
  router.get(
    "/admin/api/status",
    jsonRoute(() => PanelService.status()),
  );
  router.get(
    "/admin/api/catalog",
    jsonRoute(() => PanelService.catalog()),
  );
  router.get(
    "/admin/api/dashboard",
    jsonRoute(() => PanelService.dashboard()),
  );
  router.get(
    "/admin/api/server",
    jsonRoute(() => PanelService.server()),
  );

  // ── players ──
  router.get(
    "/admin/api/gm/search",
    jsonRoute(async req => ({ hits: await GmService.search(String(req.query.q ?? "")) })),
  );
  router.get(
    "/admin/api/gm/online",
    jsonRoute(async () => ({ players: await GmService.online() })),
  );
  router.get(
    "/admin/api/gm/player/:id",
    jsonRoute(req => GmService.player(accountIdOf(req))),
  );
  router.get(
    "/admin/api/gm/player/:id/mails",
    jsonRoute(req => GmService.mails(accountIdOf(req))),
  );
  router.get(
    "/admin/api/gm/player/:id/reports",
    jsonRoute(req => GmService.reportsOf(accountIdOf(req))),
  );
  router.get(
    "/admin/api/gm/player/:id/cheats",
    jsonRoute(async req => ({ reports: await GmService.cheatReportsOf(accountIdOf(req)) })),
  );
  router.get(
    "/admin/api/gm/player/:id/history",
    jsonRoute(async req => ({ entries: await AdminAuth.listAudit({ target: "#" + accountIdOf(req), limit: 50 }) })),
  );

  /** A tamer change: parsed, applied (live or saved), audited. */
  const change = <T>(path: string, action: string, schema: z.ZodType<T>, toOp: (body: T) => GmOp | Promise<unknown>) =>
    router.post(
      "/admin/api/gm/player/:id/" + path,
      jsonRoute(async req => {
        const accountId = accountIdOf(req);
        const body = parse(schema, req.body);
        const op = await toOp(body);
        const result =
          op && typeof op === "object" && "op" in (op as object) ? await GmService.runOp(accountId, op as GmOp) : op;
        auditWrite(req, action, "#" + accountId, body);
        return result;
      }),
    );

  change("grant", "gm.grant", schemas.grant, body => ({
    op: "grant",
    gold: parseGold(body.gold),
    items: parseGrantItems(body.items),
  }));
  change("take-item", "gm.take_item", schemas.takeItem, body => ({ op: "takeItem", ...body }));
  change("give-monster", "gm.give_monster", schemas.giveMonster, body => ({ op: "giveMonster", ...body }));
  change("set-gold", "gm.set_gold", schemas.setGold, body => ({ op: "setGold", gold: body.gold }));
  change("set-level", "gm.set_level", schemas.setLevel, body => ({ op: "setLevel", ...body }));
  change("edit-monster", "gm.edit_monster", schemas.editMonster, body => ({ op: "editMonster", ...body }));
  change("remove-monster", "gm.remove_monster", schemas.petId, body => ({ op: "removeMonster", petId: body.petId }));
  change("heal-monsters", "gm.heal_monsters", z.object({}), () => ({ op: "healMonsters" }));
  change("reset-quest", "gm.reset_quest", schemas.resetQuest, body => ({ op: "resetQuest", questId: body.questId }));
  change("teleport", "gm.teleport", schemas.teleport, body => ({ op: "teleport", ...body }));

  router.post(
    "/admin/api/gm/player/:id/rename",
    jsonRoute(async req => {
      const accountId = accountIdOf(req);
      const body = parse(schemas.rename, req.body);
      const result = await GmService.rename(accountId, body.name);
      auditWrite(req, "gm.rename", "#" + accountId, body);
      return result;
    }),
  );

  // ── moderation ──
  const moderation = <T>(
    path: string,
    action: string,
    schema: z.ZodType<T>,
    run: (id: number, body: T) => Promise<unknown>,
  ) =>
    router.post(
      "/admin/api/gm/player/:id/" + path,
      jsonRoute(async req => {
        const accountId = accountIdOf(req);
        const body = parse(schema, req.body);
        const result = await run(accountId, body);
        auditWrite(req, action, "#" + accountId, body);
        return result;
      }),
    );
  moderation("ban", "gm.ban", schemas.ban, (id, body) => GmService.ban(id, body.reason, body.hours));
  moderation("unban", "gm.unban", z.object({}), id => GmService.unban(id));
  moderation("kick", "gm.kick", schemas.kick, (id, body) => GmService.kick(id, body.reason));
  moderation("mute", "gm.mute", schemas.mute, (id, body) => GmService.mute(id, body.minutes, body.reason));
  moderation("unmute", "gm.unmute", z.object({}), id => GmService.unmute(id));

  router.post(
    "/admin/api/gm/player/:id/mail",
    jsonRoute(async req => {
      const accountId = accountIdOf(req);
      const body = parse(schemas.mail, req.body);
      const items = parseGrantItems(body.items);
      // Attachments are a grant: they need its permission on top of mail.send.
      if ((body.gold > 0 || items.length) && !principalOf(req).permissions.has("players.grant"))
        throw new AppError("FORBIDDEN", 403, { permission: "players.grant" });
      const result = await GmService.mail(accountId, { ...body, from: body.from || moderatorOf(req), items });
      auditWrite(req, "gm.mail", "#" + accountId, body);
      return result;
    }),
  );

  // ── reports, anti-cheat ──
  router.get(
    "/admin/api/reports/list",
    jsonRoute(async req => ({
      reports: await AdminService.reports(
        req.query.status === "resolved" ? "resolved" : "open",
        Math.min(200, num(req.query.limit) ?? 100),
      ),
    })),
  );
  router.get(
    "/admin/api/reports/count",
    jsonRoute(() => PanelService.reportCount()),
  );
  router.post(
    "/admin/api/reports/resolve",
    jsonRoute(async req => {
      const body = parse(schemas.resolve, req.body);
      const result = await AdminService.resolveReport(body.id, body.resolution, body.muteMinutes, body.banHours);
      auditWrite(req, "reports.resolve", "report " + body.id, body);
      return result;
    }),
  );
  router.get(
    "/admin/api/cheat-reports",
    jsonRoute(async req => ({
      reports: await AdminService.cheatReports(
        num(req.query.accountId) ?? null,
        Math.min(200, num(req.query.limit) ?? 100),
      ),
    })),
  );

  // ── chat ──
  router.get(
    "/admin/api/chat/recent",
    jsonRoute(req =>
      PanelService.chat({
        channel: text(req.query.channel, 16),
        characterId: num(req.query.characterId),
        search: text(req.query.search),
        limit: num(req.query.limit),
      }),
    ),
  );
  router.post(
    "/admin/api/chat/announce",
    jsonRoute(async req => {
      const body = parse(schemas.announce, req.body);
      const result = await GmService.announce(body.text, body.from || moderatorOf(req));
      auditWrite(req, "chat.announce", null, body);
      return result;
    }),
  );

  // ── mail to everyone ──
  router.post(
    "/admin/api/mail/everyone",
    jsonRoute(async req => {
      const body = parse(schemas.mailEveryone, req.body);
      const result = await GmService.mailEveryone(
        {
          from: body.from || moderatorOf(req),
          subject: body.subject,
          body: body.body,
          gold: body.gold,
          items: parseGrantItems(body.items),
        },
        body.activeDays,
      );
      auditWrite(req, "mail.everyone", null, { ...body, sent: result.sent });
      return result;
    }),
  );
  return router;
}
