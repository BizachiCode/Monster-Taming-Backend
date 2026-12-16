import type { GameData } from "../../domain/catalog/GameData.js";
import { rollIndividuality } from "../../domain/catalog/traits.js";
import { isNameBanned } from "../../domain/chat/ChatFilter.js";
import type { PlayerProfile } from "../../domain/player/PlayerProfile.js";
import { defaultRng } from "../../domain/rules/Rng.js";
import { defaultAppearance, isValidAppearance, parseAppearance } from "../../domain/player/TamerAppearance.js";
import { AppError } from "../../shared/errors/app-error.js";
import { PlayerRepository } from "./player.repository.js";

/** Character names: letters, digits, _ (lengths in config.names). */
const namePattern = (gameData: GameData) => {
  const { characterMin, characterMax } = gameData.config.names;
  return new RegExp(`^[\\p{L}\\p{N}_]{${characterMin},${characterMax}}$`, "u");
};

export const PlayerService = {
  /** Creates the tamer (body, look, name) with the chosen starter pet and the starter items. */
  async createCharacter(
    gameData: GameData,
    accountId: number,
    name: unknown,
    characterIndex: unknown,
    appearance: unknown,
    starterSpeciesId: unknown,
  ): Promise<PlayerProfile> {
    if (typeof name !== "string" || !namePattern(gameData).test(name) || isNameBanned(name, gameData.config.chat)) {
      throw new AppError("INVALID_NAME");
    }
    const index = Number(characterIndex);
    const looks = gameData.file.tamerLooks;
    if (!Number.isInteger(index) || index < 0 || index > 255) throw new AppError("INVALID_CHARACTER_INDEX");
    if (looks.bodies.length > 0 && index >= looks.bodies.length) throw new AppError("INVALID_CHARACTER_INDEX");
    const look =
      appearance === undefined || appearance === null ? defaultAppearance(looks, index) : parseAppearance(appearance);
    if (!look || !isValidAppearance(looks, index, look)) throw new AppError("INVALID_APPEARANCE");
    const starters = gameData.file.starterPets;
    const starter =
      starters.find(candidate => candidate.speciesId === Number(starterSpeciesId)) ??
      (starters.length === 1 ? starters[0] : undefined);
    if (starters.length > 0 && !starter) throw new AppError("INVALID_STARTER");

    if (await PlayerRepository.hasCharacter(accountId)) throw new AppError("CHARACTER_EXISTS", 409);
    if (await PlayerRepository.nameTaken(name)) throw new AppError("NAME_TAKEN", 409);

    const map = gameData.maps.get(gameData.file.startMapId)!;
    const spawn = map.spawnPoint();
    const config = gameData.config;
    const row = await PlayerRepository.insertCharacter({
      accountId,
      name,
      characterIndex: index,
      appearance: look,
      inventorySlots: config.inventory.initialSlots,
      warehouseSlots: config.warehouse.initialSlots,
      mapId: map.id,
      posX: spawn.x,
      posY: spawn.y,
      posZ: spawn.z,
      rotY: spawn.rot,
    });

    const profile = PlayerRepository.profileOf(row);
    if (starter) {
      const individuality = rollIndividuality(gameData, defaultRng);
      if (profile.addPet(gameData, starter.speciesId, starter.level, null, individuality)) {
        profile.registerCaught(starter.speciesId);
      }
    }
    for (const item of gameData.file.starterItems) profile.addItem(gameData, "bag", item.itemId, item.quantity);
    await PlayerRepository.save(profile);
    return profile;
  },
};
