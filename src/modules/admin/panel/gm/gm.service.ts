import { gameData } from "../../../../config/catalog.js";
import { isNameBanned } from "../../../../domain/chat/ChatFilter.js";
import { applyGmOp, gmProfileView, type GmOp, type GmProfileView } from "../../../player/gm-ops.js";
import type { Account } from "../../../../infrastructure/database/entities/Account.js";
import type { Character } from "../../../../infrastructure/database/entities/Character.js";
import type { PlayerReport } from "../../../../infrastructure/database/entities/PlayerReport.js";
import { AppError } from "../../../../shared/errors/app-error.js";
import { AccountRepository } from "../../../account/account.repository.js";
import { insertSystemMail, notifyMail, sendSystemMail, systemNotice } from "../../../mail/mail.service.js";
import { PlayerRepository } from "../../../player/player.repository.js";
import { OnlineRegistry } from "../../../presence/online-registry.js";
import { S2C } from "../../../world/protocol.js";
import { AdminService } from "../../admin.service.js";
import { GmRepository } from "./gm.repository.js";

/**
 * What the Players (GM) page reads and does. Every change to a tamer goes through runOp: when the player is online
 * it is applied by the room hosting them, in real time (their client sees it at once), otherwise to the saved
 * profile. Moderation (ban, kick, mute) reuses AdminService, the operator REST API.
 */

const LIVE_TIMEOUT_MS = 6_000;

export interface PlayerHit {
  accountId: number;
  characterId: number | null;
  name: string | null;
  level: number;
  email: string | null;
  guest: boolean;
  banned: boolean;
  muted: boolean;
  online: boolean;
  mapId: string | null;
  lastSeenAt: string | null;
}

export interface OpOutcome {
  /** live = applied by the player's room (the client saw it), saved = written to the offline profile. */
  applied: "live" | "saved";
  summary: string;
  petId?: string;
  view: GmProfileView;
}

const isMuted = (account: Account) => !!account.mutedUntil && account.mutedUntil.getTime() > Date.now();

async function hitsOf(rows: { account: Account; character: Character | null }[]): Promise<PlayerHit[]> {
  const where = await OnlineRegistry.whereAre(rows.map(row => row.account.id));
  return rows.map(({ account, character }) => ({
    accountId: account.id,
    characterId: character?.id ?? null,
    name: character?.name ?? null,
    level: character?.level ?? 0,
    email: account.email,
    guest: !!account.guestKeyHash && !account.email,
    banned: account.isBannedNow(),
    muted: isMuted(account),
    online: where.get(account.id) != null,
    mapId: where.get(account.id) ?? character?.mapId ?? null,
    lastSeenAt: character?.lastSeenAt?.toISOString() ?? null,
  }));
}

async function withCharacters(list: Account[]) {
  const rows = await GmRepository.charactersOfAccounts(list.map(account => account.id));
  const byAccount = new Map(rows.map(row => [row.accountId, row]));
  return list.map(account => ({ account, character: byAccount.get(account.id) ?? null }));
}

async function accountOrThrow(accountId: number): Promise<Account> {
  const account = await AccountRepository.findById(accountId);
  if (!account) throw new AppError("NOT_FOUND", 404);
  return account;
}

/** Character names: the creation rules (letters, digits, _; lengths in config.names; no banned words). */
function validName(name: string) {
  const gd = gameData();
  const { characterMin, characterMax } = gd.config.names;
  const pattern = new RegExp(`^[\\p{L}\\p{N}_]{${characterMin},${characterMax}}$`, "u");
  return pattern.test(name) && !isNameBanned(name, gd.config.chat);
}

/** Applies a change live (player online, any process) or to the saved profile (offline). */
async function runOp(accountId: number, op: GmOp): Promise<OpOutcome> {
  if (await OnlineRegistry.isOnlineAnywhere(accountId)) {
    const answer = (await OnlineRegistry.request({ accountId, kind: "gm", data: { op } }, LIVE_TIMEOUT_MS)) as {
      ok: boolean;
      error?: string;
      summary: string;
      petId?: string;
      view: GmProfileView;
    } | null;
    if (answer) {
      if (!answer.ok) throw new AppError(answer.error ?? "SERVER_ERROR");
      return { applied: "live", summary: answer.summary, petId: answer.petId, view: answer.view };
    }
    // Nobody answered: the player is leaving. Their final save must land first.
    if (await OnlineRegistry.isOnlineAnywhere(accountId)) throw new AppError("PLAYER_BUSY", 409);
  }
  const profile = await PlayerRepository.loadByAccount(accountId);
  if (!profile) throw new AppError("NO_CHARACTER", 404);
  const gd = gameData();
  const result = applyGmOp(gd, profile, op);
  if (op.op !== "snapshot") await PlayerRepository.save(profile);
  return { applied: "saved", summary: result.summary, petId: result.petId, view: gmProfileView(gd, profile) };
}

export const GmService = {
  runOp,

  /** By "#account id", e-mail (contains @) or tamer name fragment. */
  async search(rawQuery: string): Promise<PlayerHit[]> {
    const query = rawQuery.trim().slice(0, 64);
    if (!query) return [];
    const id = Number(query.replace(/^#/, ""));
    if (/^#?\d+$/.test(query) && Number.isSafeInteger(id)) {
      const account = await AccountRepository.findById(id);
      const byCharacter = await GmRepository.characterById(id);
      const list = [account, byCharacter ? await AccountRepository.findById(byCharacter.accountId) : null].filter(
        (row, index, all): row is Account => !!row && all.findIndex(other => other?.id === row.id) === index,
      );
      return hitsOf(await withCharacters(list));
    }
    if (query.includes("@")) {
      return hitsOf(await withCharacters(await GmRepository.accountsByEmail(query, 20)));
    }
    const rows = await PlayerRepository.searchByName(query, 30);
    const list = await GmRepository.accountsByIds(rows.map(row => row.accountId));
    const byId = new Map(list.map(account => [account.id, account]));
    return hitsOf(
      rows.filter(row => byId.has(row.accountId)).map(row => ({ account: byId.get(row.accountId)!, character: row })),
    );
  },

  async online(): Promise<PlayerHit[]> {
    const ids = await OnlineRegistry.onlineAccountIds();
    if (!ids.length) return [];
    const list = await GmRepository.accountsByIds(ids.slice(0, 500));
    const hits = await hitsOf(await withCharacters(list));
    return hits.sort((left, right) => (left.name ?? "").localeCompare(right.name ?? ""));
  },

  /** Account, moderation state and the tamer (live when online). */
  async player(accountId: number) {
    const account = await accountOrThrow(accountId);
    const character = await GmRepository.characterOfAccount(accountId);
    const online = await OnlineRegistry.isOnlineAnywhere(accountId);
    const where = online ? (await OnlineRegistry.whereAre([accountId])).get(accountId) : null;
    let tamer: OpOutcome | null = null;
    if (character) {
      try {
        tamer = await runOp(accountId, { op: "snapshot" });
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "PLAYER_BUSY") throw error;
      }
    }
    const [openReports, cheatReports, mails] = await Promise.all([
      character ? GmRepository.openReportsAgainst(character.id) : 0,
      GmRepository.cheatReportCount(accountId),
      character ? GmRepository.mailCount(character.id) : 0,
    ]);
    return {
      player: {
        accountId: account.id,
        email: account.email,
        emailVerified: !!account.emailVerifiedAt,
        guest: !!account.guestKeyHash && !account.email,
        createdAt: account.createdAt.toISOString(),
        deleteAfter: account.deleteAfter?.toISOString() ?? null,
        banned: account.isBannedNow(),
        banReason: account.banReason,
        bannedUntil: account.bannedUntil?.toISOString() ?? null,
        mutedUntil: isMuted(account) ? account.mutedUntil!.toISOString() : null,
        muteReason: account.muteReason,
        online,
        onlineMapId: where ?? null,
        characterId: character?.id ?? null,
        name: character?.name ?? null,
        createdTamerAt: character?.createdAt.toISOString() ?? null,
        lastSeenAt: character?.lastSeenAt?.toISOString() ?? null,
        source: tamer?.applied === "live" ? "live" : character ? "saved" : null,
        tamer: tamer?.view ?? null,
        counts: { openReports, cheatReports, mails },
      },
    };
  },

  async rename(accountId: number, name: string) {
    if (!validName(name)) throw new AppError("INVALID_NAME");
    const character = await GmRepository.characterOfAccount(accountId);
    if (!character) throw new AppError("NO_CHARACTER", 404);
    if (character.name === name) throw new AppError("SAME_NAME");
    const owner = await PlayerRepository.findByName(name);
    if (owner && owner.id !== character.id) throw new AppError("NAME_TAKEN", 409);
    // The profile save never writes the name: the column changes here, the live tamer below.
    if (!(await GmRepository.renameCharacter(character.id, name))) throw new AppError("NAME_TAKEN", 409);
    const result = await runOp(accountId, { op: "rename", name });
    return { ...result, summary: `renamed ${character.name} to ${name}` };
  },

  async ban(accountId: number, reason: string, hours: number | null) {
    await accountOrThrow(accountId);
    return AdminService.ban({ accountId }, reason, hours ?? undefined);
  },
  unban: (accountId: number) => AdminService.unban({ accountId }),
  kick: (accountId: number, reason: string) => AdminService.kick({ accountId }, reason || "KICKED"),
  mute: (accountId: number, minutes: number, reason: string) => AdminService.mute({ accountId }, minutes, reason),
  unmute: (accountId: number) => AdminService.unmute({ accountId }),

  /** System mail to the tamer of an account (gold / items optional). */
  async mail(
    accountId: number,
    mail: { from: string; subject: string; body: string; gold: number; items: { itemId: string; quantity: number }[] },
  ) {
    const character = await GmRepository.characterOfAccount(accountId);
    if (!character) throw new AppError("NO_CHARACTER", 404);
    const id = await sendSystemMail(character.id, mail);
    return { ok: true, id };
  },

  /** System mail to every tamer (optionally only those seen within `activeDays`). Returns how many got it. */
  async mailEveryone(
    mail: { from: string; subject: string; body: string; gold: number; items: { itemId: string; quantity: number }[] },
    activeDays: number | null,
  ) {
    const activeSince = activeDays ? new Date(Date.now() - activeDays * 86_400_000) : null;
    const online = new Set(await OnlineRegistry.onlineAccountIds());
    let afterId = 0;
    let sent = 0;
    for (;;) {
      const batch = await GmRepository.characterBatch(afterId, activeSince, 500);
      if (!batch.length) break;
      for (const row of batch) {
        const id = await insertSystemMail(row.id, mail);
        if (online.has(row.accountId)) await notifyMail(row.id, systemNotice(id, mail));
        sent++;
      }
      afterId = batch[batch.length - 1].id;
    }
    return { ok: true, sent };
  },

  async mails(accountId: number) {
    const character = await GmRepository.characterOfAccount(accountId);
    if (!character) return { mails: [] };
    const rows = await GmRepository.mailsOf(character.id, 50);
    return {
      mails: rows.map(mail => ({
        id: mail.id,
        kind: mail.kind,
        from: mail.senderName,
        subject: mail.subject,
        body: mail.body,
        gold: mail.gold,
        items: mail.items,
        read: !!mail.readAt,
        claimed: !!mail.claimedAt,
        sentAt: mail.createdAt.toISOString(),
        expiresAt: mail.expiresAt.toISOString(),
      })),
    };
  },

  /** Reports against the tamer of an account and those they filed. */
  async reportsOf(accountId: number) {
    const character = await GmRepository.characterOfAccount(accountId);
    if (!character) return { against: [], filed: [] };
    const [against, filed] = await Promise.all([
      GmRepository.reportsAgainst(character.id, 30),
      GmRepository.reportsFiledBy(character.id, 30),
    ]);
    const ids = [...new Set([...against, ...filed].flatMap(row => [row.reporterCharacterId, row.targetCharacterId]))];
    const names = new Map((await PlayerRepository.findSummaries(ids)).map(row => [row.id, row.name]));
    const view = (row: PlayerReport) => ({
      ...row,
      reporter: names.get(row.reporterCharacterId) ?? "?",
      target: names.get(row.targetCharacterId) ?? "?",
    });
    return { against: against.map(view), filed: filed.map(view) };
  },

  cheatReportsOf(accountId: number) {
    return GmRepository.cheatReportsOf(accountId, 50);
  },

  /** A system line in every online player's chat (every process). */
  async announce(text: string, from: string) {
    const clean = text.trim().slice(0, 300);
    if (!clean) throw new AppError("EMPTY_TEXT");
    await OnlineRegistry.broadcast(
      S2C.Chat,
      { channel: "system", from: "", name: from.slice(0, 24) || "Game Master", characterId: 0, text: clean },
      0,
    );
    return { ok: true, online: await OnlineRegistry.globalCount() };
  },
};
