# 生产环境部署规范

> **本规范为强制执行标准，所有生产环境部署操作必须严格遵守。**
> 适用对象：人工部署、AI Agent 部署、CI/CD 自动化部署。

---

## 1. 红线规则（不可违反）

| 编号 | 规则 | 违反后果 |
|------|------|----------|
| R-01 | **禁止在未备份数据库的情况下执行任何部署/升级操作** | 数据丢失不可恢复 |
| R-02 | **禁止在生产环境运行 `init_db.py`**；只能使用 `operations/production/migrate.sh` | `init_db.py` 是本地初始化工具，可能创建默认用户 |
| R-03 | **禁止直接删除数据库文件**（删除 MySQL 数据卷） | 数据立即丢失 |
| R-04 | **禁止直接修改数据库表结构**（必须通过迁移脚本） | 数据不一致 |
| R-05 | **禁止在未验证备份完整性的情况下继续部署** | 备份可能无效 |
| R-06 | **禁止部署后不验证用户数和服务状态** | 问题无法及时发现 |
| R-07 | **禁止绕过 `deploy.sh` 脚本直接 `git pull && docker compose restart`** | 无备份无验证无回滚 |

---

## 2. 标准部署流程

### 唯一正确的部署方式

```bash
bash operations/production/deploy.sh
```

脚本先输出发布范围，代码版本、配置与镜像引用均未变化时直接结束。实际发布执行以下 9 个步骤，并输出每步和累计耗时。数据库恢复只能通过显式恢复命令触发。

```
┌─────────────────────────────────────────────────┐
│  Step 1  检查已有 MySQL 备份，缺失则停止           │
│                                                  │
│  Step 2  记录用户/表数、Git commit 和镜像          │
│    └─ 失败 → 中止部署                              │
│                                                  │
│  Step 3  拉取 upstream/main（可 --no-pull）        │
│  Step 4  拉取不可变镜像（可 --no-pull）             │
│  Step 5  完整模式才停止写入、检查锁并执行迁移       │
│  Step 6  更新 Docker Compose 服务                  │
│    └─ 快速模式更新应用服务，按需更新 LiteLLM       │
│                                                  │
│  Step 7  健康检查                                  │
│  Step 8  admin 登录、用户数和表数校验              │
│    └─ 应用更新失败 → 尝试恢复上版镜像并报错        │
│  Step 9  输出部署状态和备份路径                    │
└─────────────────────────────────────────────────┘
```

### 部署选项

```bash
# 标准部署（拉取代码 + 部署）
bash operations/production/deploy.sh

# 不拉取代码或镜像，按当前检出的版本和已有镜像计算变更
bash operations/production/deploy.sh --no-pull

# 只读预览发布计划（会 fetch 和检查备份，不切换服务）
bash operations/production/deploy.sh --dry-run

# 仅回退上一次兼容的应用镜像，不回退 Git、外部配置或数据库
bash operations/production/deploy.sh --rollback

# 快速代码部署：复用最近一次已验证备份，不重新导出数据库，
# 跳过迁移
bash operations/production/deploy.sh --fast --no-pull

# 快速部署并拉取 upstream/main 和新镜像
bash operations/production/deploy.sh --fast

# 仅在明确需要恢复已验证备份时使用（会要求输入 RECOVER）
bash operations/production/deploy.sh --recover-failed-migration
```

### 镜像构建与缓存

- GitHub Actions 使用 Debian 和 npm 默认源。后端系统包、Node 工具和 Python 环境单独发布到 `<后端镜像名>-base:deps-<哈希>`。首次发布需要 GHCR 新建包的权限。生产仍只使用原来的应用镜像，不需要配置基础镜像。
- 仓库根目录运行 `bash scripts/backend_base_tag.sh` 可计算依赖标签。标签取决于 Dockerfile 中 production 之前的指令、构建忽略规则、pyproject.toml、uv.lock 和后端 README。新增基础层输入时同步更新脚本。普通业务代码变更复用已有基础镜像；本地不传 `BACKEND_BASE` 时从源码构建全部依赖。
- 更新系统包或未锁定的 npm 工具时，手动运行 **Build and Push Docker Images**，勾选 `rebuild_backend_base` 并指定新的应用版本。会刷新该依赖标签，并构建两端应用。固定摘要的 Python、uv 镜像仍需修改 Dockerfile 才能升级。
- 前端按 pnpm 锁文件安装。两端分开缓存依赖阶段，不向 Actions 缓存导出业务代码和前端打包产物。首次构建或缓存失效时会较慢。构建摘要中的 `rebuilt: false` 表示本次直接复用了 GHCR 后端基础镜像。

### 自动选择部署模式

CI 对 main 推送按前后提交选择构建目标；手动发布、标签和历史不足时构建两端。生产从最后成功发布计算累计差异，而不是只看最新 PR。仍由运维提供对应的 `DASHBOARD_BACKEND_IMAGE` 和 `DASHBOARD_FRONTEND_IMAGE`；未构建的一端沿用原值，跨多次发布时分别选择两端最近需要的镜像。不要复用可变标签。代码更新不会自动修改镜像配置。

- 仅前端、独立 Scheduler 或 Collector 代码：只更新对应服务。共享模块、被其他进程导入的采集代码：更新使用后端镜像的全部已启用角色。变更外部运行配置或 Compose 定义时保守处理。旧状态没有配置摘要时首次会核对全部应用。
- 普通持久层查询变更不触发迁移；表模型、迁移脚本及 MySQL 配置模板变化仍走完整模式。新增模型目录或跨进程导入时同步更新 `release-plan.sh` 与用例。
- 仅快速应用发布保存一份上一版镜像引用，启动或验证失败时尝试自动回退并返回失败。手动回退要求检出版本和运行配置仍匹配。旧镜像被清理后必须能从仓库重新拉取。迁移和运行配置更新不自动回退；失败后先检查实际服务、登录与数据。
- 清理任务不随发布重复安装。首次配置主机、修改清理策略或更换数据卷时，单独运行 `bash operations/production/install-cleanup-cron.sh`，由定时任务清理旧镜像和过期下载。已有定时任务继续运行。

部署只调用 `backup.sh --check-latest`，不会启动导出和试恢复。`--dry-run` 可做预检。即使 `--no-pull` 也会比较上次健康检查及登录通过的提交和目标提交。务必使用与提交对应的镜像。

- 所有部署优先复用已验证的定时核心快照，没有可用的核心快照时才检查已有全量快照。普通代码更新跳过迁移，按需更新 LiteLLM。
- 首次启用、没有可信的版本记录、模型或迁移变更时执行完整部署，`--fast` 会拒绝此类部署。`deploy.sh --full` 强制执行迁移流程，不要求全量备份。
- 删除核心字段、覆盖人工记录等破坏性变更须单独评估恢复方案。脚本不会判断 SQL 是否破坏数据。需要整库回滚时，提前单独准备全量快照。
- 检查来源、恢复验证标记、用户数、表数、SHA-256 和文件年龄（`DASHBOARD_FAST_BACKUP_MAX_AGE_HOURS`，默认 24 小时）。找不到有效快照就停止，绝不自动切换到无备份部署。

## 3. 备份与验证

```bash
# 日常核心快照（由 cron 执行）
bash operations/production/backup.sh --core
bash operations/production/backup.sh --check-latest --core

# 可选：需要整库回滚能力时单独安排
bash operations/production/backup.sh --full
bash operations/production/backup.sh --check-latest --full
```

核心快照保留表结构、账号、配置、人工维护记录和必要的关联数据。CI 原始记录、资源指标、覆盖率缓存等不保存数据行。详见 `operations/production/core-backup.sh`。未知表默认保留。混合用途表单独筛选，不保证整库同一时点。灾后先恢复到空的隔离实例，核对人工记录、计划任务、待发送通知及外部密钥，重新采集可重建的数据。上游已过期的历史数据可能无法找回。外部密钥须另行保管。

备份创建时在无网络的临时 MySQL 容器验证，核对用户数、表数，核心快照额外检查外键。退出后清理验证容器。只有全量快照记录 binlog 坐标，可用于整库回滚。**确认恢复时间点，恢复会丢失快照后的写入。**

## 4. 定时自动备份

首次启用或从旧的每小时任务切换时，在项目根目录执行一次：

```bash
bash operations/production/install-backup-cron.sh --daily
bash operations/production/install-backup-cron.sh --status
```

每天服务器时间 02:00 生成核心备份。同一实例及库集合合计保留最近两份已验证快照（含手动全量），新快照验证成功后才轮换。无类型的历史文件不自动删除。默认目录为项目下 `backups/`，日志为 `/var/log/dashboard_backup.log`。

覆盖率包在最后一个消费者入库后删除；超过 24 小时的残留文件在同步或每小时清理时删除。

---

## 5. 失败迁移受控恢复

不得手工删除 MySQL 数据卷、直接修改表结构，或执行未验证的恢复。先保留错误日志并确认最近的全量备份：

```bash
bash operations/production/backup.sh --check-latest --full
```

若明确决定将数据库恢复到该备份时点，执行：

```bash
bash operations/production/deploy.sh --recover-failed-migration
```

脚本会显示备份用户数和表数，并要求输入 `RECOVER`。CI 或无人值守环境必须显式提供确认变量：

```bash
DASHBOARD_CONFIRM_RECOVER_FAILED_MIGRATION=YES \
  bash operations/production/deploy.sh --recover-failed-migration
```

受控恢复会停止 backend、scheduler、collector，等待 schema metadata lock 释放；仅终止可识别为本项目容器的残留锁持有者，未知连接只报告不终止。随后重建目标数据库，导入最近的已验证备份，并在导入前过滤 `SET @@GLOBAL.GTID_PURGED`，避免对既有 MySQL 实例重复设置 GTID。恢复后必须通过健康检查、用户数和表数校验。

---

## 6. 部署检查清单

每次部署完成后，必须逐项确认：

```
□ 所有部署模式：已验证核心快照或全量快照在有效期内
□ 备份完整性校验通过
□ 备份中用户数 > 0
□ 后端服务状态为 active (running)
□ 部署后用户数 >= 部署前用户数
□ API 健康检查通过（curl /api/v1/health）
□ admin 账号可正常登录
□ 所有用户账号完好（打印用户列表确认）
□ Nginx 正常响应（curl http://123.57.0.174/）
□ 前端页面可正常访问
```

---

## 7. 服务器信息

| 项目 | 值 |
|------|-----|
| 目标服务器 | 123.57.0.174（阿里云 ECS） |
| SSH 登录 | `ssh -i ~/.ssh/id_rsa root@123.57.0.174`（直连，无需跳板机） |
| 项目路径 | `/root/vllm_ascend_dashboard/` |
| 后端服务 | `systemctl status dashboard-backend` |
| Nginx 配置 | `/etc/nginx/sites-available/dashboard` |
| 数据库路径 | `MySQL 数据由 Docker `mysql_data` volume 管理，不直接操作宿主机文件` |
| 环境配置 | `/root/vllm_ascend_dashboard/.env` |
| 备份目录 | `/root/vllm_ascend_dashboard/backups/` |

---

## 8. 历史教训

| 日期 | 事件 | 原因 | 教训 |
|------|------|------|------|
| 2026-07-14 | 数据库重建导致全部用户账号丢失 | 部署时未备份，直接运行 `init_db.py` 重置了数据库 | 促成本规范的制定和 `deploy_prod.sh` 的开发 |

---

## 9. 错误操作对照表

```bash
# ❌ 错误：直接拉代码重启（无备份无验证无回滚）
git pull && systemctl restart dashboard-backend

# ✅ 正确：使用部署脚本
bash operations/production/deploy.sh


# ❌ 错误：直接运行 init_db.py（生产环境会被拒绝）
python database/bootstrap.py

# ✅ 正确：使用唯一生产迁移入口（不碰用户）
bash operations/production/migrate.sh


# ❌ 错误：直接删除数据库文件
# 禁止删除 MySQL 数据卷；使用受控恢复流程

# ✅ 正确：迁移前检查定时核心快照
bash operations/production/backup.sh --check-latest --core


# ❌ 错误：手动修改数据库表结构
通过 database/migrations/ 执行对应 MySQL 迁移

# ✅ 正确：通过迁移脚本修改
# 新的 schema 变更只能加入 database/migrations/ 调用的显式迁移模块
```




