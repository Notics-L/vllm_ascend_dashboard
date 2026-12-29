# 数据可视化设计规范（Data Visualization Specification）

> 本规范定义 vLLM Ascend Dashboard 的统一数据可视化视觉语法、选型标准、反模式禁令清单、零新增依赖组件底座与色彩/可访问性落地约束。
> 所有页面新增或改造图表必须复用本规范定义的 **6 个共享 SVG/CSS 微原语**（`frontend/src/components/charts/primitives/`）与 **统一 ECharts 5.6 包装器**（`frontend/src/components/charts/EChartBox.tsx`），并严格遵循 [看板色彩设计规范](color-design-spec.md)。

---

## 1. 权威行业基准与感知科学依据

本规范以生产级工程观测面板与公开设计系统规范为基准，避免主观审美与花哨装饰：

| 维度 | 参考标杆系统 | 本项目落地的硬性规则 |
| :--- | :--- | :--- |
| **选型与几何微工艺** | **IBM Carbon**（Proportional Meter / Complex Matrix）、**Adobe Spectrum S2**（Bar / Donut / Rounding）、**AntV / G2**、**PatternFly**、**GitHub Primer**、**Shopify Polaris** | • 局部占比条高度 `20–24px`（非细条），重要序列居左基线；<br>• 仅外边缘 `2px`（分段条 `4px`）圆角，内基线保持方正；相邻色块强制 `2px` 表面间隙；<br>• 堆叠层数 `≤ 5`、环图切片 `≤ 5–6`、Treemap 层级 `≤ 2`、Sankey 列数 `≤ 5–6`；小于 `12%` 的分段不打印内嵌百分比文字；<br>• 遵循 Cleveland & McGill（1984）与 Kosara & Skau（2016）感知精度序：**位置 > 长度 > 角度/面积**。 |
| **研发流水线与流量** | **Linear Insights**、**GitHub Actions Metrics**、**Buildkite**、**CircleCI**、**Vercel Observability** | • 严格分离 **在途存量（Active WIP Stock）** 与 **历史终态流量（Terminal Flow）**；<br>• 将排队等待耗时与实际执行耗时分离展示；<br>• 指标卡内嵌去坐标轴迷你 Sparkline（带末端锚点与参考虚线），所有数字强制 `tabular-nums`。 |
| **耗时与构建分布** | **Honeycomb**（BubbleUp / Event Distribution）、**Datadog**（Distribution / Percentiles / Heatmap） | • “平均值会撒谎”：单条均值线会掩盖热缓存 vs 冷重建、秒级 Lint 失败 vs 超时挂起的双峰分布；<br>• `20–400` 次运行采用 **Beeswarm / 时间抖动散点 + 日 P50/P90 Whisker**，趋势概览采用 **P50–P90–Peak 分位带**，`> 350` 次自动切换时间×耗时热力图。 |
| **多节点算力集群** | **Datadog**（Host Map / GPU Monitoring）、**Grafana**（Heatmap / State Timeline / DCGM）、**Stephen Few**（Bullet Graph Spec） | • 节点快照采用 **集群分组矩形瓦片图**（完整保留 Ascend 长节点名），趋势采用 **P10–P90 集群包络带 + 极值节点固定**；<br>• 容量压力使用 Stephen Few **Bullet Graph**，允许超载/排队需求以斜纹昇腾红 **突破 100% 容量线** 呈现。 |
| **质量评分与兼容矩阵** | **SonarQube**（Quality Gates）、**Codecov**（Sunburst → Treemap）、**Playwright / Allure**、**IBM Carbon** | • 质量门禁使用 **紧凑 220° Score Arc + 加权阈值条** 替代多轴雷达与大表盘；<br>• 代码风险热点使用 **Squarified Treemap**（面积=代码量/变更量，颜色=复杂度/缺陷率）；<br>• 兼容矩阵使用 **14px 几何双编码 SVG 符号 + 行列覆盖率微条 + 十字准星 + 4px 琥珀脚注折角**。 |
| **无障碍与对比度** | **WCAG 2.1 SC 1.4.1（非纯色表达）**、**SC 1.4.3（正文 ≥ 4.5:1）**、**SC 1.4.11（非文本图形 ≥ 3.0:1）** | • 禁止仅靠颜色区分状态，必须叠加几何形状、斜纹 `decal`/填充图案或文字标签；<br>• 全面支持 `Light`、`realDark` 与 `@media (forced-colors: active)` 高对比度模式。 |

---

## 2. 反模式禁令清单（Anti-Pattern Kill List）

以下模式在评审与重构中 **明令禁止**，发现必须替换为对应标准范式：

| 禁用反模式 | 典型失效原因 | 强制替代方案 |
| :--- | :--- | :--- |
| **混装在途 WIP 与历史终态的窄条 / 同心 Sunburst** | 存量（如当前 1,438 个开启 PR）与累计流量（如 365 天 10,000+ 已完结 PR）量纲冲突；极小分段（`1 / 1438 = 0.07%`）在极坐标下退化为 `0.25°` 不可见细丝，强行设 `minAngle` 会造成数十倍视觉失真。 | 存量与终态物理分区；在途分布使用 **Proportional Bento Mosaic / ECharts Sankey / `SegmentedRatioBar`**，`< 2%` 尾部分段收纳入可交互微芯片栏。 |
| **5 轴 / 6 轴雷达图（Spider / Radar Chart）** | 任意调换坐标轴排列顺序即可大幅改变多边形面积（形状偏置），无法快速横向比较指标权重与目标门禁。 | **`ScoreArcStrip`**（220° 细弧 + 带权重与 `60/80` 门禁刻度的 `BulletTrack` 列表）。 |
| **巨型汽车速度表盘（Speedometer Gauge）** | 占用 ~260–300px 高度仅表达 1 个标量，且易出现 `[0.4, 0.6, 1.0]` 色带与 `60/80` 业务规则冲突的隐性缺陷。 | **`ScoreArcStrip`**（112–140px 紧凑细弧，刻度直接绑定 `thresholds`）。 |
| **OS 原生 Unicode Emoji 状态矩阵（`✅✓⚠️❌`）** | Windows / macOS / Linux 渲染样式、基线与尺寸极不一致，暗色模式下荧光刺眼，且无法表达“已验证 vs 支持”或“附带脚注”等层次。 | **`GeometricStatusGlyph`**（14px 统一几何 SVG 符号 + 4px 琥珀脚注折角）。 |
| **多节点意大利面折线图（Multi-Node Spaghetti Lines）** | 超过 5 条同色系或高饱和折线叠绘时迅速退化为噪声团，无法识别集群整体中位趋势与离群热点。 | **Fleet Envelope Fan**（`P10–P90` 半透明包络带 + 中位主线 + 自动固定最热/最冷节点 & 点击钉选）。 |
| **错误吞吐率公式 `out / (in + out)`** | 将流入与流出相加作为分母（例如合入 587 / 新增 1,171 被算成 `33%` 并渲染为绿色健康条），严重误导排积压判断。 | 使用真实 **吞吐比 `merged / opened`** 与 **净增 `opened - merged`**（净增 `> 0` 标 `--danger-ink`，消化标 `--success-ink`），配 `InlineSparkline` 双线对比。 |
| **倒序 / 倒置 Y 轴柱状图（Inverted `yAxis` Bars）** | 条形图未按关键指标降序或将 Top 1 放在底部，违背从上至下扫描习惯，导致首要瓶颈落出首屏。 | 水平条形图强制 `yAxis.inverse: true`（按数值降序排列，Top 1 居顶）或改用 **Connected Dumbbell / Diverging `%Δ` Bar**。 |
| **均值单线隐藏分布 / 3D 饼图 / 六边形主机图 / 2D KDE 等高线** | 均值隐藏双峰与超时尖刺；3D 透视扭曲数值；六边形截断 Ascend 长节点名；2D KDE 遮挡可点击个体。 | Beeswarm + 分位带；矩形集群瓦片图；四象限散点 + 中位十字线 + 边缘直方图。 |

### 2.1 页面视觉节奏与防单调规则（Visual Rhythm & Anti-Monotony）

为避免过度教条导致的“满屏横条化”视觉疲劳，单页排布须同时遵守以下 4 条约束：

1. **相邻模块异构节奏**：同一页内避免 3 个及以上相邻卡片全部使用水平条形图；按数据语义匹配不同几何形态——时间序列用柱/折线，**2–6 类整体构成允许使用细环 Donut**（`radius: ['62%', '84%']`、`padAngle: 2`、中心总计 KPI + 右侧对齐数值表，超出 5 类自动收拢为「其他」保持 `≤ 6` 片），少项维度对比用结构化瓦片卡或垂直堆叠柱，按时间序排列的近次耗时用 **垂直棒棒糖图 + 水平均值/P50 标线**；水平条形图专用于长标签或多类别（`> 6` 项）排行。
2. **严禁单卡双重编码**：禁止在同一张卡片内把 `SegmentedRatioBar` 与表达完全相同数据的水平条形图/进度条上下重复堆叠。
3. **坐标轴与参考线可读性**：禁止将 10+ 位原始数字 ID（如 GitHub Run ID）直接放上 Y 轴（须格式化为可读时间戳 `MM-DD / HH:mm`，完整 ID 放入 Tooltip）；参考线标签须水平排版并避开柱体与坐标轴，避免竖排压字或截断。
4. **保留已达成共识的业务视图**：对于已有明确业务习惯或管理层评审定稿的核心图表（如 CI 综合报告中的 `Workflow Duration` Runs/Overview 视图），保留既有交互与视觉结构，仅同步统一主题色板并清除冗余文案。

---

## 3. 10 类图表选型标准表（Chart Selection Standard）

| # | 业务分析问题 | 标准可视化模式 | 推荐组件 / 模板 | 关键约束与红线 |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **综合得分与多维门禁拆解**（质量分、AI 可信度、代码健康度） | 220° 紧凑得分弧 + 加权水平门禁条 | `<ScoreArcStrip />` | 禁用雷达图与大仪表盘；必显权重与 `[60, 80]` 刻度。 |
| **2** | **单指标目标达成 / 容量与队列超载**（合并率、NPU 池占用 + 排队） | Stephen Few 子弹轨 + 超载斜纹帽 | `<BulletTrack />` | 目标值用突出竖线标定；`>100%` 排队需求溢出至斜纹昇腾红区。 |
| **3** | **表格行内耗时/指标区间比较**（Job / Workflow / Node 最小-中位-最大） | 共享域内联范围须线 | `<RangeWhisker />` | 同列所有行必须共享同一 `domainMin` / `domainMax`，禁止各自归一化。 |
| **4** | **特性兼容 / 硬件支持 / E2E 覆盖矩阵** | 几何双编码符号矩阵 + 边际覆盖条 | `<GeometricStatusGlyph />` | 零 OS Emoji；`count = 0` 缺口必须显式保留并渲染 `untested` 虚线圈。 |
| **5** | **单一量纲占比与结构拆分**（活跃 PR 阶段、用例结果分布） | 20–24px Carbon 分段比例条 / Bento Mosaic | `<SegmentedRatioBar />` | 严禁混入 `value <= 0` 分段；`2px` 表面间隙；`< 12%` 隐藏内嵌文字。 |
| **6** | **KPI 卡片附带短周期走势对比**（积压变化、流入 vs 流出） | 去坐标轴内联迷你走势图 | `<InlineSparkline />` | 主线 + 可选对比虚线共享 Y 轴域；保留末端锚点与极淡渐变底。 |
| **7** | **多阶段流转或大面积层级热点**（PR 流水线、代码模块风险） | Sankey 流向图 / Squarified Treemap | `EChartBox`（模板 1） | Sankey `≤ 5–6` 列；Treemap `≤ 2` 层，边框统一 `2px/1px p.surface`。 |
| **8** | **构建与执行耗时分布及双峰诊断**（CI Build、Nightly 耗时） | Beeswarm 散点 + 日 P50/P90 须线 / 分位带 | `EChartBox`（模板 2） | 通过 `●` 绿 / 失败 `◆` 红；`> 350` 点自动切热力图；同步底部失败计数轨。 |
| **9** | **多节点集群负载趋势与离群探测**（NPU 集群监控） | `P10–P90` 集群包络带 + 极值钉选 | `EChartBox`（模板 3） | 禁止绘制 >5 条无区分折线；默认仅凸显中位线与最高/最低离群节点。 |
| **10** | **版本/模型对比与时间密度分布**（发布对比、贡献日历、队列热力） | 哑铃图 / 极性发散 `%Δ` 条 / 5 阶 `oklab` 热力图 | `EChartBox`（模板 4 & 5） | 极性区分“越高越好”与“越低越好”；低覆盖格子叠加 ECharts 原生 `decal` 斜纹。 |

---

## 4. 共享可视化底座（Zero-New-Dependency Architecture）

本项目不引入任何新第三方图表库，统一基于 **原生 React + SVG/CSS** 与已安装的 **ECharts 5.6** 构建。

### 4.1 6 个共享 SVG/CSS 微原语（`frontend/src/components/charts/primitives`）

统一从 `@/components/charts/primitives`（或相对路径 `components/charts/primitives`）导入：

| 原语 | 核心 Props 签名 | 职责与视觉规范 |
| :--- | :--- | :--- |
| **`ScoreArcStrip`** | `{ score: number \| null; max?: number; size?: number; subtitle?: string; grade?: string; delta?: string; thresholds?: [number, number]; items?: ScoreArcItem[]; layout?: 'horizontal' \| 'vertical'; ariaLabel?: string }` | 220° 细弧（默认 `size=124`，刻度默认 `[60, 80]`）+ 可选加权/目标 `BulletTrack` 拆解行；自适应水平 Bento 与垂直紧凑堆叠。 |
| **`BulletTrack`** | `{ value: number; max?: number; target?: number; ticks?: number[]; overhang?: number; overhangLabel?: string; tone?: 'brand' \| 'success' \| 'warning' \| 'danger' \| 'info' \| 'merged' \| 'auto'; height?: number; label?: string; ariaLabel?: string }` | Stephen Few 子弹轨；支持显式 `overhang` 或 `value > max` 自动溢出，渲染 `100%` 容量竖线与斜纹昇腾红超载帽。 |
| **`RangeWhisker`** | `{ min: number; mid: number; max: number; domainMin?: number; domainMax?: number; format?: (v: number) => string; tone?: 'brand' \| 'success' \| 'warning' \| 'danger'; width?: number; showLabels?: boolean; ariaLabel?: string }` | 表格与卡片内联 `[min ──●mid── max]` SVG 须线，自带表面描边中心锚点与 `tabular-nums` 标签，自动容错乱序与零跨度输入。 |
| **`GeometricStatusGlyph`** | `{ status: 'verified' \| 'supported' \| 'partial' \| 'experimental' \| 'unsupported' \| 'conflict' \| 'untested' \| 'empty'; hasNote?: boolean; label?: string; size?: number; ariaLabel?: string }` | 8 态 14px 几何双编码 SVG 符号（外环盾勾/实心勾/半圆/菱形/叉圆/冲突三角/虚线空圆/短横），`hasNote` 渲染右上角 `4px` 琥珀折角。 |
| **`SegmentedRatioBar`** | `{ segments: SegmentedRatioSegment[]; height?: number; minSlicePx?: number; inlineLabelMinPct?: number; activeKey?: string \| null; onHover?: (key: string \| null) => void; onSelect?: (key: string) => void; ariaLabel?: string }` | Carbon 风格 `22px` 比例分段条；严格过滤 `value <= 0`，强制 `2px` 表面间隙与 `4px` 外圆角，自动计算明暗对比前景色，悬浮/受控高亮时其余项淡化至 `0.25`。 |
| **`InlineSparkline`** | `{ values: number[]; compareValues?: number[]; tone?: 'brand' \| 'success' \| 'warning' \| 'danger' \| 'info'; width?: number; height?: number; filled?: boolean; showEndDot?: boolean; ariaLabel?: string }` | 去轴线迷你趋势线（默认 `76×26`）；主线与 `compareValues` 虚线严格共享 Y 域，基于 `useId()` 生成唯一渐变 ID，空/单点/平坦数据零 `NaN`。 |

### 4.2 统一 ECharts 5.6 包装器（`frontend/src/components/charts/EChartBox.tsx`）

所有新写或迁移的 ECharts 图表统一通过 `<EChartBox />` 挂载，禁止在业务组件内重复手写 `echarts.init` + `window.addEventListener('resize')` 样板：

```tsx
import { EChartBox } from '@/components/charts/EChartBox'
import { useChartPalette } from '@/utils/chartPalette'
```

- **Prop 签名**：`{ option: EChartsOption; height?: number | string; className?: string; style?: CSSProperties; onEvents?: Record<string, (params: unknown) => void>; ariaLabel?: string; onChartReady?: (instance: ECharts | null) => void }`
- **生命周期红线**：
  1. **绝不在 `option` 变化时 `dispose` 重建实例**，统一调用 `instance.setOption(option, { notMerge: true, lazyUpdate: true })`；
  2. 通过 **`requestAnimationFrame` 防抖的 `ResizeObserver`** 监听容器尺寸变化，自动忽略隐藏 Tab 内的 `0×0` 尺寸并在切回可见时即时重绘；
  3. 事件监听经由 ref 转发，避免闭包陈旧且不引起实例重建；卸载时干净 `dispose()`。

### 4.3 5 套标准化 ECharts 5.6 模板

业务页通过组合 `useChartPalette()`（或 `useChartTheme()`）与 `<EChartBox />` 实现以下 5 类标准图表模板：

1. **Flow / Area Composition（流向与面积构成）**
   - **Sankey**（`type: 'sankey'`, `layoutIterations: 0`, `nodeWidth: 10`, `nodeGap: 14`, `emphasis: { focus: 'adjacency' }`）：用于清晰的多阶段分流视图。
   - **Squarified Treemap**（`type: 'treemap'`, 最多 2 层，外框 `2px` / 内框 `1px` `p.surface`，面包屑下钻）：用于代码热点与风险体量分布。
2. **Distribution（耗时分布与分位带）**
   - **Beeswarm / Time-Jittered Strip + Daily P50/P90 Whisker**（`scatter` + `custom` 须线）：成功点 `●`（`p.success`）、失败点 `◆`（`p.danger` + `1px p.surface` 描边）。
   - **Quantile Fan**（堆叠透明基座 + `P50–P90` / `P90–Peak` 半透明带 + `P50` 主线），配合底部 36px 失败计数副轨并通过 `axisPointer.link` 联动。
3. **Fleet Envelope（集群包络带）**
   - `P10–P90` 集群包络带（`p.brandSoft` 填充）+ 集群中位主线（`p.brand`）+ 最多 2 条自动钉选极值节点线（最热 `--danger-fill`、最冷 `--info-fill`）+ 点击图例/瓦片临时钉选。
4. **Comparison（双版本与基线对比）**
   - **Connected Dumbbell**（`custom` 连线 + 双 `scatter` 端点：`○ 基线 ──▶ ● 目标`，按指标极性着色改善/退化）。
   - **Diverging `%Δ` Bar**（零轴居中水平条形图，左侧退化 `--danger-fill`、右侧改善 `--success-fill`，零轴以 `p.axis` 实线突出）。
5. **Density & Time Matrix（时间与密度热力矩阵）**
   - **5 阶 `oklab` 连续色阶**（由 `--surface-subtle` 平滑混合至 `--brand-600`，严禁暗色模式亮度倒置）。
   - 覆盖率不足（如 `< 50%` 采样）单元格必须启用 ECharts 5.6 原生 `itemStyle.decal` 斜纹纹理以区分“真实低负载”与“采样缺口”。

---

## 5. Ascend Tech 色彩与 CSS 微工艺整合约束

与 [看板色彩设计规范](color-design-spec.md) 保持单一数据源一致：

1. **双 Hook 分类色板严格对齐**
   `frontend/src/utils/chartPalette.ts`（`useChartPalette()`）与 `frontend/src/components/charts/chartTheme.ts`（`useChartTheme()`）共享 Ascend Tech 有序分类色板与中性色：
   - **Light**：`['#1668dc', '#0d9488', '#4f6bed', '#d97b00', '#e02e3d', '#1496e6', '#64748b']`，`neutral: '#64748b'`
   - **Dark (`realDark`)**：`['#5da0ff', '#2dd4bf', '#7c9bff', '#fbbf24', '#fb6473', '#38bdf8', '#94a3b8']`，`neutral: '#94a3b8'`
2. **三层语义与 KPI 克制**
   - 图形填充与大字读数消费 **Fill 层**（`--*-fill`，≥ 3.0:1）；12–14px 标签、徽章与表头消费 **Ink 层**（`--*-ink`，≥ 4.5:1）；背景衬底消费 **Surface/Border 层**。
   - 常规计数类 KPI 保持 `.ws-kpi-item--quiet`（`--text-primary` 静默数字），仅异常、阻断、超载与 SLA 违约启用昇腾红 `--danger-fill`。
3. **样式与性能硬红线**
   - 动态混色 **仅允许 `color-mix(in oklab, ...)`**，禁止新增 `color-mix(in srgb, ...)` 或 `in oklch` 与中性白/黑混色。
   - **禁止 `backdrop-filter`**、**禁止 `transition: all`**（仅过渡明确属性如 `opacity`、`width`、`border-color`）、**禁止全局字体覆盖**。
   - 所有数字、百分比、耗时、时间戳必须启用 `font-variant-numeric: tabular-nums`。
   - 单序列图表省略图例；交互高亮时将非焦点项柔和降至 `opacity: 0.2–0.28`；尊重 `@media (prefers-reduced-motion: reduce)` 与 `@media (forced-colors: active)`。
