import { useCallback, useMemo } from 'react';
import { getIntl, useIntl } from '@umijs/max';
import { formatLocaleMessage, type LocaleValues } from './format';
import { getAllMessages, getModuleMessages } from './registry';
import type { Locale, LocaleMessages } from './types';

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
  /** Reactive hook; Umi drives re-rendering and locale switching. */
  useI18n: () => ModuleI18nHook;
  /** Non-hook accessor; Umi `getIntl` supplies the active locale. */
  t: (key: string, values?: LocaleValues) => string;
  getMessages: (locale?: Locale) => LocaleMessages;
}

/**
 * Bind a page to one module. This only adds isolation and common merging;
 * locale state and switching remain Umi's responsibility.
 *
 *   const i18n = createModuleI18n('system/users');
 *   const { t } = i18n.useI18n();
 *   t('success'); // module-local short key
 */
export function createModuleI18n(namespace: string): ModuleI18n {
  const useI18n = (): ModuleI18nHook => {
    const intl = useIntl();
    const locale = intl.locale as Locale;
    const messages = useMemo(
      () => ({
        ...getAllMessages(locale),
        ...getModuleMessages(namespace, locale),
      }),
      [locale],
    );

    const t = useCallback(
      (key: string, values?: LocaleValues): string =>
        formatLocaleMessage(messages[key] ?? key, values),
      [messages],
    );

    return { t, locale, messages };
  };

  const t = (key: string, values?: LocaleValues): string => {
    const locale = getIntl().locale as Locale;
    const messages = {
      ...getAllMessages(locale),
      ...getModuleMessages(namespace, locale),
    };
    return formatLocaleMessage(messages[key] ?? key, values);
  };

  return {
    namespace,
    useI18n,
    t,
    getMessages: (locale?: Locale) => {
      const active = locale ?? (getIntl().locale as Locale);
      return {
        ...getAllMessages(active),
        ...getModuleMessages(namespace, active),
      };
    },
  };
}

/** One-line hook for components that only need the bound formatter. */
export function useModuleI18n(namespace: string): ModuleI18nHook {
  return createModuleI18n(namespace).useI18n();
}
