import { transaction } from "../../infrastructure/database/unit-of-work.js";
import { logger } from "../../shared/logging/logger.js";
import { MailRepository } from "../mail/mail.repository.js";
import { MarketRepository } from "../market/market.repository.js";
import { ReportRepository } from "../moderation/report.repository.js";
import { PlayerRepository } from "../player/player.repository.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { GuildService } from "../social/guild.service.js";
import { SocialRepository } from "../social/social.repository.js";
import { AccountCodeRepository } from "./account-code.repository.js";
import { AccountRepository } from "./account.repository.js";
import { SessionRepository } from "./session.repository.js";

/**
 * The end of an account deletion: once the grace period is over, every row of the account goes in one transaction
 * (characters, pets, items, quests, social graph, guild seats, mail, listings, reports, sessions).
 */
export const AccountDeletionService = {
  /** Purges the accounts whose grace period is over (skipping any still online). Returns how many. */
  async purgeDue(now = new Date()) {
    let purged = 0;
    for (const accountId of await AccountRepository.dueForDeletion(now)) {
      if (await OnlineRegistry.isOnlineAnywhere(accountId)) continue;
      if (await AccountDeletionService.purgeAccount(accountId, now)) purged++;
    }
    if (purged) logger.info(`purged ${purged} deleted account(s)`);
    return purged;
  },

  /** Deletes every row of the account; false when its deletion was cancelled meanwhile. */
  purgeAccount(accountId: number, now = new Date()) {
    return transaction(async () => {
      // Locked: a login cancelling the deletion right now waits, then finds nothing to cancel (or wins first).
      if (!(await AccountRepository.lockDueForDeletion(accountId, now))) return false;
      const characterIds = await PlayerRepository.characterIdsOf(accountId);
      if (characterIds.length) {
        await PlayerRepository.purgeCharacterData(characterIds);
        await SocialRepository.purgeCharacters(characterIds);
        await GuildService.purgeMemberships(characterIds);
        await MailRepository.purgeCharacters(characterIds);
        await MarketRepository.purgeSellers(characterIds);
        await ReportRepository.purgeCharacters(characterIds);
        await PlayerRepository.deleteCharacters(characterIds);
      }
      await ReportRepository.purgeCheatReportsOf(accountId);
      await AccountCodeRepository.deleteOf(accountId);
      await SessionRepository.deleteOf(accountId);
      await AccountRepository.delete(accountId);
      return true;
    });
  },
};
