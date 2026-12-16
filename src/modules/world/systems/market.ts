import { AppError } from "../../../shared/errors/app-error.js";
import { insertSystemMail, notifyMail, systemMailText, systemNotice } from "../../mail/mail.service.js";
import { MarketRepository } from "../../market/market.repository.js";
import { cancelListing, listingFee, listingView, returnMail, saleProceeds } from "../../market/market.service.js";
import { fail, ok, type Reply } from "../protocol.js";
import type { PlayerSession } from "../runtime.js";
import type { World } from "../world.js";

const PAGE = 20;
const MAX_PAGE = 1000;
const MAX_SEARCHED_ITEMS = 200;
const QUERY_MAX = 40;
const HOUR_MS = 3_600_000;

interface MarketSearchRequest {
  itemId?: unknown;
  query?: unknown;
  sort?: unknown;
  page?: unknown;
}

/**
 * Player market: list a bag stack at a unit price (listing fee up front), search
 * by item or name, buy all or part of a listing, cancel your own. The seller's
 * gold (minus the sale tax) and unsold items arrive by mail, so sellers need not
 * be online. Every exchange is one database transaction with the buyer's save,
 * and the listing's quantity only goes down through a conditional update.
 */
export class MarketSystem {
  private readonly busy = new WeakSet<PlayerSession>();

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.market;
  }

  private async exclusive(session: PlayerSession, work: () => Promise<Reply>): Promise<Reply> {
    if (this.busy.has(session)) return fail("BUSY");
    this.busy.add(session);
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) return fail(error.code);
      throw error;
    } finally {
      this.busy.delete(session);
    }
  }

  /** Item ids a search covers: one item, the items whose id or name contains the query, or every item. */
  private searchedItems(request: MarketSearchRequest): string[] | undefined {
    if (typeof request?.itemId === "string" && request.itemId) return [request.itemId];
    if (typeof request?.query !== "string" || !request.query.trim()) return undefined;
    const query = request.query.trim().toLowerCase().slice(0, QUERY_MAX);
    return [...this.world.gd.items.values()]
      .filter(item => item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query))
      .map(item => item.id)
      .slice(0, MAX_SEARCHED_ITEMS);
  }

  async search(session: PlayerSession, request: MarketSearchRequest): Promise<Reply> {
    const itemIds = this.searchedItems(request);
    if (itemIds && !itemIds.length) return ok({ listings: [], page: 0, more: false });
    const page = Math.max(0, Math.min(MAX_PAGE, Math.floor(Number(request?.page ?? 0)) || 0));
    const rows = await MarketRepository.search({
      itemIds,
      sort: request?.sort === "newest" ? "newest" : "price",
      page,
      pageSize: PAGE,
    });
    const me = session.profile.character.id;
    return ok({ listings: rows.slice(0, PAGE).map(row => listingView(row, me)), page, more: rows.length > PAGE });
  }

  async mine(session: PlayerSession): Promise<Reply> {
    const me = session.profile.character.id;
    const rows = await MarketRepository.listOf(me);
    return ok({ listings: rows.map(row => listingView(row, me)) });
  }

  /** { itemId, quantity, unitPrice } from the bag. */
  create(session: PlayerSession, request: { itemId?: unknown; quantity?: unknown; unitPrice?: unknown }) {
    return this.exclusive(session, async () => {
      const cfg = this.cfg;
      const profile = session.profile;
      const character = profile.character;
      if (character.level < cfg.minLevel) return fail("LEVEL_TOO_LOW");
      const itemId = typeof request?.itemId === "string" ? request.itemId : "";
      const def = this.world.gd.items.get(itemId);
      const quantity = Number(request?.quantity);
      const unitPrice = Number(request?.unitPrice);
      const validNumbers =
        Number.isSafeInteger(quantity) && quantity > 0 && Number.isSafeInteger(unitPrice) && unitPrice > 0;
      if (!def || !validNumbers) return fail("INVALID");
      if (!def.tradeable) return fail("NOT_TRADEABLE");
      const total = quantity * unitPrice;
      if (total > this.world.cfg.economy.maxGold) return fail("PRICE_TOO_HIGH");
      const fee = listingFee(total);
      const missing = () =>
        profile.count("bag", itemId) < quantity ? "NO_ITEM" : character.gold < fee ? "NOT_ENOUGH_GOLD" : null;
      const before = missing();
      if (before) return fail(before);
      if ((await MarketRepository.countOf(character.id)) >= cfg.maxListingsPerPlayer) return fail("LISTING_LIMIT");
      // Again after the await: the bag or gold may have changed meanwhile.
      const after = missing();
      if (after) return fail(after);

      profile.removeItem("bag", itemId, quantity);
      character.gold -= fee;
      let id = 0;
      try {
        await this.world.net.saveTogether([profile], async () => {
          id = await MarketRepository.insert({
            sellerId: character.id,
            sellerName: character.name,
            itemId,
            quantity,
            unitPrice,
            expiresAt: new Date(Date.now() + cfg.durationHours * HOUR_MS),
          });
        });
      } catch (error) {
        profile.container("bag").set(itemId, profile.count("bag", itemId) + quantity);
        character.gold += fee;
        profile.markDirty();
        throw error;
      }
      this.world.net.profileChanged(session);
      return ok({ id, fee, gold: character.gold });
    });
  }

  /** { listingId, quantity } — all of it when quantity is left out. */
  buy(session: PlayerSession, request: { listingId?: unknown; quantity?: unknown }) {
    return this.exclusive(session, async () => {
      const catalog = this.world.gd;
      const profile = session.profile;
      const character = profile.character;
      const id = Number(request?.listingId);
      const listing = Number.isInteger(id) && id > 0 ? await MarketRepository.findById(id) : null;
      if (!listing || listing.expiresAt <= new Date()) return fail("LISTING_NOT_FOUND");
      if (listing.sellerId === character.id) return fail("OWN_LISTING");
      const quantity = request?.quantity === undefined ? listing.quantity : Number(request.quantity);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) return fail("INVALID");
      if (quantity > listing.quantity) return fail("NOT_ENOUGH_LEFT");
      const cost = quantity * listing.unitPrice;
      if (character.gold < cost) return fail("NOT_ENOUGH_GOLD");
      if (!catalog.items.has(listing.itemId)) return fail("LISTING_NOT_FOUND");
      if (!profile.canAdd(catalog, "bag", listing.itemId, quantity)) return fail("CONTAINER_FULL");

      character.gold -= cost;
      profile.container("bag").set(listing.itemId, profile.count("bag", listing.itemId) + quantity);
      profile.markDirty();
      const proceeds = saleProceeds(cost);
      const soldMail = {
        ...systemMailText("market_sold", {
          itemId: listing.itemId,
          quantity,
          buyer: character.name,
          cost,
          proceeds,
        }),
        gold: proceeds,
      };
      let mailId = 0;
      try {
        await this.world.net.saveTogether([profile], async () => {
          if (!(await MarketRepository.take(listing.id, quantity))) throw new AppError("NOT_ENOUGH_LEFT");
          mailId = await insertSystemMail(listing.sellerId, soldMail);
        });
      } catch (error) {
        character.gold += cost;
        profile.removeItem("bag", listing.itemId, quantity);
        profile.markDirty();
        throw error;
      }
      this.world.net.profileChanged(session);
      await notifyMail(listing.sellerId, systemNotice(mailId, soldMail));
      return ok({ itemId: listing.itemId, quantity, cost, gold: character.gold });
    });
  }

  /** Your own listing only; what is left comes back by mail. */
  cancel(session: PlayerSession, request: { listingId?: unknown }) {
    return this.exclusive(session, async () => {
      const id = Number(request?.listingId);
      const me = session.profile.character.id;
      const listing = Number.isInteger(id) && id > 0 ? await MarketRepository.findOwned(id, me) : null;
      if (!listing) return fail("LISTING_NOT_FOUND");
      const mailId = await cancelListing(listing);
      if (!mailId) return fail("LISTING_NOT_FOUND");
      await notifyMail(listing.sellerId, systemNotice(mailId, returnMail(listing, "cancelled")));
      return ok({ mailId });
    });
  }
}
