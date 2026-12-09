# 页面与表单样式规范（v2 · Property Panel）

[English](../en/ui-style.md) | **简体中文** · [返回首页](../../README.zh-CN.md)

---

## 1. 设计语言

- **窄栏聚焦**：设置内容最大宽度 `960px` 居中，不铺满页面。
- **属性行（核心）**：每行 = 左侧「标题 + 说明」+ 右侧固定宽度控件（默认 320px，短字段 160px）。控件不拉伸，从结构上杜绝长条输入。
- **填充式控件**：使用 Ant Design `variant="filled"`，浅底、聚焦才显主色，整体更聚合。
- **克制装饰**：区块左侧 3px 主色竖条、虚线分隔、行 hover 浅底、12px 圆角与轻阴影。

## 2. 设计 Token（定义于 `frontend/src/global.less` 的 `:root`）

| Token | 值 |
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
| 间距 scale | 4 / 8 / 12 / 16 / 24 / 32 |

## 3. 布局原语（全局类）

- `.ui-settings`：窄栏容器（`max-width: 960px; margin: 0 auto`）
- `.ui-card`：白色卡片、1px 边框、12px 圆角、轻阴影
- `.ui-tabs`：Tabs 容器，去除默认外边距
- `.ui-section`：区块容器（20px 24px），相邻区块虚线分隔
- `.ui-section__accent / __title / __desc`：左侧主色竖条 + 标题 + 说明
- `.ui-row` / `.ui-row__meta` / `.ui-row__title` / `.ui-row__desc` / `.ui-row__control`
  - 控件固定 320px；`.ui-row__control--sm` 为 160px
- `.ui-footer`：底部操作条，左对齐、浅底
- `.ui-stat-grid` / `.ui-stat`：概览状态卡

## 4. 使用范式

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

复用组件：`frontend/src/components/SettingsForm`。

## 5. 响应式

- `≥768px`：属性行左右布局，控件固定宽度。
- `<768px`：属性行纵向堆叠，控件占满可用宽度。

## 6. 交互

- 总开关关闭时禁用其依赖字段。
- 保存按钮主色、左对齐、带 loading。
- 业务错误由统一请求层展示后端 `message`，不吞成 500。

## 7. 禁止事项

- 单列全宽或大半行长条输入框。
- 超短控件与全宽控件混排且不对齐。
- 大段 `extra` 说明文字（改用行内说明或 tooltip）。
- 24px 稀疏纵向间距导致页面空旷。
