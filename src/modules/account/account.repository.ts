import { LessThanOrEqual } from "typeorm";
import { Account } from "../../infrastructure/database/entities/Account.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const accounts = () => db().getRepository(Account);

export type AccountChanges = Partial<
  Pick<
    Account,
    | "email"
    | "passwordHash"
    | "emailVerifiedAt"
    | "deleteAfter"
    | "banned"
    | "banReason"
    | "bannedUntil"
    | "mutedUntil"
    | "muteReason"
  >
>;

/** Account rows: credentials, bans, mutes and the deletion schedule. */
export const AccountRepository = {
  findById(id: number): Promise<Account | null> {
    return accounts().findOne({ where: { id } });
  },

  findByEmail(email: string): Promise<Account | null> {
    return accounts().findOne({ where: { email } });
  },

  findByGuestKey(guestKeyHash: string): Promise<Account | null> {
    return accounts().findOne({ where: { guestKeyHash } });
  },

  emailTaken(email: string): Promise<boolean> {
    return accounts().exists({ where: { email } });
  },

  /** Inserts a new account (email or guest) and returns it with its id. */
  create(fields: { email: string | null; passwordHash: string | null; guestKeyHash: string | null }): Promise<Account> {
    return accounts().save(accounts().create(fields));
  },

  /** Writes every column of a loaded account (bans, links). */
  save(account: Account): Promise<Account> {
    return accounts().save(account);
  },

  async update(id: number, changes: AccountChanges): Promise<void> {
    await accounts().update({ id }, changes);
  },

  /** Invalidates every token of the account; returns the new token version. */
  async bumpTokenVersion(id: number): Promise<number | null> {
    await accounts().increment({ id }, "tokenVersion", 1);
    const account = await accounts().findOne({ where: { id }, select: { id: true, tokenVersion: true } });
    return account?.tokenVersion ?? null;
  },

  /** Ids of accounts whose deletion date has passed. */
  async dueForDeletion(now: Date, limit = 100): Promise<number[]> {
    const rows = await accounts().find({
      where: { deleteAfter: LessThanOrEqual(now) },
      select: { id: true },
      take: limit,
    });
    return rows.map(row => row.id);
  },

  /** Locks the account for its purge (inside a transaction), or null if its deletion was cancelled. */
  lockDueForDeletion(id: number, now: Date): Promise<Account | null> {
    return accounts().findOne({
      where: { id, deleteAfter: LessThanOrEqual(now) },
      lock: { mode: "pessimistic_write" },
    });
  },

  async delete(id: number): Promise<void> {
    await accounts().delete({ id });
  },
};
