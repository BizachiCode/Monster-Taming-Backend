import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { MarketListing } from "../src/infrastructure/database/entities/MarketListing.js";
import { listingFee, saleProceeds, sweepExpiredListings } from "../src/modules/market/market.service.js";
import { Req } from "../src/modules/world/protocol.js";
import { bootServer, newPlayer } from "./_helpers.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";

let colyseus: ColyseusTestServer;

before(async () => {
  setGameData(loadGameData(FIXTURE_GAMEDATA));
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

const sess = (player: any) =>
  (colyseus.getRoomById(player.room.roomId) as any).world.sessions.get(player.room.sessionId);
const setup = (player: any, level = 10, gold = 1000) => {
  const character = sess(player).profile.character;
  character.level = level;
  character.gold = gold;
};
const request = (player: any, type: string, msg: object = {}) => player.room.request(type, msg);
const bag = (player: any, id: string) => sess(player).profile.count("bag", id);
const gold = (player: any) => sess(player).profile.character.gold;

test("market: list with fee, search, partial buy, tax by mail, cancel returns by mail", async () => {
  const seller = await newPlayer("Mkt_S");
  const playerB = await newPlayer("Mkt_B");
  const playerC = await newPlayer("Mkt_C");
  try {
    setup(seller, 1);
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "potion", quantity: 2, unitPrice: 20 })).reason,
      "LEVEL_TOO_LOW",
    );
    setup(seller);
    setup(playerB);
    setup(playerC, 10, 10);
    const potions = bag(seller, "potion");
    assert.ok(potions >= 4, `starter potions ${potions}`);
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "potion", quantity: 999, unitPrice: 20 })).reason,
      "NO_ITEM",
    );
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "potion", quantity: 1, unitPrice: 0 })).reason,
      "INVALID",
    );
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "potion", quantity: 1, unitPrice: 2e9 })).reason,
      "PRICE_TOO_HIGH",
    );

    const made = await request(seller, Req.MarketCreate, { itemId: "potion", quantity: 4, unitPrice: 25 });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.fee, listingFee(100));
    assert.equal(gold(seller), 1000 - made.fee);
    assert.equal(bag(seller, "potion"), potions - 4);

    const found = await request(playerB, Req.MarketSearch, { query: "poti" });
    assert.deepEqual(
      found.listings.map((listing: any) => [
        listing.id,
        listing.quantity,
        listing.unitPrice,
        listing.seller,
        listing.mine,
      ]),
      [[made.id, 4, 25, "Mkt_S", false]],
    );
    assert.equal((await request(seller, Req.MarketMine)).listings[0].mine, true);
    assert.equal((await request(seller, Req.MarketBuy, { listingId: made.id })).reason, "OWN_LISTING");
    assert.equal(
      (await request(playerC, Req.MarketBuy, { listingId: made.id, quantity: 1 })).reason,
      "NOT_ENOUGH_GOLD",
    );
    assert.equal(
      (await request(playerB, Req.MarketBuy, { listingId: made.id, quantity: 5 })).reason,
      "NOT_ENOUGH_LEFT",
    );

    const potB = bag(playerB, "potion");
    const bought = await request(playerB, Req.MarketBuy, { listingId: made.id, quantity: 3 });
    assert.equal(bought.ok, true, JSON.stringify(bought));
    assert.equal(gold(playerB), 1000 - 75);
    assert.equal(bag(playerB, "potion"), potB + 3);
    assert.equal((await dataSource().getRepository(MarketListing).findOneByOrFail({ id: made.id })).quantity, 1);

    // The seller's gold comes by mail, minus the tax.
    const box = await request(seller, Req.MailList);
    assert.equal(box.mails[0].gold, saleProceeds(75));
    // Its text travels as a key and parameters (the client writes it in the player's language), English as fallback.
    assert.deepEqual(
      [box.mails[0].key, box.mails[0].args, box.mails[0].from],
      [
        "market_sold",
        { itemId: "potion", quantity: 3, buyer: "Mkt_B", cost: 75, proceeds: saleProceeds(75) },
        "Market",
      ],
    );
    assert.match(box.mails[0].subject, /^Sold: .+ x3$/);
    assert.equal((await request(seller, Req.MailClaim, { id: box.mails[0].id })).ok, true);
    assert.equal(gold(seller), 1000 - made.fee + saleProceeds(75));

    // Someone else cannot cancel it; the seller can, and the last potion comes back by mail.
    assert.equal((await request(playerB, Req.MarketCancel, { listingId: made.id })).reason, "LISTING_NOT_FOUND");
    const cancelled = await request(seller, Req.MarketCancel, { listingId: made.id });
    assert.equal(cancelled.ok, true);
    const back = (await request(seller, Req.MailList)).mails.find((x: any) => x.id === cancelled.mailId);
    assert.deepEqual(back.items, [{ itemId: "potion", quantity: 1 }]);
    assert.deepEqual([back.key, back.args], ["market_cancelled", { itemId: "potion", quantity: 1 }]);
    assert.equal((await request(playerB, Req.MarketBuy, { listingId: made.id })).reason, "LISTING_NOT_FOUND");
  } finally {
    for (const player of [seller, playerB, playerC]) await player.room.leave();
  }
});

test("market: two buyers race for the last unit, expiry returns items, listing limit", async () => {
  const seller = await newPlayer("Mkr_S");
  const b1 = await newPlayer("Mkr_B1");
  const b2 = await newPlayer("Mkr_B2");
  const cfg = gameData().config.market;
  const saved = { ...cfg };
  try {
    setup(seller);
    setup(b1);
    setup(b2);
    const listing = await request(seller, Req.MarketCreate, { itemId: "captureball", quantity: 1, unitPrice: 10 });
    const p1 = bag(b1, "captureball");
    const p2 = bag(b2, "captureball");
    const [x, y] = await Promise.all([
      request(b1, Req.MarketBuy, { listingId: listing.id }),
      request(b2, Req.MarketBuy, { listingId: listing.id }),
    ]);
    assert.equal([x, y].filter(z => z.ok).length, 1, "sold once");
    const loser = x.ok ? b2 : b1;
    assert.equal(gold(loser), 1000, "the loser keeps the gold");
    assert.equal(bag(b1, "captureball") + bag(b2, "captureball"), p1 + p2 + 1, "one item delivered");

    const expiring = await request(seller, Req.MarketCreate, { itemId: "captureball", quantity: 2, unitPrice: 10 });
    await dataSource()
      .getRepository(MarketListing)
      .update({ id: expiring.id }, { expiresAt: new Date(Date.now() - 1000) });
    assert.equal(
      (await request(b1, Req.MarketSearch, { itemId: "captureball" })).listings.length,
      0,
      "expired listings are hidden",
    );
    assert.equal(await sweepExpiredListings(), 1);
    const back = (await request(seller, Req.MailList)).mails[0];
    assert.deepEqual([back.from, back.items], ["Market", [{ itemId: "captureball", quantity: 2 }]]);
    assert.equal(back.key, "market_expired");

    cfg.maxListingsPerPlayer = 1;
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "captureball", quantity: 1, unitPrice: 10 })).ok,
      true,
    );
    assert.equal(
      (await request(seller, Req.MarketCreate, { itemId: "captureball", quantity: 1, unitPrice: 10 })).reason,
      "LISTING_LIMIT",
    );
  } finally {
    Object.assign(cfg, saved);
    for (const player of [seller, b1, b2]) await player.room.leave();
  }
});
