import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { CREATED_AT, JSON_DOCUMENT, TIMESTAMP, UPDATED_AT } from "./columns.js";

/** Where a purchase was made: a real store, or "test" (IAP test mode, no payment). */
export type IapPlatform = "google" | "apple" | "test";

/** pending = validated, rewards being delivered (or a delivery that failed: retried); granted = delivered. */
export type IapPurchaseStatus = "pending" | "granted";

/** What a purchase delivered: the product's gold and items at the time of the purchase. */
export interface IapRewards {
  gold: number;
  items: { itemId: string; quantity: number }[];
}

/**
 * One real-money purchase (src/modules/iap): the store transaction is unique per platform, so a receipt sent twice
 * (client retry, restore, re-delivered order) never pays twice. Test purchases are stored too (platform "test").
 */
@Entity("iap_purchases")
@Index(["platform", "transactionId"], { unique: true })
@Index(["accountId", "productId"])
export class IapPurchase {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  accountId!: number;

  /** The tamer that received it (null once deleted). */
  @Column({ type: "int", nullable: true })
  characterId!: number | null;

  @Column({ type: "varchar", length: 16 })
  platform!: IapPlatform;

  /** Store Catalog product id (not the store-specific id). */
  @Column({ type: "varchar", length: 64 })
  productId!: string;

  /** Google order id, App Store transaction id, or the client's id of a test purchase (longer ids are hashed). */
  @Column({ type: "varchar", length: 128 })
  transactionId!: string;

  @Index()
  @Column({ type: "varchar", length: 16 })
  status!: IapPurchaseStatus;

  /** online = applied by the world room hosting the player, offline = written to the saved profile. */
  @Column({ type: "varchar", length: 16, nullable: true })
  appliedTo!: "online" | "offline" | null;

  @Column(JSON_DOCUMENT)
  rewards!: IapRewards;

  /** The store's answer (trimmed), for support and refunds. */
  @Column({ type: "text", nullable: true })
  storeResponse!: string | null;

  @Column({ ...TIMESTAMP, nullable: true })
  grantedAt!: Date | null;

  @Index()
  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;

  @UpdateDateColumn(UPDATED_AT)
  updatedAt!: Date;
}
