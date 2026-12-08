export const SUPPORTED_LOCALES = ["zh-CN", "en-US"] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export type LocaleMessages = Record<string, string>;

/**
 * A locale file owns one module and declares both languages side by side:
 *
 * export default {
 *   'zh-CN': { 'home.title': '首页' },
 *   'en-US': { 'home.title': 'Home' },
 * } satisfies LocaleBundle;
 */
export type LocaleBundle = Record<Locale, LocaleMessages>;

export interface LocaleSource {
  /** Path relative to `src/locales`, used for diagnostics. */
  path: string;
  /** Dot-free directory namespace, e.g. `system/users`. */
  namespace: string;
  bundle: LocaleBundle;
}

export interface LocaleManagerOptions {
  sources: LocaleSource[];
  defaultLocale?: Locale;
  supportedLocales?: readonly Locale[];
  /** Storage keys checked in order. `umi_locale` keeps native Umi switching in sync. */
  storageKeys?: string[];
  storage?: Pick<Storage, "getItem" | "setItem">;
  navigator?: Pick<Navigator, "language" | "languages">;
}
