import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import { petDto, type PetDto, type PetModel, type PlayerProfile } from "../../../domain/player/PlayerProfile.js";
import { logger } from "../../../shared/logging/logger.js";

interface Offer {
  items: Map<string, number>;
  pets: string[];
  gold: number;
}

interface TradeSession {
  a: PlayerSession;
  b: PlayerSession;
  offers: Map<PlayerSession, Offer>;
  confirmed: Set<PlayerSession>;
  /** Bumped on every offer change: a confirmation is only valid for the version it saw. */
  version: number;
  committing: boolean;
}

export interface TradeSideView {
  items: { itemId: string; quantity: number }[];
  pets: PetDto[];
  gold: number;
  confirmed: boolean;
}
export interface TradeView {
  partnerId: string;
  partnerName: string;
  version: number;
  mine: TradeSideView;
  theirs: TradeSideView;
}

const emptyOffer = (): Offer => ({ items: new Map(), pets: [], gold: 0 });
const str = (value: unknown, max = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

/**
 * Player-to-player trade, two-phase:
 *   request → respond(accept) → offer (both sides, any number of times) → confirm (both, same version)
 * The exchange is validated again at commit time (ownership, capacity, gold cap) and
 * both profiles are written in ONE database transaction, so an item or pet can never
 * exist on both sides or vanish from both.
 */
export class TradeSystem {
  private readonly sessions = new Map<PlayerSession, TradeSession>();
  /** target → (requester → expires at). */
  private readonly requests = new Map<PlayerSession, Map<PlayerSession, number>>();

  constructor(private readonly world: World) {}

  private get cfg() {
    return this.world.cfg.trade;
  }

  isTrading(session: PlayerSession) {
    return this.sessions.has(session);
  }

  private sessionByTamer(id: unknown): PlayerSession | undefined {
    if (typeof id !== "string") return undefined;
    for (const session of this.world.sessions.values()) if (session.tamer.id === id) return session;
    return undefined;
  }

  private inRange(session: PlayerSession, other: PlayerSession) {
    return Math.hypot(session.tamer.x - other.tamer.x, session.tamer.z - other.tamer.z) <= this.cfg.maxDistance;
  }

  /* ------------------------------ handshake ------------------------------ */

  request(session: PlayerSession, request: { targetId?: unknown }): Reply {
    const t = this.sessionByTamer(request?.targetId);
    if (!t || t === session) return fail("INVALID_TARGET");
    if (this.isTrading(session) || this.isTrading(t)) return fail("ALREADY_TRADING");
    if (t.profile.blocked.has(session.profile.character.id)) return fail("REQUEST_REFUSED");
    if (!this.inRange(session, t)) return fail("OUT_OF_RANGE");
    let pending = this.requests.get(t);
    if (!pending) this.requests.set(t, (pending = new Map()));
    pending.set(session, this.world.now() + this.cfg.requestSeconds * 1000);
    this.world.net.send(t, S2C.TradeRequested, { from: session.tamer.id, name: session.profile.character.name });
    return ok();
  }

  respond(session: PlayerSession, request: { fromId?: unknown; accept?: unknown }): Reply {
    const from = this.sessionByTamer(request?.fromId);
    const pending = this.requests.get(session);
    const expires = from ? pending?.get(from) : undefined;
    if (!from || expires === undefined || expires < this.world.now()) return fail("NO_REQUEST");
    pending!.delete(from);
    if (request?.accept !== true) {
      this.world.net.send(from, S2C.TradeEnded, { reason: "DECLINED" });
      return ok();
    }
    if (this.isTrading(session) || this.isTrading(from)) return fail("ALREADY_TRADING");
    if (!this.inRange(session, from)) return fail("OUT_OF_RANGE");
    const t: TradeSession = {
      a: from,
      b: session,
      offers: new Map([
        [from, emptyOffer()],
        [session, emptyOffer()],
      ]),
      confirmed: new Set(),
      version: 1,
      committing: false,
    };
    this.sessions.set(from, t);
    this.sessions.set(session, t);
    this.pushState(t);
    return ok();
  }

  /* -------------------------------- offers -------------------------------- */

  offer(session: PlayerSession, request: { items?: unknown; pets?: unknown; gold?: unknown }): Reply {
    const t = this.sessions.get(session);
    if (!t) return fail("NOT_TRADING");
    if (t.committing) return fail("TRADE_COMMITTING");
    const parsed = this.parseOffer(session, request);
    if (typeof parsed === "string") return fail(parsed);
    t.offers.set(session, parsed);
    t.confirmed.clear();
    t.version++;
    this.pushState(t);
    return ok({ version: t.version });
  }

  private parseOffer(
    session: PlayerSession,
    request: { items?: unknown; pets?: unknown; gold?: unknown },
  ): Offer | string {
    const gd = this.world.gd;
    const offer = emptyOffer();
    const items = Array.isArray(request?.items) ? request.items : [];
    const pets = Array.isArray(request?.pets) ? request.pets : [];
    if (items.length > this.cfg.maxItemStacks || pets.length > this.cfg.maxPets) return "TOO_MANY";
    for (const raw of items) {
      const entry = raw as { itemId?: unknown; quantity?: unknown } | null;
      const itemId = str(entry?.itemId);
      const qty = entry?.quantity;
      if (!itemId || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1) return "INVALID";
      const def = gd.items.get(itemId);
      if (!def) return "UNKNOWN_ITEM";
      if (!def.tradeable) return "NOT_TRADEABLE";
      const total = (offer.items.get(itemId) ?? 0) + qty;
      if (session.profile.count("bag", itemId) < total) return "NO_ITEM";
      offer.items.set(itemId, total);
    }
    for (const raw of pets) {
      const uid = str(raw);
      const pet = uid ? session.profile.pets.get(uid) : undefined;
      if (!pet) return "UNKNOWN_PET";
      if (offer.pets.includes(pet.id)) return "INVALID";
      if (session.pet?.model.id === pet.id) return "RECALL_FIRST";
      offer.pets.push(pet.id);
    }
    const partyLeft = session.profile.party().filter(pet => !offer.pets.includes(pet.id)).length;
    if (
      offer.pets.length > 0 &&
      partyLeft < 1 &&
      session.profile.storage().filter(pet => !offer.pets.includes(pet.id)).length === 0
    )
      return "LAST_PET";
    const gold = request?.gold === undefined ? 0 : request.gold;
    if (!Number.isInteger(gold) || (gold as number) < 0) return "INVALID";
    if ((gold as number) > session.profile.character.gold) return "NOT_ENOUGH_GOLD";
    offer.gold = gold as number;
    return offer;
  }

  confirm(session: PlayerSession, request: { version?: unknown }): Reply | Promise<Reply> {
    const t = this.sessions.get(session);
    if (!t) return fail("NOT_TRADING");
    if (t.committing) return fail("TRADE_COMMITTING");
    if (request?.version !== t.version) return fail("OFFER_CHANGED");
    t.confirmed.add(session);
    if (t.confirmed.size < 2) {
      this.pushState(t);
      return ok();
    }
    return this.commit(t);
  }

  cancel(session: PlayerSession, reason = "CANCELLED"): Reply {
    const t = this.sessions.get(session);
    if (!t) return fail("NOT_TRADING");
    if (t.committing) return fail("TRADE_COMMITTING");
    this.end(t, reason);
    return ok();
  }

  /* -------------------------------- commit -------------------------------- */

  private async commit(t: TradeSession): Promise<Reply> {
    const { a: traderA, b: traderB } = t;
    const oa = t.offers.get(traderA)!;
    const ob = t.offers.get(traderB)!;
    // Re-validate against the current profiles (items may have been used meanwhile).
    const err = this.check(traderA, oa, ob) ?? this.check(traderB, ob, oa);
    if (err) {
      t.confirmed.clear();
      t.version++;
      this.pushState(t);
      return fail(err);
    }
    t.committing = true;
    traderA.profile.tradeLocked = traderB.profile.tradeLocked = true;
    const receivedA = this.transfer(traderB, traderA, ob);
    const receivedB = this.transfer(traderA, traderB, oa);
    // Memory is the source of truth. The two sides are only ever written together:
    // the periodic flush skips locked profiles, and a failed write is retried as a pair.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.world.net.saveTogether([traderA.profile, traderB.profile]);
        break;
      } catch (error) {
        if (attempt >= 5) {
          logger.error("trade save failed 5 times; the next flushes retry each side", error);
          break;
        }
        logger.warn(`trade save failed (attempt ${attempt}), retrying`, error);
        await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
      }
    }
    traderA.profile.tradeLocked = traderB.profile.tradeLocked = false;
    this.sessions.delete(traderA);
    this.sessions.delete(traderB);
    this.world.net.send(traderA, S2C.TradeDone, { received: receivedA });
    this.world.net.send(traderB, S2C.TradeDone, { received: receivedB });
    this.world.net.profileChanged(traderA);
    this.world.net.profileChanged(traderB);
    return ok({ done: true });
  }

  /** Can `s` give `give` and receive `get`? */
  private check(session: PlayerSession, give: Offer, get: Offer): string | null {
    const gd = this.world.gd;
    const profile = session.profile;
    for (const [id, quantity] of give.items) if (profile.count("bag", id) < quantity) return "NO_ITEM";
    for (const uid of give.pets) {
      if (!profile.pets.has(uid)) return "UNKNOWN_PET";
      if (session.pet?.model.id === uid) return "RECALL_FIRST";
    }
    if (profile.character.gold < give.gold) return "NOT_ENOUGH_GOLD";
    if (profile.character.gold - give.gold + get.gold > this.world.cfg.economy.maxGold) return "GOLD_CAP";

    // Bag capacity after the swap.
    const bag = new Map(profile.bag);
    for (const [id, quantity] of give.items) {
      const left = (bag.get(id) ?? 0) - quantity;
      if (left > 0) bag.set(id, left);
      else bag.delete(id);
    }
    for (const [id, quantity] of get.items) bag.set(id, (bag.get(id) ?? 0) + quantity);
    let slots = 0;
    for (const [id, quantity] of bag) slots += Math.ceil(quantity / (gd.items.get(id)?.maxStacks ?? 99));
    if (slots > profile.character.inventorySlots) return "CONTAINER_FULL";

    // Pet capacity after the swap.
    const cfg = this.world.cfg.pets;
    const remaining = [...profile.pets.values()].filter(x => !give.pets.includes(x.id)).length;
    if (remaining + get.pets.length > cfg.maxPartySlots + cfg.maxStorageSlots) return "STORAGE_FULL";
    return null;
  }

  /** Moves the offer of `from` into `to`. Returns what `to` received (for the client). */
  private transfer(from: PlayerSession, to: PlayerSession, offer: Offer) {
    const gd = this.world.gd;
    for (const [id, quantity] of offer.items) {
      from.profile.removeItem("bag", id, quantity);
      to.profile.container("bag").set(id, to.profile.count("bag", id) + quantity);
    }
    from.profile.character.gold -= offer.gold;
    to.profile.character.gold += offer.gold;
    const pets: PetDto[] = [];
    for (const uid of offer.pets) {
      const pet = from.profile.pets.get(uid)!;
      from.profile.removePet(uid);
      placePet(to.profile, pet, this.world.cfg.pets.maxPartySlots);
      this.world.dex.caught(to, pet.speciesId);
      pets.push(petDto(gd, pet));
    }
    from.profile.markDirty();
    to.profile.markDirty();
    return { items: [...offer.items].map(([itemId, quantity]) => ({ itemId, quantity })), pets, gold: offer.gold };
  }

  /* ------------------------------ lifecycle ------------------------------ */

  /** Called every tick: drops trades whose players walked apart or left. */
  tick() {
    const now = this.world.now();
    for (const [target, pending] of this.requests) {
      for (const [from, exp] of pending)
        if (exp < now || !this.world.sessions.has(from.client.sessionId)) pending.delete(from);
      if (!pending.size || !this.world.sessions.has(target.client.sessionId)) this.requests.delete(target);
    }
    for (const t of new Set(this.sessions.values())) {
      if (t.committing) continue;
      if (!this.inRange(t.a, t.b)) this.end(t, "OUT_OF_RANGE");
    }
  }

  onLeave(session: PlayerSession) {
    this.requests.delete(session);
    const t = this.sessions.get(session);
    if (t && !t.committing) this.end(t, "PARTNER_LEFT");
  }

  private end(t: TradeSession, reason: string) {
    this.sessions.delete(t.a);
    this.sessions.delete(t.b);
    for (const session of [t.a, t.b])
      if (this.world.sessions.has(session.client.sessionId)) this.world.net.send(session, S2C.TradeEnded, { reason });
  }

  private pushState(t: TradeSession) {
    for (const [me, other] of [
      [t.a, t.b],
      [t.b, t.a],
    ] as const) {
      const view: TradeView = {
        partnerId: other.tamer.id,
        partnerName: other.profile.character.name,
        version: t.version,
        mine: this.side(me, t),
        theirs: this.side(other, t),
      };
      this.world.net.send(me, S2C.TradeState, view);
    }
  }

  private side(session: PlayerSession, t: TradeSession): TradeSideView {
    const offer = t.offers.get(session)!;
    return {
      items: [...offer.items].map(([itemId, quantity]) => ({ itemId, quantity })),
      pets: offer.pets
        .map(uid => session.profile.pets.get(uid))
        .filter((pet): pet is PetModel => !!pet)
        .map(pet => petDto(this.world.gd, pet)),
      gold: offer.gold,
      confirmed: t.confirmed.has(session),
    };
  }
}

/** Puts a received pet in the first free party slot, else in storage. */
function placePet(profile: PlayerProfile, pet: PetModel, maxParty: number) {
  const party = profile.party();
  const used = new Set((party.length < maxParty ? party : profile.storage()).map(pet => pet.slot));
  pet.location = party.length < maxParty ? "party" : "storage";
  let slot = 0;
  while (used.has(slot)) slot++;
  pet.slot = slot;
  profile.pets.set(pet.id, pet);
  profile.removedPetIds.delete(pet.id);
  profile.markDirty();
}
