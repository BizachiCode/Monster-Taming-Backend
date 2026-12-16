import { IsNull, MoreThan } from "typeorm";
import { RefreshToken } from "../../infrastructure/database/entities/RefreshToken.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const refreshTokens = () => db().getRepository(RefreshToken);

export interface NewSession {
  accountId: number;
  tokenHash: string;
  tokenVersion: number;
  expiresAt: Date;
  userAgent: string | null;
  ip: string | null;
  sessionStartedAt: Date;
}

/** Sessions = refresh token rows (one per signed-in device, rotated on every refresh). */
export const SessionRepository = {
  /** Stores a refresh token and returns the session id. */
  async insert(session: NewSession): Promise<number> {
    const result = await refreshTokens().insert({ ...session, revokedAt: null });
    return Number(result.identifiers[0]?.id ?? 0);
  },

  findByHash(tokenHash: string): Promise<RefreshToken | null> {
    return refreshTokens().findOne({ where: { tokenHash } });
  },

  /** Single use: true only for the caller that rotated it (two concurrent refreshes cannot both pass). */
  async rotate(id: number): Promise<boolean> {
    const result = await refreshTokens().update({ id, revokedAt: IsNull() }, { revokedAt: new Date(), rotated: true });
    return !!result.affected;
  },

  async revokeByHash(tokenHash: string): Promise<void> {
    await refreshTokens().update({ tokenHash }, { revokedAt: new Date() });
  },

  async revokeAllOf(accountId: number): Promise<void> {
    await refreshTokens().update({ accountId, revokedAt: IsNull() }, { revokedAt: new Date() });
  },

  /** Revokes one session of the account; false if it is not theirs or already ended. */
  async revokeOwned(id: number, accountId: number): Promise<boolean> {
    const result = await refreshTokens().update({ id, accountId, revokedAt: IsNull() }, { revokedAt: new Date() });
    return !!result.affected;
  },

  /** Live sessions of the account, newest first. */
  listActive(accountId: number, now: Date, limit = 50): Promise<RefreshToken[]> {
    return refreshTokens().find({
      where: { accountId, revokedAt: IsNull(), expiresAt: MoreThan(now) },
      order: { createdAt: "DESC" },
      take: limit,
    });
  },

  async deleteOf(accountId: number): Promise<void> {
    await refreshTokens().delete({ accountId });
  },
};
