import { STATUS_CONTROLS } from "../rules/EffectRules.js";
import { z } from "zod";

/**
 * Shape of the files exported from Unity (Tools > MonsterTaming > Backend > Export Game Data).
 * The same DTOs are built in C# by GameDataBuilder for the offline backend, so
 * online and offline always run on identical numbers.
 */

export const ExpCurve = z.enum(["Linear", "Exponential", "Quadratic"]);
export type ExpCurve = z.infer<typeof ExpCurve>;

export const Rarity = z.enum(["Common", "Uncommon", "Rare", "Epic", "Legendary"]);
export type Rarity = z.infer<typeof Rarity>;

export const WildBehavior = z.enum(["Aggressive", "Allied", "Normal"]);
export type WildBehavior = z.infer<typeof WildBehavior>;

export const ItemType = z.enum(["None", "Capture", "Heal", "Revive", "Mana", "Held"]);

/** Stats a nature, an IV or a held item can change. */
export const TraitStat = z.enum(["maxHp", "damage", "defense", "moveSpeed"]);
export type TraitStat = z.infer<typeof TraitStat>;

export const NatureDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  /** Raised by pets.natureModifier (null = neutral). */
  up: TraitStat.nullable().default(null),
  down: TraitStat.nullable().default(null),
});
export type NatureDef = z.infer<typeof NatureDef>;

export type ItemType = z.infer<typeof ItemType>;

const LevelCurve = z.object({
  maxLevel: z.number().int().min(1),
  initialExp: z.number().int().min(0),
  finalExp: z.number().int().min(0),
  calculationMethod: ExpCurve.default("Linear"),
  expPerLevel: z.array(z.number().int().min(0)).default([]),
});
export type LevelCurve = z.infer<typeof LevelCurve>;

export const Stats = z.object({
  BaseHP: z.number().default(100),
  BaseHPRegen: z.number().default(0),
  /** Percent (0..100) of the damage its hits deal to hit points that heals it, on top of its passives' lifesteal. */
  BaseHPLeech: z.number().default(0),
  BaseMP: z.number().default(50),
  BaseMPRegen: z.number().default(1),
  BaseDamage: z.number().default(10),
  BaseAttackSpeed: z.number().default(1),
  BaseCooldownReduction: z.number().default(0),
  BaseCriticalRate: z.number().default(0.05),
  BaseCriticalDamageMultiplier: z.number().default(150),
  BaseDefense: z.number().default(5),
  BaseMoveSpeed: z.number().default(4),
});
export type Stats = z.infer<typeof Stats>;

export const FEATURE_NAMES = [
  "capture",
  "evolution",
  "petRelease",
  "itemDrop",
  "shops",
  "quests",
  "chat",
  "whispers",
  "trade",
  "groups",
  "duels",
  "friends",
  "manualPetControl",
  "dex",
  "leaderboards",
  "heldItems",
  "guilds",
  "mail",
  "market",
  "achievements",
  "daily",
] as const;
export type FeatureName = (typeof FEATURE_NAMES)[number];
const FEATURE_DEFAULTS = Object.fromEntries(FEATURE_NAMES.map(feature => [feature, true])) as Record<
  FeatureName,
  boolean
>;
const Features = z.object(
  Object.fromEntries(FEATURE_NAMES.map(feature => [feature, z.boolean().default(true)])) as Record<
    FeatureName,
    z.ZodDefault<z.ZodBoolean>
  >,
);

export const ExpShareMode = z.enum(["equal", "level", "damage"]);
export type ExpShareMode = z.infer<typeof ExpShareMode>;
export const LootMode = z.enum(["killer", "roundRobin", "random", "personal"]);
export type LootMode = z.infer<typeof LootMode>;

/** Tamer stats an achievement can track (ProgressRules.statValue). */
export const ACHIEVEMENT_STATS = [
  "level",
  "captures",
  "defeats",
  "duelWins",
  "dexSeen",
  "dexCaught",
  "questsCompleted",
] as const;
export const AchievementStat = z.enum(ACHIEVEMENT_STATS);
export type AchievementStat = z.infer<typeof AchievementStat>;

export const GUILD_RANKS = ["leader", "officer", "member"] as const;
export const GuildRankName = z.enum(GUILD_RANKS);

export const CHAT_CHANNELS = ["local", "global", "trade", "group", "guild"] as const;
export type ChatChannelName = (typeof CHAT_CHANNELS)[number];
const ChatChannel = z.object({
  enabled: z.boolean().default(true),
  /** Tamer level needed to talk in it (keeps fresh spam accounts out of global). */
  minLevel: z.number().int().min(1).default(1),
  minIntervalSeconds: z.number().min(0).default(1),
});

export const GameConfig = z.object({
  tamer: LevelCurve,
  inventory: z.object({
    /** Bag slots of a new tamer. */
    initialSlots: z.number().int().min(1).default(20),
    /** Most bag slots a tamer can reach through bag upgrades (world.rewards.addBagSlots). */
    maxSlots: z.number().int().min(1).default(60),
  }),
  warehouse: z.object({ initialSlots: z.number().int().min(1).default(30) }),
  /** Recovery items (potions, ethers, revives). */
  items: z
    .object({
      /** Players may turn on auto potions: the client uses recovery items when the pet's HP / MP drops below the
       * player's thresholds (the usual rules apply: cooldowns, in combat...). false hides the option. */
      autoUse: z.boolean().default(true),
    })
    .default({ autoUse: true }),
  pets: z.object({
    maxPartySlots: z.number().int().min(1).max(12).default(6),
    maxStorageSlots: z.number().int().min(0).default(200),
    followingDistance: z.number().default(2.5),
    maxTamerDistance: z.number().default(30),
    /** How a summoned pet walks beside its tamer (FollowRules). */
    follow: z
      .object({
        /** Slot angles (degrees from the tamer's facing, + = right), tried in order. */
        slotAngles: z.array(z.number()).min(1).default([130, -130, 180]),
        /** Extra speed (m/s) per metre the pet is away from its slot. */
        gain: z.number().min(0).default(2.5),
        /** Speed change (m/s²). */
        acceleration: z.number().positive().default(18),
        /** Turning while moving (degrees/s). */
        turnSpeed: z.number().positive().default(540),
        /** How fast the slot swings round when the tamer turns (degrees/s). */
        slotTurnSpeed: z.number().positive().default(200),
        /** Sets off when this far (m) from its slot... */
        startGap: z.number().min(0).default(1),
        /** ...and settles within this distance (m) once the tamer stands still. */
        settleGap: z.number().min(0).default(0.3),
      })
      .default({
        slotAngles: [130, -130, 180],
        gain: 2.5,
        acceleration: 18,
        turnSpeed: 540,
        slotTurnSpeed: 200,
        startGap: 1,
        settleGap: 0.3,
      }),
    /** Natures rolled for new pets (empty = every pet is neutral). */
    natures: z.array(NatureDef).default([]),
    /** A nature raises one stat and lowers another by this fraction. */
    natureModifier: z.number().min(0).max(0.5).default(0.1),
    /** An IV of 31 adds this fraction to hp / damage / defense (IVs are 0..31). */
    ivMaxBonus: z.number().min(0).max(1).default(0.1),
    /** Chance that a new pet (wild spawn, starter) is shiny. */
    shinyChance: z
      .number()
      .min(0)
      .max(1)
      .default(1 / 512),
  }),
  movement: z.object({
    walkSpeed: z.number().default(3),
    runSpeed: z.number().default(6),
    dashSpeed: z.number().default(9),
    dashDuration: z.number().default(0.5),
    dashCooldown: z.number().default(1),
    glideSpeed: z.number().default(8),
    climbSpeed: z.number().default(3),
    swimSpeed: z.number().default(2.5),
    /** Highest a jump lifts the feet (m): the server caps airborne climbs at this. */
    jumpHeight: z.number().min(0).default(1.4),
    /** Constant sink speed of the glider (m/s): a glider never climbs. */
    glideFallSpeed: z.number().min(0).default(2),
    /** Multiplier over the allowed speed before a move is clamped (network jitter). */
    speedTolerance: z.number().min(1).default(1.2),
    /** Seconds of movement a client may "bank" (lag spikes) before it is clamped. */
    maxBurstSeconds: z.number().min(0.05).default(0.6),
    /** Max vertical units per second (jump, glide fall, climb). */
    maxVerticalSpeed: z.number().default(25),
    /** A body this close (m) under the top of what blocks a cell still counts as above it (feet resting on it). */
    wallTopTolerance: z.number().min(0).default(0.3),
    /** A body inside a blocked cell (stood on a rock, an inexact top) may step this far (m) to get out of it. */
    wallEscapeDistance: z.number().min(0).default(0.75),
  }),
  combat: z.object({
    elementStrongMultiplier: z.number().default(1.5),
    elementWeakMultiplier: z.number().default(0.5),
    defenseConstant: z.number().min(1).default(100),
    minDamage: z.number().int().min(0).default(1),
    globalCooldown: z.number().min(0).default(0.25),
    /** Extra metres accepted over a skill's range (latency). */
    rangeTolerance: z.number().min(0).default(1.5),
    /** Seconds a fainted wild pet stays on the ground before despawning. */
    corpseSeconds: z.number().min(0).default(3),
    /** Fraction of the defeated wild pet's exp yield granted to the tamer. */
    tamerExpShare: z.number().min(0).default(0.5),
    /** After a stun ends, the target cannot be stunned again for this long. */
    stunImmunitySeconds: z.number().min(0).default(2),
    /** Most status effects one fighter can carry (the oldest is dropped). */
    maxEffects: z.number().int().min(1).max(16).default(8),
    /** Basic attack (skill id) of the species that have none of their own. null = they have no basic attack. */
    defaultBasicAttack: z.string().nullable().default(null),
    /**
     * Active skill slots of a pet: the first N skills (category "skill") its species has unlocked at its level
     * (the client shows up to 10). The species' other skills wait for a slot.
     */
    maxSkillSlots: z.number().int().min(1).max(10).default(3),
    /** Passive skills a pet can carry: the first N passives its species has unlocked at its level. */
    maxPassiveSlots: z.number().int().min(0).max(10).default(3),
    /** A tamer's pet regenerates out of combat once nothing hit it (and it hit nothing) for this long (s). */
    regenDelay: z.number().min(0).max(60).default(5),
    /** Out of combat, a tamer's pet heals at least this fraction of its max HP per second. */
    outOfCombatRegen: z.number().min(0).max(1).default(0.01),
    /** Out of combat, a tamer's pet recovers at least this fraction of its max MP per second (0 = its own MP regen). */
    outOfCombatMpRegen: z.number().min(0).max(1).default(0),
    /** A pet ordered to attack (follow mode) gives up when its target is this far beyond the skill's range. */
    engageGiveUpDistance: z.number().min(0).default(25),
    /** How fast fighters turn to face their target between attacks (degrees/s). */
    turnSpeed: z.number().positive().default(540),
    /** A tamer's pet that fought (cast at or was hit by an enemy) keeps facing it this long (s) when standing. */
    awarenessSeconds: z.number().min(0).default(4),
    /**
     * Players may change pets while theirs is in combat (it hit or was hit within regenDelay). false: the next pet
     * comes out only once the fight is over (or after a faint, see swapAfterFaint).
     */
    swapInCombat: z.boolean().default(true),
    /** Seconds after a pet change made in combat before the next one (0 = none). */
    swapCooldown: z.number().min(0).max(600).default(0),
    /** After the pet faints, the next one may come out at once (ignores swapInCombat and swapCooldown). */
    swapAfterFaint: z.boolean().default(true),
    /**
     * Exp of a defeated wild pet among the tamer's pets: "active" = all to the pet out, "equal" = shared by every pet
     * that fought it (hit it or was hit by it), "damage" = by the damage each one dealt.
     */
    expSplit: z.enum(["active", "equal", "damage"]).default("equal"),
    /** Pets that fainted during the fight still get their share (false: it goes to the others). */
    expFainted: z.boolean().default(false),
  }),
  capture: z.object({
    rarityRates: z.record(Rarity, z.number().min(0)).default({
      Common: 1,
      Uncommon: 0.75,
      Rare: 0.45,
      Epic: 0.2,
      Legendary: 0.05,
    }),
    levelPenaltyPerLevel: z.number().min(0).default(0.01),
    minChance: z.number().min(0).max(1).default(0.01),
    /** Highest chance of any capture item, except a master orb (captureRate >= MASTER_CAPTURE_RATE): it always
     * catches. */
    maxChance: z.number().min(0).max(1).default(0.95),
    maxDistance: z.number().min(0).default(12),
    /**
     * Chance that a defeated wild pet stays down, ready to be captured, when its species has no chance of its
     * own (PetData > Capture > Downed Chance).
     */
    downedChance: z.number().min(0).max(1).default(0.3),
    /** Seconds a downed wild pet stays on the ground. */
    downedSeconds: z.number().min(1).max(120).default(12),
    /** Only downed wild pets can be captured. false: living wild pets too (chance by their HP). */
    downedOnly: z.boolean().default(true),
    /** HP fraction a pet captured while down joins the party with. */
    downedCaptureHp: z.number().min(0.01).max(1).default(0.5),
    /** A downed pet can only be captured by the group that defeated it (nobody steals the catch). */
    downedReserved: z.boolean().default(true),
  }),
  aoi: z.object({
    /** Size (metres) of an interest-management cell. */
    cellSize: z.number().min(4).default(32),
    /** How many cells around the player's cell are visible (1 = 3x3). */
    viewCells: z.number().int().min(1).max(4).default(1),
    /**
     * Stream level of detail: entities closer than lodNear (metres) update every
     * patch, up to lodFar every `lodMidEvery` patches, beyond every `lodFarEvery`.
     */
    lodNear: z.number().min(0).default(24),
    lodFar: z.number().min(0).default(48),
    lodMidEvery: z.number().int().min(1).max(8).default(2),
    lodFarEvery: z.number().int().min(1).max(16).default(4),
  }),
  chat: z.object({
    maxLength: z.number().int().min(1).default(140),
    /** Whispers (private messages). Channels have their own interval. */
    minIntervalSeconds: z.number().min(0).default(1),
    channels: z
      .object({
        local: ChatChannel.default({ enabled: true, minLevel: 1, minIntervalSeconds: 1 }),
        global: ChatChannel.default({ enabled: true, minLevel: 5, minIntervalSeconds: 10 }),
        trade: ChatChannel.default({ enabled: true, minLevel: 3, minIntervalSeconds: 15 }),
        group: ChatChannel.default({ enabled: true, minLevel: 1, minIntervalSeconds: 0.5 }),
        guild: ChatChannel.default({ enabled: true, minLevel: 1, minIntervalSeconds: 0.5 }),
      })
      .default({
        local: { enabled: true, minLevel: 1, minIntervalSeconds: 1 },
        global: { enabled: true, minLevel: 5, minIntervalSeconds: 10 },
        trade: { enabled: true, minLevel: 3, minIntervalSeconds: 15 },
        group: { enabled: true, minLevel: 1, minIntervalSeconds: 0.5 },
        guild: { enabled: true, minLevel: 1, minIntervalSeconds: 0.5 },
      }),
    /** Masked in every message and refused in names (case-insensitive). */
    bannedWords: z.array(z.string()).default([]),
    /** Links are replaced by ***. */
    blockLinks: z.boolean().default(true),
    maxBlocked: z.number().int().min(0).default(100),
    /** Reports a player can file per 10 minutes. */
    reportsPer10Min: z.number().int().min(0).default(5),
  }),
  economy: z
    .object({
      /** Fraction of an item's price paid back when selling it to a shop. */
      sellRate: z.number().min(0).max(1).default(0.5),
      maxGold: z.number().int().positive().default(999_999_999),
      /** Gold of a defeated wild pet is goldYield * level * random(1 ± goldVariance). */
      goldVariance: z.number().min(0).max(1).default(0.2),
      /** Event knobs: every drop chance, wild gold and exp are multiplied by these. */
      dropRateMultiplier: z.number().min(0).max(100).default(1),
      goldMultiplier: z.number().min(0).max(100).default(1),
      expMultiplier: z.number().min(0).max(100).default(1),
    })
    .default({
      sellRate: 0.5,
      maxGold: 999_999_999,
      goldVariance: 0.2,
      dropRateMultiplier: 1,
      goldMultiplier: 1,
      expMultiplier: 1,
    }),
  trade: z
    .object({
      /** Both tamers must stay this close while trading. */
      maxDistance: z.number().min(1).default(10),
      maxItemStacks: z.number().int().min(0).default(8),
      maxPets: z.number().int().min(0).default(3),
      /** Seconds an unanswered trade request stays valid. */
      requestSeconds: z.number().min(1).default(30),
    })
    .default({ maxDistance: 10, maxItemStacks: 8, maxPets: 3, requestSeconds: 30 }),
  group: z
    .object({
      maxMembers: z.number().int().min(2).max(8).default(4),
      /** Members within this distance of a defeated wild pet share its rewards. */
      shareRadius: z.number().min(1).default(40),
      /** Extra total exp per additional sharing member (0.1 = +10%). */
      expBonusPerMember: z.number().min(0).default(0.1),
      inviteSeconds: z.number().min(1).default(30),
      /** How exp is split: equal parts, by pet level, or by damage dealt to the wild pet. */
      expMode: ExpShareMode.default("equal"),
      allowedExpModes: z.array(ExpShareMode).default(["equal", "level", "damage"]),
      /** Extra weight of the member who landed the final blow (0.2 = +20%). */
      killerBonus: z.number().min(0).max(5).default(0),
      /** Members more than this many levels below the group's highest tamer get no exp (anti-carry). 0 = off. */
      maxLevelGap: z.number().int().min(0).default(0),
      /** split: wild gold divided like exp. each: every sharing member gets it all. */
      goldMode: z.enum(["split", "each"]).default("split"),
      /**
       * killer: all to the final blow. roundRobin: items rotate. random: each item to a random member.
       * personal: everyone rolls their own drops.
       */
      lootMode: LootMode.default("killer"),
      allowedLootModes: z.array(LootMode).default(["killer", "roundRobin", "random", "personal"]),
    })
    .default({
      maxMembers: 4,
      shareRadius: 40,
      expBonusPerMember: 0.1,
      inviteSeconds: 30,
      expMode: "equal",
      allowedExpModes: ["equal", "level", "damage"],
      killerBonus: 0,
      maxLevelGap: 0,
      goldMode: "split",
      lootMode: "killer",
      allowedLootModes: ["killer", "roundRobin", "random", "personal"],
    }),
  guild: z
    .object({
      /** Gold paid to found a guild, and the founder's minimum tamer level. */
      createCost: z.number().int().min(0).default(1000),
      minLevelToCreate: z.number().int().min(1).default(5),
      maxMembers: z.number().int().min(2).max(500).default(50),
      /** Hours an unanswered invite stays valid. */
      inviteHours: z.number().min(0.01).default(48),
      /** Lowest rank allowed to do each thing (the leader can always). */
      permissions: z
        .object({
          invite: GuildRankName.default("officer"),
          kick: GuildRankName.default("officer"),
          motd: GuildRankName.default("officer"),
        })
        .default({ invite: "officer", kick: "officer", motd: "officer" }),
    })
    .default({
      createCost: 1000,
      minLevelToCreate: 5,
      maxMembers: 50,
      inviteHours: 48,
      permissions: { invite: "officer", kick: "officer", motd: "officer" },
    }),
  mail: z
    .object({
      /** Gold paid per mail sent (on top of the gold attached). */
      postage: z.number().int().min(0).default(10),
      /** Item stacks per mail. */
      maxAttachments: z.number().int().min(0).max(20).default(5),
      /** Tamer level needed to send mail (slows down spam bots). */
      minLevelToSend: z.number().int().min(1).default(3),
      sendIntervalSeconds: z.number().min(0).default(10),
      /** Unclaimed mail expires; player mail with attachments then goes back to the sender. */
      expireDays: z.number().min(0.001).default(30),
      /** Mails a mailbox holds before player mail is refused (system mail always arrives). */
      mailboxSize: z.number().int().min(1).default(100),
      /** Loot that does not fit in the bag is mailed instead of lost. */
      lootOverflow: z.boolean().default(true),
    })
    .default({
      postage: 10,
      maxAttachments: 5,
      minLevelToSend: 3,
      sendIntervalSeconds: 10,
      expireDays: 30,
      mailboxSize: 100,
      lootOverflow: true,
    }),
  market: z
    .object({
      /** Paid when listing, of the total asking price (kept even if it does not sell). */
      listingFeeRate: z.number().min(0).max(1).default(0.02),
      minListingFee: z.number().int().min(0).default(1),
      /** Taken from the seller's proceeds (gold sink). */
      saleTaxRate: z.number().min(0).max(1).default(0.05),
      maxListingsPerPlayer: z.number().int().min(1).default(10),
      /** Hours a listing stays up; unsold items come back by mail. */
      durationHours: z.number().min(0.01).default(48),
      minLevel: z.number().int().min(1).default(5),
    })
    .default({
      listingFeeRate: 0.02,
      minListingFee: 1,
      saleTaxRate: 0.05,
      maxListingsPerPlayer: 10,
      durationHours: 48,
      minLevel: 5,
    }),
  duel: z
    .object({
      countdownSeconds: z.number().min(0).default(3),
      maxSeconds: z.number().min(10).default(180),
      /** Duelists farther apart than this end the duel in a draw (OUT_OF_RANGE); a request needs them within half
       * of it. */
      maxDistance: z.number().min(5).default(40),
      requestSeconds: z.number().min(1).default(30),
    })
    .default({ countdownSeconds: 3, maxSeconds: 180, maxDistance: 40, requestSeconds: 30 }),
  /**
   * Systems each game can switch off. A disabled system answers FEATURE_DISABLED to
   * every request (server and offline) and the client hides its UI (FeatureGate).
   */
  features: Features.default(FEATURE_DEFAULTS),
  /** Monsterdex rewards: claimed in order once enough species were caught. */
  dex: z
    .object({
      milestones: z
        .array(
          z.object({
            caught: z.number().int().min(1),
            gold: z.number().int().min(0).default(0),
            items: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
          }),
        )
        .default([]),
    })
    .default({ milestones: [] }),
  /** Name rules (letters / digits; guild names may have spaces inside). */
  names: z
    .object({
      characterMin: z.number().int().min(1).max(24).default(3),
      characterMax: z.number().int().min(1).max(24).default(16),
      petMax: z.number().int().min(1).max(24).default(16),
      guildMin: z.number().int().min(2).max(24).default(3),
      guildMax: z.number().int().min(2).max(24).default(24),
      guildTagMin: z.number().int().min(1).max(5).default(2),
      guildTagMax: z.number().int().min(1).max(5).default(5),
    })
    .default({
      characterMin: 3,
      characterMax: 16,
      petMax: 16,
      guildMin: 3,
      guildMax: 24,
      guildTagMin: 2,
      guildTagMax: 5,
    }),
  social: z
    .object({
      maxFriends: z.number().int().min(0).default(100),
    })
    .default({ maxFriends: 100 }),
  /** Wild pet AI pacing and spawn hibernation. */
  wild: z
    .object({
      /** Decisions (roam, aggro, chase target) every this many ms. */
      thinkMs: z.number().int().min(50).default(250),
      /** How often spawn spots check for tamers nearby. */
      activationCheckMs: z.number().int().min(100).default(1000),
      /** A spot with no tamer around for this long despawns its pets. */
      hibernateDespawnSeconds: z.number().min(1).default(60),
      /** Wild pets' HP against the same species and level as a tamer's pet (0.5 = half): farming pace. */
      hpMultiplier: z.number().positive().default(1),
      /** Wild pets' damage against a tamer's pet of the same species and level. */
      damageMultiplier: z.number().positive().default(1),
      /**
       * Extra seconds a wild pet winds up before its skills go off (added to the skill's cast time): the zone or
       * line shows on the ground meanwhile, so players can step out of it.
       */
      skillWindup: z.number().min(0).max(3).default(0),
      /** Wild pets' skill cooldowns are multiplied by this (2 = they use their skills half as often). */
      skillCooldownMultiplier: z.number().min(0.1).max(10).default(1),
      /** Wild pets' basic attack speed is multiplied by this (0.8 = 20 % slower). */
      attackSpeedMultiplier: z.number().min(0.1).max(10).default(1),
      /** Out of combat (combat.regenDelay), a wild pet heals at least this fraction of its max HP per second. */
      outOfCombatRegen: z.number().min(0).max(1).default(0.01),
      /**
       * Extra seconds a wild pet winds up its basic attack (added to its cast time, shown on the ground): players can
       * step away from a melee swing, brawl style.
       */
      basicWindup: z.number().min(0).max(2).default(0),
      /** Wild pets' defense against a tamer's pet of the same species and level. */
      defenseMultiplier: z.number().positive().default(1),
      /** Wild pets' move speed against a tamer's pet of the same species and level. */
      moveSpeedMultiplier: z.number().positive().default(1),
    })
    .prefault({}),
  /**
   * Settings of each module (src/world/WorldModule.ts), by module name; free-form.
   * `enabled: false` turns a module off.
   */
  modules: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  /**
   * The game's own one-shot animations (fishing, digging, opening a chest…): a module
   * plays one with world.setCustomAction(body, name, param) and every client around
   * gets it in the stream, timed like casts (onAction with this name as key).
   */
  actions: z.array(z.string().min(1).max(24)).max(12).default([]),
  /** Emotes a tamer can play (Req.Emote); the client maps each name to an animation. */
  emotes: z.array(z.string().min(1).max(24)).max(4000).default([]),
  /** Goals reached through the tamer's stats; each pays out once when claimed. */
  achievements: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().default(""),
        description: z.string().default(""),
        stat: AchievementStat,
        target: z.number().int().min(1),
        gold: z.number().int().min(0).default(0),
        items: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
      }),
    )
    .default([]),
  /** Login reward once per day; rewards[i] is day i+1 of the streak (the list loops). */
  daily: z
    .object({
      /** Hour (UTC) when a new day starts. */
      resetHourUtc: z.number().int().min(0).max(23).default(0),
      /** Missing a day starts the streak over (false: it just pauses). */
      breakStreakOnMiss: z.boolean().default(true),
      rewards: z
        .array(
          z.object({
            gold: z.number().int().min(0).default(0),
            items: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
          }),
        )
        .default([]),
    })
    .default({ resetHourUtc: 0, breakStreakOnMiss: true, rewards: [] }),
});
export type GameConfig = z.infer<typeof GameConfig>;

export const ElementDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  strengths: z.array(z.string()).default([]),
  weaknesses: z.array(z.string()).default([]),
});
export type ElementDef = z.infer<typeof ElementDef>;

/**
 * A buff or debuff (see EffectRules for how each field works). New statuses are data only: give them an id
 * and use it in a skill effect.
 */
export const StatusDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  kind: z.enum(["buff", "debuff"]).default("debuff"),
  /** Change per point of magnitude: { damage: 1 } = damage x (1 + magnitude); negative = reduction (-90 % at most). */
  stats: z
    .object({
      damage: z.number().optional(),
      defense: z.number().optional(),
      moveSpeed: z.number().optional(),
      attackSpeed: z.number().optional(),
      critRate: z.number().optional(),
      cooldownReduction: z.number().optional(),
    })
    .default({}),
  periodic: z.enum(["none", "damage", "heal"]).default("none"),
  tickSeconds: z.number().min(0.25).max(10).default(1),
  control: z.enum(STATUS_CONTROLS).default("none"),
  shield: z.boolean().default(false),
  stacking: z.enum(["refresh", "stack"]).default("refresh"),
  maxStacks: z.number().int().min(1).max(10).default(1),
  immunitySeconds: z.number().min(0).max(60).nullable().default(null),
  removable: z.boolean().default(true),
});
export type StatusDef = z.infer<typeof StatusDef>;

/**
 * Effect of a skill: a status id (statuses) applied for `duration` seconds, an instant effect:
 * knockback (magnitude = metres), cleanse (removes debuffs) or dispel (removes buffs), or the id of an effect a game
 * module registered (registerEffect: it runs first, so a status of the same id is only its carrier).
 * magnitude by status: stat changes = fraction (0.3 = 30 %), damage over time = caster damage fraction per
 * tick, heal over time = max HP fraction per tick, shield = caster max HP fraction.
 */
export const SkillEffectDef = z.object({
  type: z.string().min(1),
  chance: z.number().min(0).max(1).default(1),
  duration: z.number().min(0).max(60).default(3),
  magnitude: z.number().min(0).default(0),
  target: z.enum(["target", "self"]).default("target"),
  /** Multi-hit skills: rolled on every hit that lands (false: once, on the first hit that lands). */
  everyHit: z.boolean().default(false),
});
export type SkillEffectDef = z.infer<typeof SkillEffectDef>;

/**
 * Stats a passive skill adds while its pet has it unlocked. Fractions like a held item (0.1 = +10 %, summed with
 * the held item and the other passives); critRate / cooldownReduction add points; hpRegen heals this fraction of
 * the max HP every second, in combat too.
 */
export const PassiveStatsDef = z.object({
  maxHp: z.number().min(-0.9).max(5).default(0),
  maxMp: z.number().min(-0.9).max(5).default(0),
  damage: z.number().min(-0.9).max(5).default(0),
  defense: z.number().min(-0.9).max(5).default(0),
  moveSpeed: z.number().min(-0.9).max(5).default(0),
  attackSpeed: z.number().min(-0.9).max(5).default(0),
  critRate: z.number().min(-1).max(1).default(0),
  cooldownReduction: z.number().min(-0.8).max(0.8).default(0),
  hpRegen: z.number().min(0).max(0.2).default(0),
});
export type PassiveStatsDef = z.infer<typeof PassiveStatsDef>;

/**
 * Something a passive does when its pet fights:
 *   hit    - one of its damage hits lands on an enemy (effect target "target" = that enemy);
 *   struck - an enemy's damage hit lands on it ("target" = the attacker);
 *   kill   - it defeats an enemy (only "self" effects);
 *   lowHp  - its HP falls below passive.lowHp (only "self");
 *   cast   - it uses a skill or its basic attack ("target" = the aimed enemy, if any).
 */
export const PassiveTriggerDef = z.object({
  on: z.enum(["hit", "struck", "kill", "lowHp", "cast"]),
  /** hit / struck / cast: which attacks count. */
  source: z.enum(["any", "basic", "skill"]).default("any"),
  effect: SkillEffectDef,
  /** Seconds before this trigger can fire again (0 = every time). */
  cooldown: z.number().min(0).max(600).default(0),
});
export type PassiveTriggerDef = z.infer<typeof PassiveTriggerDef>;

/** What a passive skill (category "passive") gives its pet: no slot, no key, always on once unlocked. */
export const PassiveDef = z.object({
  stats: PassiveStatsDef.prefault({}),
  /** Heals this fraction of the damage its hits deal. */
  lifesteal: z.number().min(0).max(1).default(0),
  /** Sends this fraction of the damage it takes from a hit back to the attacker. */
  thorns: z.number().min(0).max(1).default(0),
  /** HP fraction under which the lowHp triggers fire. */
  lowHp: z.number().min(0.05).max(0.95).default(0.3),
  triggers: z.array(PassiveTriggerDef).max(6).default([]),
  /** Statuses (and instant or custom effects) that never land on its pet. */
  immune: z.array(z.string()).default([]),
});
export type PassiveDef = z.infer<typeof PassiveDef>;

export const SkillDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  elementId: z.string().nullable().default(null),
  cooldown: z.number().min(0).default(1),
  mpCost: z.number().int().min(0).default(0),
  castTime: z.number().min(0).default(0),
  baseDamage: z.number().min(0).default(10),
  percentPetDamage: z.number().min(0).default(1),
  /** Max travel distance / range in metres. */
  distance: z.number().min(0).default(10),
  /** Projectile speed in m/s. 0 = instant hit on the target. */
  speed: z.number().min(0).default(10),
  /** Hit radius of the projectile in metres. */
  radius: z.number().min(0.1).default(0.75),
  /** Seconds the caster is rooted, counted from the start of the cast (the cast time is part of them). */
  timeStopped: z.number().min(0).default(0),
  /**
   * damage: hits enemies. debuff: only applies its effects to enemies (no damage). heal: restores an ally
   * (or the caster) by baseDamage + damage x percentPetDamage. buff: only applies its effects (to the caster
   * or an ally).
   */
  kind: z.enum(["damage", "debuff", "heal", "buff"]).default("damage"),
  /** > 0: also hits every enemy (heal / buff: every ally) within this radius of the impact. */
  aoeRadius: z.number().min(0).max(20).default(0),
  effects: z.array(SkillEffectDef).max(6).default([]),
  /**
   * basic: a species' basic attack: no mana, cooldown / attack speed, usable while silenced, no global
   * cooldown. skill: one of the skill slots (combat.maxSkillSlots). passive: always on once unlocked, never cast
   * (see `passive`; combat.maxPassiveSlots).
   */
  category: z.enum(["basic", "skill", "passive"]).default("skill"),
  /**
   * How the skill reaches its targets:
   *   target     - lands on the chosen target within `distance` (bites, slashes, lock-on spells);
   *   projectile - flies at `speed` up to `distance` (radius, pierce, homing, a fan of `projectiles`);
   *   area       - a zone of aoeRadius around the caster or the aimed point (areaCenter);
   *   self       - only the caster;
   *   auto       - picked from the skill: damage = projectile when speed > 0 else target; heal / buff = target.
   */
  delivery: z.enum(["auto", "target", "projectile", "area", "self"]).default("auto"),
  /** area: centred on the caster, or on the target / aimed point (within distance). */
  areaCenter: z.enum(["caster", "target"]).default("target"),
  /** projectile: how many fly at once, spread evenly over spreadAngle degrees. */
  projectiles: z.number().int().min(1).max(12).default(1),
  spreadAngle: z.number().min(0).max(360).default(30),
  /** projectile: extra enemies it passes through before it stops. */
  pierce: z.number().int().min(0).max(10).default(0),
  /** projectile: steers towards its target. */
  homing: z.boolean().default(false),
  /** Times the skill strikes each target it reaches (each hit rolls its own damage and critical). */
  hits: z.number().int().min(1).max(20).default(1),
  /** Seconds between two hits. Area skills pulse: every hit looks for the targets inside the zone again. */
  hitInterval: z.number().min(0).max(5).default(0.15),
  /**
   * area: the zone's shape. circle: aoeRadius around the caster or the aimed point (areaCenter). cone: from the
   * caster along the aim, `distance` long and `coneAngle` degrees wide. line: from the caster along the aim,
   * `distance` long and `width` metres wide. Cones and lines start at the caster whatever areaCenter says.
   */
  areaShape: z.enum(["circle", "cone", "line"]).default("circle"),
  coneAngle: z.number().min(5).max(360).default(60),
  width: z.number().min(0.2).max(20).default(1.5),
  /**
   * While the cast time runs: rooted (stands still), slowed (moves at castMoveSpeed of its speed) or free (moves
   * at full speed: cast while walking).
   */
  castMove: z.enum(["rooted", "slowed", "free"]).default("rooted"),
  castMoveSpeed: z.number().min(0).max(1).default(0.4),
  /** category "passive": what it gives (null for the other categories). */
  passive: PassiveDef.nullable().default(null),
});
export type SkillDef = z.infer<typeof SkillDef>;

export const DropDef = z.object({
  itemId: z.string(),
  chance: z.number().min(0).max(1),
  min: z.number().int().min(1).default(1),
  max: z.number().int().min(1).default(1),
  /** Only drops from wild pets of these levels. */
  minLevel: z.number().int().min(1).default(1),
  maxLevel: z.number().int().min(1).default(9999),
});
export type DropDef = z.infer<typeof DropDef>;

/**
 * Reusable loot: `drops` are rolled each on its own chance; then `rolls` picks are made
 * from the weighted `pool` (an entry with itemId "" is "nothing"). Referenced by species
 * (dropTableIds) and spawn spots (dropTableId).
 */
export const DropTableDef = z.object({
  id: z.string().min(1),
  drops: z.array(DropDef).default([]),
  rolls: z.number().int().min(0).max(10).default(0),
  pool: z
    .array(
      z.object({
        itemId: z.string().default(""),
        weight: z.number().min(0).default(1),
        min: z.number().int().min(1).default(1),
        max: z.number().int().min(1).default(1),
        minLevel: z.number().int().min(1).default(1),
        maxLevel: z.number().int().min(1).default(9999),
      }),
    )
    .default([]),
});
export type DropTableDef = z.infer<typeof DropTableDef>;

export const SpeciesDef = LevelCurve.extend({
  id: z.number().int().min(0).max(65535),
  name: z.string().default(""),
  rarity: Rarity.default("Common"),
  elements: z.array(z.string()).default([]),
  stats: Stats,
  statsIncreasePerLevel: z.number().min(0).default(0.05),
  skills: z.array(z.object({ skillId: z.string(), unlockLevel: z.number().int().min(1).default(1) })).default([]),
  /** Exp granted to the pet that defeats one of these at level 1 (scaled by level). */
  expYield: z.number().int().min(0).default(20),
  /** Gold per level dropped when defeated. */
  goldYield: z.number().min(0).default(0),
  catchable: z.boolean().default(true),
  /**
   * Chance (0..1) that a defeated wild pet of this species stays down to be captured. null or negative (PetData ›
   * Downed Chance -1) = capture.downedChance.
   */
  downedChance: z.number().max(1).nullable().default(null),
  /** Skill id of its basic attack. null = config.combat.defaultBasicAttack. */
  basicAttackId: z.string().nullable().default(null),
  /**
   * Its own stats in the wild, as multipliers of its normal stats (null = config.wild's multipliers). A captured pet
   * always has its full stats.
   */
  wildStats: z
    .object({
      hp: z.number().positive().default(1),
      damage: z.number().positive().default(1),
      defense: z.number().positive().default(1),
      moveSpeed: z.number().positive().default(1),
    })
    .nullable()
    .default(null),
  drops: z.array(DropDef).default([]),
  /** Shared drop tables rolled in addition to `drops`. */
  dropTableIds: z.array(z.string()).default([]),
  /** Species this one can evolve into: at a level, optionally consuming an item. */
  evolutions: z
    .array(
      z.object({
        toSpeciesId: z.number().int(),
        level: z.number().int().min(1).default(1),
        itemId: z.string().nullable().default(null),
      }),
    )
    .default([]),
});
export type SpeciesDef = z.infer<typeof SpeciesDef>;

export const HeldDef = z.object({
  maxHp: z.number().min(-0.5).max(2).default(0),
  damage: z.number().min(-0.5).max(2).default(0),
  defense: z.number().min(-0.5).max(2).default(0),
  moveSpeed: z.number().min(-0.5).max(2).default(0),
  /** Added to the crit rate (0.05 = +5 points). */
  critRate: z.number().min(-0.5).max(1).default(0),
  cooldownReduction: z.number().min(-0.5).max(0.8).default(0),
  onHit: SkillEffectDef.nullable().default(null),
  /** Statuses and instant effects (knockback...) the holder ignores. */
  immune: z.array(z.string()).default([]),
});
export type HeldDef = z.infer<typeof HeldDef>;

export const ItemDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  maxStacks: z.number().int().min(1).default(99),
  type: ItemType.default("None"),
  /** Heal/Mana: flat amount restored. Revive: fraction (0-1) of max HP. */
  power: z.number().min(0).default(0),
  /** Heal/Mana: share (0-1) of the pet's max HP / MP restored on top of `power`. */
  restorePercent: z.number().min(0).max(1).default(0),
  /** Seconds before an item of the same cooldown group can be used again (0 = none). */
  cooldown: z.number().min(0).max(3600).default(0),
  /** Items of one group share their cooldown ("" = by type: every Heal item shares one, every Mana item another...). */
  cooldownGroup: z.string().default(""),
  /** Usable while the pet fights (it hit or was hit within combat.regenDelay). */
  inCombat: z.boolean().default(true),
  /** Capture items: multiplier of the capture chance. MASTER_CAPTURE_RATE (255) or more always catches. */
  captureRate: z.number().min(0).default(1),
  /** Base price in gold (shops may override). 0 = cannot be sold. */
  price: z.number().int().min(0).default(0),
  /** False for quest / bound items. */
  tradeable: z.boolean().default(true),
  /** Held items (type "Held"): stat fractions, an effect rolled on every hit, effects it blocks. */
  held: HeldDef.nullable().default(null),
});
export type ItemDef = z.infer<typeof ItemDef>;

export const QuestObjectiveType = z.enum(["defeat", "capture", "collect", "talk"]);
export type QuestObjectiveType = z.infer<typeof QuestObjectiveType>;

export const QuestDef = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  description: z.string().default(""),
  /** NPC (map npcs[].id) that gives the quest. */
  giverId: z.string(),
  /** NPC where it is turned in (default: the giver). */
  turnInId: z.string().nullable().default(null),
  minLevel: z.number().int().min(1).default(1),
  prerequisites: z.array(z.string()).default([]),
  repeatable: z.boolean().default(false),
  objectives: z
    .array(
      z.object({
        type: QuestObjectiveType,
        /** defeat / capture: species filter (null = any wild pet). */
        speciesId: z.number().int().nullable().default(null),
        /** collect: item consumed at turn-in. */
        itemId: z.string().nullable().default(null),
        /** talk: NPC to talk to. */
        npcId: z.string().nullable().default(null),
        count: z.number().int().min(1).default(1),
      }),
    )
    .min(1),
  rewards: z
    .object({
      gold: z.number().int().min(0).default(0),
      tamerExp: z.number().int().min(0).default(0),
      items: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
    })
    .default({ gold: 0, tamerExp: 0, items: [] }),
});
export type QuestDef = z.infer<typeof QuestDef>;

const LookIndex = z.number().int().min(0).max(255).default(0);

/** The character creation's choices (TamerLookCatalog): list sizes and the bodies each part is offered for. */
export const TamerLooksDef = z.object({
  /** One per body (index = characterIndex), with the look it starts with. */
  bodies: z
    .array(
      z.object({
        defaultLook: z
          .object({
            skin: LookIndex,
            hair: LookIndex,
            facialHair: LookIndex,
            hairColor: LookIndex,
            outfit: LookIndex,
            outfitColor: LookIndex,
            height: LookIndex,
            build: LookIndex,
          })
          .default({ skin: 0, hair: 0, facialHair: 0, hairColor: 0, outfit: 0, outfitColor: 0, height: 0, build: 0 }),
      }),
    )
    .default([]),
  skinTones: z.number().int().min(0).default(0),
  hairColors: z.number().int().min(0).default(0),
  /** Last step of the height and build sliders (0 = no slider). */
  heightSteps: z.number().int().min(0).max(255).default(0),
  buildSteps: z.number().int().min(0).max(255).default(0),
  hairStyles: z.array(z.object({ bodies: z.array(z.number().int()).default([]) })).default([]),
  facialHair: z.array(z.object({ bodies: z.array(z.number().int()).default([]) })).default([]),
  outfits: z
    .array(z.object({ bodies: z.array(z.number().int()).default([]), colors: z.number().int().min(0).default(0) }))
    .default([]),
});
export type TamerLooksDef = z.infer<typeof TamerLooksDef>;

/** How a store sells a product: again and again (gold packs, tickets) or once per account (bundles, unlocks). */
export const StoreProductType = z.enum(["consumable", "nonConsumable"]);
export type StoreProductType = z.infer<typeof StoreProductType>;

/**
 * A real-money product of the in-game store (the Store Catalog asset in Unity, GameInstance › Store Catalog). The
 * server grants its gold and items once the purchase is validated with Google Play / the App Store, or at once in IAP
 * test mode (src/modules/iap).
 */
export const StoreProductDef = z.object({
  /** Catalog id; also the product id on the stores unless googleId / appleId override it. */
  id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, "store product id: letters, digits, '.', '_' and '-' (64 at most)"),
  /** English name (logs, operator tools); the client shows its own translated text. */
  name: z.string().default(""),
  type: StoreProductType.default("consumable"),
  /** Product id on Google Play ("" = id). */
  googleId: z.string().max(100).default(""),
  /** Product id on the App Store ("" = id). */
  appleId: z.string().max(100).default(""),
  /** Price shown in test mode and while the store has not answered ("$4.99"). The stores show their own price. */
  priceLabel: z.string().max(32).default(""),
  gold: z.number().int().min(0).default(0),
  items: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
});
export type StoreProductDef = z.infer<typeof StoreProductDef>;

export const GameDataFile = z.object({
  version: z.number().int().default(1),
  config: GameConfig,
  elements: z.array(ElementDef).default([]),
  skills: z.array(SkillDef).default([]),
  /** Buffs and debuffs (StatusEffectData assets), in the order of their bit in NetEntity.status. */
  statuses: z.array(StatusDef).default([]),
  species: z.array(SpeciesDef).default([]),
  items: z.array(ItemDef).default([]),
  starterPets: z
    .array(z.object({ speciesId: z.number().int(), level: z.number().int().min(1).default(5) }))
    .default([]),
  starterItems: z.array(z.object({ itemId: z.string(), quantity: z.number().int().min(1) })).default([]),
  startMapId: z.string().default("world"),
  quests: z.array(QuestDef).default([]),
  dropTables: z.array(DropTableDef).default([]),
  /** The character creation's choices; new tamers must fit them. */
  tamerLooks: TamerLooksDef.default({
    bodies: [],
    skinTones: 0,
    hairColors: 0,
    heightSteps: 0,
    buildSteps: 0,
    hairStyles: [],
    facialHair: [],
    outfits: [],
  }),
  /** Real-money products of the in-game store (Store Catalog asset). Empty = no store. */
  storeProducts: z.array(StoreProductDef).default([]),
});
export type GameDataFile = z.infer<typeof GameDataFile>;

const Vec = { x: z.number(), y: z.number().default(0), z: z.number() };

export const SpawnSpotDef = z.object({
  id: z.string(),
  ...Vec,
  radius: z.number().min(0).default(8),
  maxAlive: z.number().int().min(0).default(3),
  respawnSeconds: z.number().min(0).default(20),
  /** Spot simulates only while a player is within this distance (hibernation). */
  activationRadius: z.number().min(0).default(60),
  behavior: WildBehavior.default("Normal"),
  roamRadius: z.number().min(0).default(10),
  chaseRadius: z.number().min(0).default(20),
  /** Extra loot of every wild pet of this spot. */
  dropTableId: z.string().nullable().default(null),
  entries: z
    .array(
      z.object({
        speciesId: z.number().int(),
        weight: z.number().min(0).default(1),
        minLevel: z.number().int().min(1).default(1),
        maxLevel: z.number().int().min(1).default(5),
      }),
    )
    .default([]),
});
export type SpawnSpotDef = z.infer<typeof SpawnSpotDef>;

export const MapFile = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  bounds: z.object({ minX: z.number(), minZ: z.number(), maxX: z.number(), maxZ: z.number() }),
  /** Y range accepted for players (anti fly/no-clip under the terrain). */
  minY: z.number().default(-50),
  maxY: z.number().default(500),
  defaultSpawn: z.string().default("default"),
  spawnPoints: z.array(z.object({ id: z.string(), ...Vec, rot: z.number().default(0) })).default([]),
  portals: z
    .array(
      z.object({
        id: z.string(),
        ...Vec,
        radius: z.number().default(3),
        targetMap: z.string(),
        targetSpawn: z.string().default("default"),
      }),
    )
    .default([]),
  healers: z.array(z.object({ id: z.string(), ...Vec, radius: z.number().default(4) })).default([]),
  safeZones: z.array(z.object({ ...Vec, radius: z.number() })).default([]),
  /** Quest givers and talk targets. */
  npcs: z
    .array(z.object({ id: z.string(), name: z.string().default(""), ...Vec, radius: z.number().default(4) }))
    .default([]),
  shops: z
    .array(
      z.object({
        id: z.string(),
        ...Vec,
        radius: z.number().default(4),
        /** Items sold here; price 0 = the item's base price. */
        items: z.array(z.object({ itemId: z.string(), price: z.number().int().min(0).default(0) })).default([]),
        /** Whether the shop buys items from players. */
        buys: z.boolean().default(true),
      }),
    )
    .default([]),
  spawnSpots: z.array(SpawnSpotDef).default([]),
  /**
   * Optional walkability grid baked from the NavMesh. Run-length encoded,
   * row-major, values alternate starting with "blocked".
   */
  walkable: z
    .object({
      originX: z.number(),
      originZ: z.number(),
      cellSize: z.number().positive(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      rle: z.array(z.number().int().min(0)),
      /**
       * Optional: top (decimetres) of what blocks each cell, as [value, count, ...] pairs row-major
       * (-32768 = unknown). A body above it may pass (gliding over a rock, standing on it).
       */
      tops: z.array(z.number().int()).nullable().default(null),
    })
    .nullable()
    .default(null),
  /**
   * Optional grid of the water a tamer may swim in (same encoding as walkable), baked from the water surfaces.
   * Tamers move on walkable OR swimmable cells; pets stay on walkable ones.
   */
  swimmable: z
    .object({
      originX: z.number(),
      originZ: z.number(),
      cellSize: z.number().positive(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      rle: z.array(z.number().int().min(0)),
    })
    .nullable()
    .default(null),
});
export type MapFile = z.infer<typeof MapFile>;
