import type { LocaleBundle, LocaleMessages } from "./types";

const NAMESPACE_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;
const FILE_PATTERN = /^[a-z0-9-]+$/;

/**
 * Standard base class for every locale file.
 *
 * A locale file should declare a class that extends `LocaleModule`, then
 * export a singleton instance:
 *
 *   class SystemUsersPageLocale extends LocaleModule {
 *     readonly namespace = 'system/users';
 *     readonly file = 'page';
 *     readonly description = '用户管理主页面';
 *
 *     protected readonly zhCN: LocaleMessages = { ... };
 *     protected readonly enUS: LocaleMessages = { ... };
 *   }
 *
 *   export default new SystemUsersPageLocale();
 */
export abstract class LocaleModule {
  /** Business module namespace, must match the folder tree. */
  abstract readonly namespace: string;
  /** File scope inside the module: page / dialogs / login ... */
  abstract readonly file: string;
  /** Short human readable purpose of this copy file. */
  abstract readonly description: string;

  protected abstract readonly zhCN: LocaleMessages;
  protected abstract readonly enUS: LocaleMessages;

  /** Namespace used by LocaleManager, e.g. `system/users/page`. */
  get qualifiedNamespace(): string {
    return `${this.namespace}/${this.file}`;
  }

  get messages(): LocaleBundle {
    return {
      "zh-CN": this.zhCN,
      "en-US": this.enUS,
    };
  }

  /**
   * Validate metadata and ensure zh-CN / en-US key parity.
   * The scanner invokes this once during development.
   */
  validate(): void {
    if (process.env.NODE_ENV === "production") {
      return;
    }

    const label = `${this.namespace}/${this.file}`;

    if (!NAMESPACE_PATTERN.test(this.namespace)) {
      console.warn(
        `[i18n] Invalid namespace "${this.namespace}" in ${label}. ` +
          'Use lowercase segments separated by "/", e.g. system/users.'
      );
    }
    if (!FILE_PATTERN.test(this.file)) {
      console.warn(
        `[i18n] Invalid file "${this.file}" in ${label}. Use lowercase kebab-case, e.g. auth-settings.`
      );
    }
    if (!this.description.trim()) {
      console.warn(`[i18n] Missing description in ${label}.`);
    }

    const zhKeys = Object.keys(this.zhCN);
    const enKeys = Object.keys(this.enUS);
    if (zhKeys.length === 0) {
      console.warn(`[i18n] Empty zh-CN copy in ${label}.`);
    }
    if (enKeys.length === 0) {
      console.warn(`[i18n] Empty en-US copy in ${label}.`);
    }

    const missingInEn = zhKeys.filter((key) => !enKeys.includes(key));
    const missingInZh = enKeys.filter((key) => !zhKeys.includes(key));
    if (missingInEn.length > 0) {
      console.warn(
        `[i18n] Missing en-US copy in ${label}: ${missingInEn.join(", ")}`
      );
    }
    if (missingInZh.length > 0) {
      console.warn(
        `[i18n] Missing zh-CN copy in ${label}: ${missingInZh.join(", ")}`
      );
    }
  }
}
