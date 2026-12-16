import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { FEATURE_NAMES } from "../src/domain/catalog/types.js";
import { FEATURE_OF, REST_FEATURES } from "../src/modules/world/features.js";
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

test("features: every system is on by default and every flag gates something", () => {
  const features = gameData().config.features;
  for (const name of FEATURE_NAMES) assert.equal(features[name], true, name);
  const gated = new Set([...Object.values(FEATURE_OF), ...REST_FEATURES]);
  for (const name of FEATURE_NAMES) assert.ok(gated.has(name), `${name} gates no request`);
});

test("features: a disabled system answers FEATURE_DISABLED, the core loop keeps working", async () => {
  const features = gameData().config.features;
  const playerA = await newPlayer("Feat_A");
  try {
    for (const name of FEATURE_NAMES) features[name] = false;
    const types = Object.keys(FEATURE_OF);
    for (const type of types) {
      const reply = await playerA.room.request(type, {});
      assert.equal(reply.reason, "FEATURE_DISABLED", type);
      await new Promise(resolve => setTimeout(resolve, 60)); // stay under the rate limit
    }
    // Not gated: profile, summon / recall, party.
    assert.equal((await playerA.room.request(Req.Profile, {})).ok, true);
    assert.equal((await playerA.room.request(Req.Summon, { petUid: playerA.profile.party[0].uid })).ok, true);
    assert.equal((await playerA.room.request(Req.Recall, {})).ok, true);

    // Switching one back on restores it alone.
    features.chat = true;
    assert.equal((await playerA.room.request(Req.Chat, { text: "hi" })).ok, true);
    assert.equal((await playerA.room.request(Req.Whisper, { name: "Feat_A", text: "x" })).reason, "FEATURE_DISABLED");
  } finally {
    for (const name of FEATURE_NAMES) features[name] = true;
    await playerA.room.leave();
  }
});
