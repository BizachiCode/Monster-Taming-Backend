import { gameData } from "../../config/catalog.js";
import * as rules from "../../domain/rules/MarketRules.js";
import type { MarketListing } from "../../infrastructure/database/entities/MarketListing.js";
import { transaction } from "../../infrastructure/database/unit-of-work.js";
import { logger } from "../../shared/logging/logger.js";
import { insertSystemMail, notifyMail, systemMailText, systemNotice } from "../mail/mail.service.js";
import { MarketRepository } from "./market.repository.js";

export interface ListingView {
  id: number;
  itemId: string;
  quantity: number;
  unitPrice: number;
  seller: string;
  expiresAt: string;
  mine: boolean;
}

export const listingView = (listing: MarketListing, me: number): ListingView => ({
  id: listing.id,
  itemId: listing.itemId,
  quantity: listing.quantity,
  unitPrice: listing.unitPrice,
  seller: listing.sellerName,
  expiresAt: listing.expiresAt.toISOString(),
  mine: listing.sellerId === me,
});

/** Fee paid to list `total` gold worth of items. */
export const listingFee = (total: number) => rules.listingFee(total, gameData().config.market);

/** What the seller receives for a sale of `total` gold. */
export const saleProceeds = (total: number) => rules.saleProceeds(total, gameData().config.market);

/** The mail that brings back what is left of a listing ("cancelled" or "expired"). */
export function returnMail(listing: MarketListing, why: "cancelled" | "expired") {
  return {
    ...systemMailText(why === "cancelled" ? "market_cancelled" : "market_expired", {
      itemId: listing.itemId,
      quantity: listing.quantity,
    }),
    items: [{ itemId: listing.itemId, quantity: listing.quantity }],
  };
}

/**
 * Removes a listing and mails what is left of it back to the seller (inside the caller's transaction).
 * Returns the mail id, 0 when the listing changed or is gone.
 */
export async function returnListing(listing: MarketListing, why: "cancelled" | "expired") {
  if (!(await MarketRepository.removeUnchanged(listing.id, listing.quantity))) return 0;
  return insertSystemMail(listing.sellerId, returnMail(listing, why));
}

/** The seller takes a listing down: what is left goes back by mail. Returns the mail id, 0 if it is gone. */
export function cancelListing(listing: MarketListing) {
  return transaction(() => returnListing(listing, "cancelled"));
}

/** Expired listings go back to their sellers by mail. Returns how many. */
export async function sweepExpiredListings(now = new Date()) {
  let expired = 0;
  for (const listing of await MarketRepository.findExpired(now)) {
    const mailId = await transaction(() => returnListing(listing, "expired"));
    if (!mailId) continue;
    expired++;
    await notifyMail(listing.sellerId, systemNotice(mailId, returnMail(listing, "expired")));
  }
  if (expired) logger.info(`market sweep: ${expired} listings expired`);
  return expired;
}
