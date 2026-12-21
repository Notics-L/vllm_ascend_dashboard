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

该脚本自动执行以下 9 个步骤。默认部署在任何一步失败时都会保留现场并安全退出；数据库恢复只能通过显式恢复命令触发。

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
│    └─ 失败 → 保留现场并退出                        │
│  Step 9  输出部署状态和备份路径                    │
└─────────────────────────────────────────────────┘
```

### 部署选项

```bash
# 标准部署（拉取代码 + 部署）
bash operations/production/deploy.sh

# 不拉取代码，仅重新部署当前版本
bash operations/production/deploy.sh --no-pull

# 快速代码部署：复用最近一次已验证备份，不重新导出数据库，
# 跳过迁移
bash operations/production/deploy.sh --fast --no-pull

# 快速部署并拉取 upstream/main 和新镜像
bash operations/production/deploy.sh --fast

# 仅在明确需要恢复已验证备份时使用（会要求输入 RECOVER）
bash operations/production/deploy.sh --recover-failed-migration
```

### 自动选择部署模式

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




