import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import type { ColyseusTestServer } from "@colyseus/testing";
import { loadGameData, setGameData } from "../src/config/catalog.js";
import { env } from "../src/config/env.js";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { IapPurchase } from "../src/infrastructure/database/entities/IapPurchase.js";
import { PlayerRepository } from "../src/modules/player/player.repository.js";
import { AppError } from "../src/shared/errors/app-error.js";
import type { StoreDriver, StoreReceipt } from "../src/modules/iap/store-driver.js";
import { StoreDrivers } from "../src/modules/iap/store-drivers.js";
import { openTestDatabase } from "./_database.js";
import { base, bootServer, newPlayer, post, until } from "./_helpers.js";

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

afterEach(() => {
  env.IAP_TEST_MODE = false;
  StoreDrivers.reset();
});

const purchases = () => dataSource().getRepository(IapPurchase);
const accountOf = (token: string) => Number((jwt.decode(token) as { sub: number | string }).sub);
const sess = (player: any) =>
  (colyseus.getRoomById(player.room.roomId) as any).world.sessions.get(player.room.sessionId);

async function get(path: string, token: string) {
  const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json()) as any };
}

/** A tamer that never joined the world (its profile only exists in the database). */
async function offlinePlayer(name: string) {
  const deviceId = `dev_${name}_${Math.random().toString(36).slice(2)}`.padEnd(40, "x");
  const auth = await post("/auth/guest", { deviceId });
  assert.equal(auth.status, 200, JSON.stringify(auth.body));
  const created = await post("/api/character", { name, characterIndex: 0, starterSpeciesId: 1 }, auth.body.token);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return { token: auth.body.token as string, accountId: accountOf(auth.body.token) };
}

const validate = (token: string, body: object) => post("/api/iap/validate", body, token);

test("iap: the catalog lists the products, test mode and the configured stores", async () => {
  env.IAP_TEST_MODE = true;
  const player = await offlinePlayer("Iap_Catalog");
  const res = await get("/api/iap/products", player.token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.testMode, true);
  assert.deepEqual(res.body.platforms, { google: false, apple: false, test: true });
  assert.deepEqual(
    res.body.products.map((product: any) => product.id),
    ["gold_pouch", "potion_pack", "starter_bundle"],
  );
  const pack = res.body.products.find((product: any) => product.id === "potion_pack");
  assert.equal(pack.googleId, "com.test.potions");
  assert.deepEqual(pack.items, [{ itemId: "potion", quantity: 3 }]);
  assert.deepEqual(res.body.owned, []);
  assert.equal((await get("/api/iap/products", "nope")).status, 401);
});

test("iap: test mode grants an online tamer live, once per transaction", async () => {
  env.IAP_TEST_MODE = true;
  const player = await newPlayer("Iap_Online");
  try {
    const character = sess(player).profile.character;
    const gold = character.gold;
    const first = await validate(player.auth.token, {
      platform: "test",
      productId: "gold_pouch",
      transactionId: "t-1",
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.purchase.applied, "online");
    assert.equal(first.body.purchase.duplicate, false);
    assert.equal(first.body.purchase.test, true);
    assert.equal(first.body.purchase.gold, 500);
    await until(() => character.gold === gold + 500);

    // The same transaction again (client retry, re-delivered order): answered, not paid twice.
    const again = await validate(player.auth.token, {
      platform: "test",
      productId: "gold_pouch",
      transactionId: "t-1",
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.purchase.duplicate, true);
    assert.equal(again.body.purchase.id, first.body.purchase.id);
    assert.equal(character.gold, gold + 500);

    // A consumable can be bought again with a new transaction.
    const second = await validate(player.auth.token, {
      platform: "test",
      productId: "gold_pouch",
      transactionId: "t-2",
    });
    assert.equal(second.body.purchase.duplicate, false);
    await until(() => character.gold === gold + 1000);

    const rows = await purchases().find({ where: { accountId: accountOf(player.auth.token) } });
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.platform === "test" && row.status === "granted" && row.appliedTo === "online"));
  } finally {
    await player.room.leave();
  }
});

test("iap: test mode writes the saved profile of an offline tamer", async () => {
  env.IAP_TEST_MODE = true;
  const player = await offlinePlayer("Iap_Offline");
  const before = await PlayerRepository.loadByAccount(player.accountId);
  assert.ok(before);
  const res = await validate(player.token, { platform: "test", productId: "potion_pack", transactionId: "off-1" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.purchase.applied, "offline");
  assert.deepEqual(res.body.purchase.items, [{ itemId: "potion", quantity: 3 }]);
  const saved = await PlayerRepository.loadByAccount(player.accountId);
  assert.equal(saved?.count("bag", "potion"), before.count("bag", "potion") + 3);
  const row = await purchases().findOneByOrFail({ id: res.body.purchase.id });
  assert.equal(row.status, "granted");
  assert.equal(row.appliedTo, "offline");
  assert.equal(row.characterId, saved?.character.id);
});

test("iap: a non-consumable is owned once per account", async () => {
  env.IAP_TEST_MODE = true;
  const player = await offlinePlayer("Iap_Bundle");
  const first = await validate(player.token, { platform: "test", productId: "starter_bundle", transactionId: "b-1" });
  assert.equal(first.body.purchase.duplicate, false);
  const second = await validate(player.token, { platform: "test", productId: "starter_bundle", transactionId: "b-2" });
  assert.equal(second.status, 200);
  assert.equal(second.body.purchase.duplicate, true);
  assert.equal(second.body.purchase.id, first.body.purchase.id);
  const saved = await PlayerRepository.loadByAccount(player.accountId);
  assert.equal(saved?.count("bag", "captureball"), 10 + 5); // starter items + one bundle
  assert.deepEqual((await get("/api/iap/products", player.token)).body.owned, ["starter_bundle"]);
});

test("iap: with test mode off, test purchases and fake store receipts are refused", async () => {
  env.IAP_TEST_MODE = false;
  const player = await offlinePlayer("Iap_Off");
  const testBuy = await validate(player.token, { platform: "test", productId: "gold_pouch", transactionId: "x-1" });
  assert.equal(testBuy.status, 403);
  assert.equal(testBuy.body.error, "IAP_TEST_MODE_OFF");
  const fake = JSON.stringify({ Store: "fake", TransactionID: "fake-1", Payload: "ThisIsFakeReceiptData" });
  const fakeBuy = await validate(player.token, { platform: "google", productId: "gold_pouch", receipt: fake });
  assert.equal(fakeBuy.status, 403);
  assert.equal(fakeBuy.body.error, "IAP_TEST_MODE_OFF");
  assert.equal(await purchases().count({ where: { accountId: player.accountId } }), 0);
  assert.equal((await get("/api/iap/products", player.token)).body.testMode, false);

  // The editor's fake store is a test purchase once test mode is on.
  env.IAP_TEST_MODE = true;
  const accepted = await validate(player.token, {
    platform: "google",
    productId: "gold_pouch",
    receipt: fake,
    transactionId: "fake-1",
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.purchase.platform, "test");
});

test("iap: unknown products, bad platforms and unconfigured stores are refused", async () => {
  env.IAP_TEST_MODE = true;
  const player = await offlinePlayer("Iap_Bad");
  const unknown = await validate(player.token, { platform: "test", productId: "nope", transactionId: "u-1" });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, "IAP_UNKNOWN_PRODUCT");
  const platform = await validate(player.token, { platform: "stripe", productId: "gold_pouch", receipt: "r" });
  assert.equal(platform.body.error, "IAP_INVALID_PLATFORM");
  const google = await validate(player.token, { platform: "google", productId: "gold_pouch", receipt: "token" });
  assert.equal(google.status, 503);
  assert.equal(google.body.error, "IAP_STORE_NOT_CONFIGURED");
  const big = await validate(player.token, { platform: "test", productId: "gold_pouch", receipt: "x".repeat(70_000) });
  assert.equal(big.body.error, "IAP_INVALID_RECEIPT");

  // No tamer yet: nothing to deliver to.
  const auth = await post("/auth/guest", { deviceId: "dev_iap_nochar".padEnd(40, "x") });
  const none = await validate(auth.body.token, { platform: "test", productId: "gold_pouch", transactionId: "n-1" });
  assert.equal(none.status, 404);
  assert.equal(none.body.error, "NO_CHARACTER");
  assert.equal(await purchases().count({ where: { accountId: player.accountId } }), 0);
});

/** A Google Play stand-in: tokens "paid-*" are paid, "pending-*" wait for payment, anything else is unknown. */
function fakeGoogle() {
  const acknowledged: string[] = [];
  const driver: StoreDriver = {
    platform: "google",
    configured: () => true,
    async verify(receipt: StoreReceipt) {
      if (receipt.receipt.startsWith("pending-")) throw new AppError("IAP_PURCHASE_PENDING", 409);
      if (!receipt.receipt.startsWith("paid-")) throw new AppError("IAP_PURCHASE_INVALID", 400);
      return { transactionId: "GPA." + receipt.receipt, raw: { productId: receipt.storeProductId, purchaseState: 0 } };
    },
    async acknowledge(receipt: StoreReceipt) {
      acknowledged.push(receipt.receipt);
    },
  };
  return { driver, acknowledged };
}

test("iap: store purchases are verified, delivered once, acknowledged and never shared between accounts", async () => {
  const google = fakeGoogle();
  StoreDrivers.use(google.driver);
  const buyer = await offlinePlayer("Iap_Store");
  const other = await offlinePlayer("Iap_Thief");
  // The client may send the store's product id: it maps to the catalog product.
  const body = { platform: "google", productId: "com.test.potions", receipt: "paid-1" };
  const first = await validate(buyer.token, body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.purchase.productId, "potion_pack");
  assert.equal(first.body.purchase.platform, "google");
  assert.equal(first.body.purchase.transactionId, "GPA.paid-1");
  assert.equal(first.body.purchase.test, false);
  await until(() => google.acknowledged.length === 1);

  const again = await validate(buyer.token, body);
  assert.equal(again.body.purchase.duplicate, true);
  const replay = await validate(other.token, body);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, "IAP_TRANSACTION_USED");

  const pending = await validate(buyer.token, { ...body, receipt: "pending-1" });
  assert.equal(pending.body.error, "IAP_PURCHASE_PENDING");
  const invalid = await validate(buyer.token, { ...body, receipt: "forged" });
  assert.equal(invalid.body.error, "IAP_PURCHASE_INVALID");
  assert.equal(await purchases().count({ where: { accountId: buyer.accountId } }), 1);
  const saved = await PlayerRepository.loadByAccount(buyer.accountId);
  assert.equal(saved?.count("bag", "potion"), 5 + 3);
  assert.equal(google.acknowledged.length, 1);
});

test("iap: a delivery left pending is retried once it is stale, never while it may still run", async () => {
  env.IAP_TEST_MODE = true;
  const player = await offlinePlayer("Iap_Retry");
  const character = (await PlayerRepository.loadByAccount(player.accountId))!.character;
  await purchases().insert({
    accountId: player.accountId,
    characterId: character.id,
    platform: "test",
    productId: "gold_pouch",
    transactionId: "stuck-1",
    status: "pending",
    appliedTo: null,
    rewards: { gold: 500, items: [] },
    storeResponse: null,
    grantedAt: null,
  });
  const busy = await validate(player.token, { platform: "test", productId: "gold_pouch", transactionId: "stuck-1" });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, "IAP_IN_PROGRESS");

  await purchases().update({ transactionId: "stuck-1" }, { updatedAt: new Date(Date.now() - 5 * 60_000) });
  const retried = await validate(player.token, { platform: "test", productId: "gold_pouch", transactionId: "stuck-1" });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.purchase.duplicate, false);
  const saved = await PlayerRepository.loadByAccount(player.accountId);
  assert.equal(saved?.character.gold, character.gold + 500);
  assert.equal((await purchases().findOneByOrFail({ transactionId: "stuck-1" })).status, "granted");
});
