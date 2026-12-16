import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from "typeorm";
import type { TamerAppearance } from "../../../domain/player/TamerAppearance.js";
import { TIMESTAMP, CREATED_AT, UPDATED_AT, JSON_DOCUMENT } from "./columns.js";

/** One tamer per account (the template keeps it simple; the table allows more). */
@Entity("characters")
@Index("IDX_characters_level_rank", ["level", "exp"])
export class Character {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index({ unique: true })
  @Column({ type: "int" })
  accountId!: number;

  @Index({ unique: true })
  @Column({ type: "varchar", length: 24 })
  name!: string;

  /** Body: index in the exported tamer looks (GameInstance › Tamer Looks › Bodies). */
  @Column({ type: "smallint", default: 0 })
  characterIndex!: number;

  /** Skin tone, hair, outfit... picked at the character creation (indices in the exported tamer looks). */
  @Column(JSON_DOCUMENT)
  appearance!: TamerAppearance;

  @Column({ type: "int", default: 1 })
  level!: number;

  @Column({ type: "int", default: 0 })
  exp!: number;

  @Column({ type: "int", default: 0 })
  gold!: number;

  @Column({ type: "smallint", default: 20 })
  inventorySlots!: number;

  @Column({ type: "smallint", default: 30 })
  warehouseSlots!: number;

  @Column({ type: "varchar", length: 64 })
  mapId!: string;

  @Column({ type: "double", default: 0 })
  posX!: number;

  @Column({ type: "double", default: 0 })
  posY!: number;

  @Column({ type: "double", default: 0 })
  posZ!: number;

  @Column({ type: "double", default: 0 })
  rotY!: number;

  /** Monsterdex: species ids seen (fought, attempted) and caught (owned at least once). */
  @Column(JSON_DOCUMENT)
  dexSeen!: number[];

  @Column(JSON_DOCUMENT)
  dexCaught!: number[];

  /** Denormalized dexCaught.length for the leaderboard index. */
  @Index()
  @Column({ type: "int", default: 0 })
  dexCaughtCount!: number;

  /** Dex milestones claimed, in order. */
  @Column({ type: "smallint", default: 0 })
  dexRewardsClaimed!: number;

  @Index()
  @Column({ type: "int", default: 0 })
  statCaptures!: number;

  @Column({ type: "int", default: 0 })
  statDefeats!: number;

  @Index()
  @Column({ type: "int", default: 0 })
  statDuelWins!: number;

  @Column({ type: "int", default: 0 })
  statDuelLosses!: number;

  /** Saved state of game modules, by module name (WorldModule ctx.state). */
  @Column(JSON_DOCUMENT)
  moduleData!: Record<string, Record<string, unknown>>;

  /** Achievement ids whose reward was claimed. */
  @Column(JSON_DOCUMENT)
  achievementsClaimed!: string[];

  /** Day index (ProgressRules.dayIndex) of the last daily reward, -1 = never. */
  @Column({ type: "int", default: -1 })
  dailyLastDay!: number;

  @Column({ type: "int", default: 0 })
  dailyStreak!: number;

  /** Last time the tamer was online (set on join, on every periodic save and on leave); null = never. */
  @Column({ ...TIMESTAMP, nullable: true })
  lastSeenAt!: Date | null;

  /** Set by a portal: next join spawns at this spawn point instead of posX/Y/Z. */
  @Column({ type: "varchar", length: 64, nullable: true })
  pendingSpawnId!: string | null;

  @VersionColumn({ type: "int" })
  version!: number;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;
}
