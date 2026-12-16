import { MOVE_MESSAGE, STREAM_MESSAGE, STREAM_READY_MESSAGE } from "../../domain/net/StreamProtocol.js";

/**
 * Message ids shared with Unity (MonsterTaming.Net.WorldProtocol). Keep in sync.
 * Hot-path messages use numeric ids and positional arrays to stay tiny.
 */
export const C2S = {
  /** [seq, target(0 tamer | 1 pet), xCm, yCm, zCm, rot(0-255), mode] — msgpack form (tools, tests). */
  Move: 1,
  /** Binary move (net/StreamProtocol.ts writeMove): what the game client sends. */
  MoveBytes: MOVE_MESSAGE,
  /** Start / resync the binary stream (no payload). */
  StreamReady: STREAM_READY_MESSAGE,
} as const;

/** Request/response (room.Request on the client). */
export const Req = {
  Profile: "profile",
  Summon: "summon",
  Recall: "recall",
  PetControl: "petControl",
  /**
   * { skillId, targetId?, dx?, dz?, x?, z?, auto? } - the basic attack or a skill slot of the summoned pet.
   * Follow mode: a target out of range (or auto: true with the basic attack) makes the pet walk there and
   * attack on its own ({ ok, queued: true }).
   */
  Cast: "cast",
  /** The pet (follow mode) stops its auto attack / pending order. */
  PetStop: "pet.stop",
  Capture: "capture",
  UseItem: "useItem",
  PartySwap: "party.swap",
  PartyDeposit: "party.deposit",
  PartyWithdraw: "party.withdraw",
  PetRename: "pet.rename",
  PetRelease: "pet.release",
  ItemToWarehouse: "inv.toWarehouse",
  ItemToBag: "inv.toBag",
  ItemDrop: "inv.drop",
  Heal: "heal",
  Portal: "portal",
  Chat: "chat",
  ShopBuy: "shop.buy",
  ShopSell: "shop.sell",
  TradeRequest: "trade.request",
  TradeRespond: "trade.respond",
  TradeOffer: "trade.offer",
  TradeConfirm: "trade.confirm",
  TradeCancel: "trade.cancel",
  /** { petUid, toSpeciesId } */
  PetEvolve: "pet.evolve",
  QuestAccept: "quest.accept",
  QuestAbandon: "quest.abandon",
  QuestTurnIn: "quest.turnIn",
  /** { npcId } — talk objectives */
  NpcTalk: "npc.talk",
  GroupInvite: "group.invite",
  GroupRespond: "group.respond",
  GroupLeave: "group.leave",
  GroupKick: "group.kick",
  /** Leader: { expMode?: equal|level|damage, lootMode?: killer|roundRobin|random|personal } */
  GroupSettings: "group.settings",
  DuelRequest: "duel.request",
  DuelRespond: "duel.respond",
  DuelForfeit: "duel.forfeit",
  FriendList: "friend.list",
  /** { name } */
  FriendRequest: "friend.request",
  /** { characterId, accept } */
  FriendRespond: "friend.respond",
  /** { characterId } */
  FriendRemove: "friend.remove",
  /** { name, text } — private message to an online player, any map */
  Whisper: "whisper",
  /** { name } — chat, whispers and invites of that player are hidden / refused. */
  Block: "block",
  /** { characterId } */
  Unblock: "unblock",
  BlockList: "block.list",
  /** { name, reason: spam|abuse|cheating|name|other, text } */
  Report: "report",
  /** Claims the next Monsterdex milestone. */
  DexClaim: "dex.claim",
  /** { petUid, itemId } — gives a held item from the bag (the previous one returns to the bag). */
  PetEquip: "pet.equip",
  /** { petUid } */
  PetUnequip: "pet.unequip",
  /** Your guild ({ guild: GuildView | null }) and the invites you received. */
  GuildInfo: "guild.info",
  /** { name, tag } — costs config.guild.createCost gold. */
  GuildCreate: "guild.create",
  /** { name } */
  GuildInvite: "guild.invite",
  /** { guildId, accept } */
  GuildRespond: "guild.respond",
  GuildLeave: "guild.leave",
  /** { characterId } */
  GuildKick: "guild.kick",
  /** Leader: { characterId, rank: officer|member } */
  GuildSetRank: "guild.rank",
  /** Leader: { characterId } */
  GuildTransfer: "guild.transfer",
  /** { text } */
  GuildMotd: "guild.motd",
  GuildDisband: "guild.disband",
  /**
   * Your newest mails ({ mails, unread }). A system mail has `key` + `args` (its text for the client to write in the
   * player's language, see MailTemplate); `subject` / `body` are the English fallback.
   */
  MailList: "mail.list",
  /** { id } — marks it read. */
  MailRead: "mail.read",
  /** { id } — takes the gold and items into the bag. */
  MailClaim: "mail.claim",
  /** { id } — only once the attachments were claimed. */
  MailDelete: "mail.delete",
  /** { to, subject, body, gold, items: [{ itemId, quantity }] } — costs config.mail.postage. */
  MailSend: "mail.send",
  /** { itemId? | query?, sort?: price|newest, page? } → { listings, page, more } */
  MarketSearch: "market.search",
  MarketMine: "market.mine",
  /** { itemId, quantity, unitPrice } — pays the listing fee. */
  MarketCreate: "market.create",
  /** { listingId, quantity? } */
  MarketBuy: "market.buy",
  /** { listingId } — unsold items come back by mail. */
  MarketCancel: "market.cancel",
  /** { id } — reward of a reached achievement. */
  AchievementClaim: "achievement.claim",
  /** → { available, streak, nextStreak, reward, nextResetAt } */
  DailyStatus: "daily.status",
  DailyClaim: "daily.claim",
  /** { emote } — one of config.emotes; replicated as an action in the stream. */
  Emote: "emote",
} as const;

export const S2C = {
  /**
   * Binary world stream (bytes): poses, actions, owner acks, and the combat events
   * below. The names are kept for the decoded forms (tests, tools):
   * Correction [target, x, y, z] cm · Cast { src, skill, x, z, dx, dz, speed, dist, target, delay }
   * · Hit [target, amount, crit, hpAfter, src, absorbed, eff, hit, hits, dot] · Healed [target, amount, hpAfter, src]
   * · Died [entity, killer, downed] · CaptureFx [target, success] · Status [target, src, status, on, stacks].
   */
  Stream: STREAM_MESSAGE,
  Correction: "corr",
  Cast: "fx",
  Hit: "hit",
  Healed: "healed",
  Died: "die",
  CaptureFx: "capt",
  Status: "status",
  /** { skills, emotes, actions, statuses } (string lists) once at join: what the stream's indexes mean. */
  NetDict: "net.dict",
  Exp: "exp",
  Loot: "loot",
  Profile: "profile",
  Chat: "chat",
  Kicked: "kicked",
  /** { mapId } — a Game Master moved your tamer to another map: leave this room and load that map. */
  Travel: "travel",
  /** { from, name } — someone wants to trade with you. */
  TradeRequested: "trade.req",
  /** TradeView (see systems/Trade.ts), after every change. */
  TradeState: "trade.state",
  /** { reason } — trade closed without exchange. */
  TradeEnded: "trade.end",
  /** { received } — the exchange happened. */
  TradeDone: "trade.done",
  /** { questId, objective, progress, count } */
  QuestProgress: "quest.progress",
  /** { from, name } */
  GroupInvited: "group.invited",
  /** { leaderId, members: [{ tamerId, name, level }] } or { members: [] } when you left. */
  GroupState: "group.state",
  /** { from, name } */
  DuelRequested: "duel.req",
  /** { opponentId, opponentName, state: countdown|fighting|ended, startsAt?, winnerId?, reason? } */
  DuelState: "duel.state",
  /** { kind: request|accepted|declined, name } */
  FriendEvent: "friend.event",
  /** { from, to, text } (also echoed to the sender) */
  Whisper: "whisper",
  /** { until (epoch ms, 0 = unmuted), reason } */
  Muted: "muted",
  /** { speciesId, caught, seenCount, caughtCount } — a new Monsterdex entry. */
  Dex: "dex",
  /** { kind: invited|joined|left|kicked|rank|motd|disbanded, guildId, name?, tag?, by?, rank?, motd? } */
  GuildEvent: "guild.event",
  /** { id, from, subject, key?, args? } when a mail arrives (key / args: a system mail's text), or { unread } after
   * joining. */
  MailNew: "mail.new",
  /** { id } — an achievement was reached (claim it with achievement.claim). */
  Achievement: "achievement",
} as const;

export const MoveMode = {
  Idle: 0,
  Walk: 1,
  Run: 2,
  Dash: 3,
  Glide: 4,
  Climb: 5,
  Air: 6,
  Swim: 7,
  /** Crouched walk: walk speed at most. */
  Crouch: 8,
} as const;
export type MoveMode = (typeof MoveMode)[keyof typeof MoveMode];
/** Highest valid MoveMode (the stream carries the mode in 4 bits: up to 15). */
export const MOVE_MODE_MAX = MoveMode.Crouch;

/** A request body as received: a plain object of unchecked fields (each handler validates what it reads). */
export type RequestPayload = Record<string, unknown>;

export interface Reply {
  ok: boolean;
  reason?: string;
  [key: string]: unknown;
}
export const ok = (extra: Record<string, unknown> = {}): Reply => ({ ok: true, ...extra });
export const fail = (reason: string): Reply => ({ ok: false, reason });
