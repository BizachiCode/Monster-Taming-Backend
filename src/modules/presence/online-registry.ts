import crypto from "node:crypto";
import { LocalPresence, type Presence } from "@colyseus/core";
import type { PlayerProfile } from "../../domain/player/PlayerProfile.js";
import { env } from "../../config/env.js";
import { logger } from "../../shared/logging/logger.js";

/**
 * One online session per account, across every process of the cluster.
 *
 * Ownership lives in the shared presence (LocalPresence for one process,
 * RedisPresence for many): hash `pm:online` → accountId = "<processId>|<heartbeat ms>".
 * A second login publishes a kick, waits until the owner released the account
 * (after its final save) and only then loads the profile, so two rooms never
 * write the same character. Entries of a crashed process go stale after
 * STALE_MS without heartbeat and are taken over.
 */
const ONLINE_KEY = "pm:online";
const KICK_TOPIC = "pm:kick";
const GRANT_TOPIC = "pm:grant";
const DELIVER_TOPIC = "pm:deliver";
const BROADCAST_TOPIC = "pm:broadcast";
const CONTROL_TOPIC = "pm:control";
/** Answers to a control that asked for one (OnlineRegistry.request). */
const REPLY_TOPIC = "pm:reply";
/** accountId → map id where it plays (friend lists). */
const WHERE_KEY = "pm:where";

/** Changes applied to an online profile by the process that hosts it (admin grants). */
export interface Grant {
  accountId: number;
  gold?: number;
  items?: { itemId: string; quantity: number }[];
}
type GrantHandler = (grant: Grant) => void;
const grantHandlers = new Set<GrantHandler>();

/** Live changes to an online session decided elsewhere (admin mute, guild changes…). */
export interface Control {
  accountId: number;
  kind: string;
  data?: Record<string, unknown>;
  /** Set by OnlineRegistry.request: the process hosting the player answers with OnlineRegistry.reply. */
  replyTo?: string;
}
type ControlHandler = (control: Control) => void;
const controlHandlers = new Set<ControlHandler>();
const pendingReplies = new Map<string, (result: unknown) => void>();
const HEARTBEAT_MS = 30_000;
const STALE_MS = 90_000;
const TAKEOVER_TIMEOUT_MS = 10_000;

export const PROCESS_ID = env.PROCESS_ID || crypto.randomBytes(6).toString("hex");

interface LocalEntry {
  sessionId: string;
  profile: PlayerProfile;
  kick: (reason: string) => void;
  /** Sends a message to that player's client. */
  send: (type: string, msg: unknown) => void;
  /** Character ids this player blocked (server-wide messages are filtered per recipient). */
  blocked: () => ReadonlySet<number>;
}

let presence: Presence = new LocalPresence();
let subscribed = false;
const local = new Map<number, LocalEntry>();
let heartbeat: NodeJS.Timeout | null = null;

const stamp = (sessionId: string) => `${PROCESS_ID}|${Date.now()}|${sessionId}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  await presence.subscribe(KICK_TOPIC, (kick: { accountId: number; reason: string }) => {
    local.get(Number(kick?.accountId))?.kick(String(kick?.reason ?? "DUPLICATE_LOGIN"));
  });
  await presence.subscribe(DELIVER_TOPIC, (delivery: { accountId: number; type: string; msg: unknown }) => {
    local.get(Number(delivery?.accountId))?.send(String(delivery?.type), delivery?.msg);
  });
  await presence.subscribe(GRANT_TOPIC, (grant: Grant) => {
    if (local.has(Number(grant?.accountId))) for (const grantHandler of grantHandlers) grantHandler(grant);
  });
  await presence.subscribe(
    BROADCAST_TOPIC,
    (broadcast: { type: string; msg: unknown; from: number; guildId?: number }) => {
      const guildId = broadcast?.guildId ? Number(broadcast.guildId) : 0;
      for (const entry of local.values()) {
        if (guildId && entry.profile.guildId !== guildId) continue;
        if (!entry.blocked().has(Number(broadcast?.from))) entry.send(String(broadcast?.type), broadcast?.msg);
      }
    },
  );
  await presence.subscribe(CONTROL_TOPIC, (control: Control) => {
    if (local.has(Number(control?.accountId))) for (const controlHandler of controlHandlers) controlHandler(control);
  });
  await presence.subscribe(REPLY_TOPIC, (reply: { id: string; result: unknown }) => {
    const resolve = pendingReplies.get(String(reply?.id));
    if (!resolve) return;
    pendingReplies.delete(String(reply.id));
    resolve(reply.result);
  });
  heartbeat = setInterval(() => {
    for (const [id, entry] of local) void presence.hset(ONLINE_KEY, String(id), stamp(entry.sessionId));
  }, HEARTBEAT_MS);
  heartbeat.unref();
}

function isStale(value: string | null) {
  if (!value) return true;
  const at = Number(value.split("|")[1]);
  return !Number.isFinite(at) || Date.now() - at > STALE_MS;
}

export const OnlineRegistry = {
  /** Call once at boot with the server's presence (RedisPresence in a cluster). */
  usePresence(instance: Presence) {
    presence = instance;
    subscribed = false;
  },

  async takeOver(accountId: number, reason = "DUPLICATE_LOGIN") {
    await ensureSubscribed();
    const owner = await presence.hget(ONLINE_KEY, String(accountId));
    if (!owner) return;
    if (isStale(owner)) {
      await presence.hdel(ONLINE_KEY, String(accountId));
      return;
    }

    presence.publish(KICK_TOPIC, { accountId, reason });
    const end = Date.now() + TAKEOVER_TIMEOUT_MS;
    while (Date.now() < end) {
      await sleep(50);
      if (!(await presence.hget(ONLINE_KEY, String(accountId)))) return;
    }
    logger.warn(`account ${accountId}: previous session did not release in time, taking over`);
    await presence.hdel(ONLINE_KEY, String(accountId));
  },

  /** Reserves the account for this session (right after takeOver, before loading the profile). */
  async claim(accountId: number, sessionId: string) {
    await presence.hset(ONLINE_KEY, String(accountId), stamp(sessionId));
  },

  /** False when another login took the account over while this one was loading. */
  async owns(accountId: number, sessionId: string) {
    const value = await presence.hget(ONLINE_KEY, String(accountId));
    return !!value && value.split("|")[2] === sessionId;
  },

  /** Drops a claim that never became a session (join failed). */
  async unclaim(accountId: number, sessionId: string) {
    if (!local.has(accountId) && (await this.owns(accountId, sessionId)))
      await presence.hdel(ONLINE_KEY, String(accountId));
  },

  async register(
    accountId: number,
    sessionId: string,
    profile: PlayerProfile,
    kick: (reason: string) => void,
    send: (type: string, msg: unknown) => void = () => undefined,
  ) {
    await ensureSubscribed();
    local.set(accountId, { sessionId, profile, kick, send, blocked: () => profile.blocked });
    await presence.hset(ONLINE_KEY, String(accountId), stamp(sessionId));
    await presence.hset(WHERE_KEY, String(accountId), profile.character.mapId);
  },

  /** Sends a message to an online player wherever (any process). */
  async deliver(accountId: number, type: string, msg: unknown) {
    await ensureSubscribed();
    const entry = local.get(accountId);
    if (entry) {
      entry.send(type, msg);
      return;
    }
    presence.publish(DELIVER_TOPIC, { accountId, type, msg });
  },

  /**
   * Sends to every online player of the cluster (or only to the members of `guildId`),
   * except those who blocked `fromCharacterId`.
   */
  async broadcast(type: string, msg: unknown, fromCharacterId: number, guildId = 0) {
    await ensureSubscribed();
    presence.publish(
      BROADCAST_TOPIC,
      guildId ? { type, msg, from: fromCharacterId, guildId } : { type, msg, from: fromCharacterId },
    );
  },

  /** Applies a live change to an online account wherever it plays. */
  async control(control: Control) {
    await ensureSubscribed();
    presence.publish(CONTROL_TOPIC, control);
  },
  /**
   * Sends a control to an online account and waits for the answer of the room hosting it (any process). Resolves
   * null when nobody answered within `timeoutMs` (the player left meanwhile).
   */
  async request(control: Omit<Control, "replyTo">, timeoutMs = 5000): Promise<unknown | null> {
    await ensureSubscribed();
    const id = crypto.randomUUID();
    const answer = new Promise<unknown | null>(resolve => {
      pendingReplies.set(id, resolve);
      setTimeout(() => {
        if (pendingReplies.delete(id)) resolve(null);
      }, timeoutMs).unref();
    });
    presence.publish(CONTROL_TOPIC, { ...control, replyTo: id });
    return answer;
  },
  /** Answers a control sent with OnlineRegistry.request. */
  reply(replyTo: string, result: unknown) {
    presence.publish(REPLY_TOPIC, { id: replyTo, result });
  },

  /** Every account online in the cluster (fresh heartbeat). */
  async onlineAccountIds(): Promise<number[]> {
    const all = (await presence.hgetall(ONLINE_KEY)) ?? {};
    return Object.entries(all)
      .filter(([, value]) => !isStale(String(value)))
      .map(([key]) => Number(key))
      .filter(id => Number.isSafeInteger(id) && id > 0);
  },

  onControl(handler: ControlHandler) {
    controlHandlers.add(handler);
    return () => {
      controlHandlers.delete(handler);
    };
  },

  /** Map id of each online account (null = offline). */
  async whereAre(accountIds: number[]): Promise<Map<number, string | null>> {
    const out = new Map<number, string | null>();
    await Promise.all(
      accountIds.map(async id => {
        const online = await this.isOnlineAnywhere(id);
        out.set(id, online ? await presence.hget(WHERE_KEY, String(id)) : null);
      }),
    );
    return out;
  },

  /** After the final save of that session. */
  async release(accountId: number, sessionId: string) {
    const entry = local.get(accountId);
    if (!entry || entry.sessionId !== sessionId) return;
    local.delete(accountId);
    await presence.hdel(ONLINE_KEY, String(accountId));
    await presence.hdel(WHERE_KEY, String(accountId));
  },

  /** Live profile when the account plays on this process (fresher than the database). */
  async isOnlineAnywhere(accountId: number) {
    const value = await presence.hget(ONLINE_KEY, String(accountId));
    return !!value && !isStale(value);
  },

  /** Kicks the account wherever it plays (admin, bans). */
  async kick(accountId: number, reason: string) {
    await ensureSubscribed();
    presence.publish(KICK_TOPIC, { accountId, reason });
  },

  /** Each room registers the code that applies grants to its players. Returns the unsubscribe. */
  onGrant(handler: GrantHandler) {
    grantHandlers.add(handler);
    return () => {
      grantHandlers.delete(handler);
    };
  },
  async grant(grant: Grant) {
    await ensureSubscribed();
    presence.publish(GRANT_TOPIC, grant);
  },

  profileOf(accountId: number) {
    return local.get(accountId)?.profile ?? null;
  },
  localCount() {
    return local.size;
  },
  async globalCount() {
    return presence.hlen(ONLINE_KEY);
  },
};
