import {
  getAllMessages,
  registerCommon,
  registerModule,
} from '@/utils/i18n/registry';
import type { Locale, LocaleBundle } from '@/utils/i18n/types';

/**
 * Runtime directory scan. No registration file, no manual configuration.
 *
 *   common/<file>.ts                  -> shared key <file>
 *   modules/<module...>/<file>.ts     -> namespace <module...>, key <file>
 *
 * File names must be lowercase kebab-case.
 */
const commonFiles = import.meta.glob<LocaleBundle>('./common/*.ts', {
  eager: true,
  import: 'locale',
});
const moduleFiles = import.meta.glob<LocaleBundle>('./modules/**/*.ts', {
  eager: true,
  import: 'locale',
});

const basename = (path: string) => path.replace(/^.*\//, '').replace(/\.ts$/, '');

registerCommon(
  Object.fromEntries(
    Object.entries(commonFiles).map(([path, bundle]) => [basename(path), bundle]),
  ),
);

const groups = new Map<string, Record<string, LocaleBundle>>();
for (const [path, bundle] of Object.entries(moduleFiles)) {
  const parts = path.replace('./modules/', '').replace(/\.ts$/, '').split('/');
  const file = parts.pop();
  if (!file || parts.length === 0) {
    continue;
  }
  const namespace = parts.join('/');
  const files = groups.get(namespace) ?? {};
  files[file] = bundle;
  groups.set(namespace, files);
}

for (const [namespace, files] of groups) {
  registerModule(namespace, files);
}

/** Umi adapters consume the full flattened message set. */
export const getLocaleMessages = (locale: Locale) => getAllMessages(locale);

export { getAllMessages, getModuleMessages } from '@/utils/i18n/registry';
