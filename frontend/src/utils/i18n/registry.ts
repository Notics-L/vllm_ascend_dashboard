import type { Locale, LocaleBundle, LocaleMessages } from './types';

const commonFiles: Record<string, LocaleBundle> = {};
const moduleFiles = new Map<string, Record<string, LocaleBundle>>();

/** Register shared copy. Merged into every module view and into Umi messages. */
export function registerCommon(files: Record<string, LocaleBundle>): void {
  Object.assign(commonFiles, files);
}

/**
 * Register a module. Files within one module share a namespace, so different
 * modules may reuse the same short key, e.g. `success`.
 */
export function registerModule(
  namespace: string,
  files: Record<string, LocaleBundle>,
): void {
  moduleFiles.set(namespace, files);
}

export function getModuleNamespaces(): string[] {
  return Array.from(moduleFiles.keys()).sort();
}

function mergeFiles(
  files: Record<string, LocaleBundle>,
  locale: Locale,
): LocaleMessages {
  const messages: LocaleMessages = {};
  for (const bundle of Object.values(files)) {
    Object.assign(messages, bundle[locale]);
  }
  return messages;
}

/** Full message set for Umi's native locale plugin. */
export function getAllMessages(locale: Locale): LocaleMessages {
  const messages = mergeFiles(commonFiles, locale);
  for (const files of moduleFiles.values()) {
    Object.assign(messages, mergeFiles(files, locale));
  }
  return messages;
}

/**
 * Module view: common copy + the requested module subtree. Keys stay raw, so
 * pages can use short module-local keys without long prefixes.
 */
export function getModuleMessages(
  namespace: string,
  locale: Locale,
): LocaleMessages {
  const messages = mergeFiles(commonFiles, locale);
  const prefix = `${namespace}/`;
  for (const [key, files] of moduleFiles) {
    if (key === namespace || key.startsWith(prefix)) {
      Object.assign(messages, mergeFiles(files, locale));
    }
  }
  return messages;
}
