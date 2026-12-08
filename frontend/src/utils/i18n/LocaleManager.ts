import { formatLocaleMessage } from "./format";
import {
  SUPPORTED_LOCALES,
  type Locale,
  type LocaleManagerOptions,
  type LocaleMessages,
  type LocaleSource,
} from "./types";

const DEFAULT_STORAGE_KEYS = ["umi_locale", "app_locale"];

type LocaleListener = (locale: Locale) => void;

/**
 * LocaleManager aggregates module-scoped locale bundles and provides advanced
 * read/switch helpers:
 *
 * - namespace aware loading (only read the directories you need)
 * - environment aware detection (Umi storage -> navigator -> default)
 * - message interpolation and listener support
 *
 * It intentionally stays framework agnostic; `src/locales/index.ts` feeds it
 * scanned bundles while Umi's native locale plugin consumes `getMessages`.
 */
export class LocaleManager {
  private readonly sources: LocaleSource[];
  private readonly supportedLocales: readonly Locale[];
  private readonly defaultLocale: Locale;
  private readonly storageKeys: string[];
  private readonly storageProvider?: Pick<Storage, "getItem" | "setItem">;
  private readonly navigatorProvider?: Pick<
    Navigator,
    "language" | "languages"
  >;
  private readonly cache = new Map<string, LocaleMessages>();
  private readonly listeners = new Set<LocaleListener>();
  private readonly switchers = new Set<LocaleListener>();
  private currentLocale: Locale;

  constructor(options: LocaleManagerOptions) {
    this.sources = options.sources;
    this.supportedLocales = options.supportedLocales ?? SUPPORTED_LOCALES;
    this.defaultLocale = options.defaultLocale ?? "zh-CN";
    this.storageKeys = options.storageKeys ?? DEFAULT_STORAGE_KEYS;
    this.storageProvider = options.storage;
    this.navigatorProvider = options.navigator;
    this.currentLocale = this.resolveLocale();
  }

  /** Normalize arbitrary input (e.g. `en`, `en-US`, `zh-Hans`) to a supported locale. */
  normalizeLocale(input?: string | null): Locale {
    if (!input) {
      return this.defaultLocale;
    }
    const lowered = input.toLowerCase();
    if (lowered.startsWith("zh")) {
      return "zh-CN";
    }
    if (lowered.startsWith("en")) {
      return "en-US";
    }
    return this.supportedLocales.includes(input as Locale)
      ? (input as Locale)
      : this.defaultLocale;
  }

  /** Resolve locale from explicit input, persisted native locale, then navigator. */
  resolveLocale(explicit?: string | null): Locale {
    if (explicit) {
      return this.normalizeLocale(explicit);
    }
    for (const key of this.storageKeys) {
      const stored = this.getStorage()?.getItem(key);
      if (stored) {
        return this.normalizeLocale(stored);
      }
    }
    const navigator = this.getNavigator();
    const candidate = navigator?.languages?.[0] ?? navigator?.language;
    return this.normalizeLocale(candidate);
  }

  getLocale(): Locale {
    return this.currentLocale;
  }

  /**
   * Switch locale and persist it under Umi's storage key so the native
   * language switcher stays consistent after reload.
   */
  setLocale(locale: string | null | undefined): Locale {
    const next = this.normalizeLocale(locale);
    if (next === this.currentLocale) {
      return this.currentLocale;
    }
    this.currentLocale = next;
    // Only persist the primary key; secondary keys are read-only fallbacks.
    this.getStorage()?.setItem(this.storageKeys[0] ?? "umi_locale", next);
    for (const listener of this.listeners) {
      listener(next);
    }
    for (const switcher of this.switchers) {
      switcher(next);
    }
    return next;
  }

  subscribe(listener: LocaleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Bridge `LocaleManager.setLocale` with the native Umi switcher:
   *   localeManager.bindLocaleSwitcher(setLocale);
   */
  bindLocaleSwitcher(switcher: LocaleListener): () => void {
    this.switchers.add(switcher);
    return () => {
      this.switchers.delete(switcher);
    };
  }

  getAvailableLocales(): readonly Locale[] {
    return this.supportedLocales;
  }

  /** List module namespaces discovered from the scanned tree. */
  getNamespaces(): string[] {
    return Array.from(
      new Set(this.sources.map((source) => source.namespace))
    ).sort();
  }

  hasNamespace(namespace: string): boolean {
    return this.sources.some((source) =>
      this.matchesNamespace(source, namespace)
    );
  }

  /**
   * Merge messages for one locale.
   *
   * - Without `namespace`: every module plus common copy.
   * - With `namespace`: common copy + that module subtree, e.g.
   *   `system/users` returns `common/*` + `system/users/*`.
   */
  getMessages(
    locale: string = this.currentLocale,
    namespace?: string,
    options?: { includeCommon?: boolean }
  ): LocaleMessages {
    const normalized = this.normalizeLocale(locale);
    const includeCommon = options?.includeCommon ?? true;
    const cacheKey = `${normalized}::${namespace ?? "*"}::${includeCommon}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const matched = namespace
      ? this.sources.filter(
          (source) =>
            this.matchesNamespace(source, namespace) ||
            (includeCommon && this.isCommon(source))
        )
      : this.sources;

    const messages: LocaleMessages = {};
    for (const source of matched) {
      Object.assign(messages, source.bundle[normalized] ?? {});
    }
    this.cache.set(cacheKey, messages);
    return messages;
  }

  /** Module view: common copy + module subtree (default page behavior). */
  getModuleMessages(
    namespace: string,
    locale: string = this.currentLocale
  ): LocaleMessages {
    return this.getMessages(locale, namespace);
  }

  /** Module-only copy, excluding common. */
  getOwnMessages(
    namespace: string,
    locale: string = this.currentLocale
  ): LocaleMessages {
    return this.getMessages(locale, namespace, { includeCommon: false });
  }

  getNamespaceMessages(
    namespace: string,
    locale: string = this.currentLocale
  ): LocaleMessages {
    return this.getModuleMessages(namespace, locale);
  }

  has(
    key: string,
    locale: string = this.currentLocale,
    namespace?: string
  ): boolean {
    return Object.hasOwn(this.getMessages(locale, namespace), key);
  }

  /** Read a single message with optional `{placeholder}` interpolation. */
  t(
    key: string,
    values?: Record<string, string | number>,
    locale: string = this.currentLocale,
    namespace?: string
  ): string {
    const template = this.getMessages(locale, namespace)[key] ?? key;
    return formatLocaleMessage(template, values);
  }

  private matchesNamespace(source: LocaleSource, namespace: string): boolean {
    return (
      source.namespace === namespace ||
      source.namespace.startsWith(`${namespace}/`)
    );
  }

  private isCommon(source: LocaleSource): boolean {
    return (
      source.namespace === "common" || source.namespace.startsWith("common/")
    );
  }

  private getStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
    if (this.storageProvider) {
      return this.storageProvider;
    }
    if (typeof window === "undefined") {
      return undefined;
    }
    try {
      return window.localStorage;
    } catch {
      return undefined;
    }
  }

  private getNavigator():
    | Pick<Navigator, "language" | "languages">
    | undefined {
    if (this.navigatorProvider) {
      return this.navigatorProvider;
    }
    return typeof navigator === "undefined" ? undefined : navigator;
  }
}
