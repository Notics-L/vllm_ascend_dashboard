# 看板按钮设计规范（Button Design System Spec）

> 本规范定义 vLLM Ascend Dashboard 前端按钮系统的单一数据源、三档尺寸阶梯、字重与中文排版规则、四级语义层级、全状态交互规范（Light / `realDark` / 6 套 Ascend 主题色 / `prefers-contrast` / `forced-colors`）及各业务模块的治理清单。
> 与 [看板色彩设计规范](color-design-spec.md) 配套执行。所有新增或修改的按钮必须消费本规范定义的 CSS Token 与 Ant Design `components.Button` 配置，禁止在页面 CSS 中散落硬编码字号、高度、圆角或渐变光泽覆盖。

---

## 1. 设计理念与单一数据源

### 1.1 视觉基调：Option A「晴朗亮蓝纯平」

主按钮采用已确认上线的 **Option A（晴朗亮蓝纯平）** 视觉语言，彻底摒弃旧版金属斜角高光与厚重渐变：
- **纯平克制**：主色基底 `#2574F5`（明亮钴蓝），**零内发光斜面（bevel）、零线性渐变、零缩放弹跳**。
- **轻盈明快反馈**：悬浮态轻微提亮（`oklab` 混白，`#3E85F6` / `#4387F8` 视觉区间），按压态沉实回落（`oklab` 混黑，`#1C64DC` / `#1D61CF` 视觉区间，阴影归零），克制的同色系微阴影（`--action-shadow`）仅用于锚定实体按钮层级。
- **清晰层级分明**：实心主操作（Primary）> 描边次操作（Default / Secondary）> 语义危险操作（Danger Solid / Outlined）> 无边界轻量操作（Text / Link）。

### 1.2 单一数据源（Single Source of Truth）

| 职责 | 单一数据源文件 | 负责范围 |
| :--- | :--- | :--- |
| 按钮尺寸、间距、字重、颜色 CSS Token 及 `.stripe-btn-*` 工具类 | `frontend/src/stripe-design.css` | `:root`（Light）、`:root[data-workspace-theme="realDark"]`、`@media (prefers-contrast: more)` |
| Ant Design `components.Button` 主题 Token 与 6 套 Ascend 预设 `actionColor` | `frontend/src/components/appearance.ts` | `palette`、`loadingTheme`、`workspaceTheme()` |
| 全局 `.ant-btn` 尺寸兜底、4 级语义样式、双字汉字间距归零、`Space.Compact` 贴合对齐、`forced-colors` 与 `:focus-visible` | `frontend/src/index.css` | 覆盖 `.app-shell`、Modal / Drawer / Popconfirm / Popover 及 `Layout` 外挂载的 `ErrorBoundary` |
| 独立封装按钮样式 | `frontend/src/components/GlassAction.css`、`frontend/src/pages/Login.css`、`frontend/src/components/AppearanceSettings.css`、`frontend/src/components/Modal.css` | 严格消费 `--btn-*` / `--action-*` / `--control-*` Token |

### 1.3 红线约束（所有文件必须遵守）

1. **混色空间红线**：所有动态派生颜色必须使用 `color-mix(in oklab, ...)`；**禁止** `color-mix(in srgb, ...)`，**禁止**中性色混色使用 `in oklch`。
2. **渲染性能红线**：**禁止**在按钮或其容器上新增 `backdrop-filter`；**禁止** `transition: all`（仅允许显式列出 `color`, `background-color`, `border-color`, `opacity`）。
3. **视觉克制红线**：**禁止**主按钮出现 `linear-gradient`、`inset 0 1px 0 rgba(255,255,255,...)` 高光斜角，**禁止** `hover` 位移上浮或 `active` `scale()` 弹跳。
4. **并行协作安全边界（FORBIDDEN）**：以下文件由并行 Agent 独占，**任何按钮治理任务严禁修改**：
   - `frontend/src/App.tsx`、`frontend/src/components/Layout.tsx`、`frontend/src/components/Layout.css`
   - `PRPipelineBoard.*`、`PRDetail.tsx`、`PRPipelineActions.tsx`、`usePRPipeline.*`、`prPipeline.ts`
   - `navigation.*`、`routeAccess.*`、`commandShortcuts.ts`、`permissions.json`、`permissionGroups.*`、`backend/*`

---

## 2. 统一三档尺寸阶梯（3-Tier Size Scale）

全站按钮统一收敛至 **`sm`（28px）/ `md`（32px，工作台默认）/ `lg`（40px，认证与独立引导）** 三档，彻底消除现存的 `24px` / `30px` / `36px` / `46px` 散乱高度。

### 2.1 三档精确参数表

| 档位 | AntD Prop / 用途 | 高度 (`height`) | 横向内边距 (`padding-inline`) | 圆角 (`border-radius`) | 字号 (`font-size`) | 行高 (`line-height`) | 图标尺寸（图文混排） | 纯图标方按钮 (`icon-only`) | 图文间距 (`gap`) | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`sm` 紧凑档** | `size="small"` | **28px** (`--btn-height-sm`) | **10px** (`--btn-px-sm`) | **6px** (`--btn-radius-sm` = `--radius-xs`) | **12px** (`--btn-fs-sm`) | **1.333** (`16px`) | **13px** (`--btn-icon-sm`) | **28×28px**，图标 **14px** (`--btn-only-icon-sm`) | **5px** (`--btn-gap-sm`) | 表格行内操作、筛选条快捷胶囊（如 CI 时间范围）、密集批量工具栏（`DailyCases`）、分页刷新图标、分支卡片行内动作 |
| **`md` 标准档（默认）** | 默认 / `size="middle"` | **32px** (`--btn-height-md`) | **14px** (`--btn-px-md`) | **8px** (`--btn-radius-md` = `--radius-sm`) | **13px** (`--btn-fs-md`) | **1.385** (`18px`) | **14px** (`--btn-icon-md`) | **32×32px**，图标 **15px** (`--btn-only-icon-md`) | **6px** (`--btn-gap-md`) | 全站工作台标准按钮、顶栏操作（与 `Layout.css` 32px 控件对齐）、页头/卡片头动作、查询/重置、弹窗与抽屉底部操作、`ErrorBoundary` |
| **`lg` 认证/引导档** | `size="large"` | **40px** (`--btn-height-lg`) | **18px** (`--btn-px-lg`) | **10px** (`--btn-radius-lg` = `--radius-md`) | **14px** (`--btn-fs-lg`) | **1.429** (`20px`) | **16px** (`--btn-icon-lg`) | **40×40px**，图标 **17px** (`--btn-only-icon-lg`) | **8px** (`--btn-gap-lg`) | 登录/注册页全宽主次 CTA（`Login.css`）、OAuth 回调操作、空态/独立引导页主操作 |

### 2.2 形态特例与兼容性保护规则

1. **与 `token.controlHeight = 36` 的兼容策略（必须遵守）**：
   - `appearance.ts` 中的全局 `token.controlHeight` **保持 `36`**、`token.controlHeightSM` **保持 `28`**（保障 `appearance.test.ts` 断言及既有表单输入框高度零破坏）。
   - 按钮默认高度通过 `components.Button` 组件级 Token（`controlHeight: 32`, `controlHeightSM: 28`, `controlHeightLG: 40`）与 `index.css` 统一落地。
2. **`<Input.Search>` 附着按钮豁免**：
   - AntD 5.29 中 `.ant-input-search-button` 由 `Input` 组件自身同步为 `Input` 的 `controlHeight`（常规页 36px，CIBoard/DailyCases 32px）。
   - 全局按钮高度 CSS 规则**必须排除 `.ant-input-search-button`**，避免搜索框与右侧搜索图标按钮出现 4px 高低错位。
3. **`<Space.Compact>` 组合输入与按钮贴合**：
   - 当 `<Space.Compact>` 内同时存在表单控件（`.ant-input` / `.ant-input-affix-wrapper` / `.ant-select` / `.ant-picker`）与常规 `.ant-btn`（如 `ImportUsersModal` 的密码生成/复制组合、`CIReportShare` 的链接复制组合）时，按钮自动拉伸贴合相邻输入框高度：
     ```css
     html .ant-space-compact:has(.ant-input, .ant-input-affix-wrapper, .ant-select, .ant-picker) > .ant-btn:where(:not(.ant-btn-sm, .ant-btn-lg)) {
       height: auto;
       min-height: var(--btn-height-md);
       align-self: stretch;
     }

     html .ant-space-compact:has(.ant-input, .ant-input-affix-wrapper, .ant-select, .ant-picker) > .ant-btn.ant-btn-icon-only:where(:not(.ant-btn-sm, .ant-btn-lg)) {
       width: auto;
       min-width: var(--btn-height-md);
       aspect-ratio: 1;
     }
     ```
   - 纯按钮组成的 `<Space.Compact>` 不受影响，严格维持 `sm` (28px) 或 `md` (32px)。
4. **纯图标方按钮与圆形/胶囊形态**：
   - `.ant-btn-icon-only` 严格等宽等高（`28×28` / `32×32` / `40×40`），`padding-inline: 0`。
   - `.ant-btn-circle` 保持 `border-radius: 50%`；`.ant-btn-round` 及快捷筛选胶囊（`.ci-date-quick-btn`、`.fbm-pill`）保持 `border-radius: var(--radius-pill)`（`999px`）。
5. **链接式 `<Button href="...">` 像素对齐**：
   - AntD 的 `<Button href={...}>` 渲染为 `<a>` 元素（如 `ErrorBoundary.tsx` 的「返回首页」）。全局强制 `html a.ant-btn { display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }`，确保与同排 `<button class="ant-btn">` 基线与高度完全一致。
6. **轻量链接按钮（`.ant-btn-link`）内边距**：
   - 默认 `padding-inline: 4px`（避免 14px 横向留白撑散表格操作列），同时通过低权重选择器允许页面内联链接类（如 `.tp-link-btn`、`.daily-trigger-history-link`、`.daily-collection-link`）按需收紧为 `height: auto; padding: 0;`。

---

## 3. 排版与双字中文间距归零规则

### 3.1 字体与字重分层

所有按钮统一使用 `font-family: var(--font-primary); font-feature-settings: "ss01" on;`。**严禁**在标准按钮上使用 `font-weight: 600` 或 `700`（中文字体 `Noto Sans SC` / `PingFang SC` 在 12–13px 下使用 600+ 会出现笔画发糊与视觉过重）。

| 按钮语义类别 | CSS Token | 字重 (`font-weight`) | 设计依据 |
| :--- | :--- | :--- | :--- |
| **Primary Solid**（实心主按钮） | `--btn-weight-solid` | **`500`** | 饱和背景上的白字存在光学膨胀/收细效应，500 字重提供最清晰的边缘锐度 |
| **Danger Solid / Danger Outlined / Danger Text & Link** | `--btn-weight-solid` | **`500`** | 破坏性操作需在视觉上具备明确警示权重，与普通次按钮拉开辨识度 |
| **Active Filter Pill / Selected Toggle**（`.is-active` / `[aria-pressed="true"]`） | `--btn-weight-solid` | **`500`** | 选中态胶囊/筛选按钮通过 500 字重配合品牌色高亮当前条件 |
| **Default / Secondary / Dashed / Colored Outlined** | `--btn-weight-default` | **`400`** | 干净平静的次级权重，使同排 Primary（500）自然成为视觉焦点 |
| **Text / Link**（常规无边界操作） | `--btn-weight-text` | **`400`** | 与表格正文、说明文字字重一致，避免密集操作列视觉噪音 |

### 3.2 全局消除 AntD 双汉字宽间距（`.ant-btn-two-chinese-chars`）

Ant Design 5.29 会自动给仅包含 2 个汉字的按钮（如「重试」「保存」「取消」「查询」「重置」「删除」「确认」「刷新」「启用」「禁用」）添加 `.ant-btn-two-chinese-chars`，并通过 CSS-in-JS 注入：
- `:where(.css-xxx).ant-btn.ant-btn-two-chinese-chars::first-letter { letter-spacing: 0.34em; }`（优先级 `(0, 2, 1)`）
- `:where(.css-xxx).ant-btn.ant-btn-two-chinese-chars > *:not(.anticon) { margin-inline-end: -0.34em; letter-spacing: 0.34em; }`（优先级 `(0, 3, 0)`）

这导致「重 试」与并排的「返回首页」字距割裂、「查 询」与「重 置」在紧凑筛选条中显得松散。由于 `App.tsx` 处于并行保护区不可修改全局 `ConfigProvider button={{ autoInsertSpace: false }}`，我们在 `frontend/src/index.css` 以 **严格高于 AntD CSS-in-JS 且零 `!important`** 的 `:root` 选择器全局归零：

```css
/* Neutralize AntD's automatic wide letter-spacing on 2-Chinese-char buttons ("重试"/"保存"/"取消"/"查询") */
:root .ant-btn.ant-btn-two-chinese-chars::first-letter {
  letter-spacing: normal;
}

:root .ant-btn.ant-btn-two-chinese-chars > *:not(.anticon) {
  margin-inline-end: 0;
  letter-spacing: normal;
}
```

- 优先级分别为 `(0, 3, 1) > (0, 2, 1)` 与 `(0, 4, 0) > (0, 3, 0)`，即使 AntD 在运行时动态插入 `<style>` 也能 100% 稳定生效。
- 覆盖工作台内部、所有 Portal 弹层（Modal / Drawer / Popconfirm / Popover）以及位于 `Layout` 外部的顶层 `ErrorBoundary`。

---

## 4. 四级语义层级与全状态规范（Light + `realDark` + 6 套 Ascend 主题色）

### 4.1 完整 CSS Token 定义（写入 `frontend/src/stripe-design.css`）

#### 尺寸与排版 Token（`:root` 主题无关）

```css
/* Button Design System — 3-tier scale & typography (docs/current/button-design-spec.md) */
--btn-height-sm: 28px;
--btn-height-md: 32px;
--btn-height-lg: 40px;
--btn-px-sm: 10px;
--btn-px-md: 14px;
--btn-px-lg: 18px;
--btn-radius-sm: var(--radius-xs);   /* 6px */
--btn-radius-md: var(--radius-sm);   /* 8px */
--btn-radius-lg: var(--radius-md);   /* 10px */
--btn-fs-sm: 12px;
--btn-fs-md: 13px;
--btn-fs-lg: 14px;
--btn-lh-sm: 1.333;
--btn-lh-md: 1.385;
--btn-lh-lg: 1.429;
--btn-icon-sm: 13px;
--btn-icon-md: 14px;
--btn-icon-lg: 16px;
--btn-only-icon-sm: 14px;
--btn-only-icon-md: 15px;
--btn-only-icon-lg: 17px;
--btn-gap-sm: 5px;
--btn-gap-md: 6px;
--btn-gap-lg: 8px;
--btn-weight-solid: 500;
--btn-weight-default: 400;
--btn-weight-text: 400;
```

#### 语义颜色 Token（Light vs `realDark`）

| Token | Light（`:root`） | `realDark`（`:root[data-workspace-theme="realDark"]`） | 说明 |
| :--- | :--- | :--- | :--- |
| `--action-base` | `#2574f5`（随 6 套主题色动态切换） | 同左（由 `appearance.ts` 写入） | Primary 实心主操作基底 |
| `--action-blue` | `var(--action-base)` | `color-mix(in oklab, var(--action-base) 94%, #ffffff)` | Primary 默认填充 |
| `--action-blue-hover` | `color-mix(in oklab, var(--action-base) 88%, #ffffff)` | `color-mix(in oklab, var(--action-base) 82%, #ffffff)` | Primary 悬浮提亮 |
| `--action-blue-active` | `color-mix(in oklab, var(--action-base) 88%, #000000)` | `color-mix(in oklab, var(--action-base) 90%, #000000)` | Primary 按压沉实 |
| `--action-shadow` | `0 1px 2px color-mix(in oklab, var(--action-base) 14%, transparent)` | `0 1px 2px rgb(2 6 16 / 26%)` | Primary 轻量阴影（按压归零） |
| `--control-surface` | `var(--surface-raised)` (`#ffffff`) | `#253650` | Default 次按钮静息背景 |
| `--control-surface-hover` | `var(--surface-hover)` (`#f2f6fc`) | `#2e4363` | Default 悬浮背景 |
| `--control-surface-active` | `var(--surface-sunken)` (`#edf2f8`) | `#1e2d43` | Default 按压背景 |
| `--btn-default-color` | `var(--text-primary)` (`#12233f`) | `#e4edf9` | Default 文本色 |
| `--btn-default-hover-color` | `var(--text-primary)` (`#12233f`) | `#f5f9ff` | Default 悬浮文本色 |
| `--btn-default-border` | `#cfdbe9` | `rgb(255 255 255 / 17%)` | Default 静息边框 |
| `--btn-default-border-hover` | `#a8bdd8` | `rgb(255 255 255 / 28%)` | Default 悬浮边框 |
| `--btn-default-border-active` | `#94aecf` | `rgb(255 255 255 / 22%)` | Default 按压边框 |
| `--action-danger` | `#e02e3d` | `#d93040` | **Danger Solid 实心红**（暗色严禁直接用粉红 `--danger-fill: #fb6473`，防止白字对比度跌至 2.93:1） |
| `--action-danger-hover` | `color-mix(in oklab, var(--action-danger) 88%, #ffffff)` | `color-mix(in oklab, var(--action-danger) 86%, #ffffff)` | Danger Solid 悬浮提亮 |
| `--action-danger-active` | `color-mix(in oklab, var(--action-danger) 86%, #000000)` | `color-mix(in oklab, var(--action-danger) 88%, #000000)` | Danger Solid 按压沉实 |
| `--action-danger-shadow` | `0 1px 2px color-mix(in oklab, var(--action-danger) 16%, transparent)` | `0 1px 2px rgb(2 6 16 / 28%)` | Danger Solid 阴影 |
| `--btn-danger-outlined-border` | `color-mix(in oklab, var(--danger-fill) 42%, var(--border-subtle))` | `color-mix(in oklab, var(--danger-fill) 40%, transparent)` | Danger Outlined 静息边框 |
| `--btn-danger-outlined-active-bg` | `color-mix(in oklab, var(--danger-fill) 14%, var(--surface-raised))` | `color-mix(in oklab, var(--danger-fill) 24%, var(--surface-raised))` | Danger Outlined 按压背景 |
| `--btn-text-hover-bg` | `var(--surface-hover)` | `rgba(255, 255, 255, 0.07)` | Text 按钮悬浮背景 |
| `--btn-text-active-bg` | `var(--surface-sunken)` | `rgba(255, 255, 255, 0.11)` | Text 按钮按压背景 |
| `--btn-link-hover-bg` | `var(--brand-50)` | `var(--brand-100)` | Link 按钮轻量悬浮底色（用于带内边距操作项） |
| `--btn-disabled-bg` | `var(--surface-sunken)` (`#edf2f8`) | `rgba(255, 255, 255, 0.045)` | 实体/描边按钮禁用背景 |
| `--btn-disabled-color` | `var(--text-tertiary)` (`#5f718b`) | `#667a99` | 禁用文本与图标色 |
| `--btn-disabled-border` | `var(--border-subtle)` (`#e2e9f2`) | `rgba(255, 255, 255, 0.09)` | 禁用边框色 |

> `@property` 注册：与既有 `--action-base` / `--action-blue*` 一致，可在 `stripe-design.css` 顶部的 `@property` 区块注册 `--action-danger` / `--action-danger-hover` / `--action-danger-active`（`syntax: '<color>'; inherits: true;`），使 Blink 仅在 `:root` 计算一次 `color-mix`。

### 4.2 四级语义变体交互矩阵

| 层级 | AntD 用法 | 静息态 (Rest) | 悬浮态 (Hover) | 按压态 (Active) | 禁用态 (Disabled) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1: Primary** | `type="primary"` | bg `--action-blue`, border `--action-blue`, color `--on-accent`, shadow `--action-shadow`, weight `500` | bg/border `--action-blue-hover`, shadow `--action-shadow`, `filter: none` | bg/border `--action-blue-active`, `box-shadow: none` | bg `--btn-disabled-bg`, border `--btn-disabled-border`, color `--btn-disabled-color`, `box-shadow: none` |
| **Tier 2: Default / Secondary** | `<Button>` / `type="default"` / `dashed` | bg `--control-surface`, border `--btn-default-border`, color `--btn-default-color`, shadow `--control-shadow`, weight `400` | bg `--control-surface-hover`, border `--btn-default-border-hover`, color `--btn-default-hover-color` | bg `--control-surface-active`, border `--btn-default-border-active`, `box-shadow: none` | 同 Tier 1 Disabled |
| **Tier 2b: Soft / Active Pill** | `.is-active`, `[aria-pressed="true"]`, `.cb-accent-soft-btn`, `.cb-apply-btn` | Light: bg `--brand-50`, border `--brand-200` 或 `--brand-500`, color `--brand-text`, weight `500`；Dark: bg `--brand-100`, border `--accent-hover-border` / `--brand-500`, color `--brand-700` | Light: bg `--brand-100`, border `--brand-500`；Dark: bg `--brand-200`, border `--brand-500` | bg `--brand-100` (L) / `--brand-200` (D), `box-shadow: none` | 同 Tier 1 Disabled |
| **Tier 3a: Danger Solid** | `type="primary" danger` | bg/border `--action-danger`, color `--on-accent`, shadow `--action-danger-shadow`, weight `500` | bg/border `--action-danger-hover`, shadow `--action-danger-shadow` | bg/border `--action-danger-active`, `box-shadow: none` | 同 Tier 1 Disabled |
| **Tier 3b: Danger Outlined** | `danger` / `color="danger" variant="outlined"` | bg `--control-surface`, border `--btn-danger-outlined-border`, color `--danger-ink`, shadow `--control-shadow`, weight `500` | bg `--danger-surface`, border `--danger-fill`, color `--danger-ink` | bg `--btn-danger-outlined-active-bg`, border `--danger-ink`, `box-shadow: none` | 同 Tier 1 Disabled |
| **Tier 3c: Danger Text / Link** | `type="text" danger` / `type="link" danger` | bg `transparent`, border `transparent`, color `--danger-ink`, weight `500` | Text: bg `--danger-surface`, color `--danger-ink`；Link: bg `transparent`, color `--danger-fill` | bg `--btn-danger-outlined-active-bg` (Text), color `--danger-ink` | bg `transparent`, color `--btn-disabled-color`, `opacity: 0.65` |
| **Tier 4a: Text** | `type="text"` | bg `transparent`, border `transparent`, color `--text-secondary`, weight `400` | bg `--btn-text-hover-bg`, color `--text-primary` | bg `--btn-text-active-bg`, color `--text-primary` | bg `transparent`, color `--btn-disabled-color`, `opacity: 0.65` |
| **Tier 4b: Link** | `type="link"` | bg `transparent`, border `transparent`, color `--brand-text`, weight `400`, `padding-inline: 4px` | color `--brand-600` (L) / `#e2edff` (D) | color `--brand-700` (L) / `--brand-600` (D) | bg `transparent`, color `--btn-disabled-color`, `opacity: 0.65` |

> **彩色描边按钮（AntD 5.21+ `color="primary|cyan|green|orange" variant="outlined"`，如 `DailyCases` 批量工具栏）**：AntD 为其赋予 `.ant-btn-color-{color}.ant-btn-variant-outlined`（**不含** `.ant-btn-default` 或 `.ant-btn-primary`），全局规则严格按 `.ant-btn-color-default` / `.ant-btn-color-primary.ant-btn-variant-solid` 精准匹配，**绝不**误伤彩色描边语义色。

### 4.3 Loading 与 Disabled 行为规范

- **Disabled（`:is(:disabled, .ant-btn-disabled)`）**：必须同时覆盖 `<button disabled>` 与 `<a class="ant-btn ant-btn-disabled">`；统一 `cursor: not-allowed; box-shadow: none;`。实体与描边按钮通过明确语义背景与边框表达禁用（`opacity: 1`），不叠加大面积半透明发灰。
- **Loading（`.ant-btn-loading`）**：保持原有变体底色与尺寸不跳动，不退化为灰底禁用态；`appearance.ts` 保持 `loadingTheme.Button.opacityLoading: 0.92`，CSS 补充 `.ant-btn-loading { cursor: progress; }`。

### 4.4 6 套 Ascend 主题色预设与 WCAG 2.1 对比度核验

`appearance.ts` 的 6 套主题色 `actionColor` 保持 Option A 亮色方案不变，对比度实测如下（白字 `#FFFFFF` 与各态实心底色）：

| 预设 | `color`（品牌交互） | `actionColor`（Primary 基底） | Light Rest / Hover / Active | Dark Rest / Hover | 备注 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **昇腾蓝 (`blue`)** | `#1668dc` | `#2574f5` | **4.29:1** (`#2574f5`) / 3.47:1 / **5.73:1** | 3.83:1 / 3.13:1 | Option A 选定默认主色；500 字重清透易读 |
| **科技靛 (`indigo`)** | `#4f6bed` | `#5874f5` | **4.01:1** (`#5874f5`) / 3.29:1 / **5.39:1** | 3.63:1 / 2.99:1 | — |
| **紫罗兰 (`violet`)** | `#7c4dff` | `#885cff` | **4.18:1** (`#885cff`) / 3.41:1 / **5.63:1** | 3.77:1 / 3.09:1 | — |
| **昇腾红 (`rose`)** | `#e02e3d` | `#e83d4c` | **4.04:1** (`#e83d4c`) / 3.33:1 / **5.42:1** | 3.66:1 / 3.03:1 | 与 `colorInfo` 严格解耦 |
| **琥珀金 (`orange`)** | `#d97b00` | `#e5880b` | 2.67:1 (`#e5880b`) / 2.34:1 / 3.70:1 | 2.49:1 / 2.19:1 | 用户自选高明度暖色预设；高对比/强制色下由系统色兜底 |
| **石墨灰 (`slate`)** | `#475569` | `#526278` | **6.22:1** (`#526278`) / **4.82:1** / **8.06:1** | **5.44:1** / 4.24:1 | 全态高对比 |
| **Danger Solid** | — | `#e02e3d` (L) / `#d93040` (D) | **4.54:1** (L Rest) / **6.35:1** (L Active) | **4.76:1** (D Rest) | 双主题均满足 WCAG AA >= 4.5:1 |
| **Danger Outlined** | — | `--danger-ink` | **6.43:1** (白底) / **5.86:1** (悬浮浅红底) | **6.45:1** (`#253650` 底) | 双主题远超 WCAG AA 4.5:1 |
| **Default Secondary** | — | `--btn-default-color` | **15.70:1** (`#12233f` / `#ffffff`) | **10.32:1** (`#e4edf9` / `#253650`) | 双主题满足 WCAG AAA |

### 4.5 键盘焦点、`prefers-contrast` 与 `forced-colors`（WCAG 2.1）

1. **键盘焦点（`:focus-visible`）**：
   - 全局统一 `:root .ant-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }`（同时覆盖 `.app-shell` 内外、所有弹层及自定义 `<button>` 控件）。
   - 严禁仅绑定 `:focus` 覆盖背景色或使用 `outline: none` 吞掉键盘焦点环。
2. **高对比度模式（`@media (prefers-contrast: more)`）**：
   - 在 `stripe-design.css` 中将 `--btn-default-border` 强化至 `#6c82a3`（Light）/ `rgba(255, 255, 255, 0.38)`（Dark），`--btn-default-border-hover` 强化至 `#354c6e`（Light）/ `rgba(255, 255, 255, 0.62)`（Dark）。
3. **Windows 强制颜色模式（`@media (forced-colors: active)`）**：
   - 在 `index.css` 中为按钮提供完整系统色回退：
     ```css
     @media (forced-colors: active) {
       .ant-btn:not(.ant-btn-text, .ant-btn-link) {
         border: 1px solid ButtonText;
       }

       .ant-btn-color-primary.ant-btn-variant-solid:not(:disabled, .ant-btn-disabled),
       .ant-btn-color-dangerous.ant-btn-variant-solid:not(:disabled, .ant-btn-disabled),
       .glass-action:not(:disabled),
       .login-submit-button:not(:disabled) {
         background: Highlight;
         color: HighlightText;
         border-color: Highlight;
       }

       .ant-btn:is(:disabled, .ant-btn-disabled),
       .glass-action:disabled,
       .login-submit-button:disabled,
       .login-secondary-button:disabled {
         color: GrayText;
         border-color: GrayText;
       }

       .ant-btn:focus-visible,
       .glass-action:focus-visible,
       .login-submit-button:focus-visible,
       .login-secondary-button:focus-visible {
         outline: 2px solid Highlight;
         outline-offset: 2px;
       }
     }
     ```

---

## 5. AntD 5.29 CSS 优先级工程约定（零 `!important` 指南）

Ant Design 5.29 的 `@ant-design/cssinjs` 在运行时动态插入 `<style>` 标签，其基础选择器使用 `:where(.css-hash)` 包裹，真实优先级如下：

| AntD 内部规则 | 真实优先级 | 推荐全局覆盖写法（`index.css`） | 覆盖优先级 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `.ant-btn` / `.ant-btn-sm` / `.ant-btn-lg` 尺寸 | `(0, 1, 0)` | `html .ant-btn:where(:not(...))` | **`(0, 1, 1)`** | 稳定战胜 AntD，同时向页面自定义修饰类（`.foo.ant-btn`，`(0, 2, 0)`）优雅让步 |
| `.ant-btn.ant-btn-icon-only` 方按钮 | `(0, 2, 0)` | `html .ant-btn.ant-btn-icon-only:where(...)` | **`(0, 2, 1)`** | 稳定战胜 AntD，保持 28/32/40 方正 |
| `.ant-btn.ant-btn-two-chinese-chars > *:not(.anticon)` | `(0, 3, 0)` | `:root .ant-btn.ant-btn-two-chinese-chars > *:not(.anticon)` | **`(0, 4, 0)`** | 全局 100% 归零双汉字宽间距 |
| `.ant-btn-color-{primary\|dangerous}.ant-btn-variant-solid:not(:disabled):not(.ant-btn-disabled):hover` | **`(0, 5, 0)`** | `:root .ant-btn-color-{primary\|dangerous}.ant-btn-variant-solid:not(:disabled):not(.ant-btn-disabled):not(.ant-btn-background-ghost):hover` | **`(0, 7, 0)`** | 修复旧版 `index.css` 在 Modal/Drawer 内 `(0,4,0) < (0,5,0)` 导致悬浮色失效的缺陷 |
| Default 按钮颜色（工作台内） | 由 `appearance.ts` 直接注入 | 工作台内直接由 `appearance.ts` 生效；仅针对 `Layout` 外部（`:root:not(:has(.app-shell))` 与 `.ws-error-boundary`）在 `index.css` 提供同等 Token 兜底 | `(0, 2, 0)` / 外部兜底 | **零特异性冲突**：页面内的 `.ci-date-quick-btn`、`.ci-report-preset-btn`、`.cb-apply-btn`、`.daily-trigger-refresh` 等修饰按钮无需 `!important` 即可自然覆盖 |

---

## 6. 分工与逐文件治理清单

> **严格所有权边界**：每位作者仅修改归属自己列表内的文件，严禁跨界或触碰第 1.3 节列出的并行 Agent 保护文件。

### 6.1 `@btn-foundation`（核心 Token 与全局按钮系统）

| 文件 | 必做变更 |
| :--- | :--- |
| **`frontend/src/stripe-design.css`** | 1. 顶部 `@property` 区块新增 `--action-danger` / `--action-danger-hover` / `--action-danger-active` 注册。<br>2. `:root` 与 `:root[data-workspace-theme="realDark"]` 中补齐第 4.1 节全部 `--btn-*` 尺寸/排版/边框/禁用/Text/Link Token 与 `--control-surface-active`、`--action-danger*` Token。<br>3. `@media (prefers-contrast: more)` 中同步强化 `--btn-default-border` / `--btn-default-border-hover`。<br>4. 更新 `.stripe-btn-primary` / `.stripe-btn-ghost` / `.stripe-btn-info` / `.stripe-btn-neutral` / `.stripe-btn-sm`（原 786–912 行）及 `.ant-btn.stripe-theme`（原 1227–1241 行），全部消费 `--btn-height-md` (32px) / `--btn-height-sm` (28px)、`--btn-px-*`、`--btn-fs-*`、`--btn-radius-*`、`--btn-gap-*`、`--btn-weight-solid`/`--btn-weight-default` 与 `--focus-ring`（自动修复 `DailyReportConfig` / `ModelDetail` / `CommitAnalysisDetail` / `GitHubActivityDetail` 遗留样式）。 |
| **`frontend/src/components/appearance.ts`** | 1. **保持 `token.controlHeight: 36` 与 `token.controlHeightSM: 28` 不变**（保障 `appearance.test.ts` 通过与输入框高度兼容）。<br>2. 在 `workspaceTheme()` 的 `components.Button` 中完整声明：`controlHeight: 32`, `controlHeightSM: 28`, `controlHeightLG: 40`, `paddingInline: 14`, `paddingInlineSM: 10`, `paddingInlineLG: 18`, `contentFontSize: 13`, `contentFontSizeSM: 12`, `contentFontSizeLG: 14`, `onlyIconSize: 15`, `onlyIconSizeSM: 14`, `onlyIconSizeLG: 17`, `iconGap: 6`, `fontWeight: 400`, `borderRadius: 8`, `borderRadiusSM: 6`, `borderRadiusLG: 10`, `primaryShadow: 'var(--action-shadow)'`, `defaultShadow: 'var(--control-shadow)'`, `dangerShadow: 'var(--action-danger-shadow)'`。<br>3. 为 Light 与 `realDark` 均补全 `defaultBg` / `defaultBorderColor` / `defaultColor` / `defaultHover*` / `defaultActive*` / `textHoverBg` / `textText*` / `linkHoverBg`（具体值见第 4.1 节）。<br>4. 保持 `palette` 6 套 `actionColor` 与 `loadingTheme.Button.opacityLoading: 0.92` 不变。 |
| **`frontend/src/components/appearance.test.ts`** | （按需）保持既有 `token.controlHeight === 36` 断言不动，可补充断言验证 `components.Button` 在 Light/Dark 下均正确导出 `controlHeight: 32`、`controlHeightSM: 28`、`controlHeightLG: 40`、`borderRadius: 8`、`borderRadiusSM: 6`、`borderRadiusLG: 10`、`iconGap: 6`。 |
| **`frontend/src/index.css`** | 1. 落地第 3.2 节 `:root .ant-btn.ant-btn-two-chinese-chars` 全局双汉字间距归零。<br>2. 按第 2、4、5 节重构全局 `.ant-btn` 区块（原 448–540 行）：<br>   - `html .ant-btn` 三档尺寸、纯图标方按钮、`a.ant-btn` flex 居中、`.ant-btn-link` 4px 内边距、`.ant-space-compact` 贴合拉伸，排除 `.ant-input-search-button`。<br>   - `:root` 级 Primary Solid（Option A，含 Modal/Drawer/Popconfirm/ErrorBoundary 悬浮与按压修复）、Danger Solid（修复暗色对比度）、Danger Outlined、Danger Text/Link、Text/Link、Disabled（含 `.ant-btn-disabled`）、Loading (`cursor: progress`)、`:focus-visible`、`@media (forced-colors: active)`。<br>   - `:root:not(:has(.app-shell))` 与 `.ws-error-boundary` 下的 Default 按钮 Light/Dark Token 兜底（让 `main.tsx` 顶层 `ErrorBoundary` 无需 inline style 即可完美适配双主题）。<br>   - 保持 `.ant-btn:not(:disabled)` 显式 `transition`（禁止 `transition: all`）。<br>3. 清理 `index.css` 中遗留按钮硬编码：<br>   - 原 153–155 & 1245–1255 行 `.npu-occupancy-range-button` / `.npu-occupancy-refresh-button`：收敛高度至 `var(--btn-height-md)`（32px）、字重至 `var(--btn-weight-solid)`（500），删除重复的 `[data-workspace-theme="realDark"]` 与 `!important` 规则，保留 `min-width: 132px; text-align: center;`。<br>   - 原 624–635 行 `.ci-time-range-presets .ant-btn`：改为 `height: var(--btn-height-md); border-radius: var(--btn-radius-md);`，删除 `font-weight: 600` 与冗余 `.ant-btn-primary` 规则。<br>   - 原 661–671 行 `.job-history-workspace .ant-btn-primary`：删除整段冗余覆写与 `!important`（全局 Primary 规则已完全覆盖）。 |
| **`frontend/src/components/Modal.css`** | 删除原 46–64 行中 `.stripe-modal .ant-modal-footer .ant-btn` 的 `font-weight: var(--weight-regular)` 强制降权以及冗余的 `.ant-btn-primary` 背景/悬浮覆写，让弹窗底部按钮完整继承全局 32px / Primary 500 / Default 400 / Option A 状态。 |
| **`frontend/src/components/GlassAction.css`** | 全面对齐 `md` Primary Token：`height: var(--btn-height-md)` (32px)、`padding-inline: var(--btn-px-md)` (14px)、`gap: var(--btn-gap-md)` (6px)、`border: 1px solid var(--action-blue)`、`border-radius: var(--btn-radius-md)` (8px)、`font: var(--btn-weight-solid) var(--btn-fs-md)/var(--btn-lh-md) var(--font-primary)` (500, 13px)；悬浮/按压同步 `border-color` 与 `box-shadow: none`；区分 `[aria-busy="true"]` (`opacity: 0.88; cursor: wait`) 与普通 `:disabled` (`--btn-disabled-*`)。 |
| **`frontend/src/components/AppearanceSettings.css`** | 原 1–6 行 `.appearance-control .appearance-button.ant-btn` 由 `36px × 36px` / `font-size: 17px` 对齐为标准 `md` 方按钮：`width: var(--btn-height-md); height: var(--btn-height-md); border-radius: var(--btn-radius-md); font-size: var(--btn-only-icon-md);`。 |
| **`frontend/src/pages/Login.css`** | 1. `.login-card` 的 `--control-height` 统一为 `var(--btn-height-lg, 40px)`，与 `lg` 认证档位完全一致。<br>2. `.login-submit-button` 对齐 `lg` Primary：`padding-inline: var(--btn-px-lg, 18px)`、`gap: var(--btn-gap-lg, 8px)`、`border: 1px solid var(--action-blue)`、`border-radius: var(--btn-radius-lg, 10px)`、`font-size: var(--btn-fs-lg, 14px)`、`font-weight: var(--btn-weight-solid, 500)`（原 600）；悬浮/按压同步边框与 `box-shadow: none`；`:disabled` 使用 `opacity: 0.88`。<br>3. `.login-secondary-button` 对齐 `lg` Default：`padding-inline: var(--btn-px-lg, 18px)`、`gap: var(--btn-gap-lg, 8px)`、`border-color: var(--btn-default-border, var(--control-border))`、`border-radius: var(--btn-radius-lg, 10px)`、`font-size: var(--btn-fs-lg, 14px)`、`font-weight: var(--btn-weight-default, 400)`、悬浮/按压使用 `--control-surface-hover` / `--control-surface-active` 与 `--btn-default-border-*`。 |
| **`frontend/src/components/common.css`** | 核查无冲突 `.ant-btn` 覆写及 CSS 红线，保持 `.ws-toolbar-info-trigger` 与 `.stripe-page-header > .stripe-btn-ghost:first-child` 布局间距不变。 |

---

### 6.2 `@btn-delivery`（Delivery 与 CI 模块按钮治理）

| 文件 | 必做变更 |
| :--- | :--- |
| **`frontend/src/pages/CIBoard.css`** | 1. **删除原 429–432 行** `.ci-board-page .ant-btn, body.ci-board-theme :is(.ant-drawer, .ant-modal, .ant-popover) .ant-btn { font-size: 13px; }`（它破坏了全页与弹层内 `sm` 12px / `lg` 14px 字号阶梯）。<br>2. 原 169 行 `.ci-date-range-picker.ant-picker` 与原 192 行 `.ci-date-quick-btn.ant-btn`：高度由非标 `30px` 统一对齐为 **`height: var(--btn-height-sm)`（28px）**，与同排 `size="small"` 刷新主按钮和 `InputNumber`（28px）完全齐平；`.ci-date-quick-btn` 保留 `border-radius: var(--radius-pill)`、`padding-inline: 12px`、`font-size: var(--btn-fs-sm)`，静息态改用 `background: var(--control-surface); border-color: var(--btn-default-border);`，选中态 `.is-active` 保持 `background: var(--action-blue); border-color: var(--action-blue); color: var(--on-accent); box-shadow: var(--action-shadow); font-weight: var(--btn-weight-solid);`（同步清理原 1680–1688 行 `realDark` 静息背景冗余）。<br>3. 原 643–662 & 1740–1754 行 `.ci-report-preset-btn.ant-btn-default`：静息态对齐 `var(--control-surface)` 与 `var(--btn-default-border)`，选中态 `.is-active` 保持品牌浅底（Light `--brand-50` / Dark `--brand-100`）+ `font-weight: var(--btn-weight-solid)`。<br>4. 原 1446–1451 行 `.ci-branch-wf-actions .ant-btn-sm, .ci-branch-wf-history-actions .ant-btn-sm`：移除非标 `height: 24px`，继承标准 `sm`（28px），保留紧凑 `padding-inline: 8px`（排除 `.ant-btn-icon-only` 以保持方按钮）。 |
| **`frontend/src/pages/daily-pipeline/cases/DailyCases.css`** | 1. 原 28–41 行 `.daily-cases-actions .ant-btn`：全面改用标准 `sm` Token（`height: var(--btn-height-sm)`, `padding-inline: var(--btn-px-sm)`, `gap: var(--btn-gap-sm)`, `border-radius: var(--btn-radius-sm)`, `font-size: var(--btn-fs-sm)`, `line-height: var(--btn-lh-sm)`；`.anticon { font-size: var(--btn-icon-sm); }`），**移除 `font-weight: 400` 与 `box-shadow: none`**，恢复主按钮/危险按钮的 500 字重与投影。<br>2. 原 65–75 行 `.daily-cases-pro-table .ant-pro-query-filter`：从第 65 行选择器中移除 `.ant-btn`，并**删除原 72–75 行** `.ant-btn { font-weight: 400; box-shadow: none; }`，让筛选条「查询」「重置」按钮完整继承 `md` 规范；**保留**原 78–107 行筛选栏弹性布局。 |
| **`frontend/src/pages/daily-pipeline/cases/DailyCasePage.tsx`** | 移除 `ConfigProvider` 内的 `Button: { fontWeight: 400, primaryShadow: 'none' }`（原第 26 行），保留 `token: { controlHeight: 32, fontSize: 13 }` 与 `Select` 密度配置。 |
| **`frontend/src/pages/daily-pipeline/trigger/Trigger.css`** | 1. 原 37–62 & 211–228 行 `.daily-trigger-refresh` / `.daily-trigger-test`：静息背景统一改为 `var(--control-surface)`（消除暗色重复声明），文本色改用 Ink 层（刷新按钮 `var(--brand-text)`，测试按钮 **`var(--success-ink)`** 以修复原 `--status-success` 3.41:1 未达 WCAG AA 4.5:1 的缺陷），悬浮底色使用 `var(--brand-50)` / `var(--success-surface)`（Dark 刷新悬浮使用 `var(--brand-100)`，测试悬浮使用 `var(--success-surface)`），确保全部使用 `color-mix(in oklab, ...)`。<br>2. 原 140–146 行 `.daily-trigger-history-link.ant-btn`：保留 `height: auto; padding: 0;`，消费 `var(--brand-text)`、`var(--btn-fs-md)`、`var(--btn-weight-text)`。 |
| **`frontend/src/pages/daily-pipeline/collection/Collection.css`** | 1. 从原第 19 行选择器列表中移除 `.daily-collection-table .ant-btn`（避免把 QueryFilter 主按钮压成 `font-weight: 400` 或破坏 `sm` 字号）。<br>2. 原 34–39 行 `.daily-collection-link.ant-btn`：保留 `height: auto; padding: 0;`，改用 `var(--btn-fs-md)` 与 `var(--btn-weight-text)`。 |
| **`frontend/src/pages/daily-pipeline/processing-progress/ProcessingProgress.css`** | 1. 从原第 402 行选择器列表中移除 `.daily-processing-stage-drawer .ant-btn`，并**删除原 409–411 行** `.daily-processing-stage-drawer .ant-btn-primary { color: #fff; }` 补丁。<br>2. 原 299 行 `.daily-analysis-expand-btn.ant-btn-link` 对齐 `font-size: var(--btn-fs-sm)`，保留 `height: auto; padding: 0;` 与原 221 行 `.daily-agent-activity > .ant-btn-link`。 |
| **`frontend/src/pages/daily-pipeline/shared/DailyTableRefresh.css`** | 原 52–55 行 `.daily-table-refresh-action .daily-table-refresh-button.ant-btn`：将非标 `30px × 30px` 对齐为标准 `sm` 方按钮（`width: var(--btn-height-sm); min-width: var(--btn-height-sm); height: var(--btn-height-sm); border-radius: var(--btn-radius-sm);`），悬浮态补充 `background: var(--btn-text-hover-bg); color: var(--brand-text);`，保持 `.daily-table-pagination-total` 分页条对齐不变。 |
| **`frontend/src/pages/Main2MainBugfix/index.css`** | 1. **修复红线违规（原 116–117 行）**：将 `.bf-page [data-tone]` 中的两处 `color-mix(in srgb, ...)` 全部改为 `color-mix(in oklab, ...)`。<br>2. 为 `.bf-tiles button:focus-visible` 补充 `outline: 2px solid var(--focus-ring); outline-offset: 2px;`。<br>3. 原 369–372 & 435–438 行窄屏 `.bf-actions .ant-btn`：消费 `var(--btn-px-sm)`、`var(--btn-gap-sm)`、`var(--btn-fs-sm)`，不覆盖高度/圆角/字重。 |
| **`frontend/src/pages/ContributorBoard.css`** | 1. 原 309 行 `.cb-sort-btn--active.ant-btn`：补充 `background: var(--brand-50); font-weight: var(--btn-weight-solid);` 及 `realDark` 浅底 `var(--brand-100)`。<br>2. 原 497–507 行 `.cb-accent-soft-btn.ant-btn` 与原 563–574 行 `.cb-apply-btn`：补齐 `:active` 状态与 `[data-workspace-theme="realDark"]` 适配（`background: var(--brand-100); border-color: var(--accent-hover-border);`，悬浮 `var(--brand-200)`），消费 `var(--btn-weight-solid)`。<br>3. 删除原 557–561 行 `.cb-version-actions .ant-btn` 重复 `transition`；原 576–588 行 `.cb-version-actions .ant-btn-link` 圆角改为 `var(--btn-radius-sm)`、悬浮底色改用 `var(--btn-link-hover-bg)`。<br>4. 为原 785–835 行 `.cb-cron-preset` / `.cb-cron-weekday` 补充 `:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }` 及 `realDark` 选中底色 `var(--brand-100)`。 |

---

### 6.3 `@btn-workspace`（Quality、Ops、Release 与 Admin 按钮治理）

| 文件 | 必做变更 |
| :--- | :--- |
| **`frontend/src/components/ErrorBoundary.tsx`** | 1. 为外层错误容器 `<div>` 增加 `className="ws-error-boundary"`（确保在 `main.tsx` 顶层崩溃、未挂载 `Layout` 时也能命中 `index.css` 的双主题默认按钮与主按钮兜底）。<br>2. `<Button type="primary" autoInsertSpace={false} onClick={this.handleReset}>重试</Button>`（显式 `autoInsertSpace={false}` 双重保险 + 全局 CSS 归零，消除「重 试」宽间距）。<br>3. **移除**两个「返回首页」按钮（`onGoHome` 分支与 `href={resolvedHomeHref}` 分支）上写死的 inline `style={{ color, background, borderColor }}`，使其自然继承统一 `md`（32px）Default 次按钮样式、完整悬浮/按压/焦点环与 Light + `realDark` 一致性。 |
| **`frontend/src/pages/NpuQueueDemand.css`** | 1. **移除原 272–284 行及 1297 行** `.npu-demand-task-toolbar .npu-demand-toolbar-actions > .ant-btn` 对静息 `border`/`color`/`background`/`box-shadow` 与悬浮态的强行覆写（原规则在暗色下错用卡片底 `--surface-raised` 与重阴影 `--shadow-card`），直接继承全局 Default/Primary 规范。<br>2. 原 351–359 & 1298–1302 行 `.npu-demand-timeline-nav .ant-btn`：保持胶囊内透明图标按钮形态，显式对齐 `width: var(--btn-height-sm); min-width: var(--btn-height-sm); height: var(--btn-height-sm); border-radius: var(--radius-pill); background: transparent; border-color: transparent; box-shadow: none;`，悬浮态 Light `var(--brand-50)` / Dark `var(--brand-100)`。<br>3. 原 740–764 行 `.npu-demand-pool-expand`：由非标 `30px × 30px` 对齐为 `var(--btn-height-sm)`（28×28px）、`var(--btn-radius-sm)`（6px），焦点环改用 `var(--focus-ring)`。 |
| **`frontend/src/components/release/ThirdPartyTab.css`** | 1. 保留原 230–245 行表格紧凑按钮内边距修饰（`.tp-action-btn`、`.tp-danger-action-btn`、`.tp-link-btn`、`.tp-inline-link-btn`）。<br>2. 为 `.tp-action-btn.ant-btn-text:hover:not(:disabled)` 补充 `color: var(--brand-text); background: var(--btn-link-hover-bg);`，确保 Light & `realDark` 一致；确认 `.tp-danger-action-btn` 继承全局 Danger Text 规范。 |
| **`frontend/src/pages/ProjectBoardConfig.css`** | 原 72–92 行 `.pbc-feature-toggle.ant-btn`：对齐 `min-width: var(--btn-height-sm); height: var(--btn-height-sm); padding-inline: 6px; border-radius: var(--btn-radius-sm);`，悬浮背景改用 `var(--btn-text-hover-bg)`，删除重复的 `transition` 声明（已由全局 `.ant-btn:not(:disabled)` 统一管理）。 |
| **`frontend/src/pages/UserManagement.css`** | 无冲突 `.ant-btn` 覆写。将原 189、275 行 `.um-user-link:focus-visible` / `.um-perm-trigger:focus-visible` 的焦点色统一为 `var(--focus-ring)`，并删除原 825–828 行冗余暗色 `outline-color` 覆写；`.um-row-actions` 保持 `gap: 4px`。 |
| **`frontend/src/pages/FeedbackManagement.css`** | 原 28–56 & 318–326 行 `.fbm-pill`：高度由非标 `30px` 收敛为 **`var(--btn-height-sm)`（28px）**，移除不存在的 `--brand-300` 与硬编码色值，改用 `background: var(--control-surface); border-color: var(--btn-default-border); font-size: var(--btn-fs-sm);`；激活态 `.fbm-pill--active` 使用 `background: var(--brand-50); border-color: var(--brand-500); color: var(--brand-text); font-weight: var(--btn-weight-solid);`（Dark 为 `background: var(--brand-100); border-color: var(--brand-500);`）；补充 `@media (forced-colors: active)` 下 `.fbm-pill--active` 的 `outline: 2px solid Highlight;`。 |
| **`frontend/src/pages/AccountSettings.css`** | 原 17–36 行 `.acct-back-button.ant-btn`：消费 `height: var(--btn-height-md); border-radius: var(--btn-radius-md); font-size: var(--btn-fs-md); font-weight: var(--btn-weight-text);`，悬浮/按压分别使用 `var(--btn-text-hover-bg)` / `var(--btn-text-active-bg)`，移除重复的 `:focus-visible` 声明（全局已统一覆盖）。 |
| **`frontend/src/pages/GitHubOperations.css`** | 已核查：无任何冲突 `.ant-btn` 覆写，无需改动。 |
| **`frontend/src/pages/DailyReportConfig.tsx.css`** | **注意实际文件名为 `DailyReportConfig.tsx.css`**（无 `DailyReportConfig.css`）。已核查：原 507、533 行仅为移动端 `@media (max-width: 760px)` 下的 `width: 100%` 布局规则，无冲突覆写，无需改动（该页 `stripe-btn-primary` 将随 `stripe-design.css` 自动对齐）。 |

---

## 7. 验收清单（供 `@btn-verifier` 核查）

1. **零越界**：`git diff --name-only` 中不包含任何第 1.3 节列出的并行 Agent 保护文件。
2. **三档尺寸统一**：全站按钮仅存在 `28px (sm)` / `32px (md)` / `40px (lg)` 三档（`<Input.Search>` 与 `<Space.Compact>` 贴合输入框特例按第 2.2 节对齐），无 `24px` / `30px` / `36px` / `46px` 遗留孤岛高度。
3. **字重与中文排版**：Primary / Danger / Active Pill 为 `500`，Default / Text / Link 为 `400`；双汉字按钮（「重试」「保存」「取消」「查询」等）无宽间距裂隙；`ErrorBoundary`「重试」与「返回首页」等高齐平且支持双主题。
4. **视觉与 CSS 红线**：零主按钮渐变/内发光高光、零 `color-mix(in srgb, ...)`、零中性 `oklch`、零 `backdrop-filter`、零 `transition: all`。
5. **可访问性与测试**：Light / `realDark` / 6 套 Ascend 主题 / `prefers-contrast: more` / `forced-colors: active` / `:focus-visible` 完备；改动涉及的 TS/TSX 通过 `eslint --max-warnings 0`，相关 Vitest 套件（含 `appearance.test.ts`、`dailyTableRefresh.test.tsx` 等）全部通过。
