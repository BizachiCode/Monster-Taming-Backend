/**
 * Two real server processes sharing Redis (presence + matchmaker driver).
 * Runs only when CLUSTER_REDIS_URL is set, e.g.:
 *   CLUSTER_REDIS_URL=redis://127.0.0.1:6390 npm test   (uses the monster_taming_cluster database)
 */
import "./_setup.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { Client } from "@colyseus/sdk";
import mysql from "mysql2/promise";
import { databaseSettings } from "../src/infrastructure/database/data-source.js";

const REDIS = process.env.CLUSTER_REDIS_URL;
const CLUSTER_DB_NAME = process.env.CLUSTER_DB_NAME ?? "monster_taming_cluster";
const PORTS = [2601, 2602];
const procs: ChildProcess[] = [];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitHealthy(port: number) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://localhost:${port}/health`)).ok) return;
    } catch {
      /* booting */
    }
    await wait(100);
  }
  throw new Error(`server ${port} did not start`);
}

async function post(port: number, path: string, body: unknown, token?: string) {
  const res = await fetch(`http://localhost:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** A connection to the database server of the tests (the cluster database, once it exists). */
function connect(database?: string) {
  const settings = databaseSettings();
  return mysql.createConnection({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database,
  });
}

before(async () => {
  if (!REDIS) return;
  // A fresh cluster database: the first process creates it and its tables.
  const server = await connect();
  await server.query("DROP DATABASE IF EXISTS ??", [CLUSTER_DB_NAME]);
  await server.end();
  // One after the other: the first boot creates the tables, the second checks them.
  for (const port of PORTS) {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      env: {
        ...process.env,
        PORT: String(port),
        REDIS_URL: REDIS,
        PUBLIC_ADDRESS: `localhost:${port}`,
        PROCESS_ID: `p${port}`,
        DB_NAME: CLUSTER_DB_NAME,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    procs.push(child);
    await waitHealthy(port);
  }
});

after(async () => {
  await Promise.all(
    procs.map(
      child =>
        new Promise<void>(resolve => {
          child.once("exit", () => resolve());
          child.kill("SIGTERM");
          setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, 5000);
        }),
    ),
  );
});

test("cluster: rooms are shared and a login on another process kicks the first one", { skip: !REDIS }, async () => {
  const deviceId = `cluster_${Math.random().toString(36).slice(2)}`.padEnd(40, "x");
  const auth = await post(PORTS[0], "/auth/guest", { deviceId });
  assert.equal(auth.status, 200);
  const created = await post(
    PORTS[0],
    "/api/character",
    { name: `Clu${Math.random().toString(36).slice(2, 8)}`, characterIndex: 0, starterSpeciesId: 1 },
    auth.body.token,
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));

  const client = new Client(`ws://localhost:${PORTS[0]}`);
  client.http.authToken = auth.body.token;
  const roomA = await client.joinOrCreate("world", { mapId: "world" });
  let kickedA = false;
  roomA.onLeave(() => {
    kickedA = true;
  });

  // Health on the second process sees the player through Redis.
  const health = (await (await fetch(`http://localhost:${PORTS[1]}/health`)).json()) as any;
  assert.ok(health.onlineCluster >= 1, JSON.stringify(health));

  // Same account in a new channel (created on the least loaded process, i.e.
  // the other one): the kick has to travel through Redis pub/sub.
  const clientB = new Client(`ws://localhost:${PORTS[1]}`);
  clientB.http.authToken = auth.body.token;
  const roomB = await clientB.create("world", { mapId: "world" });
  assert.notEqual(roomB.roomId, roomA.roomId);
  for (let i = 0; i < 100 && !kickedA; i++) await wait(50);
  assert.ok(kickedA, "first session kicked across processes");
  assert.ok(roomB.sessionId);

  // Whisper across processes: a second player on the first process messages B.
  const dev2 = `cluster2_${Math.random().toString(36).slice(2)}`.padEnd(40, "x");
  const auth2 = await post(PORTS[0], "/auth/guest", { deviceId: dev2 });
  const name2 = `Clw${Math.random().toString(36).slice(2, 8)}`;
  await post(PORTS[0], "/api/character", { name: name2, characterIndex: 0, starterSpeciesId: 1 }, auth2.body.token);
  // Global chat needs level 5: raise this tamer in the cluster database before it joins.
  const db = await connect(CLUSTER_DB_NAME);
  await db.query("UPDATE characters SET level = 10, gold = 5000 WHERE name = ?", [name2]);
  await db.end();
  const c2 = new Client(`ws://localhost:${PORTS[0]}`);
  c2.http.authToken = auth2.body.token;
  const roomC = await c2.create("world", { mapId: "world" });
  const got: any[] = [];
  roomB.onMessage("whisper", (msg: any) => got.push(msg));
  const bName = created.body.character.name;
  const reply = await roomC.request("whisper", { name: bName, text: "hello across processes" });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  for (let i = 0; i < 100 && !got.length; i++) await wait(50);
  assert.equal(got[0]?.text, "hello across processes");

  // Global chat sent on process 1 reaches a player on process 2.
  const globals: any[] = [];
  roomB.onMessage("chat", (msg: any) => {
    if (msg.channel === "global") globals.push(msg);
  });
  await wait(1100);
  const chatReply = await roomC.request("chat", { text: "hello world", channel: "global" });
  assert.equal(chatReply.ok, true, JSON.stringify(chatReply));
  for (let i = 0; i < 100 && !globals.length; i++) await wait(50);
  assert.equal(globals[0]?.text, "hello world");
  assert.equal(globals[0]?.name, name2);

  // Guild across processes: invite, join, guild chat, and a kick that must reach the other process.
  const guildEvents: any[] = [];
  const guildChat: any[] = [];
  roomB.onMessage("guild.event", (msg: any) => guildEvents.push(msg));
  roomB.onMessage("chat", (msg: any) => {
    if (msg.channel === "guild") guildChat.push(msg);
  });
  const made = await roomC.request("guild.create", { name: `Clg ${name2.slice(3)}`, tag: name2.slice(3, 8) });
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal((await roomC.request("guild.invite", { name: bName })).ok, true);
  for (let i = 0; i < 100 && !guildEvents.some(guildEvent => guildEvent.kind === "invited"); i++) await wait(50);
  assert.equal((await roomB.request("guild.respond", { guildId: made.guildId, accept: true })).ok, true);
  await wait(600);
  assert.equal((await roomC.request("chat", { text: "guild hello", channel: "guild" })).ok, true);
  for (let i = 0; i < 100 && !guildChat.length; i++) await wait(50);
  assert.equal(guildChat[0]?.text, "guild hello");
  assert.equal((await roomC.request("guild.kick", { characterId: created.body.character.id })).ok, true);
  for (let i = 0; i < 100 && !guildEvents.some(guildEvent => guildEvent.kind === "kicked"); i++) await wait(50);
  await wait(600);
  assert.equal(
    (await roomB.request("chat", { text: "x", channel: "guild" })).reason,
    "NOT_IN_GUILD",
    "kick applied on the other process",
  );
  await roomC.leave();
  await roomB.leave();
});
