export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export type LocaleMessages = Record<string, string>;

export type LocaleBundle = Record<Locale, LocaleMessages>;

/**
 * Declare a module's copy under a prefix. Every key is expanded to
 * `${prefix}.${key}` (or kept as-is when prefix is empty), so keys stay short
 * in source and never collide in Umi's flat global message map.
 *
 * The inline `en-US` object is checked against the keys inferred from
 * `zh-CN`, so missing and extra keys both fail `tsc`.
 */
export function defineLocale<Z extends Record<string, string>>(
  prefix: string,
  bundle: {
    'zh-CN': Z;
    'en-US': Record<keyof Z, string>;
  },
): LocaleBundle {
  const withPrefix = (messages: Record<string, string>): LocaleMessages =>
    Object.fromEntries(
      Object.entries(messages).map(([key, value]) => [
        prefix ? `${prefix}.${key}` : key,
        value,
      ]),
    );

  return {
    'zh-CN': withPrefix(bundle['zh-CN']),
    'en-US': withPrefix(bundle['en-US']),
  };
}
