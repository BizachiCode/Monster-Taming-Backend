import { LessThan, type FindOptionsWhere } from "typeorm";
import { db } from "../../../../infrastructure/database/unit-of-work.js";
import { AdminAccount } from "../../../../infrastructure/database/entities/AdminAccount.js";
import { AdminAuditEntry } from "../../../../infrastructure/database/entities/AdminAuditEntry.js";
import { AdminSetting } from "../../../../infrastructure/database/entities/AdminSetting.js";

const accounts = () => db().getRepository(AdminAccount);
const audit = () => db().getRepository(AdminAuditEntry);
const settings = () => db().getRepository(AdminSetting);

export type NewStaffAccount = Pick<
  AdminAccount,
  | "username"
  | "displayName"
  | "email"
  | "role"
  | "passwordHash"
  | "overridesJson"
  | "locked"
  | "mustChangePassword"
  | "tokenVersion"
  | "failedLogins"
  | "createdBy"
>;

export type NewAuditEntry = Pick<
  AdminAuditEntry,
  "actorId" | "actorName" | "actorRole" | "action" | "target" | "detailJson" | "ip"
>;

/** Staff accounts of the operator panel, their settings and the audit log. */
export const StaffRepository = {
  findById(id: number): Promise<AdminAccount | null> {
    return accounts().findOne({ where: { id } });
  },
  findByUsername(username: string): Promise<AdminAccount | null> {
    return accounts().findOne({ where: { username } });
  },
  async prefsOf(id: number): Promise<string | null> {
    const row = await accounts().findOne({ where: { id }, select: { id: true, prefsJson: true } });
    return row?.prefsJson ?? null;
  },
  list(): Promise<AdminAccount[]> {
    return accounts().find({ order: { role: "ASC", username: "ASC" } });
  },
  unlocked(): Promise<AdminAccount[]> {
    return accounts().find({ where: { locked: false } });
  },
  create(fields: NewStaffAccount): Promise<AdminAccount> {
    return accounts().save(accounts().create(fields));
  },
  save(account: AdminAccount): Promise<AdminAccount> {
    return accounts().save(account);
  },
  async saveMany(list: AdminAccount[]): Promise<void> {
    await accounts().save(list);
  },
  async update(id: number, changes: Partial<AdminAccount>): Promise<void> {
    await accounts().update({ id }, changes);
  },
  async delete(id: number): Promise<void> {
    await accounts().delete({ id });
  },

  async setting(key: string): Promise<string | null> {
    return (await settings().findOne({ where: { key } }))?.valueJson ?? null;
  },
  async putSetting(key: string, valueJson: string, updatedBy: string): Promise<void> {
    await settings().upsert({ key, valueJson, updatedBy }, ["key"]);
  },

  async insertAudit(entry: NewAuditEntry): Promise<void> {
    await audit().insert(entry);
  },
  listAudit(query: { take: number; beforeId?: number; actorId?: number; action?: string; target?: string }) {
    const where: FindOptionsWhere<AdminAuditEntry> = {};
    if (query.beforeId && query.beforeId > 0) where.id = LessThan(query.beforeId);
    if (query.actorId && query.actorId > 0) where.actorId = query.actorId;
    if (query.action) where.action = query.action;
    if (query.target) where.target = query.target;
    return audit().find({ where, order: { id: "DESC" }, take: query.take });
  },
};
