import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT, JSON_DOCUMENT } from "./columns.js";

/** Anti-cheat audit trail. Written when a player crosses a violation threshold. */
@Entity("cheat_reports")
export class CheatReport {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @Column({ type: "int" })
  accountId!: number;

  @Column({ type: "int", nullable: true })
  characterId!: number | null;

  @Column({ type: "varchar", length: 32 })
  kind!: string;

  @Column({ type: "double" })
  score!: number;

  @Column(JSON_DOCUMENT)
  details!: Record<string, unknown>;

  @Column({ type: "varchar", length: 16 })
  action!: "logged" | "kicked";

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
