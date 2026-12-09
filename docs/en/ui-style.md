# Page & Form Style Guide (v2 · Property Panel)

**English** | [简体中文](../zh-CN/ui-style.md) · [Back to README](../../README.md)

---

## 1. Design language

- **Narrow focus**: settings content is centered at `960px`, not full width.
- **Property row (core)**: left = title + description, right = fixed-width control (320px default, 160px for short fields). Controls never stretch, structurally preventing long bars.
- **Filled controls**: Ant Design `variant="filled"` — subtle background, primary color only on focus.
- **Restraint**: 3px primary accent, dashed separators, row hover tint, 12px radius and soft shadow.

## 2. Design tokens (`:root` in `frontend/src/global.less`)

| Token | Value |
| :--- | :--- |
| `--ui-bg` | `#f7f8fa` |
| `--ui-surface` | `#ffffff` |
| `--ui-border` | `#eceef1` |
| `--ui-text` / `--ui-text-2` / `--ui-text-3` | `#1f2329` / `#4e5969` / `#86909c` |
| `--ui-primary` | `#1677ff` |
| `--ui-radius` / `--ui-radius-sm` | `12px` / `8px` |
| `--ui-content-w` | `960px` |
| `--ui-control-w` / `--ui-control-w-sm` | `320px` / `160px` |
| `--ui-row-py` | `14px` |
| spacing scale | 4 / 8 / 12 / 16 / 24 / 32 |

## 3. Layout primitives (global classes)

- `.ui-settings`: narrow container (`max-width: 960px; margin: 0 auto`)
- `.ui-card`: white card, 1px border, 12px radius, soft shadow
- `.ui-tabs`: tabs container without default margins
- `.ui-section`: section (20px 24px), dashed separator between sections
- `.ui-section__accent / __title / __desc`: accent bar + title + description
- `.ui-row` / `.ui-row__meta` / `.ui-row__title` / `.ui-row__desc` / `.ui-row__control`
  - control fixed at 320px; `.ui-row__control--sm` = 160px
- `.ui-footer`: left-aligned action bar on a subtle surface
- `.ui-stat-grid` / `.ui-stat`: overview status cards

## 4. Usage

```tsx
<Form layout="vertical">
  <SettingsSection title={t('sections.smtp')} description={t('sections.smtpDesc')}>
    <SettingsRow title={t('smtp.enabled')}>
      <Form.Item name="enabled" valuePropName="checked" noStyle>
        <Switch />
      </Form.Item>
    </SettingsRow>
    <SettingsRow title={t('smtp.port')} size="sm">
      <Form.Item name="port" noStyle>
        <InputNumber min={1} max={65535} variant="filled" />
      </Form.Item>
    </SettingsRow>
  </SettingsSection>
  <SettingsFooter>
    <Button type="primary">{t('common.save')}</Button>
  </SettingsFooter>
</Form>
```

Reusable components: `frontend/src/components/SettingsForm`.

## 5. Responsive

- `≥768px`: horizontal rows with fixed-width controls.
- `<768px`: rows stack; controls fill available width.

## 6. Interaction

- Disable dependent fields when the master switch is off.
- Save is a primary, left-aligned button with loading.
- Business errors are surfaced by the request layer; never swallowed into 500.

## 7. Anti-patterns

- Single-column full-width or half-width long bars.
- Tiny controls mixed with full-width controls without alignment.
- Long `extra` paragraphs (use inline description or tooltip).
- Sparse 24px gaps leaving the page empty.
