# refactor(frontend): Auto-Scanned, Module-Isolated Locales

## Summary

This pull request restructures the frontend internationalization layer into module-isolated locale files that are loaded by directory scanning. No registration file, generated manifest, or per-module `index.ts` is required: namespaces and file keys are derived from paths at build time.

Each locale file declares a standalone multi-language object validated at compile time. Locale state and switching remain with Umi's native i18n APIs.

## Motivation

The previous flat locale layout had several problems:

- Copy was split by language, forcing contributors to maintain parallel trees.
- One global namespace forced long keys and made cross-module collisions likely.
- Translations had no compile-time completeness guarantee.
- Unused Ant Design Pro template copy remained in the codebase.

Earlier iterations either duplicated Umi's locale management or required generated/manual registration files. This change removes all registration steps and keeps only module isolation.

## Key Changes

### 1. Zero-Configuration Directory Scanning

```text
src/locales/
  index.ts                      # the only entry; scans and registers modules
  zh-CN.ts / en-US.ts           # Umi adapters
  common/
    common.ts
    feedback.ts
    settings.ts
  modules/
    home/page.ts
    auth/{login,password,register}.ts
    system/{menu,auth-settings}.ts
    system/users/{page,dialogs}.ts
    exception/not-found.ts
```

`src/locales/index.ts` uses `import.meta.glob` to load the tree and derives namespaces from directories:

| Path | Namespace | File key |
| :--- | :--- | :--- |
| `common/<file>.ts` | shared | `<file>` |
| `modules/<module...>/<file>.ts` | `<module...>` | `<file>` |

Adding a module or file requires no configuration. The only conventions are lowercase kebab-case file names and at least one module directory level.

### 2. Locale File Template

```ts
import { defineLocale } from "@/utils/i18n/defineLocale";

const messages = {
  "zh-CN": {
    "title": "用户管理",
    "success": "操作成功",
  },
  "en-US": {
    "title": "User Management",
    "success": "Success",
  },
};

export const locale = defineLocale(messages);
```

- The object is declared separately and passed in.
- Keys are module-local, so long prefixes are unnecessary for module-private copy.
- `defineLocale` enforces identical keys across languages at compile time.
- The entry loads the `locale` export via `import.meta.glob(..., { import: 'locale' })`.
- Locale files import `defineLocale` directly, never through the `@/utils/i18n` barrel, to avoid a circular dependency with Umi's locale loading (the barrel pulls in `@umijs/max`).

### 3. Module-Scoped Page Usage

```tsx
import { createModuleI18n } from "@/utils/i18n";

const i18n = createModuleI18n("system/users");

export default function UsersPage() {
  const { t } = i18n.useI18n();
  return <span>{t("success")}</span>;
}
```

`createModuleI18n` only adds isolation and common merging. It stores no locale state; `useI18n` is backed by Umi `useIntl`.

### 4. Hybrid Keys with Global Fallback

Short keys are applied only to truly module-private copy (`home`, `system/users`, `exception`). Copy reused across modules (e.g. `auth.register.*`, `auth.password.*`) keeps its prefix.

`createModuleI18n` merges messages in this order, so module-private keys win and shared/cross-module keys still resolve:

```text
{ ...Umi global messages, ...common, ...current module }
```

If a module page references another module's prefixed key, it resolves through the global fallback instead of rendering a raw key.

### 5. Documentation and Cleanup

- Added bilingual guides: `docs/zh-CN/i18n.md` and `docs/en/i18n.md`
- Updated `docs/{zh-CN,en}/architecture.md`
- Removed unused template copy (`app.settings.*`, `pages.searchTable.*`, `pages.welcome.*`, legacy component/menu entries)

## Usage Reference

| Scenario | API |
| :--- | :--- |
| Module-scoped page copy | `createModuleI18n(namespace).useI18n()` |
| One-line module hook | `useModuleI18n(namespace)` |
| Umi native | `useIntl()` / `getIntl()` |
| Language switching | Umi `setLocale()` |
| Add locale file | Create a correctly named file; scanning handles registration |

## Backward Compatibility

- Existing `useIntl()` / `formatMessage({ id })` call sites continue to work.
- All runtime keys used by current pages remain available; only unused template copy was removed.
- No changes to routing, authentication, permissions, or backend contracts.

## Validation

- `npm run tsc` — 0 errors
- `npm run build` — successful production build
- Verified directory scanning loads common and module copy into the build output
- Verified compile-time parity by introducing a missing language key; `tsc` rejected it
- All business pages migrated to `createModuleI18n` (home, users, auth login/register, auth settings, 404, avatar dropdown)
- Dev server loads without the previous `Cannot read properties of undefined (reading 'en-US')` error

## Breaking Changes

None for runtime behavior. Contributors must follow the directory and file naming conventions.

## Checklist

- [x] Type checking passes
- [x] Production build passes
- [x] Compile-time key parity enforced
- [x] Module isolation and short keys supported
- [x] Cross-module copy resolved via global fallback
- [x] Zero-configuration directory scanning
- [x] All business pages migrated to module binding
- [x] Circular import between locale files and `@umijs/max` eliminated
- [x] Existing page copy keys validated
- [x] Bilingual documentation added
- [x] Architecture documentation updated
- [x] No custom locale state or duplicate switching logic
- [x] No secrets or environment files included

## Related

- Branch: `feat/refactor-dashboard`
- Commit: `refactor(frontend): auto-scan module locales with global fallback`
