import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT, JSON_DOCUMENT } from "./columns.js";

export type ReportReason = "spam" | "abuse" | "cheating" | "name" | "other";
export type ReportStatus = "open" | "resolved";

/** A report filed by a player, with the reported player's recent messages as evidence. */
@Entity("player_reports")
export class PlayerReport {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  reporterCharacterId!: number;

  @Index()
  @Column({ type: "int" })
  targetCharacterId!: number;

  @Column({ type: "varchar", length: 16 })
  reason!: ReportReason;

  @Column({ type: "varchar", length: 300, default: "" })
  text!: string;

  /** Messages of the reported player the reporter received recently (channel, text, at). */
  @Column(JSON_DOCUMENT)
  chatLog!: { channel: string; text: string; at: number }[];

  @Column({ type: "varchar", length: 64, nullable: true })
  mapId!: string | null;

  @Index()
  @Column({ type: "varchar", length: 16, default: "open" })
  status!: ReportStatus;

  @Column({ type: "varchar", length: 300, nullable: true })
  resolution!: string | null;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
