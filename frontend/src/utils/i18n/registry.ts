import type { LocaleManager } from "./LocaleManager";

let globalManager: LocaleManager | undefined;

/** Called once by `src/locales/index.ts` after aggregating locale modules. */
export function setGlobalLocaleManager(manager: LocaleManager): void {
  globalManager = manager;
}

export function getGlobalLocaleManager(): LocaleManager {
  if (!globalManager) {
    throw new Error(
      "[i18n] Locale manager is not initialized. " +
        "Make sure `src/locales/index.ts` is loaded before using module i18n helpers."
    );
  }
  return globalManager;
}
