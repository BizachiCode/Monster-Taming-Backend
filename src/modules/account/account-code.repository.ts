import { IsNull } from "typeorm";
import { AccountCode, type AccountCodePurpose } from "../../infrastructure/database/entities/AccountCode.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const codes = () => db().getRepository(AccountCode);

/** Emailed one-time codes (email verification, password reset), stored as hashes. */
export const AccountCodeRepository = {
  /** The most recent code of that purpose, used or not (resend throttle). */
  latest(accountId: number, purpose: AccountCodePurpose): Promise<AccountCode | null> {
    return codes().findOne({ where: { accountId, purpose }, order: { id: "DESC" } });
  },

  /** The most recent code of that purpose still unused. */
  latestUnused(accountId: number, purpose: AccountCodePurpose): Promise<AccountCode | null> {
    return codes().findOne({ where: { accountId, purpose, usedAt: IsNull() }, order: { id: "DESC" } });
  },

  /** Stops every unused code of that purpose from working. */
  async invalidateUnused(accountId: number, purpose: AccountCodePurpose): Promise<void> {
    await codes().update({ accountId, purpose, usedAt: IsNull() }, { usedAt: new Date() });
  },

  async insert(code: {
    accountId: number;
    purpose: AccountCodePurpose;
    email: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await codes().insert({ ...code, attempts: 0, usedAt: null });
  },

  async countAttempt(id: number): Promise<void> {
    await codes().increment({ id }, "attempts", 1);
  },

  /** Marks the code used; false when a concurrent use won. */
  async consume(id: number): Promise<boolean> {
    const result = await codes().update({ id, usedAt: IsNull() }, { usedAt: new Date() });
    return !!result.affected;
  },

  async deleteOf(accountId: number): Promise<void> {
    await codes().delete({ accountId });
  },
};
