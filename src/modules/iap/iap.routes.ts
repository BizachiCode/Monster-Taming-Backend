import express from "express";
import { env } from "../../config/env.js";
import { jsonRoute } from "../../shared/http/handler.js";
import { rateLimit } from "../../shared/http/rate-limit.js";
import { logger } from "../../shared/logging/logger.js";
import { AuthService } from "../account/auth.service.js";
import { claimsOf, requireAuth } from "../account/require-auth.js";
import { IapService, MAX_RECEIPT_LENGTH } from "./iap.service.js";

/**
 * In-app purchases, for a signed-in player (mounted on /api/iap before the global 16 kB body parser: app receipts are
 * bigger):
 * - GET /products → { testMode, platforms: { google, apple, test }, products, owned }
 * - POST /validate { platform: "google" | "apple" | "test", productId, receipt, transactionId? } → { purchase }
 */
export function iapRouter() {
  if (env.IAP_TEST_MODE) {
    if (env.NODE_ENV === "production")
      logger.warn(
        "IAP_TEST_MODE is ON in production: every purchase is granted WITHOUT payment (platform 'test'). " +
          "Use it only for a demo server; set IAP_TEST_MODE=false for a live game.",
      );
    else logger.info("IAP test mode: purchases are granted without payment (platform 'test').");
  }
  const router = express.Router();
  router.use(express.json({ limit: MAX_RECEIPT_LENGTH * 2 }));
  router.use(rateLimit({ windowMs: 60_000, max: 60, key: "iap" }));
  router.use(requireAuth);

  router.get(
    "/products",
    jsonRoute(async req => {
      const { sub, ver } = claimsOf(req);
      await AuthService.loadForSession(sub, ver);
      return IapService.catalog(sub);
    }),
  );

  // Each call may reach a store API: tighter than the reads.
  router.post(
    "/validate",
    rateLimit({ windowMs: 60_000, max: 20, key: "iap-validate" }),
    jsonRoute(async req => {
      const { sub, ver } = claimsOf(req);
      await AuthService.loadForSession(sub, ver);
      return { purchase: await IapService.validate(sub, req.body ?? {}) };
    }),
  );
  return router;
}
