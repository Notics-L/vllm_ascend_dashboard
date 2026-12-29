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
- 集中调度模式在 API、Scheduler 和负责执行的 Collector 上配置 `BUGFIX_SYNC_ENABLED=1`，不启用 `BUGFIX_LOCAL_SCHEDULER`。手动和定时任务共用独立去重键，需已有统一看板的任务队列表。API 只负责提交和查询队列，数据源由 Collector 配置。
- Git 模式不配置 `BUGFIX_DATA_DIR`，需要关闭离线开关。Collector 从受管配置读取 `BUGFIX_REPOSITORY` 和 `BUGFIX_BRANCH`，使用来源仓库的只读 Deploy Key。密钥对仓库生效，分支选择由接收程序控制。接收经审计的指定分支，只从临时裸库中读取数据对象，不检出或执行来源仓库的程序。
- GitHub 操作记录按「模块」筛选「Bugfix 数据同步 · Deploy Key」或「Bugfix 闭环核验」。Deploy Key 不使用 Token，Token 来源留空，旧版本仍可读取审计记录。
- PR 核验由独立的 `BUGFIX_CLOSURE_ENABLED=1` 控制，API、Scheduler 和 Collector 配置须一致。超时及限流会留下待核验记录，调度器每分钟检查到期任务。后台结果写回前校验 PR 和任务版本，避免覆盖后续编辑。离线开关优先。
- 启用网络接收前需另做授权、Git 主机校验、真实远端获取、调度运行与故障恢复验收。禁止把私有配置传给前端。

## 统一服务器接入条件

1. 参考 [生产配置模板](../../.env.production.example)，在仓库外的受管配置填写数据仓标识和交付分支。将 `DASHBOARD_BUGFIX_SSH_DIR` 指向只含 `deploy_key` 和已核验的 `known_hosts` 的独立目录。私钥仅允许 Collector 的运行用户读取。不要把任何凭据写入 Git、镜像、共享数据卷或前端配置。
2. [生产 Compose](../../deploy/compose/production/compose.yml) 仅向 Collector 只读挂载此目录，容器侧自动设置 `BUGFIX_KEY_FILE`、`BUGFIX_KNOWN_HOSTS`。未配置时挂载空目录，两个任务开关默认关闭。不要将密钥放入占位目录。
3. 按统一看板的[生产升级指南](production-upgrade-guide.md)完成备份验证及迁移。确认 7 张 Bugfix 表就绪。Collector 仅需对 Bugfix 重试表 `main2main_bugfix_closure_checks` 增加表级 `DELETE`，用于清理已完成的核验任务。[服务权限迁移](../../database/migrations/service_permissions.py)负责授予和校验，工单表和审计表不增加删除权限。
4. 在获准的隔离环境验证首次全量、重复接收零变更、自动增量、手动同步以及核验重试。按业务键和发布序号比对原服务，另外核对人工编辑和审计历史。确认两端数据一致并确定唯一写入端后再切换。

## 回归

```bash
# 在仓库根目录执行。测试库必须独立于开发及生产数据。
(cd backend && .venv/bin/ruff check . ../tests)
(cd backend && .venv/bin/python -m pytest -o addopts= -q ../tests/unit/test_main2main_bugfix.py ../tests/unit/test_iam_enforcement.py ../tests/migration/test_production_database_scripts.py)
(cd frontend && pnpm lint && pnpm test && pnpm build)
```

用独立虚构样例执行写入测试。确认匿名请求被拒绝，普通账号登录后可见菜单、可保存和手动同步。两个账号同时修改同一工单，后提交的一方应收到 409 且保留草稿。核对修改人和版本，检查失焦不会提交闭环草稿、重复接收不覆盖人工修改、历史记录与入库快照可追溯。真实数据的本地副本仅用于只读对账和筛选验证。
