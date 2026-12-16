import { createHash, randomUUID } from "node:crypto";
import { gameData } from "../../config/catalog.js";
import { env } from "../../config/env.js";
import type { StoreProductDef } from "../../domain/catalog/types.js";
import type { IapPlatform, IapPurchase, IapRewards } from "../../infrastructure/database/entities/IapPurchase.js";
import { AppError } from "../../shared/errors/app-error.js";
import { logger } from "../../shared/logging/logger.js";
import { PlayerRepository } from "../player/player.repository.js";
import { grantToAccount } from "../player/reward-grant.js";
import { IapRepository } from "./iap.repository.js";
import type { StorePlatform, StoreReceipt, VerifiedPurchase } from "./store-driver.js";
import { StoreDrivers } from "./store-drivers.js";

/** Receipts above this are refused (an app receipt with a long history stays well below). */
export const MAX_RECEIPT_LENGTH = 64_000;
/** A purchase still pending this long after its last attempt (failed delivery, dead process) may be retried. */
export const PENDING_RETRY_MS = 60_000;
/** Longest transaction id stored as it is; longer ones (Google purchase tokens) are stored as their SHA-256. */
const MAX_TRANSACTION_ID = 128;
/** Characters of the store's answer kept with the purchase. */
const STORE_RESPONSE_LENGTH = 4000;
const PLATFORMS: readonly IapPlatform[] = ["google", "apple", "test"];

/** POST /api/iap/validate body. */
export interface ValidateRequest {
  platform?: unknown;
  productId?: unknown;
  receipt?: unknown;
  transactionId?: unknown;
}

/** What the client gets back: the purchase and what it delivered. */
export interface PurchaseResult {
  id: number;
  productId: string;
  platform: IapPlatform;
  transactionId: string;
  status: "granted";
  /** online = the world room applied it (the profile is pushed); offline = written to the saved profile. */
  applied: "online" | "offline" | null;
  /** This transaction (or this non-consumable) was delivered before: nothing new was granted. */
  duplicate: boolean;
  /** Accepted without payment (IAP test mode). */
  test: boolean;
  gold: number;
  items: { itemId: string; quantity: number }[];
}

/** One product of GET /api/iap/products. */
export interface ProductInfo {
  id: string;
  name: string;
  type: StoreProductDef["type"];
  googleId: string;
  appleId: string;
  priceLabel: string;
  gold: number;
  items: { itemId: string; quantity: number }[];
}

/** Test purchases skip the stores: `IAP_TEST_MODE` (read on every call, so tests can switch it). */
export const iapTestMode = () => env.IAP_TEST_MODE;

/** The Unity editor's fake store: `{"Store":"fake", ... "Payload":"ThisIsFakeReceiptData"}`. */
export function isFakeStoreReceipt(receipt: string): boolean {
  return /"Store"\s*:\s*"fake/i.test(receipt) || receipt.includes("ThisIsFakeReceiptData");
}

/** The product id of a catalog product on a store. */
export function storeIdOf(product: StoreProductDef, platform: IapPlatform): string {
  if (platform === "google") return product.googleId || product.id;
  if (platform === "apple") return product.appleId || product.id;
  return product.id;
}

/** A catalog product by its catalog id, or by its id on that store (pending orders come back with the store id). */
export function findProduct(platform: IapPlatform, productId: string): StoreProductDef | undefined {
  const products = gameData().storeProducts;
  const direct = products.get(productId);
  if (direct) return direct;
  for (const product of products.values()) {
    if (platform === "test" && (product.googleId === productId || product.appleId === productId)) return product;
    if (platform !== "test" && storeIdOf(product, platform) === productId) return product;
  }
  return undefined;
}

const transactionKey = (id: string) =>
  id.length <= MAX_TRANSACTION_ID ? id : "sha256:" + createHash("sha256").update(id).digest("hex");

const text = (value: unknown, max: number, code: string): string => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) throw new AppError(code);
  return value.trim();
};

function parseRequest(body: ValidateRequest) {
  const platform = typeof body.platform === "string" ? (body.platform.trim().toLowerCase() as IapPlatform) : null;
  if (!platform || !PLATFORMS.includes(platform)) throw new AppError("IAP_INVALID_PLATFORM");
  const productId = text(body.productId, 100, "IAP_UNKNOWN_PRODUCT");
  if (!productId) throw new AppError("IAP_UNKNOWN_PRODUCT", 404);
  const receipt = text(body.receipt, MAX_RECEIPT_LENGTH, "IAP_INVALID_RECEIPT");
  const transactionId = text(body.transactionId, 4096, "IAP_INVALID_RECEIPT");
  return { platform, productId, receipt, transactionId };
}

function toResult(row: IapPurchase, duplicate: boolean): PurchaseResult {
  return {
    id: row.id,
    productId: row.productId,
    platform: row.platform,
    transactionId: row.transactionId,
    status: "granted",
    applied: row.appliedTo,
    duplicate,
    test: row.platform === "test",
    gold: row.rewards?.gold ?? 0,
    items: row.rewards?.items ?? [],
  };
}

const describe = (rewards: IapRewards) =>
  [rewards.gold ? `${rewards.gold} gold` : "", ...rewards.items.map(it => `${it.quantity}x ${it.itemId}`)]
    .filter(Boolean)
    .join(", ");

/**
 * Real-money purchases: the store catalog for the client, and the validation of a purchase. A purchase is checked with
 * its store (StoreDrivers) or accepted without payment in test mode, recorded once per store transaction
 * (iap_purchases, unique), then its gold and items are delivered like an operator grant (grantToAccount: live in the
 * player's world room, or in the saved profile). A receipt sent again answers the recorded purchase (duplicate), so the
 * client can always retry and confirm the order only once this answered.
 */
export const IapService = {
  /** GET /api/iap/products: the catalog, whether purchases are free (test mode), the configured stores, owned ids. */
  async catalog(accountId: number) {
    const testMode = iapTestMode();
    const products: ProductInfo[] = gameData().file.storeProducts.map(product => ({
      id: product.id,
      name: product.name,
      type: product.type,
      googleId: product.googleId,
      appleId: product.appleId,
      priceLabel: product.priceLabel,
      gold: product.gold,
      items: product.items.map(it => ({ itemId: it.itemId, quantity: it.quantity })),
    }));
    const bought = new Set(await IapRepository.grantedProductIds(accountId));
    const owned = gameData()
      .file.storeProducts.filter(product => product.type === "nonConsumable" && bought.has(product.id))
      .map(product => product.id);
    return { testMode, platforms: { ...StoreDrivers.configured(), test: testMode }, products, owned };
  },

  /** POST /api/iap/validate. */
  async validate(accountId: number, body: ValidateRequest): Promise<PurchaseResult> {
    const request = parseRequest(body);
    const test = request.platform === "test" || isFakeStoreReceipt(request.receipt);
    const platform: IapPlatform = test ? "test" : request.platform;
    if (test && !iapTestMode()) throw new AppError("IAP_TEST_MODE_OFF", 403);
    const product = findProduct(request.platform, request.productId);
    if (!product) throw new AppError("IAP_UNKNOWN_PRODUCT", 404);
    const driver = test ? null : StoreDrivers.get(platform as StorePlatform);
    if (!test && !driver?.configured()) throw new AppError("IAP_STORE_NOT_CONFIGURED", 503);

    const characterIds = await PlayerRepository.characterIdsOf(accountId);
    if (!characterIds.length) throw new AppError("NO_CHARACTER", 404);

    // Asked first, before anything is written: only a paid purchase reaches the table.
    const receipt: StoreReceipt = {
      storeProductId: storeIdOf(product, platform),
      receipt: request.receipt,
      transactionId: request.transactionId,
    };
    const verified: VerifiedPurchase = driver
      ? await driver.verify(receipt)
      : { transactionId: request.transactionId || randomUUID(), raw: { test: true, receipt: request.receipt } };
    const transactionId = transactionKey(verified.transactionId);

    const result = await this.deliver(accountId, characterIds[0], platform, product, transactionId, verified);
    if (driver?.acknowledge && !result.duplicate)
      driver.acknowledge(receipt, verified).catch(error => logger.warn("iap: store acknowledge failed", error));
    return result;
  },

  /** Records the purchase once and delivers its rewards; a known transaction answers what it delivered before. */
  async deliver(
    accountId: number,
    characterId: number,
    platform: IapPlatform,
    product: StoreProductDef,
    transactionId: string,
    verified: VerifiedPurchase,
    retried = false,
  ): Promise<PurchaseResult> {
    let row = await IapRepository.find(platform, transactionId);
    if (row) {
      if (row.accountId !== accountId) {
        logger.warn(
          `iap: account ${accountId} sent ${platform} transaction ${transactionId} of account ${row.accountId}`,
        );
        throw new AppError("IAP_TRANSACTION_USED", 409);
      }
      if (row.status === "granted") return toResult(row, true);
      if (!(await IapRepository.claimStale(row.id, new Date(Date.now() - PENDING_RETRY_MS))))
        throw new AppError("IAP_IN_PROGRESS", 409);
    } else {
      // A non-consumable is owned once per account (a restore, or a second purchase on another store).
      if (product.type === "nonConsumable") {
        const owned = await IapRepository.findGranted(accountId, product.id);
        if (owned) return toResult(owned, true);
      }
      row = await IapRepository.insertPending({
        accountId,
        characterId,
        platform,
        productId: product.id,
        transactionId,
        rewards: { gold: product.gold, items: product.items.map(it => ({ itemId: it.itemId, quantity: it.quantity })) },
        storeResponse: JSON.stringify(verified.raw ?? null).slice(0, STORE_RESPONSE_LENGTH),
      });
      if (!row) {
        // The same transaction arrived twice at once: answer from the winner's row.
        if (retried) throw new AppError("IAP_IN_PROGRESS", 409);
        return this.deliver(accountId, characterId, platform, product, transactionId, verified, true);
      }
    }

    const purchase = row;
    const rewards = purchase.rewards;
    const applied = await grantToAccount(accountId, rewards, target => IapRepository.markGranted(purchase.id, target));
    purchase.status = "granted";
    purchase.appliedTo = applied;
    const what = `'${product.id}' (${platform} ${transactionId})`;
    logger.info(`iap: account ${accountId} bought ${what}: ${describe(rewards)} → ${applied}`);
    return toResult(purchase, false);
  },
};
