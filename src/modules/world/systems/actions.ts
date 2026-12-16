import { Rules } from "../../../domain/rules/RuleHooks.js";
import { ActionId } from "../../../domain/net/StreamProtocol.js";
import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import type { ItemContainer } from "../../../domain/player/PlayerProfile.js";
import { fail, ok, type Reply } from "../protocol.js";
import { statsOf } from "../../../domain/catalog/traits.js";
import { itemCooldownGroup, itemRestore } from "../../../domain/rules/ItemRules.js";
import { petDto, type PetModel } from "../../../domain/player/PlayerProfile.js";
import { isNameBanned } from "../../../domain/chat/ChatFilter.js";

const str = (value: unknown, max = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
const int = (value: unknown, min: number, max: number) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : null;

/** Strips control chars and rich-text tags (TMP) so players can't inject markup. */

/**
 * Discrete player actions. Every function validates its input, the player's
 * ownership and the world rules, mutates the profile, and returns a Reply.
 */
export class ActionSystem {
  constructor(private readonly world: World) {}

  private get gd() {
    return this.world.gd;
  }

  /* ------------------------------ capture ------------------------------ */

  capture(session: PlayerSession, request: { targetId?: unknown; itemId?: unknown }): Reply {
    const targetId = str(request?.targetId);
    const itemId = str(request?.itemId);
    if (!targetId || !itemId) return fail("INVALID");
    const item = this.gd.items.get(itemId);
    if (!item || item.type !== "Capture") return fail("NOT_A_CAPTURE_ITEM");
    if (session.profile.count("bag", itemId) < 1) return fail("NO_ITEM");
    const t = this.world.fighter(targetId);
    if (!t || t.kind !== "wild") return fail("INVALID_TARGET");
    if (!t.species.catchable) return fail("NOT_CATCHABLE");
    const captureCfg = this.world.cfg.capture;
    // Downed (defeated, still on the ground) pets can be captured; living ones only when downedOnly is off.
    const downed = this.world.wild.isDowned(t);
    if (t.dead && !downed) return fail("INVALID_TARGET");
    if (!t.dead && captureCfg.downedOnly) return fail("NOT_DOWNED");
    if (
      downed &&
      captureCfg.downedReserved &&
      t.downedFor &&
      t.downedFor !== session &&
      !this.world.group.sameGroup(t.downedFor, session)
    )
      return fail("NOT_YOUR_CATCH");
    const dist = Math.hypot(t.x - session.tamer.x, t.z - session.tamer.z);
    if (dist > this.world.cfg.capture.maxDistance + this.world.cfg.combat.rangeTolerance) return fail("OUT_OF_RANGE");
    const cfgPets = this.world.cfg.pets;
    if (
      session.profile.party().length >= cfgPets.maxPartySlots &&
      session.profile.storage().length >= cfgPets.maxStorageSlots
    )
      return fail("STORAGE_FULL");

    session.profile.removeItem("bag", itemId, 1);
    this.world.dex.seen(session, t.species.id);
    // A downed pet counts as beaten down to 0 HP.
    const chance = Rules.captureChance(
      this.world.cfg,
      t.species.rarity,
      downed ? 0 : t.hp,
      t.stats.maxHp,
      t.level,
      item.captureRate,
    );
    const success = this.world.rng() < chance;
    this.world.setAction(session.tamer, ActionId.Throw);
    this.world.emitCapture(t, success);

    if (!success) {
      if (session.pet && !t.dead) this.world.wild.onDamaged(t, session.pet);
      this.world.net.profileChanged(session);
      this.world.events.emit("captureFailed", { s: session, wild: t, chance });
      return ok({ success: false, chance: Math.round(chance * 1000) / 1000 });
    }
    const hpRatio = downed ? captureCfg.downedCaptureHp : t.hp / t.stats.maxHp;
    const pet = session.profile.addPet(this.gd, t.species.id, t.level, this.world.map.id, t.ind, hpRatio);
    this.world.wild.removeCorpse(t, this.world.now());
    session.profile.character.statCaptures++;
    this.world.dex.caught(session, t.species.id);
    this.world.quests.onCaptured(session, t.species.id);
    this.world.net.profileChanged(session);
    this.world.events.emit("captured", { s: session, wild: t, pet });
    return ok({
      success: true,
      chance: Math.round(chance * 1000) / 1000,
      pet: pet ? petDto(this.gd, pet) : null,
      saveNow: true,
    });
  }

  /* ------------------------------- items ------------------------------- */

  useItem(session: PlayerSession, request: { itemId?: unknown; petUid?: unknown }): Reply {
    const itemId = str(request?.itemId);
    const petUid = str(request?.petUid);
    if (!itemId || !petUid) return fail("INVALID");
    const item = this.gd.items.get(itemId);
    if (!item) return fail("UNKNOWN_ITEM");
    if (session.profile.count("bag", itemId) < 1) return fail("NO_ITEM");
    const model = session.profile.pets.get(petUid);
    if (!model) return fail("UNKNOWN_PET");
    const species = this.gd.species.get(model.speciesId);
    if (!species) return fail("UNKNOWN_SPECIES");
    const st = statsOf(this.gd, species, model.level, model);
    const live = session.pet && session.pet.model.id === petUid ? session.pet : null;
    const hp = live ? live.hp : model.hp;
    const mp = live ? live.mp : model.mp;
    // Cooldown shared by the item's group (potions, ethers... each their own by default).
    const now = this.world.now();
    const group = itemCooldownGroup(item);
    const readyAt = session.itemCooldowns?.get(group) ?? 0;
    if (readyAt > now) return fail("ITEM_COOLDOWN");
    // Some items only work out of combat (the pet out hit or was hit a moment ago).
    if (!item.inCombat && live && this.world.inCombat(session, now)) return fail("IN_COMBAT");

    let nhp = hp;
    let nmp = mp;
    switch (item.type) {
      case "Heal":
        if (hp <= 0) return fail("PET_FAINTED");
        if (hp >= st.maxHp) return fail("ALREADY_FULL");
        nhp = Math.min(st.maxHp, hp + itemRestore(item, st.maxHp));
        break;
      case "Mana":
        if (hp <= 0) return fail("PET_FAINTED");
        if (mp >= st.maxMp) return fail("ALREADY_FULL");
        nmp = Math.min(st.maxMp, mp + itemRestore(item, st.maxMp));
        break;
      case "Revive":
        if (hp > 0) return fail("NOT_FAINTED");
        nhp = Math.max(1, Math.round(st.maxHp * Math.min(1, item.power || 0.5)));
        break;
      default:
        return fail("NOT_USABLE");
    }
    session.profile.removeItem("bag", itemId, 1);
    if (item.cooldown > 0) (session.itemCooldowns ??= new Map()).set(group, now + item.cooldown * 1000);
    model.hp = Math.round(nhp);
    model.mp = Math.round(nmp);
    if (live) {
      live.hp = nhp;
      live.mp = nmp;
      this.world.syncVitals(live);
    }
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    this.world.events.emit("itemUsed", { s: session, itemId, pet: model });
    return ok({ hp: model.hp, mp: model.mp, cooldown: item.cooldown, group });
  }

  moveItem(session: PlayerSession, from: ItemContainer, request: { itemId?: unknown; quantity?: unknown }): Reply {
    const itemId = str(request?.itemId);
    const qty = int(request?.quantity, 1, 1_000_000);
    if (!itemId || !qty) return fail("INVALID");
    const to: ItemContainer = from === "bag" ? "warehouse" : "bag";
    if (session.profile.count(from, itemId) < qty) return fail("NO_ITEM");
    if (!session.profile.canAdd(this.gd, to, itemId, qty)) return fail("CONTAINER_FULL");
    session.profile.removeItem(from, itemId, qty);
    session.profile.addItem(this.gd, to, itemId, qty);
    this.world.net.profileChanged(session);
    return ok();
  }

  dropItem(session: PlayerSession, request: { itemId?: unknown; quantity?: unknown; container?: unknown }): Reply {
    const itemId = str(request?.itemId);
    const qty = int(request?.quantity, 1, 1_000_000);
    const container: ItemContainer = request?.container === "warehouse" ? "warehouse" : "bag";
    if (!itemId || !qty) return fail("INVALID");
    if (!session.profile.removeItem(container, itemId, qty)) return fail("NO_ITEM");
    this.world.net.profileChanged(session);
    return ok();
  }

  /* ------------------------------- party ------------------------------- */

  partySwap(session: PlayerSession, request: { a?: unknown; b?: unknown }): Reply {
    const max = this.world.cfg.pets.maxPartySlots - 1;
    const slotA = int(request?.a, 0, max);
    const slotB = int(request?.b, 0, max);
    if (slotA === null || slotB === null || slotA === slotB) return fail("INVALID");
    const party = session.profile.party();
    const pa = party.find(pet => pet.slot === slotA);
    const pb = party.find(pet => pet.slot === slotB);
    if (!pa && !pb) return fail("EMPTY_SLOTS");
    if (pa) pa.slot = slotB;
    if (pb) pb.slot = slotA;
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  deposit(session: PlayerSession, request: { petUid?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet || pet.location !== "party") return fail("UNKNOWN_PET");
    if (session.profile.party().length <= 1) return fail("LAST_PARTY_PET");
    const storage = session.profile.storage();
    if (storage.length >= this.world.cfg.pets.maxStorageSlots) return fail("STORAGE_FULL");
    if (session.pet?.model.id === uid) this.world.recall(session);
    const used = new Set(storage.map(x => x.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    pet.location = "storage";
    pet.slot = slot;
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  withdraw(session: PlayerSession, request: { petUid?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet || pet.location !== "storage") return fail("UNKNOWN_PET");
    const party = session.profile.party();
    if (party.length >= this.world.cfg.pets.maxPartySlots) return fail("PARTY_FULL");
    const used = new Set(party.map(x => x.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    pet.location = "party";
    pet.slot = slot;
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  rename(session: PlayerSession, request: { petUid?: unknown; name?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet) return fail("UNKNOWN_PET");
    if (
      typeof request?.name !== "string" ||
      !new RegExp(`^[\\p{L}\\p{N} _-]{0,${this.world.cfg.names.petMax}}$`, "u").test(request.name) ||
      isNameBanned(request.name, this.world.cfg.chat)
    )
      return fail("INVALID_NAME");
    pet.nickname = request.name.trim();
    if (session.pet?.model.id === uid) session.pet.net.name = pet.nickname;
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  release(session: PlayerSession, request: { petUid?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet) return fail("UNKNOWN_PET");
    if (pet.location === "party" && session.profile.party().length <= 1) return fail("LAST_PARTY_PET");
    if (pet.heldItemId) return fail("UNEQUIP_FIRST");
    if (session.pet?.model.id === uid) this.world.recall(session);
    session.profile.removePet(pet.id);
    this.world.net.profileChanged(session);
    return ok({ saveNow: true });
  }

  /* ------------------------------ held items ------------------------------ */

  /** Gives a held item from the bag to a pet; the one it held goes back to the bag. */
  equip(session: PlayerSession, request: { petUid?: unknown; itemId?: unknown }): Reply {
    const uid = str(request?.petUid);
    const itemId = str(request?.itemId);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet) return fail("UNKNOWN_PET");
    const item = itemId ? this.gd.items.get(itemId) : undefined;
    if (!item || item.type !== "Held" || !item.held) return fail("NOT_A_HELD_ITEM");
    if (pet.heldItemId === itemId) return ok({ pet: petDto(this.gd, pet) });
    if (session.profile.count("bag", itemId!) < 1) return fail("NO_ITEM");
    session.profile.removeItem("bag", itemId!, 1);
    if (pet.heldItemId && !session.profile.addItem(this.gd, "bag", pet.heldItemId, 1)) {
      session.profile.addItem(this.gd, "bag", itemId!, 1);
      return fail("CONTAINER_FULL");
    }
    pet.heldItemId = itemId!;
    return this.afterHeldChange(session, pet);
  }

  unequip(session: PlayerSession, request: { petUid?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet) return fail("UNKNOWN_PET");
    if (!pet.heldItemId) return fail("NOT_EQUIPPED");
    if (!session.profile.addItem(this.gd, "bag", pet.heldItemId, 1)) return fail("CONTAINER_FULL");
    pet.heldItemId = null;
    return this.afterHeldChange(session, pet);
  }

  private afterHeldChange(session: PlayerSession, pet: PetModel): Reply {
    const sp = this.gd.species.get(pet.speciesId);
    if (sp) {
      const st = statsOf(this.gd, sp, pet.level, pet);
      pet.hp = Math.min(pet.hp, st.maxHp);
      const live = session.pet?.model === pet ? session.pet : null;
      if (live) {
        live.stats = st;
        live.hp = Math.min(live.hp, st.maxHp);
        live.net.maxHp = st.maxHp;
        this.world.syncVitals(live);
      }
    }
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok({ pet: petDto(this.gd, pet) });
  }

  /**
   * Evolves a pet into one of its species' evolutions: level reached, item consumed
   * when required. Keeps level/exp, scales HP/MP by the new maximums.
   */
  evolve(session: PlayerSession, request: { petUid?: unknown; toSpeciesId?: unknown }): Reply {
    const uid = str(request?.petUid);
    const pet = uid ? session.profile.pets.get(uid) : undefined;
    if (!pet) return fail("UNKNOWN_PET");
    const from = this.gd.species.get(pet.speciesId);
    const evo = from?.evolutions.find(evolution => evolution.toSpeciesId === request?.toSpeciesId);
    if (!from || !evo) return fail("CANNOT_EVOLVE");
    if (pet.level < evo.level) return fail("LEVEL_TOO_LOW");
    if (evo.itemId && session.profile.count("bag", evo.itemId) < 1) return fail("NO_ITEM");
    const to = this.gd.species.get(evo.toSpeciesId)!;
    if (evo.itemId) session.profile.removeItem("bag", evo.itemId, 1);
    const oldSt = statsOf(this.gd, from, pet.level, pet);
    const newSt = statsOf(this.gd, to, pet.level, pet);
    pet.hp = pet.hp <= 0 ? 0 : Math.max(1, Math.round((pet.hp / oldSt.maxHp) * newSt.maxHp));
    pet.mp = Math.round((pet.mp / Math.max(1, oldSt.maxMp)) * newSt.maxMp);
    pet.speciesId = to.id;
    this.world.dex.caught(session, to.id);
    const live = session.pet?.model.id === uid ? session.pet : null;
    if (live) {
      live.species = to;
      live.stats = newSt;
      live.hp = pet.hp;
      live.mp = pet.mp;
      live.net.speciesId = to.id;
      live.net.maxHp = newSt.maxHp;
      live.net.maxMp = newSt.maxMp;
      this.world.syncVitals(live);
    }
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    this.world.events.emit("evolved", { s: session, pet, fromSpeciesId: from.id, toSpeciesId: to.id });
    return ok({ pet: petDto(this.gd, pet), saveNow: true });
  }

  /* --------------------------- world objects --------------------------- */

  heal(session: PlayerSession, request: { healerId?: unknown }): Reply {
    const id = str(request?.healerId);
    const healer = this.world.map.def.healers.find(x => x.id === id);
    if (!healer) return fail("UNKNOWN_HEALER");
    if (
      Math.hypot(healer.x - session.tamer.x, healer.z - session.tamer.z) >
      healer.radius + this.world.cfg.combat.rangeTolerance
    )
      return fail("OUT_OF_RANGE");
    for (const pet of session.profile.party()) {
      const sp = this.gd.species.get(pet.speciesId);
      if (!sp) continue;
      const st = statsOf(this.gd, sp, pet.level, pet);
      pet.hp = st.maxHp;
      pet.mp = st.maxMp;
    }
    if (session.pet) {
      session.pet.hp = session.pet.stats.maxHp;
      session.pet.mp = session.pet.stats.maxMp;
      this.world.syncVitals(session.pet);
    }
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    this.world.events.emit("healed", { s: session, healerId: healer.id });
    return ok();
  }

  portal(session: PlayerSession, request: { portalId?: unknown }): Reply {
    const id = str(request?.portalId);
    const portal = this.world.map.def.portals.find(x => x.id === id);
    if (!portal) return fail("UNKNOWN_PORTAL");
    if (
      Math.hypot(portal.x - session.tamer.x, portal.z - session.tamer.z) >
      portal.radius + this.world.cfg.combat.rangeTolerance
    )
      return fail("OUT_OF_RANGE");
    const target = this.gd.maps.get(portal.targetMap);
    if (!target) return fail("UNKNOWN_MAP");
    const character = session.profile.character;
    const sp = target.spawnPoint(portal.targetSpawn);
    character.mapId = target.id;
    character.posX = sp.x;
    character.posY = sp.y;
    character.posZ = sp.z;
    character.rotY = sp.rot;
    character.pendingSpawnId = null;
    session.transferring = true;
    session.profile.markDirty();
    return ok({ mapId: target.id, saveNow: true });
  }

  /* ------------------------------- shops ------------------------------- */

  private shopAt(session: PlayerSession, shopId: unknown) {
    const shop = this.world.map.def.shops.find(x => x.id === shopId);
    if (!shop) return { error: "UNKNOWN_SHOP" as const };
    if (
      Math.hypot(shop.x - session.tamer.x, shop.z - session.tamer.z) >
      shop.radius + this.world.cfg.combat.rangeTolerance
    )
      return { error: "OUT_OF_RANGE" as const };
    return { shop };
  }

  shopBuy(session: PlayerSession, request: { shopId?: unknown; itemId?: unknown; quantity?: unknown }): Reply {
    const lookup = this.shopAt(session, request?.shopId);
    if ("error" in lookup) return fail(lookup.error!);
    const itemId = str(request?.itemId);
    const qty = int(request?.quantity, 1, 999);
    if (!itemId || !qty) return fail("INVALID");
    const entry = lookup.shop.items.find(x => x.itemId === itemId);
    const item = this.gd.items.get(itemId);
    if (!entry || !item) return fail("NOT_SOLD_HERE");
    const total = (entry.price || item.price) * qty;
    const character = session.profile.character;
    if (total <= 0) return fail("NOT_SOLD_HERE");
    if (character.gold < total) return fail("NOT_ENOUGH_GOLD");
    if (!session.profile.canAdd(this.gd, "bag", itemId, qty)) return fail("CONTAINER_FULL");
    character.gold -= total;
    session.profile.addItem(this.gd, "bag", itemId, qty);
    this.world.net.profileChanged(session);
    const shopId = lookup.shop.id;
    this.world.events.emit("shopBought", { s: session, shopId, itemId, quantity: qty, gold: total });
    return ok({ gold: character.gold, spent: total });
  }

  shopSell(session: PlayerSession, request: { shopId?: unknown; itemId?: unknown; quantity?: unknown }): Reply {
    const lookup = this.shopAt(session, request?.shopId);
    if ("error" in lookup) return fail(lookup.error!);
    if (!lookup.shop.buys) return fail("SHOP_DOES_NOT_BUY");
    const itemId = str(request?.itemId);
    const qty = int(request?.quantity, 1, 1_000_000);
    if (!itemId || !qty) return fail("INVALID");
    const item = this.gd.items.get(itemId);
    if (!item || item.price <= 0) return fail("CANNOT_SELL");
    if (session.profile.count("bag", itemId) < qty) return fail("NO_ITEM");
    const eco = this.world.cfg.economy;
    const earned = Math.floor(item.price * eco.sellRate) * qty;
    const character = session.profile.character;
    session.profile.removeItem("bag", itemId, qty);
    character.gold = Math.min(eco.maxGold, character.gold + earned);
    this.world.net.profileChanged(session);
    const shopId = lookup.shop.id;
    this.world.events.emit("shopSold", { s: session, shopId, itemId, quantity: qty, gold: earned });
    return ok({ gold: character.gold, earned });
  }
}
