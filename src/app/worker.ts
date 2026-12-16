import { AccountDeletionService } from "../modules/account/account-deletion.service.js";
import { sweepExpiredMail } from "../modules/mail/mail.service.js";
import { sweepExpiredListings } from "../modules/market/market.service.js";
import { logger } from "../shared/logging/logger.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

interface Job {
  name: string;
  run: () => Promise<unknown>;
  /** First run after boot (staggered so the jobs do not start together). */
  firstAfterMs: number;
  everyMs: number;
}

const JOBS: Job[] = [
  { name: "account purge", run: () => AccountDeletionService.purgeDue(), firstAfterMs: 30_000, everyMs: HOUR_MS },
  { name: "mail sweep", run: () => sweepExpiredMail(), firstAfterMs: 45_000, everyMs: HOUR_MS },
  { name: "market sweep", run: () => sweepExpiredListings(), firstAfterMs: 50_000, everyMs: 10 * MINUTE_MS },
];

/** Background jobs of the process. Their timers never keep the process alive. */
export function startWorker() {
  for (const job of JOBS) {
    const run = () => {
      job.run().catch(error => logger.error(`${job.name} failed`, error));
    };
    setTimeout(run, job.firstAfterMs).unref();
    setInterval(run, job.everyMs).unref();
  }
}
