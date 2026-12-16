import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";
import { UPDATED_AT } from "./columns.js";

/** Key/value settings of the operator panel (the role permission lists), one JSON value per key. */
@Entity("admin_settings")
export class AdminSetting {
  @PrimaryColumn({ type: "varchar", length: 64 })
  key!: string;

  @Column({ type: "text" })
  valueJson!: string;

  @Column({ type: "varchar", length: 64, nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;
}
