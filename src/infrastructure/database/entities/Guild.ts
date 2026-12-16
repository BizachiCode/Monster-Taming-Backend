import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT } from "./columns.js";

@Entity("guilds")
export class Guild {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "varchar", length: 24 })
  name!: string;

  /** Lowercased name: unique regardless of case. */
  @Index({ unique: true })
  @Column({ type: "varchar", length: 24 })
  nameKey!: string;

  @Column({ type: "varchar", length: 5 })
  tag!: string;

  @Index({ unique: true })
  @Column({ type: "varchar", length: 5 })
  tagKey!: string;

  /** Message of the day, shown to members. */
  @Column({ type: "varchar", length: 200, default: "" })
  motd!: string;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
