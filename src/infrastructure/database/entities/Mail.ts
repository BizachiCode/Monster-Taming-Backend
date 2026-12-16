import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import { TIMESTAMP, CREATED_AT, JSON_DOCUMENT } from "./columns.js";

/** player = sent by a tamer, system = game / admin / loot overflow, returned = expired and sent back. */
export type MailKind = "player" | "system" | "returned";

export interface MailItem {
  itemId: string;
  quantity: number;
}

/**
 * The text of a mail the game writes, as a stable key and its parameters: the client shows it in the player's language
 * (texts mail_<key>_subject / mail_<key>_body), `subject` and `body` keep the English text for player mails, admin
 * mails and clients that do not know the key. Parameters are plain values (item ids, not item names: the client
 * names them).
 */
export interface MailTemplate {
  key: string;
  args: Record<string, string | number>;
}

@Entity("mails")
@Index(["recipientId", "createdAt"])
export class Mail {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  recipientId!: number;

  /** null for system mail (and once the sender's account is deleted). */
  @Index()
  @Column({ type: "int", nullable: true })
  senderId!: number | null;

  @Column({ type: "varchar", length: 24 })
  senderName!: string;

  @Column({ type: "varchar", length: 16 })
  kind!: MailKind;

  @Column({ type: "varchar", length: 60 })
  subject!: string;

  @Column({ type: "varchar", length: 500, default: "" })
  body!: string;

  @Column({ type: "int", default: 0 })
  gold!: number;

  @Column(JSON_DOCUMENT)
  items!: MailItem[];

  /** System mails: key and parameters of the text (null for player mails and admin mails). */
  @Column({ ...JSON_DOCUMENT, nullable: true })
  template!: MailTemplate | null;

  @Column({ ...TIMESTAMP, nullable: true })
  readAt!: Date | null;

  /** Attachments taken (set together with the recipient's save). */
  @Column({ ...TIMESTAMP, nullable: true })
  claimedAt!: Date | null;

  @Index()
  @Column(TIMESTAMP)
  expiresAt!: Date;

  @CreateDateColumn(CREATED_AT)
  createdAt!: Date;
}
