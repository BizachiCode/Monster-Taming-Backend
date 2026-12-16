import bcrypt from "bcryptjs";

const ROUNDS = 11;

/** Compared against when the account does not exist, so a miss costs as much as a wrong password. */
let dummyHash: Promise<string> | null = null;

export const hashPassword = (plain: string) => bcrypt.hash(plain, ROUNDS);
export async function checkPassword(plain: string, hash: string | null | undefined) {
  if (hash) return bcrypt.compare(plain, hash);
  await bcrypt.compare(plain, await (dummyHash ??= bcrypt.hash("not-a-real-password", ROUNDS)));
  return false;
}
