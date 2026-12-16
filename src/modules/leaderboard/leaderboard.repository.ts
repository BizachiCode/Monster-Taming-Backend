import { Character } from "../../infrastructure/database/entities/Character.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

/** Column and tie-break order of each board (an index backs each one). */
export const BOARDS = {
  level: {
    order: [
      ["c.level", "DESC"],
      ["c.exp", "DESC"],
    ] as const,
    value: "c.level",
  },
  dex: { order: [["c.dexCaughtCount", "DESC"]] as const, value: "c.dexCaughtCount" },
  captures: { order: [["c.statCaptures", "DESC"]] as const, value: "c.statCaptures" },
  duels: { order: [["c.statDuelWins", "DESC"]] as const, value: "c.statDuelWins" },
} as const;
export type BoardName = keyof typeof BOARDS;

/** Banned accounts are left out of every board (`:now` = the current time). */
const NOT_BANNED =
  "NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = c.accountId AND a.banned = 1 " +
  "AND (a.bannedUntil IS NULL OR a.bannedUntil > :now))";

const characters = () => db().getRepository(Character);

/** The value a character is ranked by on a board. */
export function boardValue(board: BoardName, character: Character) {
  switch (board) {
    case "level":
      return character.level;
    case "dex":
      return character.dexCaughtCount;
    case "captures":
      return character.statCaptures;
    case "duels":
      return character.statDuelWins;
  }
}

/** Rankings read from the saved characters (online players appear as of their last save). */
export const LeaderboardRepository = {
  /** The first `limit` characters of a board. */
  top(board: BoardName, limit: number): Promise<Character[]> {
    const query = characters()
      .createQueryBuilder("c")
      .select([
        "c.id",
        "c.name",
        "c.level",
        "c.characterIndex",
        "c.exp",
        "c.dexCaughtCount",
        "c.statCaptures",
        "c.statDuelWins",
      ])
      .where(NOT_BANNED, { now: new Date() });
    for (const [column, direction] of BOARDS[board].order) query.addOrderBy(column, direction);
    return query.addOrderBy("c.id", "ASC").limit(limit).getMany();
  },

  /**
   * The lead pet (first party slot, as of the last save) of each character: species, level, shiny.
   * One query (ROW_NUMBER per character, backed by the (characterId, location, slot) index).
   */
  async leadPets(characterIds: number[]): Promise<Map<number, { speciesId: number; level: number; shiny: boolean }>> {
    const out = new Map<number, { speciesId: number; level: number; shiny: boolean }>();
    if (!characterIds.length) return out;
    const rows: { characterId: number; speciesId: number; level: number; shiny: number }[] = await db().query(
      "SELECT characterId, speciesId, level, shiny FROM (" +
        "SELECT characterId, speciesId, level, shiny, " +
        "ROW_NUMBER() OVER (PARTITION BY characterId ORDER BY slot, id) AS partyRank " +
        "FROM pets WHERE characterId IN (?) AND location = ?) ranked WHERE partyRank = 1",
      [characterIds, "party"],
    );
    for (const row of rows) {
      out.set(Number(row.characterId), {
        speciesId: Number(row.speciesId),
        level: Number(row.level),
        shiny: Boolean(row.shiny),
      });
    }
    return out;
  },

  findByAccount(accountId: number): Promise<Character | null> {
    return characters().findOne({ where: { accountId } });
  },

  /** How many characters rank strictly ahead of `me` on the board. */
  countAhead(board: BoardName, me: Character): Promise<number> {
    const query = characters().createQueryBuilder("c").where(NOT_BANNED, { now: new Date() });
    if (board === "level") {
      query.andWhere(
        "(c.level > :level OR (c.level = :level AND c.exp > :exp) " +
          "OR (c.level = :level AND c.exp = :exp AND c.id < :id))",
        { level: me.level, exp: me.exp, id: me.id },
      );
    } else {
      const column = BOARDS[board].value;
      query.andWhere(`(${column} > :value OR (${column} = :value AND c.id < :id))`, {
        value: boardValue(board, me),
        id: me.id,
      });
    }
    return query.getCount();
  },
};
