import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT } from "./columns.js";

export type FriendshipStatus = "pending" | "accepted";

/** Friend request / friendship between two characters (one row per pair). */
@Entity("friendships")
@Index(["requesterId", "addresseeId"], { unique: true })
export class Friendship {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @Column({ type: "int" })
  requesterId!: number;

  @Index()
  @Column({ type: "int" })
  addresseeId!: number;

  @Column({ type: "varchar", length: 16 })
  status!: FriendshipStatus;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
