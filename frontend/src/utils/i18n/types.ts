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
