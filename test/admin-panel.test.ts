import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { S2C } from "../src/modules/world/protocol.js";
import type { WorldRoom } from "../src/modules/world/world.room.js";
import { base, bootServer, newPlayer, until } from "./_helpers.js";
import { loadGameData, setGameData } from "../src/config/catalog.js";

let colyseus: ColyseusTestServer;
const KEY = process.env.ADMIN_API_KEY!;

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

/** A panel call with the master key (or a staff session token). */
async function call(path: string, body?: unknown, auth: { key?: string; session?: string } = { key: KEY }) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth.key) headers["x-admin-key"] = auth.key;
  if (auth.session) headers["x-admin-session"] = auth.session;
  const res = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

test("panel: pages are served, the API needs credentials", async () => {
  const page = await fetch(base + "/admin/gm");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Players \(GM\)/);
  assert.equal((await call("/admin/api/status", undefined, {})).status, 401);
  assert.equal((await call("/admin/api/status", undefined, { key: "wrong-key-wrong-key-wrong-key" })).status, 401);
  const status = await call("/admin/api/status");
  assert.equal(status.status, 200);
  assert.equal(status.body.ok, true);
  const catalog = await call("/admin/api/catalog");
  assert.ok(catalog.body.items.length > 0 && catalog.body.monsters.length > 0 && catalog.body.maps.length > 0);
});

test("panel: staff accounts sign in with roles; permissions are enforced per route", async () => {
  const created = await call("/admin/api/team/accounts", { username: "support.ana", role: "support" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const temp = created.body.tempPassword as string;
  assert.ok(temp.length >= 10);

  assert.equal(
    (await call("/admin/auth/login", { username: "support.ana", password: "nope-nope-nope" }, {})).status,
    401,
  );
  const login = await call("/admin/auth/login", { username: "support.ana", password: temp }, {});
  assert.equal(login.status, 200);
  assert.equal(login.body.me.role, "support");
  let session = login.body.token as string;

  // A temporary password must be changed before anything else.
  assert.equal((await call("/admin/api/dashboard", undefined, { session })).body.error, "PASSWORD_CHANGE_REQUIRED");
  const changed = await call("/admin/auth/password", { current: temp, next: "a-much-better-secret" }, { session });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  session = changed.body.token;

  assert.equal((await call("/admin/api/dashboard", undefined, { session })).status, 200);
  assert.equal((await call("/admin/api/gm/search?q=x", undefined, { session })).status, 200);
  // Support looks players up but cannot give anything or manage the team.
  const denied = await call("/admin/api/gm/player/1/grant", { gold: 5 }, { session });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.permission, "players.grant");
  assert.equal((await call("/admin/api/team", undefined, { session })).status, 403);

  // Locking ends the session at once.
  const id = created.body.account.id;
  assert.equal((await call(`/admin/api/team/accounts/${id}/lock`, { locked: true, reason: "test" })).status, 200);
  await new Promise(resolve => setTimeout(resolve, 5_100)); // the account cache of the guard
  assert.equal((await call("/admin/api/dashboard", undefined, { session })).status, 401);

  const audit = await call("/admin/api/audit?limit=50");
  const actions = audit.body.entries.map((entry: any) => entry.action);
  for (const action of ["team.account_created", "auth.login", "auth.password_changed", "team.account_locked"])
    assert.ok(actions.includes(action), action);
});

test("panel: GM changes reach an online player live, and the saved profile when offline", async () => {
  const player = await newPlayer("GmTarget");
  const world = worldOf(player.room.roomId);
  const session = world.sessions.get(player.room.sessionId);
  const hit = (await call("/admin/api/gm/search?q=GmTarget")).body.hits[0];
  assert.equal(hit.online, true);
  const id = hit.accountId;

  const view = await call(`/admin/api/gm/player/${id}`);
  assert.equal(view.body.player.source, "live");

  const pushes = () => (player.inbox[S2C.Profile] ?? []).length;
  let before = pushes();
  const grant = await call(`/admin/api/gm/player/${id}/grant`, {
    gold: 300,
    items: [{ itemId: "potion", quantity: 2 }],
  });
  assert.equal(grant.body.applied, "live", JSON.stringify(grant.body));
  assert.equal(session.profile.character.gold, 300);
  assert.equal(grant.body.view.character.gold, 300);
  await until(() => pushes() > before);

  const level = await call(`/admin/api/gm/player/${id}/set-level`, { level: 4, exp: 0 });
  assert.equal(level.body.applied, "live");
  assert.equal(session.tamer.net.level, 4);

  const given = await call(`/admin/api/gm/player/${id}/give-monster`, { speciesId: 1, level: 3, shiny: true });
  assert.equal(given.body.applied, "live", JSON.stringify(given.body));
  assert.ok(session.profile.pets.get(given.body.petId)?.shiny);
  const edited = await call(`/admin/api/gm/player/${id}/edit-monster`, { petId: given.body.petId, nickname: "Zap" });
  assert.equal(session.profile.pets.get(given.body.petId)?.nickname, "Zap", JSON.stringify(edited.body));
  await call(`/admin/api/gm/player/${id}/remove-monster`, { petId: given.body.petId });
  assert.equal(session.profile.pets.has(given.body.petId), false);

  const renamed = await call(`/admin/api/gm/player/${id}/rename`, { name: "GmRenamed" });
  assert.equal(renamed.body.applied, "live", JSON.stringify(renamed.body));
  assert.equal(session.tamer.net.name, "GmRenamed");

  const announced = await call("/admin/api/chat/announce", { text: "Hello tamers", from: "GM" });
  assert.equal(announced.status, 200);
  await until(() =>
    (player.inbox[S2C.Chat] ?? []).some((msg: any) => msg.channel === "system" && msg.text === "Hello tamers"),
  );

  // Another map: the client is told to travel, like through a portal.
  const otherMap = (await call("/admin/api/catalog")).body.maps.find((map: any) => map.id !== "world");
  if (otherMap) {
    const travel = await call(`/admin/api/gm/player/${id}/teleport`, { mapId: otherMap.id });
    assert.equal(travel.body.applied, "live");
    await until(() => (player.inbox[S2C.Travel] ?? []).some((msg: any) => msg.mapId === otherMap.id));
  }

  await player.room.leave();
  await until(() => world.sessions.size === 0, 5000);
  before = 0;
  const offline = await call(`/admin/api/gm/player/${id}/grant`, { gold: 50, items: [] });
  assert.equal(offline.body.applied, "saved", JSON.stringify(offline.body));
  assert.equal(offline.body.view.character.gold, 350);
  assert.equal(offline.body.view.character.name, "GmRenamed");
  assert.equal(offline.body.view.character.level, 4);

  const history = await call(`/admin/api/gm/player/${id}/history`);
  assert.ok(history.body.entries.some((entry: any) => entry.action === "gm.grant"));
});
