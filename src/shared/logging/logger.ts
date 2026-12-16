/* Minimal leveled logger. Swap for pino/winston if you need structured logs. */
const timestamp = () => new Date().toISOString();
let debugEnabled = false;

/** Turns the debug lines on or off (set from DEBUG_GAME when the server is created). */
export function setDebugLogging(enabled: boolean) {
  debugEnabled = enabled;
}

export const logger = {
  info: (...args: unknown[]) => console.log(timestamp(), "[info]", ...args),
  warn: (...args: unknown[]) => console.warn(timestamp(), "[warn]", ...args),
  error: (...args: unknown[]) => console.error(timestamp(), "[error]", ...args),
  debug: (...args: unknown[]) => {
    if (debugEnabled) console.log(timestamp(), "[debug]", ...args);
  },
};
