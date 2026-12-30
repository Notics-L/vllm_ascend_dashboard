# Bugfix 适配 · 登录、增量同步与验收

入口为 **研发交付 → main2main 专项 → Bugfix 适配**，路由 `/main2main/bugfix`。页面复用统一看板外壳、主题、已登录身份和 IAM。工单不依赖升级页、PR 流水线、Agent 任务或其他业务表。

## 权限和页面

- 所有已登录且账号有效的用户均可查看、编辑工单，在同步已启用时可手动同步。无需分配 Bugfix 角色或权限。若统一看板开放注册，新注册的有效账号也具备相同能力。
- 菜单和 6 个接口使用 `session.authenticated` 表示仅校验统一会话。它不参与角色分配。后端先验证会话，再从当前用户获取工单修改人。未登录、账号停用和会话失效时都不能访问。`main2main.read` 继续只控制「Main2Main 升级」。
- 页头的「入库记录」展示实际批次数，点击可打开日报入库记录。「刷新」只查询数据库。「手动同步」从后端预设的来源接收增量，完成后保留当前筛选。最近同步显示上次成功检查数据源的北京时间，没有新记录时也会更新。
- 在分布卡片上点击分类可切换筛选。概览按全量工单计算，列表命中数按组合条件计算。日期按北京时间显示。待适配的“已跟踪”是其中已填写专项负责人的条数。
- 点击 PR 编号查看分析、修改记录和入库快照。点击责任田标签可编辑，多项用分号分隔。两类负责人和责任田在失焦时保存，状态在切换时保存。
- 闭环 PR 支持纯编号或 GitHub PR 链接。填写 PR 必须同时填写归档场景。闭环状态由人维护，PR 合入时间由核验结果提供。离线时保存为待核验，不能将其认作已合入。刷新按钮只重新查询数据库。
- 同一工单按版本保存，后端锁定记录并校验 `revision`。收到 409 时保留未保存草稿。先核对详情，可复制草稿再点击「放弃草稿并刷新」，根据最新值重新编辑。离开页面会丢弃未提交的草稿。

## 本地调试

只在独立开发 MySQL 上使用项目标准初始化流程建表。由仓库外的配置提供 `DATABASE_URL`、`JWT_SECRET` 和独立的 `TEST_DATABASE_URL`。准备后端虚拟环境、前端锁文件依赖和两个虚构的普通账号。测试会重建测试库中的模块表，两个库必须分离。

在仓库根目录打开后端终端。将 `BUGFIX_DATA_DIR` 指向含有 `selected-data/` 和 `updates/` 的本机数据副本。接收命令只读该目录，仅向开发库写入。

```bash
export BUGFIX_OFFLINE=1 BUGFIX_SYNC_ENABLED=1 BUGFIX_LOCAL_SCHEDULER=1 BUGFIX_CLOSURE_ENABLED=0
export BUGFIX_DATA_DIR="${BUGFIX_DATA_DIR:?请先指定本地数据副本的绝对路径}"
export PYTHONPATH="$PWD/backend:$PWD"
backend/.venv/bin/python -m main2main_bugfix.sync --source "$BUGFIX_DATA_DIR"
backend/.venv/bin/python -m main2main_bugfix.sync --source "$BUGFIX_DATA_DIR"
cd backend
.venv/bin/python -m uvicorn api.main:app --host 127.0.0.1 --port 18001
```

在另一终端显式指定前端代理，避免命中同机其他服务。前端进程不需要数据库凭据。

```bash
cd frontend
VITE_API_PROXY_TARGET=http://127.0.0.1:18001 VITE_DEV_PORT=3000 pnpm dev --host 127.0.0.1 --strictPort
```

打开 [本地 Bugfix 适配](http://127.0.0.1:3000/main2main/bugfix)。初次接收会校验基线清单、分片摘要、增量序号与前序摘要、业务键和快照关系。再次接收同一份数据时，`applied` 和三张业务表的变更数都应为零。接收失败会回滚，并在页面提示最近一次失败。不要在有人工编辑的库上重置基线或用另一来源覆盖。

**数据范围**　交付分支只包含发布过的记录。原服务单独保存的人工变更、审计记录、账号和授权不会通过这一流程迁移。将来切换业务前，需另行核对增量水位和人工变更。

## 模块边界

| 部分 | 路径或约定 |
| --- | --- |
| 前端 | `frontend/src/pages/Main2MainBugfix/`、`frontend/src/services/main2mainBugfix.ts` |
| API | `backend/api/v1/main2main_bugfix.py`，统一前缀 `/api/v1/main2main/bugfix` |
| 读取 | `GET /summary`、`GET /items`、`GET /items/{item_id}`、`GET /imports` |
| 编辑 | `PATCH /items/{item_id}`，请求仅带版本和待修改字段，操作者由服务端获取 |
| 手动同步 | `POST /sync`，无需参数。离线预览返回接收结果，集中调度模式返回已排队或正在执行 |
| 存储 | `backend/infrastructure/persistence/models/main2main_bugfix.py`，7 张 `main2main_bugfix_*` 表 |
| 数据接收 | `backend/main2main_bugfix/feed.py`、`sync.py`、`delivery.py` |
| 闭环核验及调度 | `backend/main2main_bugfix/closure.py`、`jobs.py` |

上游交付包中的人工标记按发布顺序重放。本地编辑单独标记，即使主动清空也会受保护。状态与状态时间成组保护，闭环 PR、归档场景与合入时间成组保护。源时间保存为 UTC，保留微秒精度。

## 可选接收任务

同步默认关闭。离线预览和集中调度使用同一套增量校验与人工修改保护。启用同步后，北京时间每日 10:30 到期，启动时和每半小时检查是否需要补收或重试。上次检查成功后等下一轮，手动同步可立即检查。页面打开时会定期查询同步状态。

- 单进程本地预览按上面的命令开启 `BUGFIX_LOCAL_SCHEDULER=1`，只在离线模式生效，API 在运行期间只调度本模块的目录接收。目录没有变化时不会产生新批次。自动和手动接收互斥，不需要启动全局 Scheduler 或 Collector。
- 集中调度时，API 和 Scheduler 只提交任务，手动和定时同步共用去重键。Collector 只拉取指定分支，在临时裸库中读取交付数据，不检出或执行来源仓库的程序。
- GitHub 操作记录按「模块」区分「Bugfix 数据同步 · Deploy Key」「Bugfix 数据同步 · HTTPS PAT」和「Bugfix 闭环核验」。两种同步方式都不使用共享 Token 池，仓库和 Token 来源字段留空。
- PR 核验由独立的 `BUGFIX_CLOSURE_ENABLED=1` 控制，API、Scheduler 和 Collector 配置须一致。超时及限流会留下待核验记录，调度器每分钟检查到期任务。后台结果写回前校验 PR 和任务版本，避免覆盖后续编辑。离线开关优先。
- 启用网络接收前需另做授权、Git 主机校验、真实远端获取、调度运行与故障恢复验收。禁止把私有配置传给前端。

## 选择 Git 认证方式

### 在页面配置专用 Token（默认）

沿用生产模板即可，无需额外脚本、宿主机凭据文件或环境变量。超级管理员登录后 15 分钟内，在「系统配置 → 应用配置 → GitHub 配置 → Bugfix 数据同步」填入仅授权交付仓库 Contents 只读的 Fine-grained PAT。

- 保存凭据和提交同步任务在同一事务中完成。已有同步任务时，本次更新不会保存，请等待该任务结束后重试。
- 保存后显示「等待拉取验证」。Collector 成功拉取并读取交付数据后才替换原凭据。首次拉取失败会保留待验证凭据以便重试。轮换失败保留原凭据，可重新提交新的 Token。实际入库结果以「Bugfix 适配」最近同步和入库记录为准。
- 在线环境未设置 `BUGFIX_SYNC_ENABLED` 或使用模板值 `0` 时，由页面凭据控制启停。未配置时只检查配置，不入队、不拉取。保存后无需重启，按北京时间每日 10:30 接收，每半小时检查是否需要补收。移除后保留工单，已读取凭据的任务可能继续完成，后续任务跳过拉取。
- 只有 Collector 在拉取时解密专用凭据，使用任务级临时文件调用 HTTPS 助手，退出时清理。数据源固定在 [delivery.py](../../backend/main2main_bugfix/delivery.py)。换机时恢复数据库及原有应用加密密钥，确保 API 与 Collector 使用相同密钥。解密或认证失败时保留工单，不回退到公共池或其他认证方式。

### 已有 SSH 或 HTTPS 文件部署

原有部署在 API、Scheduler、Collector 上显式设置 `BUGFIX_SYNC_ENABLED=1`，由 Collector 的 `BUGFIX_REPOSITORY`、`BUGFIX_BRANCH` 及下表的认证方式接管，页面凭据不生效。切换模式前请确认各节点配置一致。离线和本地目录接收不启用页面凭据。

[生产 Compose](../../deploy/compose/production/compose.yml) 已为 Collector 提供只读目录。沿用现有挂载变量 `DASHBOARD_BUGFIX_SSH_DIR`，两种模式分别准备独立目录，每次只挂载所选模式的文件。

| `BUGFIX_AUTH_MODE` | 目录内容 | Collector 使用方式 |
| --- | --- | --- |
| `ssh`（默认） | 只读 `deploy_key` 和已核验的 `known_hosts` | 沿用 `BUGFIX_KEY_FILE` 和 `BUGFIX_KNOWN_HOSTS` |
| `https` | 仅含单行 `token` 文件 | 默认读取 `/run/bugfix-ssh/token`，自定义编排可在 Collector 设置容器内绝对路径 `BUGFIX_TOKEN_FILE` |

HTTPS 由数据仓库所有者创建 [Fine-grained PAT](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)，仅授权交付仓库的 Contents 只读及默认 Metadata 只读。由受管 Secret 分发，限制为 Collector 运行用户可读。禁止将凭据写入仓库、镜像、共享卷、Git URL 或环境变量。允许 Collector 通过 HTTPS 访问 GitHub。

仅向部署进程提供仓库外的宿主机绝对目录。启用 HTTPS 时，移除共享运行配置中的 `DASHBOARD_BUGFIX_SSH_DIR` 赋值（包括空值），避免覆盖外部设置。宿主机目录由运维预先创建并保持稳定。Docker 无法挂载不存在的目录，建议只在 HTTPS 部署环境按下例选择目录，未就绪时沿用 Compose 的空占位目录。

```bash
# HTTPS 专用，DASHBOARD_BUGFIX_TOKEN_DIR 由部署环境提供，不写入共享运行配置。
unset DASHBOARD_BUGFIX_SSH_DIR
if [[ "${DASHBOARD_BUGFIX_TOKEN_DIR:-}" = /* && -f "$DASHBOARD_BUGFIX_TOKEN_DIR/token" && -s "$DASHBOARD_BUGFIX_TOKEN_DIR/token" ]]; then
    export DASHBOARD_BUGFIX_SSH_DIR="$DASHBOARD_BUGFIX_TOKEN_DIR"
fi
```

使用空占位目录启动后，需要重新挂载有效目录才能同步。已挂载有效目录时，原子替换文件即可轮换，验证同步成功后再撤销旧 PAT。Git 临时凭据助手按需读取文件。文件缺失、认证失败或交付校验失败时，保留原数据，不切换凭据来源。

## 统一服务器接入条件

1. 参考 [生产配置模板](../../.env.production.example)，选择页面配置或文件认证。闭环核验仍由独立开关控制。
2. 在隔离库验证所有承接任务的 Collector 均能读取所选凭据并完成同步，再启用生产同步。启动时可能立即补收。
3. 按统一看板的[生产升级指南](production-upgrade-guide.md)完成备份验证及迁移。确认 7 张 Bugfix 表就绪。Collector 仅需对 Bugfix 重试表 `main2main_bugfix_closure_checks` 增加表级 `DELETE`，用于清理已完成的核验任务。[服务权限迁移](../../database/migrations/service_permissions.py)负责授予和校验，工单表和审计表不增加删除权限。
4. 在获准的隔离环境验证首次全量、重复接收零变更、自动增量、手动同步以及核验重试。按业务键和发布序号比对原服务，另外核对人工编辑和审计历史。确认两端数据一致并确定唯一写入端后再切换。

### HTTPS 文件模式换机验收

1. 新主机部署相同镜像和运行配置，由受管 Secret 提供同一份有效 PAT。宿主机目录不同时，在部署环境调整 `DASHBOARD_BUGFIX_SSH_DIR`。仅修改外部目录变量不会触发发布，需按升级指南确认 Collector 实际使用了新挂载。无需改代码或重新授权仓库。
2. 沿用原数据库或恢复已核验的完整备份，记录迁移前的发布序号、工单及人工修改历史。停止旧端写入和调度后再切换，关闭同步开关本身不会禁止编辑。
3. 在新端检查手动和定时接收。相同发布应无新增，后续增量应只入库一次，人工编辑及清空值保留。认证失败时暂停切换，核对挂载及有效期，恢复后重试。勿用重新导入 Git 数据替代数据库恢复。

## 回归

后端用例需要隔离 MySQL、Git（含 `http-backend`）、OpenSSL 命令和本机回环端口。测试使用临时证书、虚构数据和临时裸库，不需要真实 PAT。

```bash
# 在仓库根目录执行。测试库必须独立于开发及生产数据。
(cd backend && .venv/bin/ruff check . ../tests)
(cd backend && .venv/bin/python -m pytest -o addopts= -q ../tests/unit/test_main2main_bugfix.py ../tests/unit/test_iam_enforcement.py ../tests/migration/test_production_database_scripts.py)
(cd frontend && pnpm lint && pnpm test && pnpm build)
```

用独立虚构样例执行写入测试。确认匿名请求被拒绝，普通账号登录后可见菜单、可保存和手动同步。两个账号同时修改同一工单，后提交的一方应收到 409 且保留草稿。核对修改人和版本，检查失焦不会提交闭环草稿、重复接收不覆盖人工修改、历史记录与入库快照可追溯。真实数据的本地副本仅用于只读对账和筛选验证。
