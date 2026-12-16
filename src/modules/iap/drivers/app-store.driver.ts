import fs from "node:fs";
import jwt from "jsonwebtoken";
import { env } from "../../../config/env.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { logger } from "../../../shared/logging/logger.js";
import {
  decodeJwsPayload,
  purchaseInvalid,
  storeFetch,
  storeNotConfigured,
  storeUnavailable,
  type StoreDriver,
  type StoreReceipt,
  type VerifiedPurchase,
} from "../store-driver.js";

type AppleEnvironment = "production" | "sandbox";

const SERVER_API: Record<AppleEnvironment, string> = {
  production: "https://api.storekit.itunes.apple.com",
  sandbox: "https://api.storekit-sandbox.itunes.apple.com",
};
const VERIFY_RECEIPT: Record<AppleEnvironment, string> = {
  production: "https://buy.itunes.apple.com/verifyReceipt",
  sandbox: "https://sandbox.itunes.apple.com/verifyReceipt",
};
/** verifyReceipt: a sandbox receipt sent to production, and the other way round. */
const SANDBOX_RECEIPT = 21007;
const PRODUCTION_RECEIPT = 21008;

/** JWSTransactionDecodedPayload (subset). */
interface AppleTransaction {
  transactionId?: string;
  originalTransactionId?: string;
  bundleId?: string;
  productId?: string;
  purchaseDate?: number;
  type?: string;
  environment?: string;
  revocationDate?: number;
  revocationReason?: number;
}

interface LegacyInApp {
  product_id?: string;
  transaction_id?: string;
  purchase_date_ms?: string;
  cancellation_date_ms?: string;
}

interface LegacyReceiptResponse {
  status: number;
  environment?: string;
  receipt?: { bundle_id?: string; in_app?: LegacyInApp[] };
}

/**
 * App Store: looks the transaction up with the App Store Server API (Get Transaction Info, signed with an In-App
 * Purchase key: APPLE_ISSUER_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY_FILE) and checks bundle id, product and refunds.
 * Without a key, a legacy base64 app receipt is checked with /verifyReceipt (APPLE_SHARED_SECRET). APPLE_ENVIRONMENT
 * picks where to look first; sandbox purchases reach a production server only with APPLE_ALLOW_SANDBOX (TestFlight,
 * App Review).
 */
export class AppStoreDriver implements StoreDriver {
  readonly platform = "apple" as const;

  configured(): boolean {
    return !!env.APPLE_BUNDLE_ID && (this.hasApiKey() || !!env.APPLE_SHARED_SECRET);
  }

  async verify(receipt: StoreReceipt): Promise<VerifiedPurchase> {
    if (!this.configured()) throw storeNotConfigured();
    const signed = decodeJwsPayload<AppleTransaction>(receipt.receipt.trim());
    const transactionId = receipt.transactionId || signed?.transactionId || "";
    if (this.hasApiKey() && transactionId) return this.verifyWithServerApi(receipt.storeProductId, transactionId);
    if (!signed && receipt.receipt.trim()) return this.verifyLegacyReceipt(receipt);
    if (!this.hasApiKey()) throw storeNotConfigured(); // a StoreKit 2 transaction needs the App Store Server API key
    throw new AppError("IAP_INVALID_RECEIPT");
  }

  private hasApiKey() {
    return !!env.APPLE_ISSUER_ID && !!env.APPLE_KEY_ID && !!(env.APPLE_PRIVATE_KEY_FILE || env.APPLE_PRIVATE_KEY);
  }

  /** Where to look, in order: the configured environment, then the other one when allowed. */
  private environments(): AppleEnvironment[] {
    if (env.APPLE_ENVIRONMENT === "sandbox") return ["sandbox", "production"];
    return env.APPLE_ALLOW_SANDBOX ? ["production", "sandbox"] : ["production"];
  }

  private privateKey(): string {
    try {
      const pem = env.APPLE_PRIVATE_KEY || fs.readFileSync(env.APPLE_PRIVATE_KEY_FILE, "utf8");
      return pem.replace(/\\n/g, "\n");
    } catch (error) {
      logger.error("iap apple: cannot read the In-App Purchase key", error);
      throw storeNotConfigured();
    }
  }

  /** Bearer token of the App Store Server API (ES256, 5 minutes). */
  private apiToken(): string {
    try {
      return jwt.sign({ bid: env.APPLE_BUNDLE_ID }, this.privateKey(), {
        algorithm: "ES256",
        issuer: env.APPLE_ISSUER_ID,
        audience: "appstoreconnect-v1",
        expiresIn: 300,
        keyid: env.APPLE_KEY_ID,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error("iap apple: the In-App Purchase key is not a valid ES256 key", error);
      throw storeNotConfigured();
    }
  }

  private async verifyWithServerApi(productId: string, transactionId: string): Promise<VerifiedPurchase> {
    const token = this.apiToken();
    for (const where of this.environments()) {
      const response = await storeFetch(
        `${SERVER_API[where]}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`,
        {
          headers: { authorization: `Bearer ${token}` },
        },
      );
      if (response.status === 404) continue; // not in this environment
      if (response.status === 401) {
        logger.error("iap apple: the App Store Server API refused the key (401): check issuer id, key id and key");
        throw storeNotConfigured();
      }
      if (!response.ok) {
        logger.warn(`iap apple: Get Transaction Info answered ${response.status}: ${await response.text()}`);
        if (response.status >= 500 || response.status === 429) throw storeUnavailable();
        throw purchaseInvalid(`apple ${response.status}`);
      }
      const body = (await response.json()) as { signedTransactionInfo?: string };
      const transaction = body.signedTransactionInfo
        ? decodeJwsPayload<AppleTransaction>(body.signedTransactionInfo)
        : null;
      if (!transaction) throw storeUnavailable();
      if (transaction.bundleId !== env.APPLE_BUNDLE_ID) throw purchaseInvalid(`apple bundle ${transaction.bundleId}`);
      if (transaction.productId !== productId) throw new AppError("IAP_PRODUCT_MISMATCH");
      if (transaction.revocationDate) throw purchaseInvalid("apple refunded");
      return { transactionId: transaction.transactionId ?? transactionId, raw: { environment: where, transaction } };
    }
    throw purchaseInvalid("apple transaction not found");
  }

  /** Legacy StoreKit 1 app receipt (/verifyReceipt, deprecated by Apple but still answered). */
  private async verifyLegacyReceipt(receipt: StoreReceipt): Promise<VerifiedPurchase> {
    const allowed = this.environments();
    let where = allowed[0];
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await storeFetch(VERIFY_RECEIPT[where], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          "receipt-data": receipt.receipt.trim(),
          password: env.APPLE_SHARED_SECRET || undefined,
          "exclude-old-transactions": true,
        }),
      });
      if (!response.ok) throw storeUnavailable();
      const data = (await response.json()) as LegacyReceiptResponse;
      const other: AppleEnvironment | null =
        data.status === SANDBOX_RECEIPT ? "sandbox" : data.status === PRODUCTION_RECEIPT ? "production" : null;
      if (other) {
        if (!allowed.includes(other)) throw purchaseInvalid(`apple ${other} receipt refused`);
        where = other;
        continue;
      }
      if (data.status !== 0) throw purchaseInvalid(`apple receipt status ${data.status}`);
      if (data.receipt?.bundle_id !== env.APPLE_BUNDLE_ID)
        throw purchaseInvalid(`apple bundle ${data.receipt?.bundle_id}`);
      const matches = (data.receipt.in_app ?? []).filter(
        entry =>
          entry.product_id === receipt.storeProductId &&
          !entry.cancellation_date_ms &&
          (!receipt.transactionId || entry.transaction_id === receipt.transactionId),
      );
      const newestFirst = (left: LegacyInApp, right: LegacyInApp) =>
        Number(right.purchase_date_ms ?? 0) - Number(left.purchase_date_ms ?? 0);
      const latest = matches.sort(newestFirst)[0];
      if (!latest?.transaction_id) throw purchaseInvalid("apple product not in receipt");
      return { transactionId: latest.transaction_id, raw: { environment: where, transaction: latest } };
    }
    throw purchaseInvalid("apple receipt environment");
  }
}
