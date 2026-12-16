import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { CREATED_AT } from "./columns.js";

/**
 * Audit trail of the operator panel: every write, every sign-in, failed sign-in and lock, with WHO did it (a staff
 * account or the master key) and from where. Append-only; read in /admin/system/audit.
 */
@Entity("admin_audit_log")
@Index(["actorId", "createdAt"])
@Index(["action", "createdAt"])
export class AdminAuditEntry {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;

  /** Staff account id; null = master key. */
  @Column({ type: "int", nullable: true })
  actorId!: number | null;

  @Column({ type: "varchar", length: 64 })
  actorName!: string;

  @Column({ type: "varchar", length: 16 })
  actorRole!: string;

  @Column({ type: "varchar", length: 64 })
  action!: string;

  /** Free-form target (account #id, tamer name, staff @name...). */
  @Column({ type: "varchar", length: 128, nullable: true })
  target!: string | null;

  @Column({ type: "text", nullable: true })
  detailJson!: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  ip!: string | null;
}
