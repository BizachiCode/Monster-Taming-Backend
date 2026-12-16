import { AppError } from "../../shared/errors/app-error.js";

/** The app stores the server validates purchases with. */
export type StorePlatform = "google" | "apple";

/** What the client sent for one store purchase. */
export interface StoreReceipt {
  /** Product id on that store (Store Catalog googleId / appleId, else the catalog id). */
  storeProductId: string;
  /** Google: the purchase token. Apple: the signed transaction (JWS) or the base64 app receipt. */
  receipt: string;
  /** Google: order id. Apple: transaction id. Optional (the store answer is authoritative). */
  transactionId: string;
}

/** A purchase the store confirmed as paid. */
export interface VerifiedPurchase {
  /** The store's unique id of the purchase (Google order id or token, Apple transaction id). */
  transactionId: string;
  /** The store's answer, kept (trimmed) with the purchase for support and refunds. */
  raw: unknown;
}

/**
 * One app store (Google Play, App Store): checks a receipt with the store's server API. Register another one (or a
 * fake in tests) with StoreDrivers.use.
 */
export interface StoreDriver {
  readonly platform: StorePlatform;
  /** True when its credentials are set (GET /api/iap/products reports it). */
  configured(): boolean;
  /**
   * Asks the store whether the purchase is paid. Throws an AppError when it is not: IAP_PURCHASE_INVALID (unknown,
   * cancelled, refunded), IAP_PURCHASE_PENDING (payment not completed yet), IAP_PRODUCT_MISMATCH,
   * IAP_STORE_NOT_CONFIGURED, IAP_STORE_UNAVAILABLE (store down: the client retries later).
   */
  verify(receipt: StoreReceipt): Promise<VerifiedPurchase>;
  /** Called once the rewards were delivered (Google: acknowledge, or the purchase is refunded after 3 days). */
  acknowledge?(receipt: StoreReceipt, verified: VerifiedPurchase): Promise<void>;
}

/** Bound on every store call (fetch has no timeout of its own). */
export const STORE_TIMEOUT_MS = 10_000;

export const purchaseInvalid = (detail: string) => new AppError("IAP_PURCHASE_INVALID", 400, { detail });
export const storeUnavailable = () => new AppError("IAP_STORE_UNAVAILABLE", 502);
export const storeNotConfigured = () => new AppError("IAP_STORE_NOT_CONFIGURED", 503);

/** fetch with the store timeout; a network failure or timeout becomes IAP_STORE_UNAVAILABLE. */
export async function storeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(STORE_TIMEOUT_MS) });
  } catch {
    throw storeUnavailable();
  }
}

/** The payload of a JWS / JWT (not verified: only for answers fetched from the store itself over TLS). */
export function decodeJwsPayload<T>(jws: string): T | null {
  const parts = jws.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}
