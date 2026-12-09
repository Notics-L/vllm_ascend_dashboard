export type LocaleValues = Record<string, string | number>;

/** Replace `{name}` placeholders, keeping unknown placeholders untouched. */
export function formatLocaleMessage(
  template: string,
  values?: LocaleValues,
): string {
  if (!values) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}
