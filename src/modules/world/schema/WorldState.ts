import { MapSchema, Schema, type, view } from "@colyseus/schema";

/** View tag: fields only the owner of the entity receives (mp, input ack). */
export const TAG_OWNER = 1;

export const EntityKind = { Tamer: 1, Pet: 2, Wild: 3 } as const;

export const EntityFlags = {
  Dead: 1 << 0,
  Aggro: 1 << 1,
  Rooted: 1 << 2,
  SafeZone: 1 << 3,
  ManualControl: 1 << 4,
  Shiny: 1 << 5,
  /** Wild pet defeated but still on the ground: it can be captured until it fades (config.capture.downedSeconds). */
  Downed: 1 << 6,
} as const;

/**
 * A tamer's look besides its body (characterIndex): indices in the exported tamer looks (see
 * domain/player/TamerAppearance.ts). Sent once, when the tamer comes into view.
 */
export class NetLook extends Schema {
  @type("uint8") skin: number = 0;
  @type("uint8") hair: number = 0;
  @type("uint8") facialHair: number = 0;
  @type("uint8") hairColor: number = 0;
  @type("uint8") outfit: number = 0;
  @type("uint8") outfitColor: number = 0;
  /** Height and build slider steps. */
  @type("uint8") height: number = 0;
  @type("uint8") build: number = 0;
}

/**
 * One replicated thing in the world: a tamer, a summoned pet, or a wild pet.
 * A single class keeps interest management simple: one map, one view.
 *
 * Only slow, reliable state is in the schema. Position, rotation, animation
 * and actions change every tick: they travel in the bit-packed binary stream
 * (net/StreamProtocol.ts, world/NetStream.ts), keyed by `nid`. The plain
 * (undecorated) fields below are the server's quantized copy the stream reads.
 */
export class NetEntity extends Schema {
  @type("uint8") kind: number = 0;
  /** 16-bit handle of this entity in the binary stream. */
  @type("uint16") nid: number = 0;
  @type("uint8") flags: number = 0;
  @type("uint16") speciesId: number = 0;
  @type("uint16") level: number = 1;
  @type("number") hp: number = 0;
  @type("number") maxHp: number = 0;
  @type("string") name: string = "";
  /** Pets: entity id of the owning tamer. Tamers: own active pet id. */
  @type("string") link: string = "";
  @type("uint8") characterIndex: number = 0;
  /** Tamers: their look (unset for pets). */
  @type(NetLook) look: NetLook | undefined;
  /** Active statuses (buffs / debuffs), one bit per entry of the game data's `statuses` (catalog order). */
  @type("uint32") status: number = 0;

  @view(TAG_OWNER) @type("number") mp: number = 0;
  @view(TAG_OWNER) @type("number") maxMp: number = 0;

  /** Tamers: name and tag of their guild ("" when none), for nameplates and the target frame. */
  @type("string") guildName: string = "";
  @type("string") guildTag: string = "";

  // Stream-only (not schema): integer centimetres, yaw 0..255, MoveMode.
  x = 0;
  y = 0;
  z = 0;
  rot = 0;
  anim = 0;
}

export class WorldState extends Schema {
  @type("string") mapId: string = "";
  /** Visible per client through its StateView (area of interest). */
  @view() @type({ map: NetEntity }) entities = new MapSchema<NetEntity>();
}
