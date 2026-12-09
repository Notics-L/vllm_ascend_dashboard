import type { Locale, LocaleBundle, LocaleMessages } from './types';

type LocaleFileMessages<Z extends LocaleMessages> = {
  'zh-CN': Z;
} & {
  [L in Locale]: Record<keyof Z, string>;
};

/**
 * Validate and type a locale file.
 *
 * The caller keeps the object separate, then passes it in:
 *
 *   const locale = { 'zh-CN': {...}, 'en-US': {...} };
 *   export default defineLocale(locale);
 *
 * `zh-CN` drives the key set; other languages must match exactly.
 */
export function defineLocale<Z extends LocaleMessages>(
  messages: LocaleFileMessages<Z>,
): LocaleBundle {
  return messages as LocaleBundle;
}
