import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { TIMESTAMP } from "./columns.js";

/** Stored under its recipient: only they can answer it. */
@Entity("guild_invites")
@Index(["characterId", "guildId"], { unique: true })
export class GuildInvite {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  characterId!: number;

  @Index()
  @Column({ type: "int" })
  guildId!: number;

  @Column({ type: "varchar", length: 24 })
  invitedBy!: string;

  @Column(TIMESTAMP)
  expiresAt!: Date;
}
