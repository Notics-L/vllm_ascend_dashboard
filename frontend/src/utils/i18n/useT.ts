import { getIntl, useIntl } from '@umijs/max';

type TranslateValues = Record<string, string | number>;

function createTranslator(
  intl: ReturnType<typeof getIntl>,
  prefix?: string,
): (id: string, values?: TranslateValues) => string {
  return (id, values) => {
    const scoped = prefix ? `${prefix}.${id}` : id;
    const key = scoped in intl.messages ? scoped : id;
    return intl.formatMessage({ id: key }, values);
  };
}

/** Hook variant for components. Backed by Umi's `useIntl`. */
export function useT(prefix?: string) {
  return createTranslator(useIntl(), prefix);
}

/**
 * Non-hook variant for module-scope code (e.g. `getIntl()` consumers).
 * Call it at use time so it always reads the latest Umi intl instance.
 */
export function getT(prefix?: string) {
  return createTranslator(getIntl(), prefix);
}
