import { In } from "typeorm";
import { CheatReport } from "../../infrastructure/database/entities/CheatReport.js";
import { PlayerReport, type ReportStatus } from "../../infrastructure/database/entities/PlayerReport.js";
import { db } from "../../infrastructure/database/unit-of-work.js";

const playerReports = () => db().getRepository(PlayerReport);
const cheatReports = () => db().getRepository(CheatReport);

export type NewPlayerReport = Pick<
  PlayerReport,
  "reporterCharacterId" | "targetCharacterId" | "reason" | "text" | "chatLog" | "mapId"
>;
export type NewCheatReport = Pick<CheatReport, "accountId" | "characterId" | "kind" | "score" | "details" | "action">;

/** Player reports (with the reported chat lines) and anti-cheat reports, for the operators. */
export const ReportRepository = {
  async insertPlayerReport(report: NewPlayerReport): Promise<void> {
    await playerReports().insert({ ...report, status: "open", resolution: null });
  },

  async insertCheatReport(report: NewCheatReport): Promise<void> {
    await cheatReports().save(cheatReports().create(report));
  },

  listPlayerReports(status: ReportStatus, limit: number): Promise<PlayerReport[]> {
    return playerReports().find({ where: { status }, order: { createdAt: "DESC" }, take: limit });
  },

  findPlayerReport(id: number): Promise<PlayerReport | null> {
    return playerReports().findOneBy({ id });
  },

  async resolvePlayerReport(report: PlayerReport, resolution: string): Promise<void> {
    report.status = "resolved";
    report.resolution = resolution;
    await playerReports().save(report);
  },

  listCheatReports(accountId: number | null, limit: number): Promise<CheatReport[]> {
    return cheatReports().find({
      where: accountId === null ? {} : { accountId },
      order: { createdAt: "DESC" },
      take: limit,
    });
  },

  /** Account purge: reports filed by or about the characters. */
  async purgeCharacters(characterIds: number[]): Promise<void> {
    if (!characterIds.length) return;
    await playerReports().delete({ reporterCharacterId: In(characterIds) });
    await playerReports().delete({ targetCharacterId: In(characterIds) });
  },

  async purgeCheatReportsOf(accountId: number): Promise<void> {
    await cheatReports().delete({ accountId });
  },
};
