import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchMaker } from "@colyseus/core";
import { env } from "../../../../config/env.js";
import { gameData } from "../../../../config/catalog.js";
import { OnlineRegistry, PROCESS_ID } from "../../../presence/online-registry.js";
import { ChatLog } from "../../../world/systems/chat-log.js";
import { GmRepository } from "./gm.repository.js";

const DAY_MS = 86_400_000;
const since = (ms: number) => new Date(Date.now() - ms);

/** "YYYY-MM-DD" (UTC) of a date. */
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Dashboard numbers, the server page, the game catalog and the topbar heartbeat of the operator panel. */
export const PanelService = {
  /** Topbar heartbeat: cheap counters only. */
  async status() {
    const [online, reports] = await Promise.all([OnlineRegistry.globalCount().catch(() => null), this.reportCount()]);
    return {
      ok: true,
      serverTime: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime()),
      online,
      rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
      reports,
      env: env.NODE_ENV,
    };
  },

  reportCount() {
    return GmRepository.openReportCount();
  },

  async dashboard() {
    const [counts, reports, signupRows, levelRows, newest, topLevel] = await Promise.all([
      GmRepository.counts(since(DAY_MS), since(7 * DAY_MS)),
      GmRepository.openReportCount(),
      GmRepository.signupsSince(since(14 * DAY_MS)),
      GmRepository.levelHistogram(),
      GmRepository.newestCharacters(8),
      GmRepository.topCharacters(8),
    ]);

    const signups = new Map<string, number>();
    for (const row of signupRows) {
      const key = row.day instanceof Date ? dayKey(row.day) : String(row.day).slice(0, 10);
      signups.set(key, Number(row.count));
    }
    const days: { day: string; signups: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const key = dayKey(since(i * DAY_MS));
      days.push({ day: key, signups: signups.get(key) ?? 0 });
    }

    const onlineIds = await OnlineRegistry.onlineAccountIds();
    const where = await OnlineRegistry.whereAre(onlineIds);
    const byMap = new Map<string, number>();
    for (const mapId of where.values()) if (mapId) byMap.set(mapId, (byMap.get(mapId) ?? 0) + 1);
    const gd = gameData();

    return {
      kpis: {
        accounts: counts.total,
        guests: counts.guests,
        tamers: counts.tamers,
        online: onlineIds.length,
        new24h: counts.new24h,
        new7d: counts.new7d,
        active24h: counts.active24h,
        active7d: counts.active7d,
        banned: counts.banned,
        openReports: reports.open,
        cheats24h: counts.cheats24h,
        goldInEconomy: counts.gold,
      },
      signups: days,
      onlineByMap: [...byMap].map(([mapId, count]) => ({ mapId, name: gd.maps.get(mapId)?.def.name || mapId, count })),
      levels: levelRows.map(row => ({ level: Number(row.level), count: Number(row.count) })),
      newest: newest.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })),
      topLevel,
    };
  },

  async server() {
    const memory = process.memoryUsage();
    const rooms = await matchMaker.query({ name: "world" }).catch(() => []);
    const gd = gameData();
    const dataFile = path.resolve(env.GAMEDATA_DIR, "gamedata.json");
    let exportedAt: string | null = null;
    try {
      exportedAt = fs.statSync(dataFile).mtime.toISOString();
    } catch {
      exportedAt = null;
    }
    return {
      process: {
        id: PROCESS_ID,
        pid: process.pid,
        node: process.version,
        platform: `${os.platform()} ${os.arch()}`,
        uptimeSec: Math.round(process.uptime()),
        rssMb: Math.round(memory.rss / 1_048_576),
        heapUsedMb: Math.round(memory.heapUsed / 1_048_576),
        heapTotalMb: Math.round(memory.heapTotal / 1_048_576),
        hostFreeMb: Math.round(os.freemem() / 1_048_576),
        hostTotalMb: Math.round(os.totalmem() / 1_048_576),
        load: os.loadavg().map(value => Math.round(value * 100) / 100),
        env: env.NODE_ENV,
      },
      cluster: {
        redis: !!env.REDIS_URL,
        onlineHere: OnlineRegistry.localCount(),
        onlineCluster: await OnlineRegistry.globalCount(),
      },
      rooms: rooms.map(room => ({
        roomId: room.roomId,
        processId: room.processId,
        mapId: String((room.metadata as { mapId?: string } | undefined)?.mapId ?? ""),
        clients: room.clients,
        maxClients: room.maxClients,
        locked: room.locked,
        createdAt: room.createdAt ? new Date(room.createdAt).toISOString() : null,
      })),
      gameData: {
        exportedAt,
        species: gd.species.size,
        items: gd.items.size,
        maps: gd.maps.size,
        quests: gd.quests.size,
        skills: gd.skills.size,
      },
      settings: {
        worldTickMs: env.WORLD_TICK_MS,
        worldPatchMs: env.WORLD_PATCH_MS,
        saveIntervalSeconds: env.SAVE_INTERVAL_SECONDS,
        worldMaxClients: env.WORLD_MAX_CLIENTS,
        reconnectSeconds: env.RECONNECT_SECONDS,
        database: `${env.DB_NAME} @ ${env.DB_HOST}:${env.DB_PORT} (pool ${env.DB_POOL_SIZE})`,
      },
      chatLogLines: ChatLog.size(),
    };
  },

  /** Names and ids of everything an operator can pick (items, monsters, maps with their spawn points, quests). */
  catalog() {
    const gd = gameData();
    return {
      items: [...gd.items.values()].map(item => ({ id: item.id, name: item.name || item.id, sub: item.type })),
      monsters: [...gd.species.values()].map(species => ({
        id: String(species.id),
        name: species.name || String(species.id),
        rarity: species.rarity,
        sub: species.elements.join(" / "),
      })),
      maps: [...gd.maps.values()].map(map => ({
        id: map.id,
        name: map.def.name || map.id,
        sub: `${map.def.spawnPoints.length} spawn(s)`,
        spawns: map.def.spawnPoints.map(point => point.id),
      })),
      quests: [...gd.quests.values()].map(quest => ({ id: quest.id, name: quest.name || quest.id })),
      rewardTypes: [
        { rewardType: "Gold", idCategory: null, needsId: false },
        { rewardType: "Item", idCategory: "item", needsId: true },
      ],
      limits: {
        maxGold: gd.config.economy.maxGold,
        tamerMaxLevel: gd.config.tamer.maxLevel,
        maxPartySlots: gd.config.pets.maxPartySlots,
      },
    };
  },

  chat(filter: { channel?: string; characterId?: number; search?: string; limit?: number }) {
    return { process: PROCESS_ID, lines: ChatLog.list(filter) };
  },
};
