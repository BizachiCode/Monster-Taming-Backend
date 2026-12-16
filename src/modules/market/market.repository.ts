import { In, LessThanOrEqual, MoreThan, type FindOptionsWhere } from "typeorm";
import { MarketListing } from "../../infrastructure/database/entities/MarketListing.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const listings = () => db().getRepository(MarketListing);

export interface ListingSearch {
  /** Only these items (all items when left out). */
  itemIds?: string[];
  sort: "price" | "newest";
  page: number;
  pageSize: number;
}

export type NewListing = Pick<
  MarketListing,
  "sellerId" | "sellerName" | "itemId" | "quantity" | "unitPrice" | "expiresAt"
>;

/** Player market listings. The quantity of a listing only goes down through conditional updates. */
export const MarketRepository = {
  /** Live listings, one page (plus one row, to tell whether more follow). */
  search({ itemIds, sort, page, pageSize }: ListingSearch): Promise<MarketListing[]> {
    const where: FindOptionsWhere<MarketListing> = { expiresAt: MoreThan(new Date()) };
    if (itemIds) where.itemId = itemIds.length === 1 ? itemIds[0] : In(itemIds);
    return listings().find({
      where,
      order: sort === "newest" ? { id: "DESC" } : { unitPrice: "ASC", id: "ASC" },
      skip: page * pageSize,
      take: pageSize + 1,
    });
  },

  listOf(sellerId: number): Promise<MarketListing[]> {
    return listings().find({ where: { sellerId }, order: { id: "DESC" } });
  },

  countOf(sellerId: number): Promise<number> {
    return listings().count({ where: { sellerId } });
  },

  findById(id: number): Promise<MarketListing | null> {
    return listings().findOneBy({ id });
  },

  findOwned(id: number, sellerId: number): Promise<MarketListing | null> {
    return listings().findOneBy({ id, sellerId });
  },

  /** Inserts a listing and returns its id. */
  async insert(listing: NewListing): Promise<number> {
    const result = await listings().insert(listing);
    return Number(result.identifiers[0]?.id ?? 0);
  },

  /**
   * Takes `quantity` from a live listing, only if that many are still there (another buyer may have been faster);
   * an emptied listing is removed. False when the purchase lost the race.
   */
  async take(id: number, quantity: number): Promise<boolean> {
    const result = await db()
      .createQueryBuilder()
      .update(MarketListing)
      .set({ quantity: () => "quantity - :quantity" })
      .where("id = :id AND quantity >= :quantity AND expiresAt > :now", { id, quantity, now: new Date() })
      .execute();
    if (!result.affected) return false;
    await listings().delete({ id, quantity: 0 });
    return true;
  },

  /** Removes a listing still holding `quantity` items; false if it changed or is gone. */
  async removeUnchanged(id: number, quantity: number): Promise<boolean> {
    const result = await listings().delete({ id, quantity });
    return !!result.affected;
  },

  findExpired(now: Date, limit = 500): Promise<MarketListing[]> {
    return listings().find({ where: { expiresAt: LessThanOrEqual(now) }, take: limit });
  },

  /** Account purge: their listings go with the account. */
  async purgeSellers(characterIds: number[]): Promise<void> {
    if (characterIds.length) await listings().delete({ sellerId: In(characterIds) });
  },
};
