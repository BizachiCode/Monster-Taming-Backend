import { gameData } from "../../config/catalog.js";
import type { Account } from "../../infrastructure/database/entities/Account.js";
import type { MailItem } from "../../infrastructure/database/entities/Mail.js";
import type { ReportStatus } from "../../infrastructure/database/entities/PlayerReport.js";
import { AppError } from "../../shared/errors/app-error.js";
import { AccountRepository } from "../account/account.repository.js";
import { Revocation } from "../account/revocation.js";
import { sendSystemMail } from "../mail/mail.service.js";
import { ReportRepository } from "../moderation/report.repository.js";
import { PlayerRepository } from "../player/player.repository.js";
import { grantToAccount } from "../player/reward-grant.js";
import { OnlineRegistry } from "../presence/online-registry.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Who an operator call is about: an account id or a character name. */
export interface AccountQuery {
  accountId?: unknown;
  characterName?: unknown;
}

export interface AdminMailRequest {
  characterName?: unknown;
  subject?: unknown;
  body?: unknown;
  from?: unknown;
  gold?: unknown;
  items?: unknown;
}

export async function accountByQuery(query: AccountQuery): Promise<Account> {
  if (query.accountId !== undefined) {
    const account = await AccountRepository.findById(Number(query.accountId));
    if (account) return account;
  }
  if (typeof query.characterName === "string") {
    const character = await PlayerRepository.findByName(query.characterName);
    const account = character ? await AccountRepository.findById(character.accountId) : null;
    if (account) return account;
  }
  throw new AppError("NOT_FOUND", 404);
}

/** Valid `{ itemId, quantity }` entries of an operator payload (throws INVALID_ITEM on any bad one). */
export function parseGrantItems(raw: unknown): MailItem[] {
  const items: unknown[] = Array.isArray(raw) ? raw : [];
  const catalog = gameData();
  return items.map(entry => {
    const { itemId, quantity } = (entry ?? {}) as { itemId?: unknown; quantity?: unknown };
    const valid =
      typeof itemId === "string" && catalog.items.has(itemId) && Number.isInteger(quantity) && Number(quantity) > 0;
    if (!valid) throw new AppError("INVALID_ITEM");
    return { itemId, quantity: Number(quantity) };
  });
}

/** Non-negative whole gold amount of an operator payload. */
export const parseGold = (raw: unknown) => Math.max(0, Math.floor(Number(raw ?? 0)) || 0);

async function mute(account: Account, minutes: number, reason: string) {
  account.mutedUntil = new Date(Date.now() + minutes * MINUTE_MS);
  account.muteReason = reason.slice(0, 200) || null;
  await AccountRepository.save(account);
  await OnlineRegistry.control({
    accountId: account.id,
    kind: "mute",
    data: { until: account.mutedUntil.getTime(), reason: account.muteReason ?? "" },
  });
  return { ok: true, mutedUntil: account.mutedUntil };
}

async function ban(account: Account, reason: string | null, until: Date | null) {
  account.banned = true;
  account.banReason = reason;
  account.bannedUntil = until;
  account.tokenVersion++; // revokes every refresh token
  await AccountRepository.save(account);
  await Revocation.tokenVersionChanged(account.id, account.tokenVersion);
  await OnlineRegistry.kick(account.id, "ACCOUNT_BANNED");
}

/** Operator actions on players. Changes to online players travel through the presence to their room. */
export const AdminService = {
  async findPlayers(name: string) {
    const rows = await PlayerRepository.searchByName(name, 20);
    return Promise.all(
      rows.map(async character => ({
        accountId: character.accountId,
        characterId: character.id,
        name: character.name,
        level: character.level,
        gold: character.gold,
        mapId: character.mapId,
        online: await OnlineRegistry.isOnlineAnywhere(character.accountId),
      })),
    );
  },

  /** `hours` omitted (or not positive) = permanent. */
  async ban(query: AccountQuery, reason: unknown, hours: unknown) {
    const account = await accountByQuery(query);
    const duration = Number(hours);
    const until = Number.isFinite(duration) && duration > 0 ? new Date(Date.now() + duration * HOUR_MS) : null;
    await ban(account, String(reason ?? "").slice(0, 200) || null, until);
    return { ok: true, accountId: account.id, bannedUntil: account.bannedUntil };
  },

  async unban(query: AccountQuery) {
    const account = await accountByQuery(query);
    account.banned = false;
    account.banReason = null;
    account.bannedUntil = null;
    await AccountRepository.save(account);
    return { ok: true, accountId: account.id };
  },

  async kick(query: AccountQuery, reason: unknown) {
    const account = await accountByQuery(query);
    await OnlineRegistry.kick(account.id, String(reason ?? "KICKED").slice(0, 64));
    return { ok: true };
  },

  /** Gold and items: applied by the room hosting the player, or written to the saved profile when offline. */
  async grant(query: AccountQuery, goldRaw: unknown, itemsRaw: unknown) {
    const account = await accountByQuery(query);
    const gold = parseGold(goldRaw);
    const items = parseGrantItems(itemsRaw);
    // Admin grants may exceed the bag slots.
    return { ok: true, applied: await grantToAccount(account.id, { gold, items }) };
  },

  /** System mail with optional gold / items to one tamer. */
  async mail(body: AdminMailRequest) {
    const name = body.characterName;
    const character = typeof name === "string" ? await PlayerRepository.findByName(name) : null;
    if (!character) throw new AppError("NO_CHARACTER", 404);
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    if (!subject) throw new AppError("EMPTY_SUBJECT");
    const gold = parseGold(body.gold);
    const items = parseGrantItems(body.items);
    const id = await sendSystemMail(character.id, {
      from: typeof body.from === "string" ? body.from : "Game Master",
      subject,
      body: typeof body.body === "string" ? body.body : "",
      gold,
      items,
    });
    return { ok: true, id };
  },

  async mute(query: AccountQuery, minutesRaw: unknown, reason: unknown) {
    const account = await accountByQuery(query);
    const minutes = Number(minutesRaw);
    if (!Number.isFinite(minutes) || minutes <= 0) throw new AppError("INVALID_MINUTES");
    return mute(account, minutes, String(reason ?? ""));
  },

  async unmute(query: AccountQuery) {
    const account = await accountByQuery(query);
    account.mutedUntil = null;
    account.muteReason = null;
    await AccountRepository.save(account);
    await OnlineRegistry.control({ accountId: account.id, kind: "mute", data: { until: 0, reason: "" } });
    return { ok: true };
  },

  /** Player reports with the names of both sides. */
  async reports(status: ReportStatus, limit: number) {
    const rows = await ReportRepository.listPlayerReports(status, limit);
    const ids = [...new Set(rows.flatMap(row => [row.reporterCharacterId, row.targetCharacterId]))];
    const names = new Map((await PlayerRepository.findSummaries(ids)).map(character => [character.id, character.name]));
    return rows.map(row => ({
      ...row,
      reporter: names.get(row.reporterCharacterId) ?? "?",
      target: names.get(row.targetCharacterId) ?? "?",
    }));
  },

  /** Closes a report; optionally mutes and / or bans the reported player. */
  async resolveReport(idRaw: unknown, resolutionRaw: unknown, muteMinutesRaw: unknown, banHoursRaw: unknown) {
    const report = await ReportRepository.findPlayerReport(Number(idRaw));
    if (!report) throw new AppError("NOT_FOUND", 404);
    const resolution = String(resolutionRaw ?? "").slice(0, 300) || "resolved";
    await ReportRepository.resolvePlayerReport(report, resolution);
    const target = await PlayerRepository.findById(report.targetCharacterId);
    const account = target ? await AccountRepository.findById(target.accountId) : null;
    const minutes = Number(muteMinutesRaw);
    const hours = Number(banHoursRaw);
    if (account && Number.isFinite(minutes) && minutes > 0) await mute(account, minutes, resolution);
    if (account && Number.isFinite(hours) && hours > 0) {
      await ban(account, resolution, new Date(Date.now() + hours * HOUR_MS));
    }
    return { ok: true };
  },

  cheatReports(accountId: number | null, limit: number) {
    return ReportRepository.listCheatReports(accountId, limit);
  },
};
