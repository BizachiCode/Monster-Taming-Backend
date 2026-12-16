import fs from "node:fs";
import jwt from "jsonwebtoken";
import { env } from "../../../config/env.js";
import { logger } from "../../../shared/logging/logger.js";
import {
  purchaseInvalid,
  storeFetch,
  storeNotConfigured,
  storeUnavailable,
  type StoreDriver,
  type StoreReceipt,
  type VerifiedPurchase,
} from "../store-driver.js";
import { AppError } from "../../../shared/errors/app-error.js";

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";

/** The fields of a service account key the OAuth flow needs. */
interface ServiceAccount {
  client_email?: string;
  private_key?: string;
}

/** purchases.products.get (subset). purchaseState: 0 purchased, 1 cancelled, 2 pending. */
interface ProductPurchase {
  purchaseState?: number;
  consumptionState?: number;
  acknowledgementState?: number;
  orderId?: string;
  productId?: string;
  purchaseTimeMillis?: string;
  /** 0 = license tester (free), 1 = promo code, 2 = rewarded; absent = a real payment. */
  purchaseType?: number;
  regionCode?: string;
  quantity?: number;
}

/**
 * Google Play Billing: checks a purchase token with the Google Play Developer API (purchases.products.get), signed in
 * with a service account (OAuth 2 JWT bearer, token cached ~1 h), and acknowledges it once delivered (Google refunds
 * purchases left unacknowledged for 3 days). Consumables are consumed by the client when it confirms the order.
 * Env: GOOGLE_PLAY_PACKAGE_NAME + GOOGLE_PLAY_SERVICE_ACCOUNT_FILE (or _JSON).
 */
export class GooglePlayDriver implements StoreDriver {
  readonly platform = "google" as const;
  private cachedToken: { token: string; expiresAt: number; account: string } | null = null;

  configured(): boolean {
    return (
      !!env.GOOGLE_PLAY_PACKAGE_NAME && !!(env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE || env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)
    );
  }

  async verify(receipt: StoreReceipt): Promise<VerifiedPurchase> {
    if (!this.configured()) throw storeNotConfigured();
    const token = receipt.receipt.trim();
    if (!token) throw new AppError("IAP_INVALID_RECEIPT");
    const response = await storeFetch(this.purchaseUrl(receipt.storeProductId, token), {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    if (response.status === 404 || response.status === 410) throw purchaseInvalid(`google ${response.status}`);
    if (response.status === 401 || response.status === 403) {
      logger.error(`iap google: the service account was refused (${response.status}): ${await response.text()}`);
      throw storeNotConfigured();
    }
    if (!response.ok) {
      logger.warn(`iap google: purchases.products.get answered ${response.status}: ${await response.text()}`);
      if (response.status >= 500 || response.status === 429) throw storeUnavailable();
      throw purchaseInvalid(`google ${response.status}`);
    }
    const purchase = (await response.json()) as ProductPurchase;
    if (purchase.productId && purchase.productId !== receipt.storeProductId) throw new AppError("IAP_PRODUCT_MISMATCH");
    if (purchase.purchaseState === 2) throw new AppError("IAP_PURCHASE_PENDING", 409);
    if (purchase.purchaseState !== 0) throw purchaseInvalid(`google purchaseState ${purchase.purchaseState}`);
    return { transactionId: purchase.orderId || token, raw: purchase };
  }

  async acknowledge(receipt: StoreReceipt, verified: VerifiedPurchase): Promise<void> {
    if ((verified.raw as ProductPurchase | null)?.acknowledgementState === 1) return;
    const url = this.purchaseUrl(receipt.storeProductId, receipt.receipt.trim()) + ":acknowledge";
    const response = await storeFetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.accessToken()}`, "content-type": "application/json" },
      body: "{}",
    });
    // 400 / 409: already acknowledged or consumed by the client meanwhile.
    if (!response.ok && response.status !== 400 && response.status !== 409)
      logger.warn(`iap google: acknowledge answered ${response.status}: ${await response.text()}`);
  }

  private purchaseUrl(productId: string, token: string) {
    return (
      `${API}/${encodeURIComponent(env.GOOGLE_PLAY_PACKAGE_NAME)}/purchases/products/` +
      `${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`
    );
  }

  private serviceAccount(): ServiceAccount {
    try {
      const text =
        env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || fs.readFileSync(env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE, "utf8");
      return JSON.parse(text) as ServiceAccount;
    } catch (error) {
      logger.error("iap google: cannot read the service account key", error);
      throw storeNotConfigured();
    }
  }

  /** OAuth 2 access token of the service account (JWT bearer grant), cached until a minute before it expires. */
  private async accessToken(): Promise<string> {
    const account = this.serviceAccount();
    if (!account.client_email || !account.private_key) {
      logger.error("iap google: the service account key has no client_email / private_key");
      throw storeNotConfigured();
    }
    const now = Date.now();
    const cached = this.cachedToken;
    if (cached && cached.account === account.client_email && now < cached.expiresAt - 60_000) return cached.token;
    let assertion: string;
    try {
      assertion = jwt.sign({ scope: SCOPE }, account.private_key, {
        algorithm: "RS256",
        issuer: account.client_email,
        audience: TOKEN_URL,
        expiresIn: 3600,
      });
    } catch (error) {
      logger.error("iap google: the service account's private key is not valid", error);
      throw storeNotConfigured();
    }
    const response = await storeFetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!response.ok) {
      logger.error(`iap google: OAuth token exchange answered ${response.status}: ${await response.text()}`);
      throw response.status >= 500 ? storeUnavailable() : storeNotConfigured();
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw storeUnavailable();
    this.cachedToken = {
      token: body.access_token,
      expiresAt: now + Math.max(60, body.expires_in ?? 3600) * 1000,
      account: account.client_email,
    };
    return body.access_token;
  }
}
