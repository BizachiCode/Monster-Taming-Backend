import express from "express";
import { gameData } from "../../config/catalog.js";
import { AppError } from "../../shared/errors/app-error.js";
import { jsonRoute } from "../../shared/http/handler.js";
import { rateLimit } from "../../shared/http/rate-limit.js";
import { AuthService } from "../account/auth.service.js";
import { claimsOf, requireAuth } from "../account/require-auth.js";
import { LeaderboardService } from "../leaderboard/leaderboard.service.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import { PlayerRepository } from "./player.repository.js";
import { PlayerService } from "./player.service.js";

/**
 * Read endpoints used outside of the world (main menu, character select).
 * Every mutation of an online player goes through the world room (single
 * writer); the only REST mutation is character creation.
 */
export function playerRouter() {
  const router = express.Router();
  router.use(rateLimit({ windowMs: 60_000, max: 120, key: "api" }));
  router.use(requireAuth);

  router.get(
    "/profile",
    jsonRoute(async req => {
      const { sub, ver } = claimsOf(req);
      await AuthService.loadForSession(sub, ver);
      const profile = OnlineRegistry.profileOf(sub) ?? (await PlayerRepository.loadByAccount(sub));
      if (!profile) throw new AppError("NO_CHARACTER", 404);
      return profile.toDto(gameData());
    }),
  );

  router.post(
    "/character",
    rateLimit({ windowMs: 60_000, max: 5, key: "create-char" }),
    jsonRoute(async req => {
      const { sub, ver } = claimsOf(req);
      await AuthService.loadForSession(sub, ver);
      const body = req.body ?? {};
      const profile = await PlayerService.createCharacter(
        gameData(),
        sub,
        body.name,
        body.characterIndex,
        body.appearance,
        body.starterSpeciesId,
      );
      return profile.toDto(gameData());
    }),
  );

  /** Public rankings: GET /api/leaderboard/level?limit=50 → { board, entries, me }. */
  router.get(
    "/leaderboard/:board",
    rateLimit({ windowMs: 60_000, max: 60, key: "leaderboard" }),
    jsonRoute(async req => {
      const { sub } = claimsOf(req);
      const board = req.params.board;
      const entries = await LeaderboardService.top(board, req.query.limit);
      return { board, entries, me: await LeaderboardService.rankOf(board, sub) };
    }),
  );

  /** Static catalog version, so the client can warn when its build is out of date. */
  router.get(
    "/gamedata/version",
    jsonRoute(() => ({ version: gameData().file.version })),
  );
  return router;
}
