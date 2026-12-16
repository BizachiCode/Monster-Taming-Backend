import { gameData } from "../../config/catalog.js";
import { Shared } from "../../shared/cluster/shared-store.js";
import { AppError } from "../../shared/errors/app-error.js";
import { BOARDS, boardValue, LeaderboardRepository, type BoardName } from "./leaderboard.repository.js";

export { BOARDS, type BoardName } from "./leaderboard.repository.js";

/** A pet as shown next to a tamer (rankings): species, level and shiny. */
export interface PetBadge {
  speciesId: number;
  level: number;
  shiny: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  level: number;
  characterIndex: number;
  value: number;
  /** The tamer's lead pet (first party slot, as of its last save); null when the party is empty. */
  lead: PetBadge | null;
}

const CACHE_MS = 15_000;
const LOCAL_MS = 2_000;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;
/** Per process, so a hot board does not even reach Redis on every request. */
const local = new Map<BoardName, { at: number; entries: LeaderboardEntry[] }>();

const cacheKey = (board: BoardName) => `lb:${board}`;

function parseBoard(name: unknown): BoardName {
  if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(BOARDS, name)) {
    throw new AppError("UNKNOWN_BOARD");
  }
  return name as BoardName;
}

function parseLimit(raw: unknown) {
  const limit = Number(raw);
  return Math.min(MAX_LIMIT, Math.max(1, Number.isInteger(limit) ? limit : DEFAULT_LIMIT));
}

/**
 * Public rankings. The top of a board is cached a few seconds in the shared store (Redis in a cluster), so a crowd
 * refreshing the screen on any number of processes costs one query.
 */
export const LeaderboardService = {
  async top(boardRaw: unknown, limitRaw: unknown): Promise<LeaderboardEntry[]> {
    if (!gameData().config.features.leaderboards) throw new AppError("FEATURE_DISABLED", 403);
    const board = parseBoard(boardRaw);
    const limit = parseLimit(limitRaw);
    const near = local.get(board);
    if (near && Date.now() - near.at < LOCAL_MS) return near.entries.slice(0, limit);
    const shared = await Shared.getJson<LeaderboardEntry[]>(cacheKey(board));
    if (shared) {
      local.set(board, { at: Date.now(), entries: shared });
      return shared.slice(0, limit);
    }
    const rows = await LeaderboardRepository.top(board, MAX_LIMIT);
    const leads = await LeaderboardRepository.leadPets(rows.map(row => row.id));
    const entries = rows.map((row, i): LeaderboardEntry => ({
      rank: i + 1,
      name: row.name,
      level: row.level,
      characterIndex: row.characterIndex,
      value: boardValue(board, row),
      lead: leads.get(row.id) ?? null,
    }));
    local.set(board, { at: Date.now(), entries });
    await Shared.setJson(cacheKey(board), entries, Math.ceil(CACHE_MS / 1000));
    return entries.slice(0, limit);
  },

  /** The caller's own rank (1 + characters strictly ahead), always fresh. */
  async rankOf(boardRaw: unknown, accountId: number): Promise<{ rank: number; value: number } | null> {
    const board = parseBoard(boardRaw);
    const me = await LeaderboardRepository.findByAccount(accountId);
    if (!me) return null;
    return { rank: (await LeaderboardRepository.countAhead(board, me)) + 1, value: boardValue(board, me) };
  },

  async clearCache() {
    local.clear();
    for (const board of Object.keys(BOARDS) as BoardName[]) await Shared.store.del(cacheKey(board));
  },
};
