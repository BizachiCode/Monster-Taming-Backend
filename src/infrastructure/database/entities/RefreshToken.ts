import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { TIMESTAMP, CREATED_AT } from "./columns.js";

/** Rotating refresh tokens. Only the SHA-256 of the token is stored. */
@Entity("refresh_tokens")
export class RefreshToken {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @Column({ type: "int" })
  accountId!: number;

  @Index({ unique: true })
  @Column({ type: "char", length: 64 })
  tokenHash!: string;

  @Column({ type: "int" })
  tokenVersion!: number;

  @Column(TIMESTAMP)
  expiresAt!: Date;

  @Column({ ...TIMESTAMP, nullable: true })
  revokedAt!: Date | null;

  /** Set when the token was rotated: presenting it again means it was stolen. */
  @Column({ type: "boolean", default: false })
  rotated!: boolean;

  /** Shown in the session list ("Chrome on Windows", "UnityPlayer/6000"...). */
  @Column({ type: "varchar", length: 120, nullable: true })
  userAgent!: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  ip!: string | null;

  /** When the session started (kept across rotations). */
  @Column({ ...TIMESTAMP, nullable: true })
  sessionStartedAt!: Date | null;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
