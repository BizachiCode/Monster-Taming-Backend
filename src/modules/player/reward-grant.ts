import { gameData } from "../../config/catalog.js";
import { AppError } from "../../shared/errors/app-error.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { applyGmOp, type GmOp } from "./gm-ops.js";
import { PlayerRepository } from "./player.repository.js";

/** How long the room hosting an online player may take to confirm a live grant. */
const LIVE_TIMEOUT_MS = 6_000;

/** Gold and items given to a tamer from outside the world (operator grant, validated store purchase). */
export interface AccountGrant {
  gold: number;
  items: { itemId: string; quantity: number }[];
}

/** online = applied by the world room hosting the player (profile pushed to the client); offline = saved profile. */
export type GrantTarget = "online" | "offline";

/**
 * Gives gold and items to the tamer of an account wherever it is, with the operator panel's "grant" change (gm-ops.ts,
 * one code path). Online, the world room hosting the player applies it (any process of the cluster), pushes the profile
 * to the client and confirms; offline, the saved profile is loaded, changed and saved. Bag slots do not limit it (the
 * items always arrive); gold stops at economy.maxGold. NO_CHARACTER (404) when the account has no tamer, PLAYER_BUSY
 * (409) when the player is leaving the world right now (nothing was given: try again in a moment).
 * `withSave` runs inside the offline save's transaction (all or nothing with the profile), or once the room confirmed.
 */
export async function grantToAccount(
  accountId: number,
  grant: AccountGrant,
  withSave?: (target: GrantTarget) => Promise<void>,
): Promise<GrantTarget> {
  // save: the room writes the player before it confirms, so a confirmed grant survives a crash.
  const op: GmOp = { op: "grant", gold: Math.max(0, grant.gold), items: grant.items, save: true };
  if (await OnlineRegistry.isOnlineAnywhere(accountId)) {
    const answer = (await OnlineRegistry.request({ accountId, kind: "gm", data: { op } }, LIVE_TIMEOUT_MS)) as {
      ok: boolean;
      error?: string;
    } | null;
    if (answer) {
      if (!answer.ok) throw new AppError(answer.error ?? "SERVER_ERROR");
      if (withSave) await withSave("online");
      return "online";
    }
    // Nobody answered: the player is leaving. Their final save must land before the saved profile is written.
    if (await OnlineRegistry.isOnlineAnywhere(accountId)) throw new AppError("PLAYER_BUSY", 409);
  }
  const profile = await PlayerRepository.loadByAccount(accountId);
  if (!profile) throw new AppError("NO_CHARACTER", 404);
  applyGmOp(gameData(), profile, op);
  await PlayerRepository.saveMany([profile], withSave ? () => withSave("offline") : undefined);
  return "offline";
}
