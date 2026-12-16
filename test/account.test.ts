import "./_setup.js";
import { FIXTURE_GAMEDATA } from "./_fixtures.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ColyseusTestServer } from "@colyseus/testing";
import { closeDatabase, dataSource } from "../src/infrastructure/database/data-source.js";
import { openTestDatabase } from "./_database.js";
import { Account } from "../src/infrastructure/database/entities/Account.js";
import { Character } from "../src/infrastructure/database/entities/Character.js";
import { PetInstance } from "../src/infrastructure/database/entities/PetInstance.js";
import { AccountDeletionService } from "../src/modules/account/account-deletion.service.js";
import { testOutbox } from "../src/infrastructure/mail/mailer.js";
import { Client } from "@colyseus/sdk";
import { bootServer, base, post, until, wait } from "./_helpers.js";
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

async function get(path: string, token: string) {
  const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json()) as any };
}
/** The code in the last mail of that kind to that address. */
function codeFor(to: string, kind: string) {
  const mail = [...testOutbox].reverse().find(x => x.to === to && x.kind === kind);
  assert.ok(mail, `no ${kind} mail to ${to}`);
  return /code is ([A-Z0-9]{8})/.exec(mail.text)![1];
}
const reg = (email: string, password = "password123") => post("/auth/register", { email, password });

test("email verification: code by mail, wrong codes burn it, resend throttle", async () => {
  const response = await reg("verify@test.dev");
  assert.equal(response.body.emailVerified, false);
  const t = response.body.token;
  assert.equal((await post("/auth/email/verify/request", {}, t)).body.ok, true);
  assert.equal((await post("/auth/email/verify/request", {}, t)).body.error, "TRY_LATER", "one mail per minute");
  const code = codeFor("verify@test.dev", "verify_email");
  assert.equal((await post("/auth/email/verify", { code: "AAAAAAAA" }, t)).body.error, "INVALID_CODE");
  const ok = await post("/auth/email/verify", { code: code.toLowerCase().slice(0, 4) + "-" + code.slice(4) }, t);
  assert.equal(ok.body.emailVerified, true, "case and dashes are ignored");
  assert.equal((await get("/auth/account", t)).body.emailVerified, true);
  assert.equal((await post("/auth/email/verify/request", {}, t)).body.error, "ALREADY_VERIFIED");

  // Five wrong attempts burn the code even if the right one comes next.
  const r2 = await reg("burn@test.dev");
  await post("/auth/email/verify/request", {}, r2.body.token);
  const c2 = codeFor("burn@test.dev", "verify_email");
  for (let i = 0; i < 5; i++) await post("/auth/email/verify", { code: "BBBBBBBB" }, r2.body.token);
  assert.equal((await post("/auth/email/verify", { code: c2 }, r2.body.token)).body.error, "INVALID_CODE");
});

test("password change ends the other sessions; reset by code without account enumeration", async () => {
  const response = await reg("pass@test.dev");
  const other = await post("/auth/login", { email: "pass@test.dev", password: "password123" });
  assert.equal(
    (
      await post(
        "/auth/password/change",
        { currentPassword: "nope-nope", newPassword: "newpassword1" },
        response.body.token,
      )
    ).body.error,
    "WRONG_PASSWORD",
  );
  assert.equal(
    (await post("/auth/password/change", { currentPassword: "password123", newPassword: "short" }, response.body.token))
      .body.error,
    "INVALID_PASSWORD",
  );
  const ch = await post(
    "/auth/password/change",
    { currentPassword: "password123", newPassword: "newpassword1" },
    response.body.token,
  );
  assert.equal(ch.status, 200);
  assert.ok(ch.body.token && ch.body.refreshToken, "fresh tokens for this device");
  assert.equal(
    (await post("/auth/refresh", { refreshToken: other.body.refreshToken })).status,
    401,
    "other device signed out",
  );
  assert.equal((await get("/auth/account", ch.body.token)).status, 200);
  assert.ok(testOutbox.some(mail => mail.to === "pass@test.dev" && mail.kind === "password_changed"));

  const before = testOutbox.length;
  assert.equal(
    (await post("/auth/password/forgot", { email: "nobody@test.dev" })).body.ok,
    true,
    "same answer for unknown emails",
  );
  assert.equal(testOutbox.length, before);
  assert.equal((await post("/auth/password/forgot", { email: "PASS@test.dev" })).body.ok, true);
  const code = codeFor("pass@test.dev", "reset_password");
  assert.equal(
    (await post("/auth/password/reset", { email: "pass@test.dev", code: "CCCCCCCC", newPassword: "resetpass1" })).body
      .error,
    "INVALID_CODE",
  );
  assert.equal(
    (await post("/auth/password/reset", { email: "nobody@test.dev", code, newPassword: "resetpass1" })).body.error,
    "INVALID_CODE",
  );
  assert.equal(
    (await post("/auth/password/reset", { email: "pass@test.dev", code, newPassword: "resetpass1" })).body.ok,
    true,
  );
  assert.equal(
    (await post("/auth/password/reset", { email: "pass@test.dev", code, newPassword: "resetpass2" })).body.error,
    "INVALID_CODE",
    "single use",
  );
  assert.equal(
    (await post("/auth/refresh", { refreshToken: ch.body.refreshToken })).status,
    401,
    "reset signs out everywhere",
  );
  assert.equal((await post("/auth/login", { email: "pass@test.dev", password: "newpassword1" })).status, 401);
  const li = await post("/auth/login", { email: "pass@test.dev", password: "resetpass1" });
  assert.equal(li.status, 200);
  assert.equal(li.body.emailVerified, true, "the reset proved the address");
});

test("email change: password needed, unverified again, old address told, old codes dead", async () => {
  const response = await reg("old@test.dev");
  await reg("taken@test.dev");
  const t = response.body.token;
  await post("/auth/password/forgot", { email: "old@test.dev" });
  const oldReset = codeFor("old@test.dev", "reset_password");
  assert.equal(
    (await post("/auth/email/change", { password: "wrong-pass", email: "new@test.dev" }, t)).body.error,
    "WRONG_PASSWORD",
  );
  assert.equal(
    (await post("/auth/email/change", { password: "password123", email: "taken@test.dev" }, t)).body.error,
    "EMAIL_TAKEN",
  );
  const ch = await post("/auth/email/change", { password: "password123", email: "New@Test.dev" }, t);
  assert.deepEqual([ch.body.email, ch.body.emailVerified], ["new@test.dev", false]);
  assert.ok(testOutbox.some(mail => mail.to === "old@test.dev" && mail.kind === "email_changed"));
  assert.ok(codeFor("new@test.dev", "verify_email"));
  assert.equal(
    (await post("/auth/password/reset", { email: "new@test.dev", code: oldReset, newPassword: "hijacked1" })).body
      .error,
    "INVALID_CODE",
  );
  const guest = await post("/auth/guest", { deviceId: "acct_guest_" + "g".repeat(32) });
  assert.equal(
    (await post("/auth/email/change", { password: "x", email: "g@test.dev" }, guest.body.token)).body.error,
    "GUEST_ACCOUNT",
  );
});

test("sessions: list with the current one, revoke only your own (no IDOR), logout everywhere", async () => {
  const response = await reg("sess@test.dev");
  await wait(5);
  const res = await fetch(base + "/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "PhoneClient/1.0" },
    body: JSON.stringify({ email: "sess@test.dev", password: "password123" }),
  });
  const phone = (await res.json()) as any;
  const list = (await get("/auth/sessions", response.body.token)).body.sessions;
  assert.equal(list.length, 2);
  assert.equal(list.filter((session: any) => session.current).length, 1);
  const phoneRow = list.find((session: any) => session.userAgent === "PhoneClient/1.0");
  assert.ok(phoneRow && !phoneRow.current);

  // Someone else cannot end my session by id.
  const mallory = await reg("mallory@test.dev");
  assert.equal((await post("/auth/sessions/revoke", { id: phoneRow.id }, mallory.body.token)).status, 404);
  assert.equal((await post("/auth/sessions/revoke", { id: "1 OR 1=1" }, mallory.body.token)).status, 404);
  assert.equal((await get("/auth/account", phone.token)).status, 200);
  assert.equal((await post("/auth/sessions/revoke", { id: phoneRow.id }, response.body.token)).body.ok, true);
  assert.equal((await post("/auth/refresh", { refreshToken: phone.refreshToken })).status, 401);
  assert.equal(
    (await get("/auth/account", phone.token)).status,
    401,
    "the signed-out device's access token stops at once",
  );

  // Rotation keeps the session's start date.
  const rot = await post("/auth/refresh", { refreshToken: response.body.refreshToken });
  const after = (await get("/auth/sessions", rot.body.token)).body.sessions;
  assert.equal(after.length, 1);
  assert.equal(after[0].current, true);
  assert.equal(after[0].startedAt, list.find((session: any) => session.current).startedAt);

  assert.equal((await post("/auth/logout-all", {}, rot.body.token)).body.ok, true);
  assert.equal((await post("/auth/refresh", { refreshToken: rot.body.refreshToken })).status, 401);
  assert.equal(
    (await get("/auth/account", rot.body.token)).status,
    401,
    "logout everywhere refuses the old access tokens at once",
  );
});

test("account deletion: confirm, grace period, login cancels, purge removes every row", async () => {
  const response = await reg("del@test.dev");
  const cr = await post(
    "/api/character",
    { name: "DelMe", characterIndex: 0, starterSpeciesId: 1 },
    response.body.token,
  );
  assert.equal(cr.status, 200);
  assert.equal(
    (await post("/auth/account/delete", { password: "nope-nope" }, response.body.token)).body.error,
    "WRONG_PASSWORD",
  );
  const deletion = await post("/auth/account/delete", { password: "password123" }, response.body.token);
  assert.ok(deletion.body.deleteAfter, "scheduled");
  assert.equal((await post("/auth/refresh", { refreshToken: response.body.refreshToken })).status, 401, "signed out");
  assert.ok(testOutbox.some(mail => mail.to === "del@test.dev" && mail.kind === "deletion_scheduled"));

  // Not due yet: nothing purged. Logging in cancels.
  assert.equal(await AccountDeletionService.purgeDue(), 0);
  const li = await post("/auth/login", { email: "del@test.dev", password: "password123" });
  assert.equal(li.body.deletionCancelled, true);
  assert.equal((await get("/auth/account", li.body.token)).body.deleteAfter, "");

  // Scheduled again and past due: purged with the character and the pets.
  await post("/auth/account/delete", { password: "password123" }, li.body.token);
  const charId = cr.body.character.id;
  assert.equal(await AccountDeletionService.purgeDue(new Date(Date.now() + 8 * 86400_000)), 1);
  assert.equal(
    await dataSource()
      .getRepository(Account)
      .exists({ where: { id: response.body.accountId } }),
    false,
  );
  assert.equal(
    await dataSource()
      .getRepository(Character)
      .exists({ where: { id: charId } }),
    false,
  );
  assert.equal(
    await dataSource()
      .getRepository(PetInstance)
      .count({ where: { characterId: charId } }),
    0,
  );
  assert.equal((await post("/auth/login", { email: "del@test.dev", password: "password123" })).status, 401);
  // The name is free again.
  const guest = await post("/auth/guest", { deviceId: "acct_reuse_" + "r".repeat(32) });
  assert.equal(
    (await post("/api/character", { name: "DelMe", characterIndex: 0, starterSpeciesId: 1 }, guest.body.token)).status,
    200,
  );

  // Guests confirm with a word instead of a password.
  const g2 = await post("/auth/guest", { deviceId: "acct_guest2_" + "h".repeat(32) });
  assert.equal((await post("/auth/account/delete", {}, g2.body.token)).body.error, "CONFIRM_REQUIRED");
  assert.equal((await post("/auth/account/delete", { confirm: "DELETE" }, g2.body.token)).status, 200);
});

test("revoking a session kicks it out of the world right away", async () => {
  const deviceId = "acct_kick_" + "k".repeat(32);
  const first = await post("/auth/guest", { deviceId });
  assert.equal(
    (await post("/api/character", { name: "KickMe", characterIndex: 0, starterSpeciesId: 1 }, first.body.token)).status,
    200,
  );
  const client = new Client(base.replace("http", "ws"));
  client.http.authToken = first.body.token;
  const room = await client.joinOrCreate("world", { mapId: "world" });
  const kicked: any[] = [];
  room.onMessage("kicked", (msg: any) => kicked.push(msg));
  room.onMessage("*", () => {});
  const secondDevice = await post("/auth/guest", { deviceId });
  const list = (await get("/auth/sessions", secondDevice.body.token)).body.sessions;
  const other = list.find((x: any) => !x.current);
  assert.equal((await post("/auth/sessions/revoke", { id: other.id }, secondDevice.body.token)).body.ok, true);
  await until(() => kicked.some(kick => kick.reason === "SESSION_REVOKED"));
  // Joining again with the revoked token is refused.
  const c2 = new Client(base.replace("http", "ws"));
  c2.http.authToken = first.body.token;
  await assert.rejects(c2.joinOrCreate("world", { mapId: "world" }));
});
