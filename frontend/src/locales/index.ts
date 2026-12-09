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
const commonModules = import.meta.glob<Record<string, unknown>>('./common/*.ts', {
  eager: true,
});
const moduleModules = import.meta.glob<Record<string, unknown>>('./modules/**/*.ts', {
  eager: true,
});

/**
 * The bundler may rename the named `locale` export, so the generated glob
 * mapping cannot rely on `import: 'locale'`. Accept the original property
 * name first, then fall back to the single exported locale bundle.
 */
const resolveBundle = (mod: Record<string, unknown>): LocaleBundle => {
  const direct = mod.locale as LocaleBundle | undefined;
  if (direct) return direct;
  const bundle = Object.getOwnPropertyNames(mod)
    .map((key) => mod[key])
    .find(
      (value) =>
        value !== null &&
        typeof value === 'object' &&
        'zh-CN' in (value as Record<string, unknown>),
    );
  return bundle as LocaleBundle;
};

const commonFiles = Object.fromEntries(
  Object.entries(commonModules).map(([path, mod]) => [path, resolveBundle(mod)]),
);
const moduleFiles = Object.fromEntries(
  Object.entries(moduleModules).map(([path, mod]) => [path, resolveBundle(mod)]),
);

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
