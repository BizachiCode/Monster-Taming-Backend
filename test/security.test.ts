import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Account } from "../src/infrastructure/database/entities/Account.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, base, newPlayer, post, until } from "./_helpers.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";

/**
 * Broken object level authorization (BOLA / IDOR): every request that carries an
 * id is replayed with ids that belong to someone else, and with hostile payloads.
 */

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

const get = async (path: string, token?: string) => {
  const res = await fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: (await res.json()) as any };
};

test("idor: a player cannot act on another player's pets", async () => {
  const playerA = await newPlayer("Sec_A");
  const playerB = await newPlayer("Sec_B");
  const petB: string = playerB.profile.party[0].uid;
  const before = (await playerB.room.request(Req.Profile, {})).profile;

  const attempts: [string, Record<string, unknown>][] = [
    [Req.Summon, { petUid: petB }],
    [Req.PetRename, { petUid: petB, name: "Pwned" }],
    [Req.PetRelease, { petUid: petB }],
    [Req.PartyDeposit, { petUid: petB }],
    [Req.PartyWithdraw, { petUid: petB }],
    [Req.PetEvolve, { petUid: petB, toSpeciesId: 2 }],
    [Req.UseItem, { petUid: petB, itemId: "potion" }],
  ];
  for (const [type, msg] of attempts) {
    const reply = await playerA.room.request(type, msg);
    assert.equal(reply.ok, false, `${type} accepted a foreign pet`);
    assert.notEqual(reply.reason, "SERVER_ERROR", type);
  }
  const afterB = (await playerB.room.request(Req.Profile, {})).profile;
  assert.deepEqual(afterB.party, before.party, "the victim's pets are untouched");

  // B's summoned pet is not capturable, and A's trade offer cannot contain it.
  const summoned = await playerB.room.request(Req.Summon, { petUid: petB });
  assert.equal(summoned.ok, true);
  assert.equal(
    (await playerA.room.request(Req.Capture, { targetId: summoned.entityId, itemId: "captureball" })).reason,
    "INVALID_TARGET",
  );
  await playerB.room.request(Req.Recall, {});

  const tamerB = `t${playerB.profile.character.id}`;
  assert.equal((await playerA.room.request(Req.TradeRequest, { targetId: tamerB })).ok, true);
  await until(() => (playerB.inbox[S2C.TradeRequested] ?? []).length > 0);
  assert.equal(
    (await playerB.room.request(Req.TradeRespond, { fromId: `t${playerA.profile.character.id}`, accept: true })).ok,
    true,
  );
  assert.equal(
    (await playerA.room.request(Req.TradeOffer, { items: [], pets: [petB], gold: 0 })).reason,
    "UNKNOWN_PET",
  );
  // Type confusion on amounts.
  for (const bad of [
    { gold: -100 },
    { gold: 1.5 },
    { gold: "100" },
    { items: [{ itemId: "captureball", quantity: -1 }] },
    { items: [{ itemId: "captureball", quantity: 0.5 }] },
    { items: [{ itemId: "captureball", quantity: 1e9 }] },
  ]) {
    const reply = await playerA.room.request(Req.TradeOffer, { items: [], pets: [], gold: 0, ...bad });
    assert.equal(reply.ok, false, `offer ${JSON.stringify(bad)} accepted`);
  }
  await playerA.room.request(Req.TradeCancel, {});
  await playerA.room.leave();
  await playerB.room.leave();
});

test("idor: a third player cannot answer invites addressed to someone else", async () => {
  const playerA = await newPlayer("Sec_C");
  const playerB = await newPlayer("Sec_D");
  const playerC = await newPlayer("Sec_E");
  const tamerA = `t${playerA.profile.character.id}`;
  const tamerB = `t${playerB.profile.character.id}`;

  assert.equal((await playerA.room.request(Req.TradeRequest, { targetId: tamerB })).ok, true);
  assert.equal((await playerC.room.request(Req.TradeRespond, { fromId: tamerA, accept: true })).reason, "NO_REQUEST");
  assert.equal((await playerA.room.request(Req.GroupInvite, { targetId: tamerB })).ok, true);
  assert.equal((await playerC.room.request(Req.GroupRespond, { fromId: tamerA, accept: true })).reason, "NO_REQUEST");
  // Only the leader kicks.
  assert.equal((await playerB.room.request(Req.GroupRespond, { fromId: tamerA, accept: true })).ok, true);
  assert.equal((await playerC.room.request(Req.GroupKick, { targetId: tamerB })).reason, "NOT_LEADER");
  assert.equal((await playerB.room.request(Req.GroupKick, { targetId: tamerA })).reason, "NOT_LEADER");
  assert.equal((await playerC.room.request(Req.DuelRespond, { fromId: tamerA, accept: true })).reason, "NO_REQUEST");

  // Friends are keyed by character id: C cannot accept or delete A → B.
  assert.equal((await playerA.room.request(Req.FriendRequest, { name: "Sec_D" })).ok, true);
  assert.equal(
    (await playerC.room.request(Req.FriendRespond, { characterId: playerA.profile.character.id, accept: true })).reason,
    "NO_REQUEST",
  );
  assert.equal(
    (await playerC.room.request(Req.FriendRemove, { characterId: playerA.profile.character.id })).reason,
    "NOT_FRIENDS",
  );
  // A cannot accept its own request on B's behalf.
  assert.equal(
    (await playerA.room.request(Req.FriendRespond, { characterId: playerB.profile.character.id, accept: true })).reason,
    "NO_REQUEST",
  );
  const list = (await playerB.room.request(Req.FriendList, {})).friends;
  assert.equal(list.length, 1);
  assert.equal(list[0].relation, "incoming", "still pending");
  await playerA.room.leave();
  await playerB.room.leave();
  await playerC.room.leave();
});

test("hostile payloads are refused without server errors", async () => {
  const payloads: unknown[] = [
    null,
    42,
    [1, 2],
    { petUid: "__proto__" },
    { petUid: "constructor" },
    { itemId: "__proto__", petUid: "toString" },
    { petUid: { $ne: null } },
    { petUid: ["a"] },
    { petUid: "x".repeat(2_000) },
    { shopId: "__proto__", itemId: "__proto__", quantity: 1 },
    { itemId: "captureball", quantity: -5 },
    { itemId: "captureball", quantity: Number.MAX_SAFE_INTEGER + 2 },
  ];
  const types = [
    Req.Summon,
    Req.PetRename,
    Req.PetRelease,
    Req.UseItem,
    Req.ShopBuy,
    Req.ShopSell,
    Req.ItemDrop,
    Req.ItemToWarehouse,
    Req.QuestAccept,
    Req.QuestTurnIn,
    Req.NpcTalk,
    Req.Portal,
    Req.Heal,
    Req.Capture,
    Req.Cast,
  ];
  // Three attackers in parallel, each paced under the per-category rate limit
  // (flooding gets a client kicked, which is tested elsewhere).
  const attackers = await Promise.all([newPlayer("Sec_F"), newPlayer("Sec_G"), newPlayer("Sec_H")]);
  await Promise.all(
    attackers.map(async (playerA, i) => {
      for (const type of types.filter((_, index) => index % attackers.length === i)) {
        for (const payload of payloads) {
          const reply = await playerA.room.request(type, payload as any);
          assert.equal(reply.ok, false, `${type} accepted ${JSON.stringify(payload)?.slice(0, 60)}`);
          assert.notEqual(reply.reason, "SERVER_ERROR", `${type} crashed on ${JSON.stringify(payload)?.slice(0, 60)}`);
          await new Promise(resolve => setTimeout(resolve, 140));
        }
      }
      const profile = (await playerA.room.request(Req.Profile, {})).profile;
      assert.equal(profile.gold, playerA.profile.gold);
      assert.equal(profile.party.length, 1);
    }),
  );
  assert.ok(({} as any).polluted === undefined && Object.prototype.toString.call({}) === "[object Object]");
  for (const playerA of attackers) await playerA.room.leave();
});

test("auth: forged tokens are rejected", async () => {
  const response = await post("/auth/guest", { deviceId: "forge_" + "k".repeat(40) });
  const sub = response.body.accountId;
  const forged = [
    jwt.sign({ typ: "access", ver: 0 }, "wrong-secret", { subject: String(sub) }),
    jwt.sign({ typ: "access", ver: 0 }, "", { subject: String(sub), algorithm: "none" as any }),
    response.body.token.split(".").slice(0, 2).join(".") + ".", // stripped signature
    response.body.refreshToken, // refresh token as access token
  ];
  for (const t of forged) assert.equal((await get("/api/profile", t)).status, 401, t.slice(0, 30));
  // A token claims nothing beyond its own account: the body / query cannot pick another one.
  const other = await post("/auth/guest", { deviceId: "forge2_" + "k".repeat(40) });
  const created = await post(
    "/api/character",
    { name: "Forger", characterIndex: 0, starterSpeciesId: 1, accountId: other.body.accountId },
    response.body.token,
  );
  assert.equal(created.status, 200);
  assert.equal(
    (await get(`/api/profile?accountId=${other.body.accountId}`, other.body.token)).status,
    404,
    "the other account has no character",
  );
});

test("auth: guest keys are stored hashed and must be long", async () => {
  assert.equal((await post("/auth/guest", { deviceId: "short_key_1234567890" })).status, 400);
  const key = "hashme_" + "z".repeat(40);
  const response = await post("/auth/guest", { deviceId: key });
  assert.equal(response.status, 200);
  const row = await dataSource().getRepository(Account).findOneByOrFail({ id: response.body.accountId });
  assert.notEqual(row.guestKeyHash, key);
  assert.match(row.guestKeyHash ?? "", /^[0-9a-f]{64}$/);
  assert.equal(
    (await post("/auth/guest", { deviceId: key })).body.accountId,
    response.body.accountId,
    "same key, same account",
  );
});

test("auth: refresh tokens rotate atomically and reuse revokes the account", async () => {
  const response = await post("/auth/guest", { deviceId: "rotate_" + "r".repeat(40) });
  // Two concurrent refreshes with the same token: exactly one wins.
  const both = await Promise.all([
    post("/auth/refresh", { refreshToken: response.body.refreshToken }),
    post("/auth/refresh", { refreshToken: response.body.refreshToken }),
  ]);
  assert.equal(
    both.filter(response => response.status === 200).length,
    1,
    JSON.stringify(both.map(response => response.status)),
  );
  const fresh = both.find(response => response.status === 200)!.body;
  assert.equal((await get("/api/profile", fresh.token)).status, 404, "fresh token works (no character yet)");

  // Replaying the rotated token (a stolen copy) ends every session of the account,
  // once the retry grace window is over.
  assert.equal((await post("/auth/refresh", { refreshToken: response.body.refreshToken })).status, 401);
  assert.equal((await get("/api/profile", fresh.token)).status, 404, "a quick retry does not revoke");
  await dataSource().query("UPDATE refresh_tokens SET revokedAt = ? WHERE rotated = 1", [
    new Date(Date.now() - 60_000),
  ]);
  assert.equal((await post("/auth/refresh", { refreshToken: response.body.refreshToken })).status, 401);
  assert.equal(
    (await post("/auth/refresh", { refreshToken: fresh.refreshToken })).status,
    401,
    "the legit chain is revoked too",
  );
  assert.equal((await get("/api/profile", fresh.token)).status, 401, "access tokens of the old version die");
  // The real owner simply logs in again.
  assert.equal((await post("/auth/guest", { deviceId: "rotate_" + "r".repeat(40) })).status, 200);
});
