import fs from "node:fs";
import path from "node:path";
import { GameData } from "../domain/catalog/GameData.js";
import { GameDataFile, MapFile } from "../domain/catalog/types.js";

const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * Reads the catalog exported from Unity (MonsterTaming › Backend › Export…): `<dir>/gamedata.json` and every
 * `<dir>/maps/*.json`. Throws on a schema error or a broken reference, so the server never boots on bad data.
 */
export function loadGameData(dir: string): GameData {
  const file = GameDataFile.parse(readJson(path.join(dir, "gamedata.json")));
  const mapsDir = path.join(dir, "maps");
  const maps = fs.existsSync(mapsDir)
    ? fs
        .readdirSync(mapsDir)
        .filter(name => name.endsWith(".json"))
        .map(name => MapFile.parse(readJson(path.join(mapsDir, name))))
    : [];
  return new GameData(file, maps);
}

let current: GameData | null = null;

/** Installs the catalog every room and service reads (once at boot; tests swap it). */
export function setGameData(data: GameData) {
  current = data;
}

/** The catalog loaded at boot. */
export function gameData(): GameData {
  if (!current) throw new Error("GameData not loaded");
  return current;
}
