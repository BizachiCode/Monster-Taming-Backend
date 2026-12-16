import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { TIMESTAMP, CREATED_AT } from "./columns.js";

export type AccountCodePurpose = "verify_email" | "reset_password";

/** Short codes mailed to the player. Only a hash is stored; few attempts, short life, single use. */
@Entity("account_codes")
@Index(["accountId", "purpose"])
export class AccountCode {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  accountId!: number;

  @Column({ type: "varchar", length: 16 })
  purpose!: AccountCodePurpose;

  @Column({ type: "char", length: 64 })
  codeHash!: string;

  /** The address the code went to: it stops working if the account email changes. */
  @Column({ type: "varchar", length: 254 })
  email!: string;

  @Column({ type: "int", default: 0 })
  attempts!: number;

  @Column(TIMESTAMP)
  expiresAt!: Date;

  @Column({ ...TIMESTAMP, nullable: true })
  usedAt!: Date | null;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
