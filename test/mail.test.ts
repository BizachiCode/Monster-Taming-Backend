import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { InventoryItem } from "../src/infrastructure/database/entities/InventoryItem.js";
import { Mail } from "../src/infrastructure/database/entities/Mail.js";
import { sweepExpiredMail } from "../src/modules/mail/mail.service.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, base, newPlayer, until, wait } from "./_helpers.js";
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
const news = (player: any) => (player.inbox[S2C.MailNew] ?? []) as any[];

test("mail: send gold and items atomically, claim once, no IDOR, delete after claim", async () => {
  const playerA = await newPlayer("Mail_A");
  const playerB = await newPlayer("Mail_B");
  const x = await newPlayer("Mail_X");
  const cfg = gameData().config.mail;
  try {
    setup(playerA, 1);
    assert.equal((await request(playerA, Req.MailSend, { to: "Mail_B", subject: "hi" })).reason, "LEVEL_TOO_LOW");
    setup(playerA);
    const potions = bag(playerA, "potion");
    assert.equal(
      (await request(playerA, Req.MailSend, { to: "Mail_B", subject: "x", gold: 5000 })).reason,
      "NOT_ENOUGH_GOLD",
    );
    assert.equal(
      (
        await request(playerA, Req.MailSend, {
          to: "Mail_B",
          subject: "x",
          items: [{ itemId: "potion", quantity: 999 }],
        })
      ).reason,
      "NO_ITEM",
    );
    assert.equal((await request(playerA, Req.MailSend, { to: "Mail_B", subject: "x", gold: -5 })).reason, "INVALID");
    assert.equal(
      (await request(playerA, Req.MailSend, { to: "Mail_B", subject: "x", items: [{ itemId: "nope", quantity: 1 }] }))
        .reason,
      "INVALID",
    );
    assert.equal((await request(playerA, Req.MailSend, { to: "Mail_A", subject: "x" })).reason, "INVALID_TARGET");
    assert.equal((await request(playerA, Req.MailSend, { to: "Nobody", subject: "x" })).reason, "PLAYER_NOT_FOUND");
    assert.equal((await request(playerA, Req.MailSend, { to: "Mail_B", subject: "   " })).reason, "EMPTY_SUBJECT");

    const sent = await request(playerA, Req.MailSend, {
      to: "mail_b",
      subject: "gift",
      body: "enjoy",
      gold: 300,
      items: [
        { itemId: "potion", quantity: 2 },
        { itemId: "potion", quantity: 1 },
      ],
    });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.equal(sent.gold, 1000 - 300 - cfg.postage);
    assert.equal(bag(playerA, "potion"), potions - 3);
    // Written with the sender's save, in one transaction.
    const row = await dataSource().getRepository(Character).findOneByOrFail({ id: playerA.profile.character.id });
    assert.equal(row.gold, sent.gold);
    const inv = await dataSource()
      .getRepository(InventoryItem)
      .findOne({
        where: { characterId: row.id, container: "bag", itemId: "potion" },
      });
    assert.equal(inv?.quantity ?? 0, potions - 3);
    assert.equal((await request(playerA, Req.MailSend, { to: "Mail_B", subject: "again" })).reason, "MAIL_TOO_FAST");

    await until(() => news(playerB).some(notice => notice.id === sent.id && notice.from === "Mail_A"));
    const list = await request(playerB, Req.MailList);
    assert.equal(list.unread, 1);
    assert.deepEqual(
      [list.mails[0].subject, list.mails[0].gold, list.mails[0].items],
      ["gift", 300, [{ itemId: "potion", quantity: 3 }]],
    );

    // Someone else's id is "not found".
    assert.equal((await request(x, Req.MailClaim, { id: sent.id })).reason, "MAIL_NOT_FOUND");
    assert.equal((await request(x, Req.MailRead, { id: sent.id })).reason, "MAIL_NOT_FOUND");
    assert.equal((await request(x, Req.MailDelete, { id: sent.id })).reason, "MAIL_NOT_FOUND");
    assert.equal((await request(playerB, Req.MailDelete, { id: sent.id })).reason, "CLAIM_FIRST");

    const goldB = sess(playerB).profile.character.gold;
    const potB = bag(playerB, "potion");
    const [c1, c2] = await Promise.all([
      request(playerB, Req.MailClaim, { id: sent.id }),
      request(playerB, Req.MailClaim, { id: sent.id }),
    ]);
    assert.equal([c1, c2].filter(claim => claim.ok).length, 1, "claimed once");
    assert.equal(sess(playerB).profile.character.gold, goldB + 300);
    assert.equal(bag(playerB, "potion"), potB + 3);
    assert.equal((await request(playerB, Req.MailClaim, { id: sent.id })).reason, "NOTHING_TO_CLAIM");
    assert.equal((await request(playerB, Req.MailList)).unread, 0);
    assert.equal((await request(playerB, Req.MailDelete, { id: sent.id })).ok, true);
  } finally {
    for (const player of [playerA, playerB, x]) await player.room.leave();
  }
});

test("mail: blocks, full bag, mailbox limit, expiry returns to sender, admin mail, loot overflow", async () => {
  const playerA = await newPlayer("Mbx_A");
  const playerB = await newPlayer("Mbx_B");
  const cfg = gameData().config;
  const saved = { ...cfg.mail };
  try {
    setup(playerA);
    setup(playerB);
    assert.equal((await request(playerB, Req.Block, { name: "Mbx_A" })).ok, true);
    assert.equal((await request(playerA, Req.MailSend, { to: "Mbx_B", subject: "x" })).reason, "REQUEST_REFUSED");
    assert.equal((await request(playerB, Req.Unblock, { characterId: playerA.profile.character.id })).ok, true);

    cfg.mail.sendIntervalSeconds = 0;
    cfg.mail.mailboxSize = 1;
    const m1 = await request(playerA, Req.MailSend, {
      to: "Mbx_B",
      subject: "potion",
      items: [{ itemId: "potion", quantity: 1 }],
    });
    assert.equal(m1.ok, true);
    assert.equal((await request(playerA, Req.MailSend, { to: "Mbx_B", subject: "more" })).reason, "MAILBOX_FULL");

    // Bag full: the claim waits.
    const pb = sess(playerB).profile;
    const slots = pb.character.inventorySlots;
    pb.character.inventorySlots = pb.usedSlots(gameData(), "bag");
    if (pb.count("bag", "potion") % 99 !== 0)
      pb.container("bag").set("potion", 99 * Math.ceil(pb.count("bag", "potion") / 99));
    assert.equal((await request(playerB, Req.MailClaim, { id: m1.id })).reason, "CONTAINER_FULL");
    pb.character.inventorySlots = slots;

    // Expired unclaimed player mail goes back to the sender.
    await dataSource()
      .getRepository(Mail)
      .update({ id: m1.id }, { expiresAt: new Date(Date.now() - 1000) });
    assert.equal(await sweepExpiredMail(), 1);
    const back = (await request(playerA, Req.MailList)).mails[0];
    assert.deepEqual(
      [back.kind, back.subject, back.items, back.key, back.args],
      ["returned", "Returned: potion", [{ itemId: "potion", quantity: 1 }], "returned", { subject: "potion" }],
    );
    await dataSource()
      .getRepository(Mail)
      .update({ id: back.id }, { expiresAt: new Date(Date.now() - 1000) });
    await sweepExpiredMail();
    assert.equal((await request(playerA, Req.MailList)).mails.length, 0, "a returned mail is not returned again");

    // Admin mail arrives even with a full mailbox.
    cfg.mail.mailboxSize = 0;
    const res = await fetch(base + "/admin/mail", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": "test-admin-key-0123456789abcdef" },
      body: JSON.stringify({
        characterName: "Mbx_B",
        subject: "Welcome!",
        gold: 50,
        items: [{ itemId: "ether", quantity: 2 }],
      }),
    });
    assert.equal(res.status, 200);
    await until(() => news(playerB).some(notice => notice.subject === "Welcome!" && notice.from === "Game Master"));
    const welcome = (await request(playerB, Req.MailList)).mails.find((x: any) => x.subject === "Welcome!");
    assert.deepEqual([welcome.key, welcome.args], ["", {}], "an admin mail is shown as written");

    // Loot that does not fit is mailed.
    cfg.mail.mailboxSize = 100;
    const world = (colyseus.getRoomById(playerA.room.roomId) as any).world;
    const pa = sess(playerA).profile;
    pa.character.inventorySlots = pa.usedSlots(gameData(), "bag");
    (world.combat as any).giveLoot(sess(playerA), [{ itemId: "ether", quantity: 1 }]);
    await until(() =>
      news(playerA).some(notice => notice.subject === "Loot (bag full)" && notice.key === "loot_overflow"),
    );
    const lootMail = (await request(playerA, Req.MailList)).mails.find((x: any) => x.key === "loot_overflow");
    assert.deepEqual([lootMail.from, lootMail.items], ["Postmaster", [{ itemId: "ether", quantity: 1 }]]);
    const loot = (playerA.inbox[S2C.Loot] ?? []).at(-1);
    assert.deepEqual(loot, [{ itemId: "ether", quantity: 1, lost: false, mailed: true }]);
  } finally {
    Object.assign(cfg.mail, saved);
    for (const player of [playerA, playerB]) await player.room.leave();
  }
});

test("mail: unread count greets the player on join", async () => {
  const playerA = await newPlayer("Greet_A");
  const id = playerA.profile.character.id;
  await playerA.room.leave();
  await wait(300);
  const { sendSystemMail } = await import("../src/modules/mail/mail.service.js");
  await sendSystemMail(id, { subject: "while you were away" });
  // Rejoin with the same token.
  const { Client } = await import("@colyseus/sdk");
  const client = new Client(base.replace("http", "ws"));
  client.http.authToken = playerA.auth.token;
  const got: any[] = [];
  const room = await client.joinOrCreate("world", { mapId: "world" });
  room.onMessage("mail.new", (msg: any) => got.push(msg));
  room.onMessage("*", () => {});
  await until(() => got.some(msg => msg.unread === 1));
  await room.leave();
});
