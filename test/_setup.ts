import { FIXTURE_GAMEDATA } from "./_fixtures.js";

process.env.NODE_ENV = "test";
process.env.DB_NAME = process.env.TEST_DB_NAME ?? "monster_taming_test";
process.env.GAMEDATA_DIR = FIXTURE_GAMEDATA;
process.env.SAVE_INTERVAL_SECONDS = "3600";
process.env.HTTP_RATE_LIMIT_MULTIPLIER = "100";
process.env.ADMIN_API_KEY = "test-admin-key-0123456789abcdef";
