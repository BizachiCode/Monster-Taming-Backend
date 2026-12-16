import type { World } from "../world.js";
import type { PlayerSession } from "../runtime.js";
import { S2C, fail, ok, type Reply } from "../protocol.js";
import type { QuestDef } from "../../../domain/catalog/types.js";
import { addExp } from "../../../domain/rules/ExpRules.js";

const str = (value: unknown, max = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

/**
 * Quests: accepted and turned in at NPCs (map npcs), progressed by server events
 * (defeating / capturing wild pets, talking to NPCs). Collect objectives are
 * checked and consumed at turn-in, so items stay usable meanwhile.
 */
export class QuestSystem {
  constructor(private readonly world: World) {}

  private npcInRange(session: PlayerSession, npcId: string) {
    const npc = this.world.map.def.npcs.find(npc => npc.id === npcId);
    if (!npc) return false;
    return (
      Math.hypot(npc.x - session.tamer.x, npc.z - session.tamer.z) <= npc.radius + this.world.cfg.combat.rangeTolerance
    );
  }

  private quest(id: unknown): QuestDef | undefined {
    return typeof id === "string" ? this.world.gd.quests.get(id) : undefined;
  }

  accept(session: PlayerSession, request: { questId?: unknown }): Reply {
    const quest = this.quest(request?.questId);
    if (!quest) return fail("UNKNOWN_QUEST");
    if (!this.npcInRange(session, quest.giverId)) return fail("OUT_OF_RANGE");
    const st = session.profile.quests.get(quest.id);
    if (st?.status === "active") return fail("QUEST_ACTIVE");
    if (st?.status === "completed" && !quest.repeatable) return fail("QUEST_DONE");
    if (session.profile.character.level < quest.minLevel) return fail("LEVEL_TOO_LOW");
    for (const pre of quest.prerequisites)
      if (session.profile.quests.get(pre)?.status !== "completed" && !session.profile.quests.get(pre)?.completions)
        return fail("PREREQUISITE");
    session.profile.quests.set(quest.id, {
      status: "active",
      progress: quest.objectives.map(() => 0),
      completions: st?.completions ?? 0,
    });
    session.profile.removedQuestIds.delete(quest.id);
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  abandon(session: PlayerSession, request: { questId?: unknown }): Reply {
    const quest = this.quest(request?.questId);
    const st = quest ? session.profile.quests.get(quest.id) : undefined;
    if (!quest || st?.status !== "active") return fail("NOT_ACTIVE");
    if (st.completions > 0) {
      st.status = "completed";
      st.progress = quest.objectives.map(() => 0);
    } else {
      session.profile.quests.delete(quest.id);
      session.profile.removedQuestIds.add(quest.id);
    }
    session.profile.markDirty();
    this.world.net.profileChanged(session);
    return ok();
  }

  /** Talk objectives of every active quest targeting this NPC. */
  talk(session: PlayerSession, request: { npcId?: unknown }): Reply {
    const npcId = str(request?.npcId);
    if (!npcId || !this.npcInRange(session, npcId)) return fail("OUT_OF_RANGE");
    this.progress(session, objective => objective.type === "talk" && objective.npcId === npcId);
    return ok();
  }

  turnIn(session: PlayerSession, request: { questId?: unknown }): Reply {
    const quest = this.quest(request?.questId);
    const st = quest ? session.profile.quests.get(quest.id) : undefined;
    if (!quest || st?.status !== "active") return fail("NOT_ACTIVE");
    const npc = quest.turnInId ?? quest.giverId;
    if (!this.npcInRange(session, npc)) return fail("OUT_OF_RANGE");
    const profile = session.profile;
    // Talking to the turn-in NPC counts as talking to it.
    quest.objectives.forEach((objective, i) => {
      if (objective.type === "talk" && objective.npcId === npc) st.progress[i] = objective.count;
    });
    for (let i = 0; i < quest.objectives.length; i++) {
      const objective = quest.objectives[i];
      const have = objective.type === "collect" ? profile.count("bag", objective.itemId!) : st.progress[i];
      if (have < objective.count) return fail("OBJECTIVES_INCOMPLETE");
    }
    // Reward items must fit after the collected items left the bag.
    const bag = new Map(profile.bag);
    for (const objective of quest.objectives)
      if (objective.type === "collect") {
        const left = (bag.get(objective.itemId!) ?? 0) - objective.count;
        if (left > 0) bag.set(objective.itemId!, left);
        else bag.delete(objective.itemId!);
      }
    for (const it of quest.rewards.items) bag.set(it.itemId, (bag.get(it.itemId) ?? 0) + it.quantity);
    let slots = 0;
    for (const [id, qty] of bag) slots += Math.ceil(qty / (this.world.gd.items.get(id)?.maxStacks ?? 99));
    if (slots > profile.character.inventorySlots) return fail("CONTAINER_FULL");

    for (const objective of quest.objectives)
      if (objective.type === "collect") profile.removeItem("bag", objective.itemId!, objective.count);
    for (const it of quest.rewards.items)
      profile.container("bag").set(it.itemId, profile.count("bag", it.itemId) + it.quantity);
    const character = profile.character;
    character.gold = Math.min(this.world.cfg.economy.maxGold, character.gold + quest.rewards.gold);
    const lv = { level: character.level, exp: character.exp };
    const ups = addExp(this.world.gd.config.tamer, lv, quest.rewards.tamerExp);
    character.level = lv.level;
    character.exp = lv.exp;
    if (ups > 0) session.tamer.net.level = character.level;
    st.status = "completed";
    st.completions++;
    st.progress = quest.objectives.map(() => 0);
    profile.markDirty();
    this.world.net.profileChanged(session);
    if (quest.rewards.items.length)
      this.world.events.emit("itemsGained", {
        s: session,
        items: quest.rewards.items.map(i => ({ itemId: i.itemId, quantity: i.quantity })),
        source: `quest:${quest.id}`,
      });
    if (ups > 0) this.world.events.emit("tamerLevelUp", { s: session, level: character.level });
    this.world.events.emit("questCompleted", { s: session, questId: quest.id });
    return ok({ rewards: quest.rewards, tamerLevel: character.level, saveNow: true });
  }

  onDefeated(session: PlayerSession, speciesId: number) {
    this.progress(
      session,
      objective => objective.type === "defeat" && (objective.speciesId === null || objective.speciesId === speciesId),
    );
  }

  onCaptured(session: PlayerSession, speciesId: number) {
    this.progress(
      session,
      objective => objective.type === "capture" && (objective.speciesId === null || objective.speciesId === speciesId),
    );
  }

  private progress(session: PlayerSession, match: (objective: QuestDef["objectives"][number]) => boolean) {
    let changed = false;
    for (const [questId, st] of session.profile.quests) {
      if (st.status !== "active") continue;
      const quest = this.world.gd.quests.get(questId);
      if (!quest) continue;
      quest.objectives.forEach((objective, i) => {
        if (!match(objective) || st.progress[i] >= objective.count) return;
        st.progress[i]++;
        changed = true;
        this.world.net.send(session, S2C.QuestProgress, {
          questId,
          objective: i,
          progress: st.progress[i],
          count: objective.count,
        });
      });
    }
    if (changed) {
      session.profile.markDirty();
      this.world.net.profileChanged(session);
    }
  }
}
