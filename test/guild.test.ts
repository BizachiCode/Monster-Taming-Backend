import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Guild } from "../src/infrastructure/database/entities/Guild.js";
import { GuildMember } from "../src/infrastructure/database/entities/GuildMember.js";
import { AccountDeletionService } from "../src/modules/account/account-deletion.service.js";
import { Account } from "../src/infrastructure/database/entities/Account.js";
import { Req, S2C } from "../src/modules/world/protocol.js";
import { bootServer, newPlayer, until, wait } from "./_helpers.js";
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
const rich = (player: any, level = 10, gold = 5000) => {
  const character = sess(player).profile.character;
  character.level = level;
  character.gold = gold;
};
const events = (player: any) => (player.inbox[S2C.GuildEvent] ?? []) as any[];
const chats = (player: any) => (player.inbox[S2C.Chat] ?? []) as any[];
const request = (player: any, type: string, msg: object = {}) => player.room.request(type, msg);

test("guild: found, invite, join, chat to members only, ranks and permissions", async () => {
  const playerA = await newPlayer("Gld_A");
  const playerB = await newPlayer("Gld_B");
  const playerC = await newPlayer("Gld_C");
  const x = await newPlayer("Gld_X");
  try {
    rich(playerA, 2);
    assert.equal(
      (await request(playerA, Req.GuildCreate, { name: "Moss Knights", tag: "MK" })).reason,
      "LEVEL_TOO_LOW",
    );
    rich(playerA, 10, 10);
    assert.equal(
      (await request(playerA, Req.GuildCreate, { name: "Moss Knights", tag: "MK" })).reason,
      "NOT_ENOUGH_GOLD",
    );
    rich(playerA);
    assert.equal(
      (await request(playerA, Req.GuildCreate, { name: "<b>x</b>", tag: "MK" })).reason,
      "INVALID_GUILD_NAME",
    );
    assert.equal(
      (await request(playerA, Req.GuildCreate, { name: "Moss Knights", tag: "M" })).reason,
      "INVALID_GUILD_TAG",
    );
    const made = await request(playerA, Req.GuildCreate, { name: "Moss  Knights", tag: "mk" });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(made.gold, 5000 - gameData().config.guild.createCost);
    rich(playerB);
    assert.equal(
      (await request(playerB, Req.GuildCreate, { name: "moss knights", tag: "ZZ" })).reason,
      "GUILD_NAME_TAKEN",
    );
    assert.equal((await request(playerB, Req.GuildCreate, { name: "Other", tag: "MK" })).reason, "GUILD_TAG_TAKEN");

    // Invite → only the invited player can accept.
    assert.equal((await request(playerA, Req.GuildInvite, { name: "Gld_B" })).ok, true);
    await until(() => events(playerB).some(event => event.kind === "invited" && event.tag === "MK"));
    const info = await request(playerB, Req.GuildInfo);
    assert.equal(info.guild, null);
    assert.equal(info.invites[0].name, "Moss Knights");
    assert.equal(
      (await request(x, Req.GuildRespond, { guildId: made.guildId, accept: true })).reason,
      "NO_INVITE",
      "no IDOR on invites",
    );
    assert.equal((await request(playerB, Req.GuildRespond, { guildId: made.guildId, accept: true })).ok, true);
    await until(() => events(playerA).some(event => event.kind === "joined" && event.name === "Gld_B"));

    // The guild badge: on the profile (pushed live) and on the tamer's nameplate (replicated schema fields).
    const badge = { id: made.guildId, name: "Moss Knights", tag: "MK" };
    const profiles = (player: any) => (player.inbox[S2C.Profile] ?? []) as any[];
    const tagged = (player: any) => profiles(player).some(profile => profile.guild?.tag === "MK");
    await until(() => tagged(playerA) && tagged(playerB));
    assert.deepEqual(profiles(playerB).at(-1).guild, badge);
    assert.deepEqual([sess(playerA).tamer.net.guildName, sess(playerA).tamer.net.guildTag], ["Moss Knights", "MK"]);
    const ownPlate = (player: any) => player.room.state.entities?.get(`t${player.profile.character.id}`);
    await until(() => ownPlate(playerB)?.guildTag === "MK" && ownPlate(playerB)?.guildName === "Moss Knights");
    assert.equal(profiles(x).at(-1)?.guild ?? null, null, "no guild: null badge");
    assert.equal(sess(x).tamer.net.guildTag, "");

    // Members cannot invite by default (officers can).
    assert.equal((await request(playerB, Req.GuildInvite, { name: "Gld_C" })).reason, "NO_PERMISSION");
    assert.equal(
      (await request(playerB, Req.GuildSetRank, { characterId: playerA.profile.character.id, rank: "member" })).reason,
      "NO_PERMISSION",
    );
    assert.equal(
      (await request(playerA, Req.GuildSetRank, { characterId: playerB.profile.character.id, rank: "officer" })).ok,
      true,
    );
    assert.equal((await request(playerB, Req.GuildInvite, { name: "Gld_C" })).ok, true);
    assert.equal((await request(playerC, Req.GuildRespond, { guildId: made.guildId, accept: true })).ok, true);

    // Guild chat: members only.
    await wait(600);
    assert.equal((await request(x, Req.Chat, { text: "hi", channel: "guild" })).reason, "NOT_IN_GUILD");
    assert.equal((await request(playerC, Req.Chat, { text: "for the moss", channel: "guild" })).ok, true);
    await until(
      () =>
        chats(playerA).some(msg => msg.channel === "guild" && msg.text === "for the moss") &&
        chats(playerB).some(msg => msg.text === "for the moss"),
    );
    await wait(200);
    assert.equal(
      chats(x).some(msg => msg.text === "for the moss"),
      false,
    );

    // Officer kicks a member; not the leader.
    assert.equal(
      (await request(playerB, Req.GuildKick, { characterId: playerA.profile.character.id })).reason,
      "NO_PERMISSION",
    );
    assert.equal((await request(playerB, Req.GuildKick, { characterId: playerC.profile.character.id })).ok, true);
    await until(() => events(playerC).some(event => event.kind === "kicked"));
    await wait(600);
    assert.equal(
      (await request(playerC, Req.Chat, { text: "still here?", channel: "guild" })).reason,
      "NOT_IN_GUILD",
      "the live profile followed",
    );
    assert.equal(sess(playerC).tamer.net.guildTag, "", "kicked: the nameplate drops the tag");
    await until(() => profiles(playerC).at(-1)?.guild === null);
    assert.equal(
      (await request(x, Req.GuildKick, { characterId: playerB.profile.character.id })).reason,
      "NOT_IN_GUILD",
    );

    // Motd, view, leadership.
    assert.equal((await request(playerB, Req.GuildMotd, { text: "raid at 8" })).motd, "raid at 8");
    const view = (await request(playerA, Req.GuildInfo)).guild;
    assert.deepEqual([view.name, view.tag, view.motd, view.myRank], ["Moss Knights", "MK", "raid at 8", "leader"]);
    assert.deepEqual(
      view.members.map((member: any) => [member.name, member.rank, member.online]),
      [
        ["Gld_A", "leader", true],
        ["Gld_B", "officer", true],
      ],
    );
    assert.equal((await request(playerA, Req.GuildLeave)).reason, "TRANSFER_FIRST");
    assert.equal(
      (await request(playerA, Req.GuildTransfer, { characterId: x.profile.character.id })).reason,
      "NOT_A_MEMBER",
    );
    assert.equal((await request(playerA, Req.GuildTransfer, { characterId: playerB.profile.character.id })).ok, true);
    assert.equal((await request(playerB, Req.GuildInfo)).guild.myRank, "leader");
    assert.equal((await request(playerA, Req.GuildLeave)).ok, true);
    assert.equal((await request(playerB, Req.GuildDisband)).ok, true);
    await until(() => events(playerB).some(event => event.kind === "disbanded"));
    assert.equal(
      await dataSource()
        .getRepository(Guild)
        .exists({ where: { id: made.guildId } }),
      false,
    );
    assert.equal((await request(playerB, Req.GuildInfo)).guild, null);
    await until(() => ownPlate(playerB)?.guildTag === "" && profiles(playerB).at(-1)?.guild === null);
    assert.equal(sess(playerA).tamer.net.guildName, "", "left: no guild name on the plate");
  } finally {
    for (const player of [playerA, playerB, playerC, x]) await player.room.leave();
  }
});

test("guild: blocked players cannot invite, member cap, feature switch, purge hands leadership on", async () => {
  const playerA = await newPlayer("Gcap_A");
  const playerB = await newPlayer("Gcap_B");
  const playerC = await newPlayer("Gcap_C");
  const cfg = gameData().config;
  const saved = cfg.guild.maxMembers;
  try {
    rich(playerA);
    // Letters of any alphabet (accented, Chinese, Japanese, Korean...), digits and inner spaces.
    assert.equal(
      (await request(playerA, Req.GuildCreate, { name: "龍の騎士_", tag: "龍騎" })).reason,
      "INVALID_GUILD_NAME",
      "no underscore",
    );
    const group = await request(playerA, Req.GuildCreate, { name: "龍の騎士 Été 한국", tag: "龍騎" });
    assert.equal(group.ok, true, JSON.stringify(group));
    assert.equal((await request(playerA, Req.GuildInfo)).guild.tag, "龍騎");
    assert.equal((await request(playerC, Req.Block, { name: "Gcap_A" })).ok, true);
    assert.equal((await request(playerA, Req.GuildInvite, { name: "Gcap_C" })).reason, "REQUEST_REFUSED");
    cfg.guild.maxMembers = 2;
    assert.equal((await request(playerA, Req.GuildInvite, { name: "Gcap_B" })).ok, true);
    assert.equal((await request(playerB, Req.GuildRespond, { guildId: group.guildId, accept: true })).ok, true);
    assert.equal((await request(playerC, Req.Unblock, { characterId: playerA.profile.character.id })).ok, true);
    assert.equal((await request(playerA, Req.GuildInvite, { name: "Gcap_C" })).reason, "GUILD_FULL");
    cfg.features.guilds = false;
    assert.equal((await request(playerA, Req.GuildInfo)).reason, "FEATURE_DISABLED");
    cfg.features.guilds = true;

    // The leader's account is deleted: B (the only one left) leads.
    const aId = playerA.profile.character.id;
    await playerA.room.leave();
    await wait(300);
    await dataSource()
      .getRepository(Account)
      .update({ id: playerA.auth.accountId }, { deleteAfter: new Date(Date.now() - 1000) });
    assert.equal(await AccountDeletionService.purgeDue(), 1);
    assert.equal(
      await dataSource()
        .getRepository(GuildMember)
        .exists({ where: { characterId: aId } }),
      false,
    );
    assert.equal((await request(playerB, Req.GuildInfo)).guild.myRank, "leader");
  } finally {
    cfg.guild.maxMembers = saved;
    cfg.features.guilds = true;
    for (const player of [playerB, playerC]) await player.room.leave();
  }
});
