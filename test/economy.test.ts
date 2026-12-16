import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { NEUTRAL } from "../src/domain/catalog/traits.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { PlayerRepository } from "../src/modules/player/player.repository.js";
import { base, bootServer, newPlayer, until } from "./_helpers.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";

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

const worldOf = (roomId: string) => (colyseus.getRoomById<WorldRoom>(roomId) as any).world;

test("shop: buy and sell with server prices, range and gold checks", async () => {
  const player = await newPlayer("Shopper");
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);

  assert.equal(
    (await player.room.request(Req.ShopBuy, { shopId: "mart", itemId: "potion", quantity: 1 })).reason,
    "OUT_OF_RANGE",
  );
  session.tamer.x = -5;
  session.tamer.z = 4;
  world.moved(session.tamer);
  assert.equal(
    (await player.room.request(Req.ShopBuy, { shopId: "mart", itemId: "potion", quantity: 1 })).reason,
    "NOT_ENOUGH_GOLD",
  );

  session.profile.character.gold = 100;
  const buy = await player.room.request(Req.ShopBuy, { shopId: "mart", itemId: "captureball", quantity: 3 });
  assert.equal(buy.ok, true, JSON.stringify(buy));
  assert.equal(buy.gold, 40);
  assert.equal(session.profile.count("bag", "captureball"), 13);

  const sell = await player.room.request(Req.ShopSell, { shopId: "mart", itemId: "potion", quantity: 2 });
  assert.equal(sell.ok, true);
  assert.equal(sell.earned, 14); // floor(15 * 0.5) * 2
  assert.equal(session.profile.character.gold, 54);
  assert.equal(
    (await player.room.request(Req.ShopSell, { shopId: "mart", itemId: "potion", quantity: 99 })).reason,
    "NO_ITEM",
  );
  assert.equal(
    (await player.room.request(Req.ShopBuy, { shopId: "mart", itemId: "potion", quantity: -1 })).reason,
    "INVALID",
  );
  await player.room.leave();
});

test("combat: defeating a wild pet grants gold", async () => {
  const player = await newPlayer("Hunter");
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);
  session.tamer.x = 35;
  world.moved(session.tamer);
  world.grid.setObserver(session, 35, 0);
  assert.equal((await player.room.request(Req.Summon, { petUid: player.profile.party[0].uid })).ok, true);
  world.wild.tick(0.1, world.now() + 2000);
  const target: any = [...world.fighters.values()].find((fighter: any) => fighter.kind === "wild");
  session.pet.x = target.x - 1;
  session.pet.z = target.z;
  world.moved(session.pet);
  target.hp = 1;
  const before = session.profile.character.gold;
  assert.equal((await player.room.request(Req.Cast, { skillId: "tackle", targetId: target.id })).ok, true);
  await until(() => (player.inbox[S2C.Exp]?.length ?? 0) > 0);
  assert.ok(player.inbox[S2C.Exp][0].gold > 0, JSON.stringify(player.inbox[S2C.Exp][0]));
  assert.equal(session.profile.character.gold, before + player.inbox[S2C.Exp][0].gold);
  await player.room.leave();
});

test("trade: items, pet and gold swap atomically and persist without duplicates", async () => {
  const playerA = await newPlayer("Trader_A", 1);
  const playerB = await newPlayer("Trader_B", 2);
  const world = worldOf(playerA.room.roomId);
  const sa = world.sessions.get(playerA.room.sessionId);
  const sb = world.sessions.get(playerB.room.sessionId);
  sa.profile.character.gold = 500;
  // A captured a second pet so it can trade one away.
  const extra = sa.profile.addPet(world.gd, 10, 4, "world", NEUTRAL);
  const aTamer = `t${playerA.profile.character.id}`;
  const bTamer = `t${playerB.profile.character.id}`;

  assert.equal((await playerA.room.request(Req.TradeRequest, { targetId: bTamer })).ok, true);
  await until(() => (playerB.inbox[S2C.TradeRequested]?.length ?? 0) > 0);
  assert.equal(playerB.inbox[S2C.TradeRequested][0].from, aTamer);
  assert.equal((await playerB.room.request(Req.TradeRespond, { fromId: aTamer, accept: true })).ok, true);
  await until(() => (playerA.inbox[S2C.TradeState]?.length ?? 0) > 0);

  // Invalid offers are refused.
  assert.equal(
    (await playerA.room.request(Req.TradeOffer, { items: [{ itemId: "potion", quantity: 99 }] })).reason,
    "NO_ITEM",
  );
  assert.equal((await playerA.room.request(Req.TradeOffer, { gold: 9999 })).reason, "NOT_ENOUGH_GOLD");

  const offerA = await playerA.room.request(Req.TradeOffer, {
    items: [{ itemId: "captureball", quantity: 4 }],
    pets: [extra.id],
    gold: 120,
  });
  assert.equal(offerA.ok, true, JSON.stringify(offerA));
  const offerB = await playerB.room.request(Req.TradeOffer, { items: [{ itemId: "potion", quantity: 2 }] });
  assert.equal(offerB.ok, true);

  // A confirmation of an outdated version is refused.
  assert.equal((await playerA.room.request(Req.TradeConfirm, { version: offerA.version })).reason, "OFFER_CHANGED");
  assert.equal((await playerA.room.request(Req.TradeConfirm, { version: offerB.version })).ok, true);
  const done = await playerB.room.request(Req.TradeConfirm, { version: offerB.version });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.done, true);
  await until(() => (playerA.inbox[S2C.TradeDone]?.length ?? 0) > 0 && (playerB.inbox[S2C.TradeDone]?.length ?? 0) > 0);
  assert.equal(playerB.inbox[S2C.TradeDone][0].received.pets[0].uid, extra.id);

  // Memory
  assert.equal(sa.profile.character.gold, 380);
  assert.equal(sb.profile.character.gold, 120);
  assert.equal(sa.profile.count("bag", "captureball"), 6);
  assert.equal(sb.profile.count("bag", "captureball"), 14);
  assert.equal(sa.profile.count("bag", "potion"), 7);
  assert.ok(!sa.profile.pets.has(extra.id) && sb.profile.pets.has(extra.id));

  // Database: written together, exactly one owner of the pet.
  const [dbA, dbB] = await Promise.all([
    PlayerRepository.loadByAccount(playerA.auth.accountId),
    PlayerRepository.loadByAccount(playerB.auth.accountId),
  ]);
  assert.equal(dbA!.character.gold, 380);
  assert.equal(dbB!.character.gold, 120);
  assert.ok(!dbA!.pets.has(extra.id) && dbB!.pets.has(extra.id));
  const rows = await dataSource().query("SELECT characterId FROM pets WHERE id = ?", [extra.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].characterId, playerB.profile.character.id);

  // Walking apart ends a new trade.
  assert.equal((await playerA.room.request(Req.TradeRequest, { targetId: bTamer })).ok, true);
  await until(() => (playerB.inbox[S2C.TradeRequested]?.length ?? 0) > 1);
  assert.equal((await playerB.room.request(Req.TradeRespond, { fromId: aTamer, accept: true })).ok, true);
  sb.tamer.x = 40;
  world.moved(sb.tamer);
  world.trade.tick();
  await until(() => (playerA.inbox[S2C.TradeEnded] ?? []).some((msg: any) => msg.reason === "OUT_OF_RANGE"));
  assert.equal((await playerA.room.request(Req.TradeOffer, { gold: 1 })).reason, "NOT_TRADING");

  await playerA.room.leave();
  await playerB.room.leave();
});

test("admin: lookup, grant (online and offline), ban kicks and blocks login", async () => {
  const key = process.env.ADMIN_API_KEY!;
  const admin = (path: string, body?: unknown) =>
    fetch(`${base}/admin${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-admin-key": key },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async res => ({ status: res.status, body: (await res.json()) as any }));

  assert.equal(
    (
      await fetch(`${base}/admin/players?name=x`, {
        headers: { "x-admin-key": "wrong-key-wrong-key-wrong" },
      })
    ).status,
    401,
  );

  const player = await newPlayer("Banme");
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);
  const found = await admin("/players?name=Banme");
  assert.equal(found.body[0].online, true);

  const response = await admin("/grant", {
    characterName: "Banme",
    gold: 250,
    items: [{ itemId: "revive", quantity: 2 }],
  });
  assert.equal(response.body.applied, "online", JSON.stringify(response.body));
  await until(() => session.profile.character.gold === 250 && session.profile.count("bag", "revive") === 2);

  let left = false;
  player.room.onLeave(() => {
    left = true;
  });
  assert.equal((await admin("/ban", { characterName: "Banme", reason: "testing", hours: 1 })).body.ok, true);
  await until(() => left);
  const relog = await fetch(`${base}/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken: player.auth.refreshToken }),
  });
  assert.equal(relog.status, 401, "ban revokes refresh tokens");

  // Offline grant goes straight to the database.
  await admin("/unban", { characterName: "Banme" });
  for (let i = 0; i < 50 && (await admin("/players?name=Banme")).body[0].online; i++)
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await admin("/grant", { characterName: "Banme", gold: 5 })).body.applied, "offline");
  const db = await PlayerRepository.loadByAccount(player.auth.accountId);
  assert.equal(db!.character.gold, 255);
});
