import { In, IsNull, Like, MoreThan, MoreThanOrEqual, Not, type FindOptionsWhere } from "typeorm";
import { db, isUniqueViolation } from "../../../../infrastructure/database/unit-of-work.js";
import { Account } from "../../../../infrastructure/database/entities/Account.js";
import { Character } from "../../../../infrastructure/database/entities/Character.js";
import { CheatReport } from "../../../../infrastructure/database/entities/CheatReport.js";
import { Mail } from "../../../../infrastructure/database/entities/Mail.js";
import { PlayerReport } from "../../../../infrastructure/database/entities/PlayerReport.js";

const accounts = () => db().getRepository(Account);
const characters = () => db().getRepository(Character);
const reports = () => db().getRepository(PlayerReport);
const cheats = () => db().getRepository(CheatReport);
const mails = () => db().getRepository(Mail);

/** LIKE pattern of a fragment typed by an operator (its own wildcards and escapes stripped). */
const contains = (fragment: string) => `%${fragment.replace(/[%_\\]/g, "")}%`;

/** The reads and the few writes of the operator panel's player pages and dashboard. */
export const GmRepository = {
  accountsByEmail(fragment: string, take: number): Promise<Account[]> {
    return accounts().find({ where: { email: Like(contains(fragment)) }, take });
  },
  accountsByIds(ids: number[]): Promise<Account[]> {
    return ids.length ? accounts().find({ where: { id: In(ids) } }) : Promise.resolve([]);
  },
  charactersOfAccounts(accountIds: number[]): Promise<Character[]> {
    return accountIds.length ? characters().find({ where: { accountId: In(accountIds) } }) : Promise.resolve([]);
  },
  characterById(id: number): Promise<Character | null> {
    return characters().findOne({ where: { id } });
  },
  characterOfAccount(accountId: number): Promise<Character | null> {
    return characters().findOne({ where: { accountId } });
  },
  /** False when the name is taken (unique index, any case). The profile save never writes the name. */
  async renameCharacter(id: number, name: string): Promise<boolean> {
    try {
      await characters().update({ id }, { name });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },
  /** Ids of the characters after `afterId` (seen since `activeSince` when set), by id. */
  characterBatch(afterId: number, activeSince: Date | null, take: number) {
    const where: FindOptionsWhere<Character> = { id: MoreThan(afterId) };
    if (activeSince) where.lastSeenAt = MoreThanOrEqual(activeSince);
    return characters().find({ where, select: { id: true, accountId: true }, order: { id: "ASC" }, take });
  },

  openReportsAgainst(characterId: number): Promise<number> {
    return reports().count({ where: { targetCharacterId: characterId, status: "open" } });
  },
  reportsAgainst(characterId: number, take: number): Promise<PlayerReport[]> {
    return reports().find({ where: { targetCharacterId: characterId }, order: { createdAt: "DESC" }, take });
  },
  reportsFiledBy(characterId: number, take: number): Promise<PlayerReport[]> {
    return reports().find({ where: { reporterCharacterId: characterId }, order: { createdAt: "DESC" }, take });
  },
  cheatReportCount(accountId: number): Promise<number> {
    return cheats().count({ where: { accountId } });
  },
  cheatReportsOf(accountId: number, take: number): Promise<CheatReport[]> {
    return cheats().find({ where: { accountId }, order: { createdAt: "DESC" }, take });
  },
  mailCount(recipientId: number): Promise<number> {
    return mails().count({ where: { recipientId } });
  },
  mailsOf(recipientId: number, take: number): Promise<Mail[]> {
    return mails().find({ where: { recipientId }, order: { createdAt: "DESC" }, take });
  },

  /* -------------------------------- dashboard ------------------------------- */

  async openReportCount(): Promise<{ open: number; openTargets: number }> {
    const rows: { open: string | number; targets: string | number }[] = await reports()
      .createQueryBuilder("r")
      .select("COUNT(*)", "open")
      .addSelect("COUNT(DISTINCT r.targetCharacterId)", "targets")
      .where("r.status = :status", { status: "open" })
      .getRawMany();
    return { open: Number(rows[0]?.open ?? 0), openTargets: Number(rows[0]?.targets ?? 0) };
  },

  async counts(dayAgo: Date, weekAgo: Date) {
    const now = new Date();
    const [total, guests, tamers, new24h, new7d, active24h, active7d, banned, cheats24h, gold] = await Promise.all([
      accounts().count(),
      accounts().count({ where: { email: IsNull(), guestKeyHash: Not(IsNull()) } }),
      characters().count(),
      accounts().count({ where: { createdAt: MoreThanOrEqual(dayAgo) } }),
      accounts().count({ where: { createdAt: MoreThanOrEqual(weekAgo) } }),
      characters().count({ where: { lastSeenAt: MoreThanOrEqual(dayAgo) } }),
      characters().count({ where: { lastSeenAt: MoreThanOrEqual(weekAgo) } }),
      accounts()
        .createQueryBuilder("a")
        .where("a.banned = :yes AND (a.bannedUntil IS NULL OR a.bannedUntil > :now)", { yes: true, now })
        .getCount(),
      cheats().count({ where: { createdAt: MoreThanOrEqual(dayAgo) } }),
      characters().createQueryBuilder("c").select("COALESCE(SUM(c.gold), 0)", "gold").getRawOne<{ gold: string }>(),
    ]);
    return {
      total,
      guests,
      tamers,
      new24h,
      new7d,
      active24h,
      active7d,
      banned,
      cheats24h,
      gold: Number(gold?.gold ?? 0),
    };
  },

  /** Accounts created per day (UTC) since `from`. */
  signupsSince(from: Date) {
    return accounts()
      .createQueryBuilder("a")
      .select("DATE(a.createdAt)", "day")
      .addSelect("COUNT(*)", "count")
      .where("a.createdAt >= :from", { from })
      .groupBy("day")
      .getRawMany<{ day: string | Date; count: string }>();
  },
  levelHistogram() {
    return characters()
      .createQueryBuilder("c")
      .select("c.level", "level")
      .addSelect("COUNT(*)", "count")
      .groupBy("c.level")
      .getRawMany<{ level: number; count: string }>();
  },
  newestCharacters(take: number) {
    return characters().find({
      order: { createdAt: "DESC" },
      take,
      select: { id: true, accountId: true, name: true, level: true, createdAt: true },
    });
  },
  topCharacters(take: number) {
    return characters().find({
      order: { level: "DESC", exp: "DESC" },
      take,
      select: { id: true, accountId: true, name: true, level: true, dexCaughtCount: true },
    });
  },
};
