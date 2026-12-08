import { useCallback } from "react";
import { useIntl } from "@umijs/max";
import { formatLocaleMessage, type LocaleValues } from "./format";
import { getGlobalLocaleManager } from "./registry";
import type { Locale } from "./types";
import type { LocaleMessages } from "./types";

export interface ModuleI18nHook {
  /** Format a key. Messages are `common + current module`, following Umi locale. */
  t: (key: string, values?: LocaleValues) => string;
  /** Active locale, e.g. `zh-CN` / `en-US`. */
  locale: Locale;
  /** Merged messages for the current module (common + module). */
  messages: LocaleMessages;
}

export interface ModuleI18n {
  namespace: string;
  /** Reactive hook: re-renders when Umi switches language. */
  useI18n: () => ModuleI18nHook;
  /** Non-hook accessor, resolves locale from environment. */
  t: (key: string, values?: LocaleValues, locale?: string) => string;
  /** Merged messages: common + module. */
  getMessages: (locale?: string) => LocaleMessages;
  /** Module-only messages, without common. */
  getOwnMessages: (locale?: string) => LocaleMessages;
}

/**
 * Bind a page/component to one module namespace.
 *
 *   const i18n = createModuleI18n('system/users');
 *
 *   function Page() {
 *     const { t } = i18n.useI18n();
 *     return <span>{t('users.title')}</span>;
 *   }
 *
 * Keys are read from the current module plus shared `common` copy, and follow
 * the active Umi locale automatically.
 */
export function createModuleI18n(namespace: string): ModuleI18n {
  const useI18n = (): ModuleI18nHook => {
    const intl = useIntl();
    const locale = intl.locale as Locale;
    const messages = getGlobalLocaleManager().getMessages(locale, namespace);

    const t = useCallback(
      (key: string, values?: LocaleValues): string => {
        const template = messages[key];
        if (process.env.NODE_ENV !== "production" && template === undefined) {
          console.warn(
            `[i18n] Key "${key}" not found in module "${namespace}" (locale: ${locale}). ` +
              "Only module and common copy can be read here."
          );
          return key;
        }
        return formatLocaleMessage(template ?? key, values);
      },
      [messages, namespace, locale]
    );

    return { t, locale, messages };
  };

  const t = (key: string, values?: LocaleValues, locale?: string): string => {
    const manager = getGlobalLocaleManager();
    const activeLocale = locale ?? manager.getLocale();
    const messages = manager.getMessages(activeLocale, namespace);
    if (process.env.NODE_ENV !== "production" && messages[key] === undefined) {
      console.warn(
        `[i18n] Key "${key}" not found in module "${namespace}" (locale: ${activeLocale}).`
      );
    }
    return manager.t(key, values, activeLocale, namespace);
  };

  return {
    namespace,
    useI18n,
    t,
    getMessages: (locale?: string) =>
      getGlobalLocaleManager().getMessages(locale, namespace),
    getOwnMessages: (locale?: string) =>
      getGlobalLocaleManager().getOwnMessages(namespace, locale),
  };
}

/** Shorthand hook when you only need the bound formatter. */
export function useModuleI18n(namespace: string): ModuleI18nHook {
  return createModuleI18n(namespace).useI18n();
}
