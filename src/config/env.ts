import "dotenv/config";
import { z } from "zod";

/**
 * Every tunable of the server lives here, read once from the environment
 * (.env in development). Invalid values stop the boot instead of running
 * with surprising defaults.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(2567),

  /**
   * MySQL 8.0+ or MariaDB 10.6+. The defaults are the private development database `npm start` runs (root without
   * a password on 127.0.0.1:3317). The tables are created from the entities on first boot.
   */
  DB_HOST: z.string().default("127.0.0.1"),
  DB_PORT: z.coerce.number().int().positive().default(3317),
  DB_USER: z.string().default("root"),
  DB_PASSWORD: z.string().default(""),
  DB_NAME: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,64}$/, "DB_NAME: letters, digits and _ (64 at most)")
    .default("monster_taming"),
  /** Connections in the pool of this process. */
  DB_POOL_SIZE: z.coerce.number().int().positive().default(20),
  /** Logs every SQL statement (debugging only). */
  DB_LOGGING: z.stringbool().default(false),

  /** Set to run several server processes: redis://host:6379 (presence + matchmaker). */
  REDIS_URL: z.string().default(""),
  /** Public host:port of this process when several run behind a balancer. */
  PUBLIC_ADDRESS: z.string().default(""),

  JWT_SECRET: z.string().min(16).default("dev-only-change-me-please-0123456789"),
  JWT_ACCESS_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),

  /** Enables /admin when set (min 24 chars). Send it as the X-Admin-Key header. */
  ADMIN_API_KEY: z
    .string()
    .default("")
    .refine(value => value === "" || value.length >= 24, "ADMIN_API_KEY needs 24+ characters"),
  /** Scales every REST rate limit (tests and load tests raise it). */
  HTTP_RATE_LIMIT_MULTIPLIER: z.coerce.number().positive().default(1),

  /** Account emails (verification, password reset): console (logs), webhook or none. */
  MAIL_TRANSPORT: z.enum(["console", "webhook", "none"]).default("console"),
  MAIL_WEBHOOK_URL: z.string().default(""),
  MAIL_WEBHOOK_SECRET: z.string().default(""),
  MAIL_FROM: z.string().default("no-reply@example.com"),
  /** Shown in account emails. */
  APP_NAME: z.string().default("Monster Taming"),
  /** Minutes an emailed code (verification, password reset) stays valid. */
  EMAIL_CODE_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  /** Days between a deletion request and the purge (logging in cancels it). 0 = next sweep. */
  ACCOUNT_DELETE_GRACE_DAYS: z.coerce.number().int().min(0).default(7),

  /** Game data exported from Unity (MonsterTaming › Backend › Export…): gamedata.json and maps/*.json. */
  GAMEDATA_DIR: z.string().default("data"),

  /** Players per world room before the matchmaker opens another channel of the same map. */
  WORLD_MAX_CLIENTS: z.coerce.number().int().positive().default(120),
  /** State patch interval (ms). 50 = 20 Hz. */
  WORLD_PATCH_MS: z.coerce.number().int().positive().default(50),
  /** Simulation tick (ms) for AI, projectiles and status effects. */
  WORLD_TICK_MS: z.coerce.number().int().positive().default(100),
  /** Seconds a dropped client may reconnect to its room (its tamer waits frozen). */
  RECONNECT_SECONDS: z.coerce.number().int().min(0).default(20),
  /** Seconds between write-behind saves of dirty players. */
  SAVE_INTERVAL_SECONDS: z.coerce.number().int().positive().default(30),
  /** Hard cap of messages per second per client (Colyseus drops the client above it). */
  MAX_MESSAGES_PER_SECOND: z.coerce.number().int().positive().default(60),

  /**
   * In-app purchases (src/modules/iap). Test mode accepts purchases WITHOUT payment (platform "test" and the Unity
   * editor's fake store): for demos and development only. Every test purchase is stored with platform "test".
   */
  IAP_TEST_MODE: z.stringbool().default(false),
  /** Google Play: the app's package name (com.company.game) and a service account with access to the Play Console. */
  GOOGLE_PLAY_PACKAGE_NAME: z.string().default(""),
  /** Path of the service account's JSON key file (or set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON to the JSON itself). */
  GOOGLE_PLAY_SERVICE_ACCOUNT_FILE: z.string().default(""),
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().default(""),
  /** App Store: the app's bundle id (com.company.game). */
  APPLE_BUNDLE_ID: z.string().default(""),
  /** App Store Server API key (App Store Connect › Users and Access › Integrations › In-App Purchase). */
  APPLE_ISSUER_ID: z.string().default(""),
  APPLE_KEY_ID: z.string().default(""),
  /** Path of the key's .p8 file (or set APPLE_PRIVATE_KEY to its PEM text, \n allowed for line breaks). */
  APPLE_PRIVATE_KEY_FILE: z.string().default(""),
  APPLE_PRIVATE_KEY: z.string().default(""),
  /** Legacy receipts (/verifyReceipt) only: the app-specific shared secret. Not needed with the API key. */
  APPLE_SHARED_SECRET: z.string().default(""),
  /** Where App Store purchases are looked up first: production (live app) or sandbox (development builds). */
  APPLE_ENVIRONMENT: z.enum(["production", "sandbox"]).default("sandbox"),
  /**
   * Production only: also accept sandbox purchases (TestFlight and App Review buy in the sandbox against the live
   * server). They are free for the tester, so turn it off once the app is approved if you do not need it.
   */
  APPLE_ALLOW_SANDBOX: z.stringbool().default(false),

  /** Name of this process in the cluster (random when empty). */
  PROCESS_ID: z.string().default(""),
  /** Any value turns on the debug log lines (unknown messages…). */
  DEBUG_GAME: z.string().default(""),
});

export type Env = z.infer<typeof schema>;

export const env: Env = schema.parse(process.env);

if (env.MAIL_TRANSPORT === "webhook" && !/^https?:\/\//.test(env.MAIL_WEBHOOK_URL)) {
  throw new Error("MAIL_TRANSPORT=webhook needs MAIL_WEBHOOK_URL");
}

/** Placeholders of .env.example and of the development default: never valid in production. */
const PLACEHOLDER_SECRET = /^(dev-only|change-me)/;

if (env.NODE_ENV === "production" && PLACEHOLDER_SECRET.test(env.JWT_SECRET)) {
  throw new Error("JWT_SECRET must be set in production");
}

if (env.NODE_ENV === "production" && PLACEHOLDER_SECRET.test(env.ADMIN_API_KEY)) {
  throw new Error("ADMIN_API_KEY must be a random value in production (or empty to disable /admin)");
}
