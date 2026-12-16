import crypto from "node:crypto";
import { env } from "../../config/env.js";
import type { Account } from "../../infrastructure/database/entities/Account.js";
import type { AccountCodePurpose } from "../../infrastructure/database/entities/AccountCode.js";
import { sendMail } from "../../infrastructure/mail/mailer.js";
import { AppError } from "../../shared/errors/app-error.js";
import { AccountCodeRepository } from "./account-code.repository.js";
import { AccountRepository } from "./account.repository.js";
import { issue, revokeAll, validateCredentials, type AuthResult, type ClientMeta } from "./auth.service.js";
import { checkPassword, hashPassword } from "./passwords.js";
import { Revocation } from "./revocation.js";
import { SessionRepository } from "./session.repository.js";
import type { AccessClaims } from "./tokens.js";

/** Unambiguous alphabet (no 0/O, 1/I/L): 32^8 ≈ 10^12 codes, 5 attempts each. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const MAX_ATTEMPTS = 5;
/** One code mailed per account and purpose per minute (mail bombing). */
const RESEND_SECONDS = 60;
const DAY_MS = 86_400_000;

export interface AccountInfo {
  accountId: number;
  email: string | null;
  emailVerified: boolean;
  isGuest: boolean;
  createdAt: string;
  /** ISO date of the scheduled purge, "" when none. */
  deleteAfter: string;
}

export interface SessionInfo {
  id: number;
  current: boolean;
  userAgent: string;
  ip: string;
  startedAt: string;
  lastSeenAt: string;
}

const codeHash = (purpose: AccountCodePurpose, accountId: number, code: string) =>
  crypto.createHash("sha256").update(`${purpose}:${accountId}:${code.toUpperCase()}`).digest("hex");

function newCode() {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}

async function load(accountId: number) {
  const account = await AccountRepository.findById(accountId);
  if (!account) throw new AppError("NO_ACCOUNT", 404);
  return account;
}

function checkNewPassword(password: unknown) {
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    throw new AppError("INVALID_PASSWORD");
  }
  return password;
}

async function requirePassword(account: Account, password: unknown) {
  if (typeof password !== "string" || !(await checkPassword(password, account.passwordHash))) {
    throw new AppError("WRONG_PASSWORD", 403);
  }
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const info = (account: Account): AccountInfo => ({
  accountId: account.id,
  email: account.email,
  emailVerified: !!account.emailVerifiedAt,
  isGuest: !account.email,
  createdAt: account.createdAt.toISOString(),
  deleteAfter: account.deleteAfter ? account.deleteAfter.toISOString() : "",
});

function codeMail(purpose: AccountCodePurpose, to: string, code: string) {
  const app = env.APP_NAME;
  const ttl = env.EMAIL_CODE_TTL_MINUTES;
  if (purpose === "verify_email") {
    return {
      kind: purpose,
      to,
      subject: `${app}: confirm your email`,
      text: `Your confirmation code is ${code}\nIt expires in ${ttl} minutes.`,
    };
  }
  return {
    kind: purpose,
    to,
    subject: `${app}: password reset`,
    text:
      `Your password reset code is ${code}\nIt expires in ${ttl} minutes. ` +
      "If you did not ask for it, ignore this email.",
  };
}

/** Creates a code (the previous unused one of that purpose stops working) and mails it. */
async function mailCode(account: Account, purpose: AccountCodePurpose) {
  if (!account.email) return false;
  const last = await AccountCodeRepository.latest(account.id, purpose);
  if (last && Date.now() - last.createdAt.getTime() < RESEND_SECONDS * 1000) return false;
  await AccountCodeRepository.invalidateUnused(account.id, purpose);
  const code = newCode();
  await AccountCodeRepository.insert({
    accountId: account.id,
    purpose,
    email: account.email,
    codeHash: codeHash(purpose, account.id, code),
    expiresAt: new Date(Date.now() + env.EMAIL_CODE_TTL_MINUTES * 60_000),
  });
  await sendMail(codeMail(purpose, account.email, code));
  return true;
}

/** Checks a code; wrong codes count attempts and burn it after MAX_ATTEMPTS. */
async function useCode(account: Account, purpose: AccountCodePurpose, raw: unknown) {
  const code = typeof raw === "string" ? raw.trim().replace(/[\s-]/g, "") : "";
  const row = await AccountCodeRepository.latestUnused(account.id, purpose);
  if (!row || row.expiresAt <= new Date() || row.email !== account.email || row.attempts >= MAX_ATTEMPTS) {
    throw new AppError("INVALID_CODE");
  }
  const expected = Buffer.from(row.codeHash, "hex");
  const given = Buffer.from(codeHash(purpose, account.id, code), "hex");
  if (code.length !== CODE_LENGTH || !crypto.timingSafeEqual(expected, given)) {
    await AccountCodeRepository.countAttempt(row.id);
    throw new AppError("INVALID_CODE");
  }
  // Conditional: two concurrent uses of one code cannot both pass.
  if (!(await AccountCodeRepository.consume(row.id))) throw new AppError("INVALID_CODE");
}

/**
 * Account self-service: password and email changes, email verification,
 * password reset by emailed code, the session list and account deletion (with a
 * grace period, then AccountDeletionService purges every row of the account).
 */
export const AccountService = {
  async me(accountId: number): Promise<AccountInfo> {
    return info(await load(accountId));
  },

  /** Ends every other session too (new tokens are returned for this one). */
  async changePassword(
    auth: AccessClaims,
    current: unknown,
    next: unknown,
    meta: ClientMeta = {},
  ): Promise<AuthResult> {
    const account = await load(auth.sub);
    if (!account.email) throw new AppError("GUEST_ACCOUNT");
    const password = checkNewPassword(next);
    await requirePassword(account, current);
    await AccountRepository.update(account.id, { passwordHash: await hashPassword(password) });
    await revokeAll(account.id, "PASSWORD_CHANGED");
    const fresh = await load(account.id);
    await sendMail({
      kind: "password_changed",
      to: account.email,
      subject: `${env.APP_NAME}: password changed`,
      text: "The password of your account was changed. If it was not you, reset it now.",
    });
    return issue(fresh, meta);
  },

  async changeEmail(auth: AccessClaims, password: unknown, emailRaw: unknown): Promise<AccountInfo> {
    const account = await load(auth.sub);
    if (!account.email) throw new AppError("GUEST_ACCOUNT");
    const { email } = validateCredentials(emailRaw, "x".repeat(8));
    await requirePassword(account, password);
    if (email === account.email) throw new AppError("SAME_EMAIL");
    if (await AccountRepository.emailTaken(email)) throw new AppError("EMAIL_TAKEN", 409);
    const previous = account.email;
    account.email = email;
    account.emailVerifiedAt = null;
    await AccountRepository.update(account.id, { email, emailVerifiedAt: null });
    await sendMail({
      kind: "email_changed",
      to: previous,
      subject: `${env.APP_NAME}: email changed`,
      text: `The email of your account was changed to ${email}. If it was not you, contact support.`,
    });
    await mailCode(account, "verify_email");
    return info(account);
  },

  async requestVerification(accountId: number) {
    const account = await load(accountId);
    if (!account.email) throw new AppError("GUEST_ACCOUNT");
    if (account.emailVerifiedAt) throw new AppError("ALREADY_VERIFIED");
    if (!(await mailCode(account, "verify_email"))) throw new AppError("TRY_LATER", 429);
    return { ok: true };
  },

  async verifyEmail(accountId: number, code: unknown): Promise<AccountInfo> {
    const account = await load(accountId);
    if (!account.email) throw new AppError("GUEST_ACCOUNT");
    if (account.emailVerifiedAt) return info(account);
    await useCode(account, "verify_email", code);
    account.emailVerifiedAt = new Date();
    await AccountRepository.update(account.id, { emailVerifiedAt: account.emailVerifiedAt });
    return info(account);
  },

  /** Always answers ok, whether the email exists or not (no account enumeration). */
  async forgotPassword(emailRaw: unknown) {
    if (typeof emailRaw !== "string" || emailRaw.length > 254) throw new AppError("INVALID_EMAIL");
    const account = await AccountRepository.findByEmail(normalizeEmail(emailRaw));
    if (account) await mailCode(account, "reset_password");
    return { ok: true };
  },

  /** Sets a new password and signs out everywhere; the player then logs in again. */
  async resetPassword(emailRaw: unknown, code: unknown, next: unknown) {
    const password = checkNewPassword(next);
    if (typeof emailRaw !== "string" || emailRaw.length > 254) throw new AppError("INVALID_CODE");
    const account = await AccountRepository.findByEmail(normalizeEmail(emailRaw));
    if (!account) throw new AppError("INVALID_CODE");
    await useCode(account, "reset_password", code);
    // The code reached the inbox: the address is proven too.
    await AccountRepository.update(account.id, {
      passwordHash: await hashPassword(password),
      emailVerifiedAt: account.emailVerifiedAt ?? new Date(),
    });
    await revokeAll(account.id, "PASSWORD_CHANGED");
    return { ok: true };
  },

  async sessions(auth: AccessClaims): Promise<SessionInfo[]> {
    const rows = await SessionRepository.listActive(auth.sub, new Date());
    return rows.map(row => ({
      id: row.id,
      current: row.id === auth.sid,
      userAgent: row.userAgent ?? "",
      ip: row.ip ?? "",
      startedAt: (row.sessionStartedAt ?? row.createdAt).toISOString(),
      lastSeenAt: row.createdAt.toISOString(),
    }));
  },

  /**
   * Signs one session out: its refresh token stops working, so it ends at its next
   * refresh (at most the access token lifetime). The id must belong to the caller.
   */
  async revokeSession(auth: AccessClaims, idRaw: unknown) {
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id <= 0) throw new AppError("SESSION_NOT_FOUND", 404);
    if (!(await SessionRepository.revokeOwned(id, auth.sub))) throw new AppError("SESSION_NOT_FOUND", 404);
    await Revocation.revokeSession(auth.sub, id);
    return { ok: true };
  },

  async logoutAll(accountId: number) {
    await revokeAll(accountId);
    return { ok: true };
  },

  /**
   * Schedules the deletion (email accounts confirm with the password, guests with
   * confirm: "DELETE"). Every session ends now; logging in before the date cancels it.
   */
  async requestDeletion(auth: AccessClaims, body: { password?: unknown; confirm?: unknown }): Promise<AccountInfo> {
    const account = await load(auth.sub);
    if (account.email) await requirePassword(account, body?.password);
    else if (body?.confirm !== "DELETE") throw new AppError("CONFIRM_REQUIRED");
    account.deleteAfter = new Date(Date.now() + env.ACCOUNT_DELETE_GRACE_DAYS * DAY_MS);
    await AccountRepository.update(account.id, { deleteAfter: account.deleteAfter });
    if (account.email) {
      await sendMail({
        kind: "deletion_scheduled",
        to: account.email,
        subject: `${env.APP_NAME}: account deletion`,
        text:
          `Your account and every character in it will be deleted on ${account.deleteAfter.toUTCString()}. ` +
          "Log in before that to keep it.",
      });
    }
    await revokeAll(account.id, "ACCOUNT_DELETED");
    return info(account);
  },
};
