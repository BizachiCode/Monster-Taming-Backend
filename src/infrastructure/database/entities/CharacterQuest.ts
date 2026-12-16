import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { UPDATED_AT, JSON_DOCUMENT } from "./columns.js";

export type QuestStatus = "active" | "completed";

/** Quest state of a tamer: active with per-objective progress, or completed. */
@Entity("character_quests")
@Index(["characterId", "questId"], { unique: true })
export class CharacterQuest {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  characterId!: number;

  @Column({ type: "varchar", length: 64 })
  questId!: string;

  @Column({ type: "varchar", length: 16 })
  status!: QuestStatus;

  /** Progress per objective (same order as the quest definition). */
  @Column(JSON_DOCUMENT)
  progress!: number[];

  /** Times turned in (repeatable quests). */
  @Column({ type: "int", default: 0 })
  completions!: number;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;
}
