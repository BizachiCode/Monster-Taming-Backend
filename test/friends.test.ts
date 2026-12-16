import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, newPlayer, until } from "./_helpers.js";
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

test("friends: request, accept, list with presence, whisper, offline", async () => {
  const playerA = await newPlayer("Fri_A");
  const playerB = await newPlayer("Fri_B");

  assert.equal((await playerA.room.request(Req.FriendRequest, { name: "Nobody_Here" })).reason, "PLAYER_NOT_FOUND");
  assert.equal(
    (await playerA.room.request(Req.FriendRequest, { name: "fri_b" })).ok,
    true,
    "names are case-insensitive",
  );
  await until(() =>
    (playerB.inbox[S2C.FriendEvent] ?? []).some((msg: any) => msg.kind === "request" && msg.name === "Fri_A"),
  );
  assert.equal((await playerA.room.request(Req.FriendRequest, { name: "Fri_B" })).reason, "REQUEST_PENDING");

  const incoming = (await playerB.room.request(Req.FriendList, {})).friends;
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].relation, "incoming");
  assert.equal(
    (await playerB.room.request(Req.FriendRespond, { characterId: incoming[0].characterId, accept: true })).ok,
    true,
  );
  await until(() => (playerA.inbox[S2C.FriendEvent] ?? []).some((msg: any) => msg.kind === "accepted"));

  const list = (await playerA.room.request(Req.FriendList, {})).friends;
  assert.equal(list[0].relation, "friend");
  assert.equal(list[0].online, true);
  assert.equal(list[0].mapId, "world");
  const joinedSeen = Date.parse(list[0].lastSeenAt);
  assert.ok(Date.now() - joinedSeen < 60_000, "lastSeenAt stamped when the friend joined");

  // Chat and whispers share one rate limit (and one clock): a whisper after chat works.
  assert.equal((await playerA.room.request(Req.Chat, { text: "hello" })).ok, true);
  await new Promise(resolve => setTimeout(resolve, 1100));

  // Whisper (rich text stripped), echoed to the sender.
  const reply = await playerA.room.request(Req.Whisper, { name: "Fri_B", text: "<b>psst</b> hi" });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  await until(() => (playerB.inbox[S2C.Whisper] ?? []).length > 0 && (playerA.inbox[S2C.Whisper] ?? []).length > 0);
  const wb = playerB.inbox[S2C.Whisper][0];
  assert.deepEqual([wb.from, wb.to, wb.text, wb.channel], ["Fri_A", "Fri_B", "psst hi", "whisper"]);
  assert.equal((await playerA.room.request(Req.Whisper, { name: "Fri_B", text: "again" })).reason, "CHAT_TOO_FAST");

  const leftAt = Date.now();
  await playerB.room.leave();
  for (let i = 0; i < 50; i++) {
    const reply = (await playerA.room.request(Req.FriendList, {})).friends;
    if (!reply[0].online) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const after = (await playerA.room.request(Req.FriendList, {})).friends;
  assert.equal(after[0].online, false);
  assert.equal(after[0].mapId, null);
  // Offline: lastSeenAt is when they left (stamped by the leave), an ISO date.
  let seen = after[0].lastSeenAt;
  for (let i = 0; i < 40 && Date.parse(seen) < leftAt - 1000; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    seen = (await playerA.room.request(Req.FriendList, {})).friends[0].lastSeenAt;
  }
  assert.match(seen, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(Math.abs(Date.parse(seen) - leftAt) < 10_000, `last seen at the leave (${seen})`);
  assert.ok(Date.parse(seen) >= joinedSeen, "moves forward");
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal((await playerA.room.request(Req.Whisper, { name: "Fri_B", text: "there?" })).reason, "NOT_ONLINE");

  assert.equal((await playerA.room.request(Req.FriendRemove, { characterId: after[0].characterId })).ok, true);
  assert.equal((await playerA.room.request(Req.FriendList, {})).friends.length, 0);
  await playerA.room.leave();
});
