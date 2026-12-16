import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { TIMESTAMP, CREATED_AT, UPDATED_AT } from "./columns.js";

@Entity("accounts")
export class Account {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  /** Unique when set (a unique index accepts any number of NULLs: guest accounts). */
  @Index({ unique: true })
  @Column({ type: "varchar", length: 254, nullable: true })
  email!: string | null;

  @Column({ type: "varchar", length: 100, nullable: true })
  passwordHash!: string | null;

  /** Set once the player typed the code mailed to this address (cleared when the email changes). */
  @Column({ ...TIMESTAMP, nullable: true })
  emailVerifiedAt!: Date | null;

  /** Deletion requested: the account and every character are purged after this date. */
  @Index()
  @Column({ ...TIMESTAMP, nullable: true })
  deleteAfter!: Date | null;

  /**
   * SHA-256 (hex) of the random per-install guest key. The key itself is a bearer
   * secret and is never stored: a database leak must not open guest accounts.
   */
  @Index({ unique: true })
  @Column({ type: "char", length: 64, nullable: true })
  guestKeyHash!: string | null;

  /** Bumped on password change / guest link: invalidates every issued refresh token. */
  @Column({ type: "int", default: 0 })
  tokenVersion!: number;

  @Column({ type: "boolean", default: false })
  banned!: boolean;

  @Column({ type: "varchar", length: 200, nullable: true })
  banReason!: string | null;

  @Column({ ...TIMESTAMP, nullable: true })
  bannedUntil!: Date | null;

  /** Muted players cannot chat or whisper until then. */
  @Column({ ...TIMESTAMP, nullable: true })
  mutedUntil!: Date | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  muteReason!: string | null;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;

  isBannedNow(now = new Date()) {
    if (!this.banned) return false;
    return !this.bannedUntil || this.bannedUntil > now;
  }
}
