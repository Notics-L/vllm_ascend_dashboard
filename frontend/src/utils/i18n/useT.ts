import { useIntl } from '@umijs/max';

type TranslateValues = Record<string, string | number>;

/**
 * Thin wrapper over Umi's `useIntl`. A page passes its module prefix once and
 * can then call short keys. If the prefixed key does not exist (for example a
 * shared `common.*` or another module's fully-qualified key), it falls back to
 * the id as given.
 */
export function useT(prefix?: string) {
  const intl = useIntl();

  return (id: string, values?: TranslateValues): string => {
    const scoped = prefix ? `${prefix}.${id}` : id;
    const key = scoped in intl.messages ? scoped : id;
    return intl.formatMessage({ id: key }, values);
  };
}
