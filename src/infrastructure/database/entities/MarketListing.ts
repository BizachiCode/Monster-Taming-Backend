import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { TIMESTAMP, CREATED_AT } from "./columns.js";

/** Items for sale on the player market. Quantity goes down as buyers take part of it. */
@Entity("market_listings")
@Index(["itemId", "unitPrice"])
export class MarketListing {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Index()
  @Column({ type: "int" })
  sellerId!: number;

  @Column({ type: "varchar", length: 24 })
  sellerName!: string;

  @Column({ type: "varchar", length: 64 })
  itemId!: string;

  @Column({ type: "int" })
  quantity!: number;

  @Column({ type: "int" })
  unitPrice!: number;

  @Index()
  @Column(TIMESTAMP)
  expiresAt!: Date;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
