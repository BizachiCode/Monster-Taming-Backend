import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Keys of .env.example that get a fresh random value in the generated .env. */
const GENERATED_SECRETS: Record<string, () => string> = {
  JWT_SECRET: () => randomBytes(32).toString("hex"),
  ADMIN_API_KEY: () => randomBytes(24).toString("base64url"),
};

/**
 * First development start: writes `<root>/.env` from `.env.example`, with generated secrets. Does nothing when .env
 * exists, when there is no example, or with NODE_ENV=production (production is configured explicitly).
 * Returns the path of the file it wrote, or null.
 */
export function ensureEnvFile(root: string): string | null {
  if (process.env.NODE_ENV === "production") return null;
  const envPath = path.join(root, ".env");
  const examplePath = path.join(root, ".env.example");
  if (fs.existsSync(envPath) || !fs.existsSync(examplePath)) return null;
  const lines = fs
    .readFileSync(examplePath, "utf8")
    .split(/\r?\n/)
    .map(line => {
      const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
      const generate = key ? GENERATED_SECRETS[key] : undefined;
      return generate ? `${key}=${generate()}` : line;
    });
  fs.writeFileSync(envPath, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
  return envPath;
}
