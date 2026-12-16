import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { env } from "../../../../config/env.js";
import type { AdminAccount } from "../../../../infrastructure/database/entities/AdminAccount.js";
import { AppError } from "../../../../shared/errors/app-error.js";
import { logger } from "../../../../shared/logging/logger.js";
import {
  ADMIN_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  EDITABLE_ROLES,
  PERMISSION_KEYS,
  PERMISSIONS,
  type AdminRole,
  type EditableRole,
} from "./permissions.js";
import { StaffRepository } from "./staff.repository.js";

/**
 * Staff accounts, sessions and permissions of the operator panel.
 *
 * Two kinds of principal reach /admin:
 *   - root:  the master ADMIN_API_KEY (scripts, break-glass sign-in, creating the first admin). Every permission.
 *   - staff: an AdminAccount signed in with username + password. Permissions = role list + per-account overrides.
 *
 * Sessions are HS256 tokens carrying (account id, tokenVersion), signed with a key derived from ADMIN_API_KEY:
 * rotating the master key signs everybody out. Every request re-checks the account (5 s cache per process): locking
 * an account, changing its role or resetting its password bumps tokenVersion and ends its sessions within 5 s.
 */

export type AdminPrincipal =
  | {
      kind: "root";
      id: null;
      username: "master-key";
      displayName: string;
      role: "admin";
      permissions: Set<string>;
      mustChangePassword: false;
    }
  | {
      kind: "staff";
      id: number;
      username: string;
      displayName: string;
      role: AdminRole;
      permissions: Set<string>;
      mustChangePassword: boolean;
    };

export interface AdminMeDTO {
  kind: "root" | "staff";
  id: number | null;
  username: string;
  displayName: string;
  role: AdminRole;
  permissions: string[];
  mustChangePassword: boolean;
}

export interface AdminAccountDTO {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: AdminRole;
  overrides: { allow: string[]; deny: string[] };
  effectivePermissions: string[];
  locked: boolean;
  lockedReason: string | null;
  mustChangePassword: boolean;
  blockedUntil: string | null;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  lastSeenAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export type RoleMatrix = Record<AdminRole, string[]>;

export interface AuditInput {
  actor: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  target: string | null;
  detail: unknown;
  ip: string | null;
}

const ROLES_SETTING_KEY = "admin_roles";
const SESSION_TTL_SECONDS = 12 * 3600;
const ACCOUNT_CACHE_MS = 5_000;
const MATRIX_CACHE_MS = 10_000;
const MAX_FAILED_LOGINS = 5;
const BLOCK_MINUTES = 15;
const BCRYPT_COST = 12;
export const PASSWORD_MIN = 10;
/** Never grantable to other roles: whoever manages the team can make themselves admin. */
const ADMIN_ONLY_PERMISSIONS = new Set(["team.manage"]);

const allPermissions = (): Set<string> => new Set(PERMISSION_KEYS);

const accountCache = new Map<number, { account: AdminAccount; at: number }>();
let matrixCache: { matrix: RoleMatrix; at: number } | null = null;
const seenWrites = new Map<number, number>();

let dummyHashPromise: Promise<string> | null = null;
/** A real bcrypt hash of a random secret, so unknown usernames cost a full compare. */
function dummyHash(): Promise<string> {
  return (dummyHashPromise ??= bcrypt.hash(crypto.randomBytes(16).toString("hex"), BCRYPT_COST));
}

function sessionSecret(): string {
  return crypto.createHmac("sha256", env.ADMIN_API_KEY).update("monster-taming-admin-session-v1").digest("hex");
}

function cleanPermissionList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((key): key is string => typeof key === "string" && PERMISSION_KEYS.has(key)))];
}

function parseOverrides(json: string | null | undefined): { allow: string[]; deny: string[] } {
  if (!json) return { allow: [], deny: [] };
  try {
    const value = JSON.parse(json) ?? {};
    return { allow: cleanPermissionList(value.allow), deny: cleanPermissionList(value.deny) };
  } catch {
    return { allow: [], deny: [] };
  }
}

export function isRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

export function generateTempPassword(): string {
  // No look-alikes (0/O, 1/l/I): it is read off a screen and typed once.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(14);
  let out = "";
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out.slice(0, 4) + "-" + out.slice(4, 9) + "-" + out.slice(9, 14);
}

export function validatePassword(password: string, username: string): void {
  if (typeof password !== "string" || password.length < PASSWORD_MIN) throw new AppError("PASSWORD_TOO_SHORT");
  if (password.length > 200) throw new AppError("PASSWORD_TOO_LONG");
  if (password.toLowerCase().includes(username.toLowerCase())) throw new AppError("PASSWORD_CONTAINS_USERNAME");
}

function effectivePermissions(
  role: AdminRole,
  overrides: { allow: string[]; deny: string[] },
  matrix: RoleMatrix,
): Set<string> {
  if (role === "admin") return allPermissions();
  const set = new Set(matrix[role] ?? []);
  for (const key of overrides.allow) if (!ADMIN_ONLY_PERMISSIONS.has(key)) set.add(key);
  for (const key of overrides.deny) set.delete(key);
  for (const key of ADMIN_ONLY_PERMISSIONS) set.delete(key);
  return set;
}

function toPrincipal(account: AdminAccount, matrix: RoleMatrix): AdminPrincipal {
  const role = isRole(account.role) ? account.role : "support";
  return {
    kind: "staff",
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    role,
    permissions: effectivePermissions(role, parseOverrides(account.overridesJson), matrix),
    mustChangePassword: !!account.mustChangePassword,
  };
}

function toDTO(account: AdminAccount, matrix: RoleMatrix): AdminAccountDTO {
  const role = isRole(account.role) ? account.role : "support";
  const overrides = parseOverrides(account.overridesJson);
  return {
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    email: account.email,
    role,
    overrides,
    effectivePermissions: [...effectivePermissions(role, overrides, matrix)].sort(),
    locked: !!account.locked,
    lockedReason: account.lockedReason,
    mustChangePassword: !!account.mustChangePassword,
    blockedUntil:
      account.blockedUntil && account.blockedUntil.getTime() > Date.now() ? account.blockedUntil.toISOString() : null,
    lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
    lastLoginIp: account.lastLoginIp,
    lastSeenAt: account.lastSeenAt?.toISOString() ?? null,
    createdBy: account.createdBy,
    createdAt: account.createdAt.toISOString(),
  };
}

async function loadAccount(id: number, fresh = false): Promise<AdminAccount | null> {
  const hit = accountCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < ACCOUNT_CACHE_MS) return hit.account;
  const account = await StaffRepository.findById(id);
  if (account) accountCache.set(id, { account, at: Date.now() });
  else accountCache.delete(id);
  return account;
}

function touchSeen(id: number): void {
  const last = seenWrites.get(id) ?? 0;
  if (Date.now() - last < 60_000) return;
  seenWrites.set(id, Date.now());
  void StaffRepository.update(id, { lastSeenAt: new Date() }).catch(() => undefined);
}

function issueToken(account: AdminAccount): { token: string; expiresAt: string } {
  const token = jwt.sign({ typ: "admin", sub: account.id, v: account.tokenVersion }, sessionSecret(), {
    algorithm: "HS256",
    expiresIn: SESSION_TTL_SECONDS,
  });
  return { token, expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString() };
}

/** Only an admin (or the master key) creates or changes admin accounts. */
function assertCanTouchRole(actor: AdminPrincipal, role: string): void {
  if (role === "admin" && actor.role !== "admin") throw new AppError("ONLY_ADMINS_MANAGE_ADMINS", 403);
}

async function findAccount(id: number): Promise<AdminAccount> {
  const account = await StaffRepository.findById(id);
  if (!account) throw new AppError("ACCOUNT_NOT_FOUND", 404);
  return account;
}

const actorOf = (actor: AdminPrincipal) => ({ actor: actor.id, actorName: actor.username, actorRole: actor.role });

export const AdminAuth = {
  rootPrincipal(): AdminPrincipal {
    return {
      kind: "root",
      id: null,
      username: "master-key",
      displayName: "Master key",
      role: "admin",
      permissions: allPermissions(),
      mustChangePassword: false,
    };
  },

  describe(principal: AdminPrincipal): AdminMeDTO {
    return {
      kind: principal.kind,
      id: principal.id,
      username: principal.username,
      displayName: principal.displayName,
      role: principal.role,
      permissions: [...principal.permissions].sort(),
      mustChangePassword: principal.mustChangePassword,
    };
  },

  /** Constant-time check of the master key. */
  isMasterKey(key: string | undefined | null): boolean {
    const expected = env.ADMIN_API_KEY;
    if (!key || !expected || key.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(expected));
  },

  /** Token -> principal, or null (expired, revoked, locked, deleted). */
  async verifySession(token: string | undefined | null): Promise<AdminPrincipal | null> {
    if (!token) return null;
    let payload: { typ?: unknown; sub?: unknown; v?: unknown };
    try {
      payload = jwt.verify(token, sessionSecret(), { algorithms: ["HS256"] }) as typeof payload;
    } catch {
      return null;
    }
    if (payload?.typ !== "admin" || !Number.isSafeInteger(payload?.sub)) return null;
    const account = await loadAccount(Number(payload.sub));
    if (!account || account.locked || account.tokenVersion !== payload.v) return null;
    touchSeen(account.id);
    return toPrincipal(account, await this.getRoleMatrix());
  },

  async login(usernameRaw: string, password: string, ip: string) {
    const username = String(usernameRaw ?? "")
      .trim()
      .toLowerCase();
    const account = username ? await StaffRepository.findByUsername(username) : null;

    if (!account) {
      // Same cost as a real check: no timing oracle on which usernames exist.
      await bcrypt.compare(String(password ?? ""), await dummyHash());
      await this.audit({
        actor: null,
        actorName: username || "?",
        actorRole: "-",
        action: "auth.login_failed",
        target: username || null,
        detail: { reason: "unknown_user" },
        ip,
      });
      throw new AppError("INVALID_CREDENTIALS", 401);
    }
    const who = { actor: account.id, actorName: account.username, actorRole: account.role };
    if (account.blockedUntil && account.blockedUntil.getTime() > Date.now()) {
      await this.audit({
        ...who,
        action: "auth.login_blocked",
        target: null,
        detail: { until: account.blockedUntil.toISOString() },
        ip,
      });
      throw new AppError("TOO_MANY_ATTEMPTS", 429);
    }
    if (!(await bcrypt.compare(String(password ?? ""), account.passwordHash))) {
      const failed = (account.failedLogins ?? 0) + 1;
      const blockedUntil = failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + BLOCK_MINUTES * 60_000) : null;
      await StaffRepository.update(account.id, { failedLogins: blockedUntil ? 0 : failed, blockedUntil });
      await this.audit({
        ...who,
        action: blockedUntil ? "auth.blocked" : "auth.login_failed",
        target: null,
        detail: { failed },
        ip,
      });
      throw new AppError(blockedUntil ? "TOO_MANY_ATTEMPTS" : "INVALID_CREDENTIALS", blockedUntil ? 429 : 401);
    }
    if (account.locked) {
      await this.audit({ ...who, action: "auth.login_locked", target: null, detail: null, ip });
      throw new AppError("ACCOUNT_LOCKED", 403);
    }
    account.failedLogins = 0;
    account.blockedUntil = null;
    account.lastLoginAt = new Date();
    account.lastLoginIp = ip.slice(0, 64);
    account.lastSeenAt = new Date();
    await StaffRepository.save(account);
    accountCache.set(account.id, { account, at: Date.now() });
    await this.audit({ ...who, action: "auth.login", target: null, detail: null, ip });
    return { ...issueToken(account), me: this.describe(toPrincipal(account, await this.getRoleMatrix())) };
  },

  async changeOwnPassword(principal: AdminPrincipal, current: string, next: string, ip: string) {
    if (principal.kind !== "staff") throw new AppError("ROOT_HAS_NO_PASSWORD");
    const account = await findAccount(principal.id);
    if (!(await bcrypt.compare(String(current ?? ""), account.passwordHash))) throw new AppError("WRONG_PASSWORD", 401);
    validatePassword(next, account.username);
    if (await bcrypt.compare(next, account.passwordHash)) throw new AppError("PASSWORD_UNCHANGED");
    account.passwordHash = await bcrypt.hash(next, BCRYPT_COST);
    account.mustChangePassword = false;
    account.tokenVersion += 1; // the other open sessions of this account end
    await StaffRepository.save(account);
    accountCache.delete(account.id);
    await this.audit({
      actor: account.id,
      actorName: account.username,
      actorRole: account.role,
      action: "auth.password_changed",
      target: null,
      detail: null,
      ip,
    });
    return { ...issueToken(account), me: this.describe(toPrincipal(account, await this.getRoleMatrix())) };
  },

  /** Personal panel preferences (card layout per page). Master key: null, the browser keeps them. */
  async getPrefs(principal: AdminPrincipal): Promise<Record<string, unknown> | null> {
    if (principal.kind !== "staff") return null;
    const prefsJson = await StaffRepository.prefsOf(principal.id);
    if (!prefsJson) return {};
    try {
      return JSON.parse(prefsJson) ?? {};
    } catch {
      return {};
    }
  },

  async setPrefs(principal: AdminPrincipal, prefs: unknown): Promise<void> {
    if (principal.kind !== "staff") throw new AppError("ROOT_HAS_NO_PREFS");
    if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) throw new AppError("INVALID_PREFS");
    const json = JSON.stringify(prefs);
    if (json.length > 32_768) throw new AppError("PREFS_TOO_LARGE", 413);
    await StaffRepository.update(principal.id, { prefsJson: json });
  },

  /* ------------------------------ role matrix ------------------------------ */

  async getRoleMatrix(fresh = false): Promise<RoleMatrix> {
    if (!fresh && matrixCache && Date.now() - matrixCache.at < MATRIX_CACHE_MS) return matrixCache.matrix;
    const matrix: RoleMatrix = {
      admin: [...PERMISSION_KEYS],
      gm: [...DEFAULT_ROLE_PERMISSIONS.gm],
      moderator: [...DEFAULT_ROLE_PERMISSIONS.moderator],
      support: [...DEFAULT_ROLE_PERMISSIONS.support],
    };
    try {
      const json = await StaffRepository.setting(ROLES_SETTING_KEY);
      if (json) {
        const saved = JSON.parse(json) ?? {};
        for (const role of EDITABLE_ROLES) {
          if (Array.isArray(saved[role]))
            matrix[role] = cleanPermissionList(saved[role]).filter(key => !ADMIN_ONLY_PERMISSIONS.has(key));
        }
      }
    } catch (error) {
      logger.warn("admin role matrix read failed, using the defaults", error);
    }
    matrixCache = { matrix, at: Date.now() };
    return matrix;
  },

  async setRolePermissions(role: EditableRole, permissions: string[], actor: AdminPrincipal, ip: string) {
    const current = await this.getRoleMatrix(true);
    const next = cleanPermissionList(permissions).filter(key => !ADMIN_ONLY_PERMISSIONS.has(key));
    const before = current[role];
    const matrix: RoleMatrix = { ...current, [role]: next };
    await StaffRepository.putSetting(
      ROLES_SETTING_KEY,
      JSON.stringify({ gm: matrix.gm, moderator: matrix.moderator, support: matrix.support }),
      actor.username.slice(0, 64),
    );
    matrixCache = { matrix, at: Date.now() };
    await this.audit({
      ...actorOf(actor),
      action: "team.role_permissions",
      target: role,
      detail: { added: next.filter(key => !before.includes(key)), removed: before.filter(key => !next.includes(key)) },
      ip,
    });
    return matrix;
  },

  resetRolePermissions(role: EditableRole, actor: AdminPrincipal, ip: string) {
    return this.setRolePermissions(role, DEFAULT_ROLE_PERMISSIONS[role], actor, ip);
  },

  /* -------------------------------- accounts ------------------------------- */

  async listAccounts(): Promise<AdminAccountDTO[]> {
    const matrix = await this.getRoleMatrix();
    return (await StaffRepository.list()).map(account => toDTO(account, matrix));
  },

  async createAccount(
    input: { username: string; displayName: string; email?: string | null; role: AdminRole; password?: string | null },
    actor: AdminPrincipal,
    ip: string,
  ) {
    const username = String(input.username ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9._-]{3,48}$/.test(username) || username === "master-key") throw new AppError("INVALID_USERNAME");
    if (!isRole(input.role)) throw new AppError("INVALID_ROLE");
    assertCanTouchRole(actor, input.role);
    if (await StaffRepository.findByUsername(username)) throw new AppError("USERNAME_TAKEN", 409);
    const tempPassword = input.password ? null : generateTempPassword();
    const password = input.password || tempPassword!;
    validatePassword(password, username);
    const account = await StaffRepository.create({
      username,
      displayName:
        String(input.displayName ?? "")
          .trim()
          .slice(0, 64) || username,
      email: input.email ? String(input.email).trim().slice(0, 120) : null,
      role: input.role,
      passwordHash: await bcrypt.hash(password, BCRYPT_COST),
      overridesJson: null,
      locked: false,
      mustChangePassword: true,
      tokenVersion: 0,
      failedLogins: 0,
      createdBy: actor.username.slice(0, 64),
    });
    await this.audit({
      ...actorOf(actor),
      action: "team.account_created",
      target: "@" + username,
      detail: { role: input.role },
      ip,
    });
    return { account: toDTO(account, await this.getRoleMatrix()), tempPassword };
  },

  async updateAccount(
    id: number,
    patch: {
      displayName?: string;
      email?: string | null;
      role?: AdminRole;
      overrides?: { allow?: string[]; deny?: string[] };
    },
    actor: AdminPrincipal,
    ip: string,
  ) {
    const account = await findAccount(id);
    assertCanTouchRole(actor, account.role);
    const changes: Record<string, unknown> = {};
    if (patch.displayName !== undefined) {
      const value = String(patch.displayName).trim().slice(0, 64);
      if (value && value !== account.displayName) {
        changes.displayName = value;
        account.displayName = value;
      }
    }
    if (patch.email !== undefined) {
      const value = patch.email ? String(patch.email).trim().slice(0, 120) : null;
      if (value !== account.email) {
        changes.email = value;
        account.email = value;
      }
    }
    let revoke = false;
    if (patch.role !== undefined && patch.role !== account.role) {
      if (!isRole(patch.role)) throw new AppError("INVALID_ROLE");
      if (actor.kind === "staff" && actor.id === account.id) throw new AppError("CANNOT_CHANGE_OWN_ROLE", 403);
      assertCanTouchRole(actor, patch.role);
      changes.role = { from: account.role, to: patch.role };
      account.role = patch.role;
      revoke = true;
    }
    if (patch.overrides !== undefined) {
      if (actor.kind === "staff" && actor.id === account.id) throw new AppError("CANNOT_CHANGE_OWN_PERMISSIONS", 403);
      const allow = cleanPermissionList(patch.overrides.allow).filter(key => !ADMIN_ONLY_PERMISSIONS.has(key));
      const deny = cleanPermissionList(patch.overrides.deny).filter(key => !allow.includes(key));
      const json = allow.length || deny.length ? JSON.stringify({ allow, deny }) : null;
      if (json !== account.overridesJson) {
        changes.overrides = { allow, deny };
        account.overridesJson = json;
      }
    }
    if (revoke) account.tokenVersion += 1;
    await StaffRepository.save(account);
    accountCache.delete(account.id);
    if (Object.keys(changes).length)
      await this.audit({
        ...actorOf(actor),
        action: "team.account_updated",
        target: "@" + account.username,
        detail: changes,
        ip,
      });
    return toDTO(account, await this.getRoleMatrix());
  },

  async setLocked(id: number, locked: boolean, reason: string | null, actor: AdminPrincipal, ip: string) {
    const account = await findAccount(id);
    if (actor.kind === "staff" && actor.id === account.id) throw new AppError("CANNOT_LOCK_YOURSELF", 403);
    assertCanTouchRole(actor, account.role);
    account.locked = locked;
    account.lockedReason = locked ? (reason ? String(reason).slice(0, 200) : null) : null;
    if (locked)
      account.tokenVersion += 1; // signs the account out everywhere
    else {
      account.failedLogins = 0;
      account.blockedUntil = null;
    }
    await StaffRepository.save(account);
    accountCache.delete(account.id);
    await this.audit({
      ...actorOf(actor),
      action: locked ? "team.account_locked" : "team.account_unlocked",
      target: "@" + account.username,
      detail: { reason: account.lockedReason },
      ip,
    });
    return toDTO(account, await this.getRoleMatrix());
  },

  /** Emergency switch: locks every account that is not an admin at once. */
  async lockAllStaff(reason: string | null, actor: AdminPrincipal, ip: string): Promise<number> {
    const targets = (await StaffRepository.unlocked()).filter(account => account.role !== "admin");
    for (const account of targets) {
      account.locked = true;
      account.lockedReason = reason ? String(reason).slice(0, 200) : "Emergency lock";
      account.tokenVersion += 1;
      accountCache.delete(account.id);
    }
    if (targets.length) await StaffRepository.saveMany(targets);
    await this.audit({
      ...actorOf(actor),
      action: "team.lock_all",
      target: null,
      detail: { count: targets.length, reason },
      ip,
    });
    return targets.length;
  },

  async resetPassword(id: number, actor: AdminPrincipal, ip: string) {
    const account = await findAccount(id);
    assertCanTouchRole(actor, account.role);
    const tempPassword = generateTempPassword();
    account.passwordHash = await bcrypt.hash(tempPassword, BCRYPT_COST);
    account.mustChangePassword = true;
    account.failedLogins = 0;
    account.blockedUntil = null;
    account.tokenVersion += 1;
    await StaffRepository.save(account);
    accountCache.delete(account.id);
    await this.audit({
      ...actorOf(actor),
      action: "team.password_reset",
      target: "@" + account.username,
      detail: null,
      ip,
    });
    return { account: toDTO(account, await this.getRoleMatrix()), tempPassword };
  },

  /** Ends every open session of an account without locking it. */
  async revokeSessions(id: number, actor: AdminPrincipal, ip: string): Promise<void> {
    const account = await findAccount(id);
    assertCanTouchRole(actor, account.role);
    await StaffRepository.update(id, { tokenVersion: account.tokenVersion + 1 });
    accountCache.delete(id);
    await this.audit({
      ...actorOf(actor),
      action: "team.sessions_revoked",
      target: "@" + account.username,
      detail: null,
      ip,
    });
  },

  async deleteAccount(id: number, actor: AdminPrincipal, ip: string): Promise<void> {
    const account = await findAccount(id);
    if (actor.kind === "staff" && actor.id === account.id) throw new AppError("CANNOT_DELETE_YOURSELF", 403);
    assertCanTouchRole(actor, account.role);
    await StaffRepository.delete(id);
    accountCache.delete(id);
    await this.audit({
      ...actorOf(actor),
      action: "team.account_deleted",
      target: "@" + account.username,
      detail: { role: account.role },
      ip,
    });
  },

  /* --------------------------------- audit --------------------------------- */

  /** Never throws: an audit failure must not undo the action it describes. */
  async audit(entry: AuditInput): Promise<void> {
    try {
      await StaffRepository.insertAudit({
        actorId: entry.actor,
        actorName: String(entry.actorName ?? "?").slice(0, 64),
        actorRole: String(entry.actorRole ?? "?").slice(0, 16),
        action: entry.action.slice(0, 64),
        target: entry.target ? String(entry.target).slice(0, 128) : null,
        detailJson: entry.detail == null ? null : JSON.stringify(entry.detail).slice(0, 20_000),
        ip: entry.ip ? entry.ip.slice(0, 64) : null,
      });
    } catch (error) {
      logger.error(`admin audit write failed (${entry.action})`, error);
    }
  },

  async listAudit(query: { limit?: number; beforeId?: number; actorId?: number; action?: string; target?: string }) {
    const take = Math.min(200, Math.max(1, Math.floor(query.limit ?? 100)));
    const rows = await StaffRepository.listAudit({ ...query, take });
    return rows.map(row => {
      let detail: unknown = null;
      try {
        detail = row.detailJson ? JSON.parse(row.detailJson) : null;
      } catch {
        detail = row.detailJson;
      }
      return {
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        actorId: row.actorId,
        actorName: row.actorName,
        actorRole: row.actorRole,
        action: row.action,
        target: row.target,
        detail,
        ip: row.ip,
      };
    });
  },

  /** Catalog for the Team page. */
  catalog() {
    return { permissions: PERMISSIONS, adminOnly: [...ADMIN_ONLY_PERMISSIONS], passwordMin: PASSWORD_MIN };
  },
};
