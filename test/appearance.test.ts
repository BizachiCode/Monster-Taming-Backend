import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { bootServer, base, post } from "./_helpers.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";
import type { TamerLooksDef } from "../src/domain/catalog/types.js";
import { isValidAppearance, parseAppearance, type TamerAppearance } from "../src/domain/player/TamerAppearance.js";

/** Two bodies like the template's: hair 4 is male only (shaved), facial hair 1 male only (beard), one outfit. */
const LOOKS: TamerLooksDef = {
  bodies: [
    { defaultLook: { skin: 1, hair: 1, facialHair: 0, hairColor: 1, outfit: 0, outfitColor: 0, height: 4, build: 4 } },
    { defaultLook: { skin: 1, hair: 2, facialHair: 0, hairColor: 3, outfit: 0, outfitColor: 2, height: 4, build: 4 } },
  ],
  skinTones: 5,
  hairColors: 8,
  heightSteps: 8,
  buildSteps: 8,
  hairStyles: [{ bodies: [0, 1] }, { bodies: [0, 1] }, { bodies: [0, 1] }, { bodies: [0, 1] }, { bodies: [0] }],
  facialHair: [{ bodies: [0, 1] }, { bodies: [0] }],
  outfits: [{ bodies: [0, 1], colors: 3 }],
};

const look = (over: Partial<TamerAppearance> = {}): TamerAppearance => ({
  skin: 2,
  hair: 3,
  facialHair: 0,
  hairColor: 7,
  outfit: 0,
  outfitColor: 1,
  height: 7,
  build: 2,
  ...over,
});

let colyseus: ColyseusTestServer;

before(async () => {
  const data = loadGameData(FIXTURE_GAMEDATA);
  data.file.tamerLooks = LOOKS;
  setGameData(data);
  await openTestDatabase();
  colyseus = await bootServer();
});

after(async () => {
  await colyseus.shutdown();
  await closeDatabase();
});

async function guest() {
  const deviceId = `dev_look_${Math.random().toString(36).slice(2)}`.padEnd(40, "x");
  const auth = await post("/auth/guest", { deviceId });
  assert.equal(auth.status, 200);
  return auth.body.token as string;
}

test("appearance: the exported looks decide what fits a body", () => {
  assert.ok(isValidAppearance(LOOKS, 1, look()), "girl with buns, rose hair, yellow outfit");
  assert.ok(isValidAppearance(LOOKS, 0, look({ hair: 4, facialHair: 1 })), "shaved and bearded boy");
  assert.ok(!isValidAppearance(LOOKS, 1, look({ facialHair: 1 })), "no beard on the girl body");
  assert.ok(!isValidAppearance(LOOKS, 1, look({ hair: 4 })), "shaved is offered to the boy body only");
  assert.ok(!isValidAppearance(LOOKS, 0, look({ height: 9 })), "height past the last step");
  assert.ok(!isValidAppearance(LOOKS, 0, look({ outfitColor: 3 })), "the outfit has three colours");
  assert.ok(!isValidAppearance(LOOKS, 2, look()), "unknown body");
  const none = { ...LOOKS, bodies: [] };
  assert.ok(isValidAppearance(none, 7, look({ hair: 200 })), "without exported looks any byte is accepted");
  assert.equal(parseAppearance({ ...look(), skin: -1 }), null, "negative index refused");
  assert.equal(parseAppearance({ ...look(), hair: 1.5 }), null, "fractions refused");
  assert.deepEqual(parseAppearance({ skin: 3 }), {
    ...look(),
    skin: 3,
    hair: 0,
    hairColor: 0,
    outfitColor: 0,
    height: 0,
    build: 0,
  });
});

test("appearance: saved with the character, sent back with the profile", async () => {
  const token = await guest();
  const created = await post(
    "/api/character",
    { name: "LookGirl", characterIndex: 1, appearance: look(), starterSpeciesId: 1 },
    token,
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.character.characterIndex, 1);
  assert.deepEqual(created.body.character.appearance, look());

  const res = await fetch(base + "/api/profile", { headers: { authorization: `Bearer ${token}` } });
  const profile = (await res.json()) as any;
  assert.deepEqual(profile.character.appearance, look(), "read back from the database");
});

test("appearance: a request without one gets the body's default look", async () => {
  const token = await guest();
  const created = await post("/api/character", { name: "LookBoy", characterIndex: 0, starterSpeciesId: 1 }, token);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(created.body.character.appearance, LOOKS.bodies[0].defaultLook);
});

test("appearance: looks that do not fit are refused", async () => {
  const token = await guest();
  const beard = await post(
    "/api/character",
    { name: "BadLook", characterIndex: 1, appearance: look({ facialHair: 1 }), starterSpeciesId: 1 },
    token,
  );
  assert.equal(beard.body.error, "INVALID_APPEARANCE");
  const body = await post(
    "/api/character",
    { name: "BadBody", characterIndex: 2, appearance: look(), starterSpeciesId: 1 },
    token,
  );
  assert.equal(body.body.error, "INVALID_CHARACTER_INDEX");
  const junk = await post(
    "/api/character",
    { name: "BadJunk", characterIndex: 0, appearance: "red", starterSpeciesId: 1 },
    token,
  );
  assert.equal(junk.body.error, "INVALID_APPEARANCE");
});
