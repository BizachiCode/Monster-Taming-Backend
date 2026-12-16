# Monster Taming — authoritative server

![Monster Taming](docs/images/cover.jpg)

The server of **[Monster Taming - Multiplayer Creature Collector RPG Template](https://assetstore.unity.com/packages/slug/445622)**
for Unity: real-time battles beside your monster, capture and evolution, an open world with quests, chat, groups,
guilds, trades, duels, a player market, an in-game store and a web GM panel. The template also runs fully offline.

**[Get it on the Unity Asset Store](https://assetstore.unity.com/packages/slug/445622)** ·
[Play the WebGL demo](https://bizachicode.com/play/monster-taming) ·
[Documentation](https://bizachi-dev.gitbook.io/monster-taming-template/) ·
[Discord](https://discord.com/invite/EGGj77g3eQ)

<table>
  <tr>
    <td width="33%"><img src="docs/images/world.jpg" alt="Open world"><br><sub>Open world, quests and NPCs</sub></td>
    <td width="33%"><img src="docs/images/battle.jpg" alt="Real-time battles"><br><sub>Real-time battles beside your monster</sub></td>
    <td width="33%"><img src="docs/images/captured.jpg" alt="Capture"><br><sub>Capture, collect and evolve</sub></td>
  </tr>
  <tr>
    <td width="33%"><img src="docs/images/tamer.jpg" alt="Character creation"><br><sub>Create your tamer</sub></td>
    <td width="33%"><img src="docs/images/mobile.jpg" alt="Touch controls"><br><sub>PC, phones and WebGL</sub></td>
    <td width="33%"><img src="docs/images/gm-panel.jpg" alt="Web GM panel"><br><sub>Web GM panel, live account edits</sub></td>
  </tr>
</table>

Node.js 22.13+ · TypeScript (strict) · Colyseus 0.18 (`@colyseus/core`, `@colyseus/schema` 5) ·
TypeORM 1.1 · MySQL 8.0+ or MariaDB 10.6+ (`mysql2`) · ESLint 9 + typescript-eslint · Prettier 3.

This folder is the `Server/` of the Unity project: it sits next to `Assets/`, so Unity never imports it
and it never ends up in a game build.

## Quick start

```bash
npm install
npm start          # development server with reload: ws://127.0.0.1:2567, REST on http://127.0.0.1:2567
```

The first `npm start`:

1. writes `.env` from `.env.example`, with a random `JWT_SECRET` and `ADMIN_API_KEY` (an existing `.env` is never
   touched);
2. when nothing answers on `DB_HOST:DB_PORT` (default `127.0.0.1:3317`) and `DB_HOST` is this machine, starts the
   **private development database** (below);
3. boots the server with `tsx watch`: it loads the game data from `data/`, creates the database `monster_taming`
   (utf8mb4) and its tables, and listens on port 2567. Saving a `.ts` file restarts it.

Stop the server with Ctrl+C. The database keeps running in the background for the next start.

### Private development database

`npm start` (and `npm test`) run a MySQL or MariaDB server of this checkout when none answers on the configured
port:

* the program comes from `DEV_DB_MYSQLD` in `.env`, else from the first installation found: MySQL Server
  (`C:\Program Files\MySQL\MySQL Server 8.x`), MariaDB (`C:\Program Files\MariaDB …`), XAMPP (`C:\xampp\mysql`),
  the usual macOS / Linux locations, then `PATH`. Install [MySQL 8.4 LTS](https://dev.mysql.com/downloads/mysql/),
  MariaDB or [XAMPP](https://www.apachefriends.org/) if you have none; nothing else is needed (no service, no
  Docker);
* its files live in `Server/localdb/` (`DEV_DB_DIR`; ignored by git): `data/`, `mysqld.log`, `instance.json`;
* `root` without a password, listening on `127.0.0.1:3317` only (`DB_PORT`);
* it keeps running across server restarts until `npm run db:stop`, which stops only this instance (it checks the
  data folder of the server it talks to);
* to start over with an empty database: `npm run db:stop`, then delete `localdb/`.

With `NODE_ENV=production` nothing is ever started or created by these helpers (`tools/`).

### Using your own MySQL / MariaDB

Point `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` in `.env` at it (XAMPP: port 3306 and its root
password). As long as it answers, nothing is started. In development the server creates the database when it is
missing; the user needs the rights to do so, or create it yourself:

```sql
CREATE DATABASE monster_taming CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'monster_taming'@'localhost' IDENTIFIED BY 'a-long-password';
GRANT ALL PRIVILEGES ON monster_taming.* TO 'monster_taming'@'localhost';
-- npm test drops and creates monster_taming_test (TEST_DB_NAME):
GRANT ALL PRIVILEGES ON monster_taming_test.* TO 'monster_taming'@'localhost';
```

### Connecting Unity

Select the **BackendSettings** asset (Project window search: `t:BackendSettings`) and set **Option = WebSocket**,
**Server Url = `ws://127.0.0.1:2567`** (another device on the network: `ws://<this machine's IP>:2567`). Open the
Login scene and press Play. Account emails (verification and reset codes) are printed in the server console
(`MAIL_TRANSPORT=console`). **Option = Offline** plays without any server.

## Game data

Everything the game is made of (species, skills, statuses, items, elements, quests, drop tables, rules, module
configs, maps) is authored in Unity and exported to `Server/data`:

* **Tools › MonsterTaming › Backend › Export Game Data** writes `data/gamedata.json`;
* **Tools › MonsterTaming › Backend › Export Current Map** (with the map scene open) writes `data/maps/<mapId>.json` (spawn
  points, portals, healers, shops, NPCs, spawn spots and the walk / swim grids baked from the NavMesh).

Restart the server after exporting: it reads the data once, at boot. It validates every reference (skills,
species, items, statuses, maps of portals, quest NPCs…) and refuses to start on broken data, listing the problems.
`GAMEDATA_DIR` points it at another folder.

The tests play on a small hand-made catalog of their own: `test/fixtures/gamedata/`.

## Database

The TypeORM entities (`src/infrastructure/database/entities`) are the schema (`schema.ts`):

* an empty database receives every table on first boot;
* a database that already has tables must match the entities exactly, or the server refuses to start and lists
  the differences. It never alters existing tables (player data): after changing an entity, start on an empty
  database or apply the change to your tables yourself;
* a named lock (`GET_LOCK`) lets several processes boot on the same database at once.

Every connection runs in UTC (`time_zone = '+00:00'`, `DATETIME(3)` columns); JSON documents use MySQL's `JSON` type
(MariaDB: `LONGTEXT` checked by `JSON_VALID`). Transactions run at `READ COMMITTED`; races are decided by conditional
updates, unique indexes and row locks (`SELECT … FOR UPDATE`).

## Production

```bash
npm ci
npm run build
NODE_ENV=production npm run start:prod      # node build/index.js
```

Set every value in the environment (or a `.env` you write yourself): `NODE_ENV=production`, a long random
`JWT_SECRET` (the placeholder is refused), `DB_*` of a database that exists (created with utf8mb4, see above; the
tables are created on the first boot), `ADMIN_API_KEY` if you want `/admin`. Put the server behind TLS (`wss://`).
Nothing in `tools/` runs in production.

Docker: `docker compose up -d --build` runs MySQL 8.4 and the server (the image carries `build/` and `data/`).

## Architecture

```text
 src/app/              composition: server.ts (Colyseus + transport), http.ts (REST routers in order),
   |                   worker.ts (background jobs); src/index.ts boots catalog → database → server → jobs
 src/modules/<name>/   one folder per feature: *.routes.ts (HTTP), *.room.ts (Colyseus), *.service.ts
   |                   (use cases), *.repository.ts (the only files that talk to TypeORM)
 src/domain/           pure rules mirrored by the C# offline backend: no I/O, no framework, no environment
 src/infrastructure/   database (data source, schema check, entities, unit of work, upsert), mail transport
 src/shared/           AppError, HTTP helpers (jsonRoute, sendError, rateLimit), logger, cluster store
 src/config/           env.ts (the only reader of process.env, validated at boot), catalog.ts (game data)
 tools/                development helpers run by npm scripts (.env bootstrap, private database), never by the server
```

Dependencies point inwards: `app → modules → domain`, with `infrastructure`, `shared` and `config` beside
them. ESLint enforces the boundaries (`eslint.config.js`):

* `src/domain` imports no `fs`/`path`, TypeORM, Express, Colyseus, `process.env` or outer layer.
* TypeORM and the data source appear only in `src/infrastructure` and `*.repository.ts`; elsewhere entities
  are imported as types only.
* The world simulation (`src/modules/world`) never opens a transaction: it calls services.
* `process.env` is read only in `src/config`.

**Transactions.** A service wraps a use case in `transaction(async () => …)`
(`src/infrastructure/database/unit-of-work.ts`); every repository called inside joins it automatically
(async context), so a use case commits or rolls back as a whole. `PlayerRepository.saveMany(profiles, extra)`
writes profiles and the `extra` repository calls in one transaction (trades, mail with attachments, market).

**Errors.** Expected refusals throw `AppError(code, status)` (`src/shared/errors/app-error.ts`). REST answers
`{ error: code }` with that status; world requests answer `{ ok: false, reason: code }`. Anything else is
logged and answered `SERVER_ERROR`, never with internals.

## Layout

| Path | What |
|---|---|
| `src/modules/account` | `/auth/*`: register, login, guest, refresh (rotating), link, logout, sessions, password/email changes, deletion (`account-deletion.service.ts` purges after the grace period) |
| `src/modules/player` | `GET /api/profile`, `POST /api/character`, `GET /api/leaderboard/:board`; `player.repository.ts` loads and writes whole profiles (write-behind) |
| `src/modules/world/world.room.ts` | Colyseus room, one per map channel (`filterBy(["mapId"])`) |
| `src/modules/world/world.ts` | Simulation core, independent of the transport (AOI, movement, pets) |
| `src/modules/world/systems` | `movement`, `combat`, `wild` (spawns + AI), `actions` (capture, items, party…), `trade`, `quests`, `chat`, `mail`, `market`, `group`, `duel`, `dex`, `progress`, `effects`, `rewards` (gold / items / tamer exp with the bag and gold rules, mail overflow, granted pets) |
| `src/modules/social` | Friends, blocks and guilds (database + presence, cross-process) |
| `src/modules/mail`, `src/modules/market` | Mailboxes, the player market and their expiry sweeps |
| `src/modules/iap` | In-app purchases: `GET /api/iap/products`, `POST /api/iap/validate`; store drivers (Google Play Developer API, App Store Server API), the `iap_purchases` table, test mode |
| `src/modules/moderation` | Player reports and anti-cheat reports |
| `src/modules/admin` | `/admin`: the operator panel (`panel/`: staff accounts and roles, pages, live GM changes, audit) and the operator REST API |
| `src/modules/presence` | One session per account across the cluster, cross-process delivery |
| `src/modules/extensions` | APIs for game modules: `world-module.ts` (requests, events, ticks, a zod config schema checked at boot), `module-kit.ts` (reward / item schemas and catalog checks) and `http-module.ts` (REST under `/api/m/<name>`) |
| `src/game-modules` | Your game modules, one file each that registers itself (`kill-streak.ts` is a working example; `missions`, `season`, `summon`), and custom skill effects (`extra-effects.ts`: `registerEffect`); `index.ts` imports each file (one line). Their configs come from `config.modules.<name>` of the game data |
| `src/domain/rules` | Pure rules shared with the C# client (exp, stats, damage, delivery / range / projectile fans, capture, loot, statuses) |
| `src/domain/catalog` | Game data types (zod schemas), `GameData`, walk grid, pet traits |
| `src/domain/net` | Binary world stream codec (`StreamProtocol.ts`, `BitBuffer.ts`), mirrored in C# |
| `src/domain/anticheat` | Token buckets and the violation score |
| `src/domain/player/PlayerProfile.ts` | The in-memory profile of a tamer |
| `src/infrastructure/database` | `data-source.ts` (pool, MySQL / MariaDB detection, database creation), `schema.ts`, `entities/` (`Account`, `RefreshToken`, `Character`, `PetInstance`, `InventoryItem`, `CharacterQuest`, `Friendship`, `Block`, `Guild*`, `Mail`, `MarketListing`, `PlayerReport`, `CheatReport`, `AccountCode`), `unit-of-work.ts`, `upsert.ts` |
| `tools/` | `dev.ts` (`prepare`, `stop`), `env-file.ts`, `private-db.ts` |

## Battle

`src/modules/world/systems/combat.ts` (casts, deliveries, multi-hit, pet orders, downed pets, rewards) and
`effects.ts` (statuses), mirrored by `Assets/MonsterTaming/Core/Backend/Offline/OfflineWorld.Combat.cs` /
`.Effects.cs`. Data in `gamedata.json`:

* `skills[]`: `category` basic | skill, `kind` damage | debuff | heal | buff, `delivery` target | projectile | area |
  self | auto (projectile when the skill has a speed, else target), `areaCenter`, `projectiles` + `spreadAngle`,
  `pierce`, `homing`, `hits` + `hitInterval`, `effects[]` (status id or knockback / cleanse / dispel / a registered
  effect, `everyHit`).
* `statuses[]`: buffs / debuffs (`stats` per point of magnitude, `periodic`, `control` stun | root | silence | sleep,
  `shield`, `stacking`, `maxStacks`, `immunitySeconds`); their order is their bit in `NetEntity.status` (32 at most).
* `species[].basicAttackId`, `species[].downedChance` (null = `config.capture.downedChance`).
* `config.combat.defaultBasicAttack`, `maxSkillSlots`, `engageGiveUpDistance`; `config.capture.downedChance`,
  `downedSeconds`, `downedOnly`, `downedCaptureHp`, `downedReserved`.

Requests: `cast` `{ skillId, targetId?, dx?, dz?, x?, z?, auto? }` → `{ ok, queued }` (follow mode: a target out of
range makes the pet walk there; `auto` keeps basic-attacking), `pet.stop`. Stream events: `Hit` carries
effectiveness, hit index / count and the damage-over-time status, `Died` the downed flag, `Status` (applied /
ended, stacks). `wildDowned` is a game event for modules.

## Operator panel

`http://localhost:2567/admin` (on when `ADMIN_API_KEY` is set): staff sign-in with roles (Admin, Game Master,
Moderator, Support; the master key creates the first accounts), dashboard, players with live GM changes (gold, items,
monsters, level, teleport, quests), reports, anti-cheat, chat and announcements, mail to everyone, server, audit log.
A change to an online player is applied by the world room hosting them (any process) and pushed to their client; offline
it is written to the saved tamer (`src/modules/player/gm-ops.ts`, one code path). Route permissions:
`src/modules/admin/panel/auth/permissions.ts`. Icons: Unity **Tools › MonsterTaming › Backend › Export Panel Icons**
writes `admin-assets/icons` (deploy that folder with the server).

## In-app purchases

The products come from Unity's Store Catalog (exported in `gamedata.json`, `storeProducts`). The game sends each store
receipt to `POST /api/iap/validate`; the server checks it with Google Play (`GOOGLE_PLAY_*`) or the App Store
(`APPLE_*`), records it once per store transaction in `iap_purchases` (a receipt sent again answers the same purchase)
and gives the gold and items like an operator grant: live in the player's world room, else in the saved tamer.
`IAP_TEST_MODE=true` grants purchases without payment (platform `test`, also the Unity editor's fake store) for demos
and development; the server warns at boot when it is on in production. Settings: `.env.example`.

## Admin API

`ADMIN_API_KEY` (24+ characters; the first `npm start` generates one in `.env`) enables `/admin` (header
`X-Admin-Key`, or a staff session in `X-Admin-Session` with the route's permission). Every change is audited. Works across the cluster (kicks and grants travel through the presence).

```bash
curl -H "X-Admin-Key: $KEY" "http://localhost:2567/admin/players?name=ash"
curl -H "X-Admin-Key: $KEY" -H "content-type: application/json" -X POST localhost:2567/admin/ban \
     -d '{"characterName":"Ash","reason":"speed hack","hours":72}'      # omit hours = permanent
curl ... /admin/unban  -d '{"characterName":"Ash"}'
curl ... /admin/kick   -d '{"accountId":42,"reason":"MAINTENANCE"}'
curl ... /admin/grant  -d '{"characterName":"Ash","gold":500,"items":[{"itemId":"revive","quantity":3}]}'
curl -H "X-Admin-Key: $KEY" "localhost:2567/admin/cheat-reports?limit=50"
curl ... /admin/mute   -d '{"characterName":"Ash","minutes":30,"reason":"spam"}'   # live, any process
curl ... /admin/unmute -d '{"characterName":"Ash"}'
curl -H "X-Admin-Key: $KEY" "localhost:2567/admin/reports?status=open"          # player reports + chat lines
curl ... /admin/reports/resolve -d '{"id":12,"resolution":"warned","muteMinutes":60}'  # banHours too
```

A ban revokes the account's refresh tokens and kicks it wherever it plays.

## Protocol

Shared ids live in `src/modules/world/protocol.ts` and `Assets/MonsterTaming/Core/Backend/World/WorldProtocol.cs`.

* Client → server, hot path: message `1` = `[seq, target, xCm, yCm, zCm, yawByte, mode]`.
* Everything else is a request (`room.Request` in C#) answered with `{ ok, reason, … }`.
* Server pushes: `corr`, `fx`, `hit`, `die`, `capt`, `exp`, `loot`, `profile`, `chat`, `friend.event`, `whisper`, `dex`, `kicked`.

After changing `src/modules/world/schema/WorldState.ts` regenerate the C# classes:
`npm run schema-codegen` (writes `Assets/MonsterTaming/Core/Backend/Websocket/Schemas`).

## Persistence

The world room is the only writer of an online player. Profiles are flushed every
`SAVE_INTERVAL_SECONDS` (players who stood still are skipped), right after captures,
releases and portals, and on leave. A second login of the same account kicks the first
session and waits for its final save before loading.

## Scaling

One process holds many map channels; a full channel (`WORLD_MAX_CLIENTS`) makes the
matchmaker open another. To run several processes (or machines), point them at the same
Redis and MySQL / MariaDB:

```bash
REDIS_URL=redis://redis:6379 PUBLIC_ADDRESS=game1.example.com:2567 npm run start:prod
REDIS_URL=redis://redis:6379 PUBLIC_ADDRESS=game2.example.com:2567 npm run start:prod
```

They may boot at the same time: the first one creates the tables of an empty database under the schema lock, the
others wait for it and check them.

What Redis holds (all of it ephemeral, `--save ""` is fine):

| Key / channel | Use |
| --- | --- |
| matchmaker driver | room list of every process (joins land on any process) |
| `pm:online`, `pm:where` | one session per account across processes, friends' map |
| `pm:kick`, `pm:deliver`, `pm:broadcast`, `pm:grant`, `pm:control` | kicks, whispers, global / trade / guild chat, admin grants, live mute / guild / session changes |
| `rl:<limit>:<window>` | REST rate limit counters, shared by the whole cluster |
| `rv:s:<sid>`, `rv:a:<accountId>` | signed-out devices and token versions: a revoked access token is refused at once everywhere (REST and world join) and its world session is kicked |
| `lb:<board>` | leaderboard top 100, cached 15 s for every process |

Without `REDIS_URL` the same code runs on in-memory stores (one process).
`docker compose --profile cluster up` starts two servers on one Redis for a local test.
`/health` reports the players of the process and of the cluster.

## Scripts

| Script | What |
|---|---|
| `npm start` | Development: `.env` and private database when needed, then the server with reload (`tsx watch`) |
| `npm run db:stop` | Stops the private development database |
| `npm run build` / `npm run start:prod` | Compile to `build/` / run it (production) |
| `npm run typecheck` | `tsc` on the sources, the tests and `tools/` |
| `npm run lint` | ESLint, including the layer boundaries |
| `npm run format` / `npm run format:check` | Prettier (120 columns) |
| `npm test` | Unit and end-to-end tests (private database when needed) |
| `npm run verify` | Everything above, in order: run it before a commit |
| `npm run parity` | Regenerates `test/parity.fixture.json`: rule outputs of the server code, to compare the C# rules (offline backend) with |
| `npm run module-defaults` | Writes `test/module-defaults/<name>.json` (each module's config defaults, to compare with its C# twin) |
| `npm run schema-codegen` | Regenerates the C# classes of the replicated state |

## Tests

`npm test` runs the rule unit tests and end-to-end tests (HTTP auth → join → AOI → movement validation → combat →
capture → persistence → duplicate login → anti-cheat kick) on the fixture catalog (`test/fixtures/gamedata`), against
the `monster_taming_test` database of the configured server (each test file drops and recreates it, then boots it
like the server does, schema check included), with the test server on port 2568. Two runs at the same time need
their own: `TEST_PORT=2581 TEST_DB_NAME=monster_taming_test_b npm test`. With `CLUSTER_REDIS_URL=redis://…` it also
boots two processes on Redis (database `monster_taming_cluster`) and checks cross-process matchmaking and kicks.
