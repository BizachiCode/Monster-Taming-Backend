import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from "typeorm";
import { CREATED_AT } from "./columns.js";

export type GuildRank = "leader" | "officer" | "member";

/** A character belongs to at most one guild (primary key). */
@Entity("guild_members")
export class GuildMember {
  @PrimaryColumn({ type: "int" })
  characterId!: number;

  @Index()
  @Column({ type: "int" })
  guildId!: number;

  @Column({ type: "varchar", length: 16 })
  rank!: GuildRank;

  @CreateDateColumn(CREATED_AT)
  joinedAt!: Date;
}
