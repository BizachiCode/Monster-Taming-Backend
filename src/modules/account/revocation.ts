import { env } from "../../config/env.js";
import { Shared } from "../../shared/cluster/shared-store.js";
import { OnlineRegistry } from "../presence/online-registry.js";
import type { AccessClaims } from "./tokens.js";

/**
 * Access tokens are stateless JWTs; this makes revocation take effect at once on
 * every process instead of when the token expires. Entries live as long as an
 * access token can, then disappear (the token is dead anyway).
 *  - rv:s:<sid>  one signed-out session (device)
 *  - rv:a:<id>   the account's current token version (older tokens are refused)
 */
const ttl = () => env.JWT_ACCESS_TTL_SECONDS + 60;

export const Revocation = {
  /** Signs one device out now: REST refuses its token and its world session is kicked. */
  async revokeSession(accountId: number, sid: number) {
    await Shared.store.set(`rv:s:${sid}`, "1", ttl());
    await OnlineRegistry.control({ accountId, kind: "session-revoked", data: { sid } });
  },

  /** After a token version bump: every token issued before it stops working now. */
  async tokenVersionChanged(accountId: number, version: number) {
    await Shared.store.set(`rv:a:${accountId}`, String(version), ttl());
  },

  async isRevoked(claims: AccessClaims) {
    const [session, value] = await Promise.all([
      claims.sid ? Shared.store.get(`rv:s:${claims.sid}`) : Promise.resolve(null),
      Shared.store.get(`rv:a:${claims.sub}`),
    ]);
    return session !== null || (value !== null && claims.ver < Number(value));
  },
};
