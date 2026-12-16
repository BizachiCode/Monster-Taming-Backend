import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { CREATED_AT, TIMESTAMP, UPDATED_AT } from "./columns.js";

/**
 * Staff account of the operator panel (/admin): Admin, Game Master, Moderator or Support. Separate from the game
 * `accounts` on purpose: a staff sign-in never opens a game session and a game account never opens the panel.
 *
 * Permissions = the role's list (admin_settings "admin_roles", editable in /admin/team) + per-account overrides.
 * `tokenVersion` revokes every issued session at once (lock, role change, password reset).
 */
@Entity("admin_accounts")
export class AdminAccount {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  /** Sign-in name, lowercase. */
  @Index({ unique: true })
  @Column({ type: "varchar", length: 48 })
  username!: string;

  @Column({ type: "varchar", length: 64 })
  displayName!: string;

  @Column({ type: "varchar", length: 120, nullable: true })
  email!: string | null;

  /** admin | gm | moderator | support */
  @Column({ type: "varchar", length: 16 })
  role!: string;

  /** bcrypt */
  @Column({ type: "varchar", length: 100 })
  passwordHash!: string;

  /** JSON { allow: string[], deny: string[] } on top of the role. */
  @Column({ type: "text", nullable: true })
  overridesJson!: string | null;

  /** Personal panel preferences (card layout per page), JSON, 32 KB at most. */
  @Column({ type: "text", nullable: true })
  prefsJson!: string | null;

  /** Locked by an admin: cannot sign in, sessions revoked. */
  @Column({ type: "boolean", default: false })
  locked!: boolean;

  @Column({ type: "varchar", length: 200, nullable: true })
  lockedReason!: string | null;

  /** Set on creation and on an admin reset: the next sign-in must pick a new password. */
  @Column({ type: "boolean", default: true })
  mustChangePassword!: boolean;

  @Column({ type: "int", default: 0 })
  tokenVersion!: number;

  /** Brute-force guard: consecutive failures and the temporary block they cause. */
  @Column({ type: "int", default: 0 })
  failedLogins!: number;

  @Column({ ...TIMESTAMP, nullable: true })
  blockedUntil!: Date | null;

  @Column({ ...TIMESTAMP, nullable: true })
  lastLoginAt!: Date | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  lastLoginIp!: string | null;

  @Column({ ...TIMESTAMP, nullable: true })
  lastSeenAt!: Date | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  createdBy!: string | null;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;
}
