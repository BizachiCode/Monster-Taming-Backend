import { gameData } from "../../config/catalog.js";
import type { Character } from "../../infrastructure/database/entities/Character.js";
import { AppError } from "../../shared/errors/app-error.js";
import { PlayerRepository } from "../player/player.repository.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { S2C } from "../world/protocol.js";
import { SocialRepository } from "./social.repository.js";

/** Default; the game sets config.social.maxFriends. */
export const MAX_FRIENDS = 100;

export interface FriendView {
  characterId: number;
  name: string;
  level: number;
  /** "friend" | "incoming" (they asked you) | "outgoing" (you asked them) */
  relation: "friend" | "incoming" | "outgoing";
  online: boolean;
  mapId: string | null;
  /** ISO time the friend was last online (null = never recorded); show it while `online` is false. */
  lastSeenAt: string | null;
}

/** The character acting (from the live session). */
export interface SocialActor {
  id: number;
  name: string;
}

/** Looks a character up by the name a player typed. */
export async function characterNamed(name: unknown): Promise<Character> {
  if (typeof name !== "string" || name.length < 1 || name.length > 24) throw new AppError("INVALID_NAME");
  const character = await PlayerRepository.findByName(name);
  if (!character) throw new AppError("PLAYER_NOT_FOUND");
  return character;
}

const notifyFriend = (accountId: number, kind: string, name: string) =>
  OnlineRegistry.deliver(accountId, S2C.FriendEvent, { kind, name });

/**
 * Friends are stored per character in the database (not in the in-memory profile):
 * they relate two players who may be on different maps or processes. Live
 * notifications reach the other player through OnlineRegistry.deliver.
 */
export const FriendService = {
  async list(me: { id: number }): Promise<FriendView[]> {
    const rows = await SocialRepository.friendshipsOf(me.id);
    if (!rows.length) return [];
    const otherOf = (row: { requesterId: number; addresseeId: number }) =>
      row.requesterId === me.id ? row.addresseeId : row.requesterId;
    const others = await PlayerRepository.findSummaries(rows.map(otherOf));
    const where = await OnlineRegistry.whereAre(others.map(other => other.accountId));
    return rows
      .map((row): FriendView => {
        const otherId = otherOf(row);
        const other = others.find(candidate => candidate.id === otherId);
        const mapId = other ? (where.get(other.accountId) ?? null) : null;
        const relation = row.status === "accepted" ? "friend" : row.requesterId === me.id ? "outgoing" : "incoming";
        return {
          characterId: otherId,
          name: other?.name ?? "?",
          level: other?.level ?? 1,
          relation,
          online: mapId !== null,
          mapId,
          lastSeenAt: other?.lastSeenAt ? other.lastSeenAt.toISOString() : null,
        };
      })
      .sort((first, second) => Number(second.online) - Number(first.online) || first.name.localeCompare(second.name));
  },

  async request(me: SocialActor, targetName: unknown) {
    const target = await characterNamed(targetName);
    if (target.id === me.id) throw new AppError("INVALID_TARGET");
    if (await SocialRepository.hasBlocked(me.id, target.id)) throw new AppError("UNBLOCK_FIRST");
    if (await SocialRepository.hasBlocked(target.id, me.id)) throw new AppError("REQUEST_REFUSED");
    const existing = await SocialRepository.between(me.id, target.id);
    if (existing?.status === "accepted") throw new AppError("ALREADY_FRIENDS");
    if (existing && existing.requesterId === target.id) {
      // They asked us already: asking back accepts.
      await SocialRepository.accept(existing);
      await notifyFriend(target.accountId, "accepted", me.name);
      return { accepted: true };
    }
    if (existing) throw new AppError("REQUEST_PENDING");
    const count = await SocialRepository.countFriendshipsOf(me.id);
    if (count >= (gameData().config.social?.maxFriends ?? MAX_FRIENDS)) throw new AppError("FRIEND_LIMIT");
    await SocialRepository.insertRequest(me.id, target.id);
    await notifyFriend(target.accountId, "request", me.name);
    return { accepted: false };
  },

  async respond(me: SocialActor, characterId: unknown, accept: unknown) {
    const request = await SocialRepository.findPendingRequest(Number(characterId), me.id);
    if (!request) throw new AppError("NO_REQUEST");
    const requesterAccount = await PlayerRepository.accountOf(request.requesterId);
    if (accept === true) await SocialRepository.accept(request);
    else await SocialRepository.deleteFriendship(request.id);
    if (requesterAccount !== null) {
      await notifyFriend(requesterAccount, accept === true ? "accepted" : "declined", me.name);
    }
  },

  async remove(me: { id: number }, characterId: unknown) {
    const friendship = await SocialRepository.between(me.id, Number(characterId));
    if (!friendship) throw new AppError("NOT_FRIENDS");
    await SocialRepository.deleteFriendship(friendship.id);
  },
};
