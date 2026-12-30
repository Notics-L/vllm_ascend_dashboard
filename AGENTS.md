# AGENTS.md — AI Agent 操作规范

> 本文件定义 AI Agent（包括 opencode、自动化脚本等）在本项目中的操作红线和规范。
> **所有 Agent 必须严格遵守，违反红线可能导致数据丢失。**

## 所有任务的防泄露规则

- **只使用占位符。** 代码、文档、Agent 指令、测试样例和配置模板中不得写入真实密码、令牌、私钥、会话凭据、含凭据的连接串或带密码的会议链接。生产及跳板机地址、登录命令、密钥路径和内部拓扑同样保密。示例使用变量名、虚构数据或 `example.invalid`，运行时从仓库外的受管配置读取真实值。
- **限制敏感数据的去向。** 不把密钥放进命令行参数、前端环境变量或构建产物。接口按权限只返回必要字段，凭据管理页面仅展示配置状态或掩码。测试和演示使用虚构的个人信息，禁止复制真实用户清单。
- **先脱敏，再输出。** 只读取任务所需的字段。禁止直接打印环境变量全集、私有配置、认证请求头、数据库备份或含敏感信息的原始日志和历史差异。排查时只报告敏感项类别、脱敏后的位置和数量，不回显原值。回复、截图、录屏、PR、工单和附件遵守同一规则。
- **提交和发布前检查。** 逐项检查本次拟暂存的文件（含新文件）、实际暂存内容和提交说明。推送或创建 PR 前检查将发布的每个提交及其说明，覆盖中间提交过但后来删除的内容。对外发送前复核正文、链接参数和附件。不要将私有配置、密钥文件、数据导出或未脱敏的诊断产物加入版本控制。
- **发现疑似泄露时暂停相关提交、推送或发送。** 先隔离并脱敏本次变更，再复查。若凭据已进入历史或已外发，按泄露处理，立即告知用户并建议撤销或轮换。仅删除当前文件无法清除历史副本。未经授权不得改写历史、强推或改动他人的工作。

涉及生产访问或部署文档时，核对[密钥管理基线](docs/current/secret-baseline.md)，运行 `tests/unit/test_production_access_privacy.py`。该测试仅覆盖指定文件和工具，仍需检查本次变更的其他内容。

## 接口和权限变更规则（提交前必查）

1. **路由与权限同改。** 新增、修改、删除 API 时，同一提交必须同步更新 `backend/iam/routes.json`。键使用实际 HTTP 方法和完整路由模板（含 `/api/v1` 和路径参数）。同一路径的不同方法分别登记；静态子路径不能靠动态参数路由代替。新增权限码须在 `backend/iam/permissions.json` 写明所属页面、授权级别、操作范围和依赖。
2. **按最小权限授权。** 页面查看包含展示所需的只读数据；编辑、执行、删除、导出等操作分别核对授权。不得以只读权限保护写操作，不得为通过测试改成仅登录可用、加入豁免或放宽默认角色。保留数据归属、专项授权和敏感操作的近期登录校验；异步任务实际执行前须复查本人当前权限。
3. **前后端一致。** 同步核对菜单、路由、权限中心、按钮和请求；只读用户不得自动请求无权接口。隐藏按钮不能替代服务端鉴权。拆分已有权限时，明确存量授权与运行中任务的兼容策略，不自动扩大授权。
4. **验证后再提交。** 在 `backend` 目录运行 `uv run pytest ../tests/unit/test_iam_enforcement.py ../tests/unit/test_iam_grants.py -q` 及相关模块测试。确保实际路由与权限表完全一致；为新增操作覆盖允许、拒绝、依赖缺失及适用的二次确认场景。涉及页面的改动还需运行相应前端测试。不得删除断言、跳过失败用例或修改 CI 规则来掩盖遗漏。

## 后端边界与迁移测试

- API、采集器和调度器按独立进程开发。API 和调度器不得导入采集器实现，调度器不得依赖 HTTP API；多个进程使用的业务逻辑放入所属业务包，禁止通过函数内导入绕过边界。
- 修改建表初始化步骤时，同步检查依赖该流程的测试替身；对新增步骤验证连接、参数及必要的执行顺序，保留原有保护性断言。涉及存量表或授权的迁移还需验证重复运行及数据保留。
- 修改上述流程后，在 `backend` 目录运行 `uv run pytest ../tests/unit/test_architecture_boundaries.py ../tests/unit/test_notification_schema_migration.py -q` 和相关模块测试。

## 前端 UI 与视觉开发规范

涉及前端页面、组件、样式或图表改动前，先查阅以下现行设计规范（均位于 `docs/current/`）：

- **[看板色彩设计规范](docs/current/color-design-spec.md)**：Ascend Tech 色系、三层语义 Token（Fill / Ink / Surface）、Light / `realDark` / 6 套 Ascend 主题色、KPI 克制用色原则与 WCAG 2.1 对比度要求。
- **[看板按钮设计规范](docs/current/button-design-spec.md)**：晴朗亮蓝纯平主按钮、三档统一尺寸（`sm 28px / md 32px / lg 40px`）、字重分层（实心/危险/选中 `500`，常规/文本 `400`）、双汉字间距归零与四级语义状态。
- **[数据可视化设计规范](docs/current/data-viz-spec.md)**：10 类图表选型标准、反模式禁令、页面视觉节奏与防单调规则、共享微原语（`frontend/src/components/charts/primitives/`）及 `EChartBox`。
- 早期布局参考 [ui_design.md](docs/current/ui_design.md) 仅作历史背景；色彩、按钮与图表规范一律以上述三份文档为准。

### 前端开发硬性红线

1. **消费单一数据源，禁止硬编码。** 颜色、圆角、阴影与按钮尺寸必须复用 `frontend/src/stripe-design.css` Token 与 `frontend/src/components/appearance.ts` 主题配置，图表必须通过 `useChartPalette()` / `useChartTheme()` 取色；禁止在业务 CSS 中散落硬编码色值或自定义非标按钮高度（如 `24/30/36/46px`）与 `600/700` 字重。
2. **混色与性能红线。** 动态派生色统一使用 `color-mix(in oklab, ...)`，**禁止** `color-mix(in srgb, ...)` 与中性色 `in oklch`；**禁止**新增 `backdrop-filter`、`transition: all`、旧版按钮渐变/高光斜角、悬浮位移/缩放弹跳，以及使用 `!important` 覆盖 `.ant-btn`。
3. **布局与克制原则。** 列表/表格页优先复用单视口内滚布局（`.ws-viewport-page`，定义于 `frontend/src/components/common.css`），保持筛选区与底部分页固定、仅表格内部滚动；避免堆砌冗余提示横幅，常规计数类 KPI 使用克制主色（`.ws-kpi-item--quiet`），不滥用红绿高亮。
4. **双主题与无障碍必检。** 所有改动必须同时适配 Light、`realDark`、6 套 Ascend 主题色、`:focus-visible` 与 `@media (forced-colors: active)`；禁止仅靠颜色区分状态。
5. **前端提交前验证。** 在 `frontend` 目录运行相关单测（`pnpm test`）、代码检查（`pnpm lint`）与构建（`pnpm build`），并在本地页面核对亮暗双主题渲染效果。

## 生产环境部署红线

### 绝对禁止的操作

1. **禁止直接删除数据库文件**（删除 MySQL 数据卷）
2. **禁止在生产环境运行 `database/bootstrap.py` 时不加 `--no-users` 参数**（会重置所有用户）
3. **禁止在未备份数据库的情况下执行部署/升级操作**
4. **禁止直接修改数据库表结构**（必须通过迁移脚本）
5. **禁止在未验证备份的情况下继续部署**

### 生产访问

- 仅在用户授权的范围内操作。通过本机受管的 SSH 配置经跳板访问生产计算节点，先核对目标环境、项目根目录和 Compose 项目。跳板机只负责转发。
- 连接信息从仓库外的私有配置获取。不要将真实主机地址、登录命令、密钥路径、密码或令牌写入仓库、日志或回复。缺少目标配置时先确认，不从历史文档猜测。
- 使用 [生产升级指南](docs/current/production-upgrade-guide.md) 和项目脚本。不要自行拉取代码后重启服务。

### 部署前必须执行的步骤

1. 在生产项目根目录运行 `bash operations/production/backup.sh`。部署脚本只检查已有备份。
2. 运行 `bash operations/production/backup.sh --check-latest --core`，确认隔离恢复成功、SHA-256 校验通过、用户数和表数均大于零。整库恢复需要单独创建并验证全量备份。
3. 记录当前用户数、表数、Git 提交和运行镜像。运行 `bash operations/production/deploy.sh --dry-run`，核对目标版本、迁移和服务范围。

### 部署与验收

- 只通过 `bash operations/production/deploy.sh` 发布。生产迁移的唯一入口是 `bash operations/production/migrate.sh`，由部署脚本按需调用。
- 检查 Docker Compose 服务状态、前端页面、后端容器内的 `/health` 和 `/readyz`，确认管理员登录成功。
- 在受控终端核对脚本打印的完整用户列表。与部署前逐项对照，确认用户数、表数均未减少。不要把用户名单复制到公开输出。
- 用户数减少时立即停止发布并按升级指南处理。仅兼容的快速发布支持应用自动回退或 `bash operations/production/deploy.sh --rollback`。该命令不会恢复数据库。未经明确授权不得覆盖生产数据。

## 开发环境命令

### 后端
```bash
cd backend
uv sync                    # 安装依赖
uv run pytest              # 运行测试
uv run ruff check .        # 代码检查
uv run mypy .              # 类型检查
uv run uvicorn api.main:app --reload  # 开发服务器
```

### 前端
```bash
cd frontend
pnpm install               # 安装依赖
pnpm dev                   # 开发服务器
pnpm test                  # 运行单元测试
pnpm build                 # 构建生产版本
pnpm lint                  # 代码检查
```



