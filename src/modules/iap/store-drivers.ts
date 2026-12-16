import { AppStoreDriver } from "./drivers/app-store.driver.js";
import { GooglePlayDriver } from "./drivers/google-play.driver.js";
import type { StoreDriver, StorePlatform } from "./store-driver.js";

const builtIn = (): Map<StorePlatform, StoreDriver> =>
  new Map<StorePlatform, StoreDriver>([
    ["google", new GooglePlayDriver()],
    ["apple", new AppStoreDriver()],
  ]);

let drivers = builtIn();

/** The store drivers by platform (Google Play, App Store). Tests and forks swap one with `use`. */
export const StoreDrivers = {
  get(platform: StorePlatform): StoreDriver | undefined {
    return drivers.get(platform);
  },

  /** Replaces the driver of its platform (a custom store client, a fake in tests). */
  use(driver: StoreDriver) {
    drivers.set(driver.platform, driver);
  },

  /** Back to the built-in drivers. */
  reset() {
    drivers = builtIn();
  },

  /** Which stores have their credentials set. */
  configured(): Record<StorePlatform, boolean> {
    return { google: !!drivers.get("google")?.configured(), apple: !!drivers.get("apple")?.configured() };
  },
};
