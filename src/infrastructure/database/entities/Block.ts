import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT } from "./columns.js";

/** characterId does not want to hear from blockedId (chat, whispers, invites). */
@Entity("blocks")
@Index(["characterId", "blockedId"], { unique: true })
export class Block {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @Column({ type: "int" })
  characterId!: number;

  @Column({ type: "int" })
  blockedId!: number;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
