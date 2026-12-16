import { defineRoom, defineServer, LocalPresence, type Presence } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import { RedisPresence } from "@colyseus/redis-presence";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { env } from "../config/env.js";
import "../game-modules/index.js";
import { OnlineRegistry } from "../modules/presence/online-registry.js";
import { WorldRoom } from "../modules/world/world.room.js";
import { Shared } from "../shared/cluster/shared-store.js";
import { setDebugLogging } from "../shared/logging/logger.js";
import { configureHttp } from "./http.js";

/** Movement messages are tiny; anything bigger than this is abuse. */
const MAX_PAYLOAD_BYTES = 16 * 1024;

/** The game server: Colyseus rooms and the REST API on one HTTP server. */
export function createServer() {
  setDebugLogging(!!env.DEBUG_GAME);
  // One process: in-memory presence. Several processes: Redis for presence
  // (single session per account, pub/sub) and for the matchmaker's room cache.
  const presence: Presence = env.REDIS_URL ? new RedisPresence(env.REDIS_URL) : new LocalPresence();
  OnlineRegistry.usePresence(presence);
  Shared.use(presence, !!env.REDIS_URL);
  return defineServer({
    presence,
    ...(env.REDIS_URL ? { driver: new RedisDriver(env.REDIS_URL) } : {}),
    ...(env.PUBLIC_ADDRESS ? { publicAddress: env.PUBLIC_ADDRESS } : {}),
    transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false }),
    rooms: {
      // One "world" room per map channel. The matchmaker routes a join with
      // { mapId } to a channel of that map, opening a new one when full.
      world: defineRoom(WorldRoom).filterBy(["mapId"]),
    },
    express: configureHttp,
  });
}
