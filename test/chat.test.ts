import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { PlayerReport } from "../src/infrastructure/database/entities/PlayerReport.js";
import { filterChat, isNameBanned } from "../src/domain/chat/ChatFilter.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, base, newPlayer, post, until, wait } from "./_helpers.js";
import { gameData, loadGameData, setGameData } from "../src/config/catalog.js";

let colyseus: ColyseusTestServer;
const ADMIN = { "content-type": "application/json", "x-admin-key": "test-admin-key-0123456789abcdef" };
const admin = async (path: string, body?: unknown) => {
  const res = await fetch(
    base + "/admin" + path,
    body === undefined ? { headers: ADMIN } : { method: "POST", headers: ADMIN, body: JSON.stringify(body) },
  );
  return { status: res.status, body: (await res.json()) as any };
};

before(async () => {
  setGameData(loadGameData(FIXTURE_GAMEDATA));
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

const lv = (player: any, level: number) => {
  const room = colyseus.getRoomById(player.room.roomId) as any;
  room.world.sessions.get(player.room.sessionId).profile.character.level = level;
};
/** Chat sends spaced out: the anti-flood bucket (burst 3, 1/s) is separate from the channel intervals. */
const say = async (player: any, msg: unknown) => {
  await wait(1050);
  return player.room.request(Req.Chat, msg);
};
const chats = (player: any) => (player.inbox[S2C.Chat] ?? []) as any[];

test("chat filter: rich text, banned words (also spaced out), links, names", () => {
  const cfg = { bannedWords: ["darn", "heck"], blockLinks: true };
  assert.equal(filterChat("<b>hi</b> you DARN thing", 140, cfg), "hi you **** thing");
  assert.equal(filterChat("h.e.c.k off", 140, cfg), "**** off");
  assert.equal(filterChat("visit www.scam.com now or http://x.y/z", 140, cfg), "visit *** now or ***");
  assert.equal(filterChat("free gold at scam.gg", 140, cfg), "free gold at ***");
  assert.equal(filterChat("darn", 140, cfg), "****");
  assert.ok(isNameBanned("XxDarnxX", cfg) && !isNameBanned("Daring", cfg));
});

test("chat channels: local, global across rooms, trade level gate, group only for members", async () => {
  const playerA = await newPlayer("Chat_A");
  const playerB = await newPlayer("Chat_B");
  try {
    assert.equal((await say(playerA, { text: "hello", channel: "local" })).ok, true);
    await until(() =>
      chats(playerB).some(msg => msg.channel === "local" && msg.text === "hello" && msg.name === "Chat_A"),
    );
    // Global needs level 5 by default.
    assert.equal((await say(playerA, { text: "anyone?", channel: "global" })).reason, "LEVEL_TOO_LOW");
    lv(playerA, 10);
    assert.equal((await say(playerA, { text: "anyone?", channel: "global" })).ok, true);
    await until(() => chats(playerB).some(msg => msg.channel === "global" && msg.text === "anyone?"));
    await until(() => chats(playerA).some(msg => msg.channel === "global" && msg.text === "anyone?"), 3000);
    assert.equal(
      (await say(playerA, { text: "again", channel: "global" })).reason,
      "CHAT_TOO_FAST",
      "global has its own slower interval",
    );
    assert.equal((await say(playerA, { text: "x", channel: "nope" })).reason, "UNKNOWN_CHANNEL");
    assert.equal((await say(playerA, { text: "x", channel: "group" })).reason, "NOT_IN_GROUP");
    gameData().config.chat.channels.trade.enabled = false;
    try {
      assert.equal((await say(playerA, { text: "wts", channel: "trade" })).reason, "CHANNEL_DISABLED");
    } finally {
      gameData().config.chat.channels.trade.enabled = true;
    }

    // Group chat reaches members only.
    const tA = `t${playerA.profile.character.id}`;
    const tB = `t${playerB.profile.character.id}`;
    assert.equal((await playerA.room.request(Req.GroupInvite, { targetId: tB })).ok, true);
    assert.equal((await playerB.room.request(Req.GroupRespond, { fromId: tA, accept: true })).ok, true);
    assert.equal((await say(playerA, { text: "pull now", channel: "group" })).ok, true);
    await until(() => chats(playerB).some(msg => msg.channel === "group" && msg.text === "pull now"));
  } finally {
    await playerA.room.leave();
    await playerB.room.leave();
  }
});

test("blocking hides chat and whispers, refuses invites and friendship", async () => {
  const playerA = await newPlayer("Blk_A");
  const playerB = await newPlayer("Blk_B");
  try {
    assert.equal((await playerB.room.request(Req.Block, { name: "blk_a" })).ok, true, "case-insensitive");
    const list = await playerB.room.request(Req.BlockList, {});
    assert.deepEqual(
      list.blocked.map((x: any) => x.name),
      ["Blk_A"],
    );
    const before = chats(playerB).length;
    assert.equal((await playerA.room.request(Req.Chat, { text: "can you hear me", channel: "local" })).ok, true);
    const reply = await playerA.room.request(Req.Whisper, { name: "Blk_B", text: "psst" });
    assert.equal(reply.ok, true, "the sender is not told about the block");
    await wait(300);
    assert.equal(chats(playerB).length, before, "local chat hidden");
    assert.equal((playerB.inbox[S2C.Whisper] ?? []).length, 0, "whisper hidden");
    assert.equal(
      (await playerA.room.request(Req.TradeRequest, { targetId: `t${playerB.profile.character.id}` })).reason,
      "REQUEST_REFUSED",
    );
    assert.equal(
      (await playerA.room.request(Req.GroupInvite, { targetId: `t${playerB.profile.character.id}` })).reason,
      "REQUEST_REFUSED",
    );
    assert.equal((await playerA.room.request(Req.FriendRequest, { name: "Blk_B" })).reason, "REQUEST_REFUSED");
    assert.equal((await playerB.room.request(Req.FriendRequest, { name: "Blk_A" })).reason, "UNBLOCK_FIRST");
    assert.equal((await playerB.room.request(Req.Unblock, { characterId: playerA.profile.character.id })).ok, true);
    assert.equal(
      (await playerB.room.request(Req.Unblock, { characterId: playerA.profile.character.id })).reason,
      "NOT_BLOCKED",
    );
  } finally {
    await playerA.room.leave();
    await playerB.room.leave();
  }
});

test("moderation: reports carry the chat log; admin mute applies live and is resolved", async () => {
  gameData().config.chat.bannedWords = ["darn"];
  const playerA = await newPlayer("Mod_A");
  const playerB = await newPlayer("Mod_B");
  try {
    assert.equal((await playerA.room.request(Req.Chat, { text: "you darn noob", channel: "local" })).ok, true);
    await until(() => chats(playerB).some(msg => msg.text === "you **** noob"), 3000);
    const reply = await playerB.room.request(Req.Report, { name: "Mod_A", reason: "abuse", text: "insults" });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal((await playerB.room.request(Req.Report, { name: "Mod_A", reason: "nope" })).reason, "INVALID_REASON");
    const row = await dataSource().getRepository(PlayerReport).findOneByOrFail({
      targetCharacterId: playerA.profile.character.id,
    });
    assert.deepEqual(
      row.chatLog.map(line => line.text),
      ["you **** noob"],
      "the filtered line is the evidence",
    );

    const reports = await admin("/reports");
    assert.equal(reports.status, 200);
    const mine = reports.body.find((x: any) => x.id === row.id);
    assert.equal(mine.target, "Mod_A");
    assert.equal(
      (await admin("/reports/resolve", { id: row.id, resolution: "muted 10 min", muteMinutes: 10 })).body.ok,
      true,
    );
    await until(() => (playerA.inbox[S2C.Muted] ?? []).length > 0);
    await wait(1100);
    assert.equal((await playerA.room.request(Req.Chat, { text: "hi", channel: "local" })).reason, "MUTED");
    assert.equal((await playerA.room.request(Req.Whisper, { name: "Mod_B", text: "hi" })).reason, "MUTED");
    assert.equal((await admin("/unmute", { characterName: "Mod_A" })).body.ok, true);
    await until(() => (playerA.inbox[S2C.Muted] ?? []).some((msg: any) => msg.until === 0));
    assert.equal((await playerA.room.request(Req.Chat, { text: "sorry", channel: "local" })).ok, true);
    assert.equal(
      (await admin("/reports?status=open")).body.some((x: any) => x.id === row.id),
      false,
      "resolved",
    );

    // Banned words also block names.
    const response = await post("/auth/guest", { deviceId: "mod_name_" + "q".repeat(40) });
    assert.equal(
      (await post("/api/character", { name: "DarnKid", characterIndex: 0, starterSpeciesId: 1 }, response.body.token))
        .body.error,
      "INVALID_NAME",
    );
  } finally {
    gameData().config.chat.bannedWords = [];
    await playerA.room.leave();
    await playerB.room.leave();
  }
});
