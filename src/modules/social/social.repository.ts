import { In } from "typeorm";
import { Block } from "../../infrastructure/database/entities/Block.js";
import { Friendship } from "../../infrastructure/database/entities/Friendship.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const friendships = () => db().getRepository(Friendship);
const blocks = () => db().getRepository(Block);

/** The social graph between characters: friendships (requests included) and blocks. */
export const SocialRepository = {
  /** Every friendship and pending request the character takes part in. */
  friendshipsOf(characterId: number): Promise<Friendship[]> {
    return friendships().find({ where: [{ requesterId: characterId }, { addresseeId: characterId }] });
  },

  countFriendshipsOf(characterId: number): Promise<number> {
    return friendships().count({ where: [{ requesterId: characterId }, { addresseeId: characterId }] });
  },

  /** The friendship or request between two characters, whoever asked. */
  between(first: number, second: number): Promise<Friendship | null> {
    return friendships().findOne({
      where: [
        { requesterId: first, addresseeId: second },
        { requesterId: second, addresseeId: first },
      ],
    });
  },

  findPendingRequest(requesterId: number, addresseeId: number): Promise<Friendship | null> {
    return friendships().findOne({ where: { requesterId, addresseeId, status: "pending" } });
  },

  async insertRequest(requesterId: number, addresseeId: number): Promise<void> {
    await friendships().insert({ requesterId, addresseeId, status: "pending" });
  },

  async accept(friendship: Friendship): Promise<void> {
    friendship.status = "accepted";
    await friendships().save(friendship);
  },

  async deleteFriendship(id: number): Promise<void> {
    await friendships().delete({ id });
  },

  /** Ends a friendship (or a pending request) both ways. */
  async deleteBetween(first: number, second: number): Promise<void> {
    await friendships().delete({ requesterId: first, addresseeId: second });
    await friendships().delete({ requesterId: second, addresseeId: first });
  },

  /** True when `characterId` blocked `blockedId`. */
  hasBlocked(characterId: number, blockedId: number): Promise<boolean> {
    return blocks().exists({ where: { characterId, blockedId } });
  },

  async block(characterId: number, blockedId: number): Promise<void> {
    await blocks().insert({ characterId, blockedId });
  },

  async unblock(characterId: number, blockedId: number): Promise<void> {
    await blocks().delete({ characterId, blockedId });
  },

  /** Account purge: blocks and friendships on either side. */
  async purgeCharacters(characterIds: number[]): Promise<void> {
    if (!characterIds.length) return;
    await blocks().delete({ characterId: In(characterIds) });
    await blocks().delete({ blockedId: In(characterIds) });
    await friendships().delete({ requesterId: In(characterIds) });
    await friendships().delete({ addresseeId: In(characterIds) });
  },
};
