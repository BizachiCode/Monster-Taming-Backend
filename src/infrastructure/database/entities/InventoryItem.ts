import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
import type { ItemContainer } from "../../../domain/player/PlayerProfile.js";

@Entity("inventory_items")
@Index(["characterId", "container", "itemId"], { unique: true })
export class InventoryItem {
  @PrimaryGeneratedColumn({ type: "int" })
  id!: number;

  @Column({ type: "int" })
  characterId!: number;

  @Column({ type: "varchar", length: 16 })
  container!: ItemContainer;

  @Column({ type: "varchar", length: 64 })
  itemId!: string;

  @Column({ type: "int" })
  quantity!: number;
}
