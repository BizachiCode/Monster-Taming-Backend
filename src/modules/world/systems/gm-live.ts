import { applyGmOp, gmProfileView, type GmOp, type GmOpResult, type GmProfileView } from "../../player/gm-ops.js";
import { S2C } from "../protocol.js";
import type { PlayerSession } from "../runtime.js";
import type { World } from "../world.js";

export interface LiveGmResult extends GmOpResult {
  view: GmProfileView;
  /** The room saves the player before answering (map change). */
  saveNow?: boolean;
}

/**
 * Applies a Game Master change to a player of this room, in real time: the live profile changes, the world follows
 * (nameplate, level, summoned pet, position or map) and the client receives its new profile at once.
 */
export function applyLiveGmOp(world: World, session: PlayerSession, op: GmOp): LiveGmResult {
  // A summoned pet's entity holds its stats from the summon: it goes back before it is changed or released.
  if ((op.op === "editMonster" || op.op === "removeMonster") && session.pet?.model.id === op.petId)
    world.recall(session);
  if (op.op === "teleport") world.recall(session);

  const result: LiveGmResult = { ...applyGmOp(world.gd, session.profile, op), view: undefined! };
  const character = session.profile.character;
  const tamer = session.tamer;
  switch (op.op) {
    case "setLevel":
      tamer.net.level = character.level;
      break;
    case "rename":
      tamer.net.name = character.name;
      break;
    case "healMonsters":
      if (session.pet) {
        session.pet.hp = session.pet.model.hp;
        session.pet.mp = session.pet.model.mp;
        world.syncVitals(session.pet);
      }
      break;
    case "grant":
      if (op.save) result.saveNow = true;
      break;
    case "teleport":
      if (result.travelTo) {
        // Another map: like a portal, the client leaves this room and joins that map's room.
        session.transferring = true;
        result.saveNow = true;
        world.net.send(session, S2C.Travel, { mapId: result.travelTo });
      } else {
        tamer.x = character.posX;
        tamer.y = character.posY;
        tamer.z = character.posZ;
        tamer.yaw = character.rotY;
        world.moved(tamer);
        world.grid.setObserver(session, tamer.x, tamer.z);
        world.correct(session, 0, tamer);
      }
      break;
  }
  if (op.op !== "snapshot") world.net.profileChanged(session);
  result.view = gmProfileView(world.gd, session.profile);
  return result;
}
