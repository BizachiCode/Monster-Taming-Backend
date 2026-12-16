/** Market fees (same formulas as GameConfigDef.MarketConfig in C#). */
export interface MarketFees {
  listingFeeRate: number;
  minListingFee: number;
  saleTaxRate: number;
}

/** Fee paid to list `total` gold worth of items. */
export const listingFee = (total: number, fees: MarketFees) =>
  Math.max(fees.minListingFee, Math.floor(total * fees.listingFeeRate + 1e-9));

/** What the seller receives for a sale of `total` gold. */
export const saleProceeds = (total: number, fees: MarketFees) =>
  Math.max(0, total - Math.floor(total * fees.saleTaxRate + 1e-9));
