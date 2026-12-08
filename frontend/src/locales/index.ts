import { LocaleManager } from "@/utils/i18n/LocaleManager";
import type { LocaleModule } from "@/utils/i18n/LocaleModule";
import { setGlobalLocaleManager } from "@/utils/i18n/registry";
import type { LocaleSource } from "@/utils/i18n/types";

type LocaleFile = { default: LocaleModule };

/**
 * Locale files are discovered automatically from the folder tree:
 *
 *   src/locales/common/*.ts         -> global shared copy (namespace: common)
 *   src/locales/modules/<name>/*.ts -> module scoped copy
 *
 * Every file must export a `LocaleModule` instance so metadata, namespace and
 * zh-CN / en-US copy stay standardized.
 */
const commonFiles = import.meta.glob<LocaleFile>("./common/*.ts", {
  eager: true,
});
const moduleFiles = import.meta.glob<LocaleFile>("./modules/**/*.ts", {
  eager: true,
});

const sources: LocaleSource[] = Object.entries({
  ...commonFiles,
  ...moduleFiles,
}).map(([path, mod]) => {
  const definition = mod.default;
  definition.validate();
  return {
    path,
    namespace: definition.qualifiedNamespace,
    bundle: definition.messages,
  };
});

export const localeManager = new LocaleManager({
  sources,
  defaultLocale: "zh-CN",
});

setGlobalLocaleManager(localeManager);

export const getLocaleMessages = (locale: string) =>
  localeManager.getMessages(locale);

export { LocaleManager };
export type { LocaleModule, LocaleSource };
export default localeManager;
