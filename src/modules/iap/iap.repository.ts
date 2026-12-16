import { LessThan } from "typeorm";
import { IapPurchase, type IapPlatform, type IapRewards } from "../../infrastructure/database/entities/IapPurchase.js";
import { db, isUniqueViolation } from "../../infrastructure/database/unit-of-work.js";

const purchases = () => db().getRepository(IapPurchase);

export interface NewPurchase {
  accountId: number;
  characterId: number | null;
  platform: IapPlatform;
  productId: string;
  transactionId: string;
  rewards: IapRewards;
  storeResponse: string | null;
}

/** The iap_purchases table: one row per store transaction (unique per platform). */
export const IapRepository = {
  find(platform: IapPlatform, transactionId: string): Promise<IapPurchase | null> {
    return purchases().findOne({ where: { platform, transactionId } });
  },

  /** Inserts a pending purchase; null when that transaction is already recorded (a concurrent request won). */
  async insertPending(row: NewPurchase): Promise<IapPurchase | null> {
    try {
      const result = await purchases().insert({ ...row, status: "pending", appliedTo: null, grantedAt: null });
      return await purchases().findOne({ where: { id: Number(result.identifiers[0]?.id ?? 0) } });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  },

  /**
   * Takes over a pending purchase whose delivery stopped (failed, or its process died) at least `olderThan` ago.
   * Conditional, so only one request retries it.
   */
  async claimStale(id: number, olderThan: Date): Promise<boolean> {
    const result = await purchases().update(
      { id, status: "pending", updatedAt: LessThan(olderThan) },
      { updatedAt: new Date() },
    );
    return !!result.affected;
  },

  async markGranted(id: number, appliedTo: "online" | "offline"): Promise<void> {
    await purchases().update({ id }, { status: "granted", appliedTo, grantedAt: new Date() });
  },

  /** The account's granted purchase of a product (non-consumables are owned once). */
  findGranted(accountId: number, productId: string): Promise<IapPurchase | null> {
    return purchases().findOne({ where: { accountId, productId, status: "granted" }, order: { id: "ASC" } });
  },

  /** Product ids the account bought (granted), oldest first. */
  async grantedProductIds(accountId: number): Promise<string[]> {
    const rows = await purchases().find({ where: { accountId, status: "granted" }, select: { productId: true } });
    return [...new Set(rows.map(row => row.productId))];
  },

  /** Newest purchases (operator tools): of one account, of one platform, or all. */
  recent(filter: { accountId?: number; platform?: IapPlatform }, limit: number): Promise<IapPurchase[]> {
    return purchases().find({ where: filter, order: { id: "DESC" }, take: limit });
  },
};
