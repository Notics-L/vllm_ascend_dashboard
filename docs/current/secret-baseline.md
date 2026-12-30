# Secret 基线

> Phase 0 Step 0.0 产出。盘点所有秘密及其存储位置、分发方式和恢复方法。

## 秘密清单

### 数据库凭据

| 凭据 | 存储位置 | 使用者 | 权限范围 | 轮换方法 |
|------|---------|--------|---------|---------|
| `MYSQL_ROOT_PASSWORD` | `.env.production` | MySQL root | ALL | 修改后重启 MySQL |
| `CONTROL_DB_PASSWORD` | `.env.production` | control_svc | control_db: ALL | 修改后重启 backend |
| `COLLECTOR_DB_PASSWORD` | `.env.production` | collector_svc | collection_db: SELECT,INSERT,UPDATE | 修改后重启 collector |
| `SCHEDULER_DB_PASSWORD` | `.env.production` | scheduler_svc | collection_db: SELECT,INSERT,UPDATE | 修改后重启 scheduler |
| `QUERY_DB_PASSWORD` | `.env.production` | query_svc | collection_db: SELECT | 修改后重启 query |
| `MYSQL_PASSWORD` | `.env.production` | vllm_ascend | vllm_dashboard: ALL (legacy) | 修改后重启各服务 |

### 应用凭据

| 凭据 | 用途 | 存储位置 | 泄露影响 |
|------|------|---------|---------|
| `GITHUB_TOKEN` | GitHub API 访问 | `.env.production` | 可读取 vllm-ascend 仓库 |
| Bugfix 专用 Fine-grained PAT | HTTPS 交付拉取 | 默认加密保存在 `project_dashboard_config` 的独立行 `main2main_bugfix_delivery`，沿用 `KUBECONFIG_ENCRYPTION_KEY` 或其回退密钥 `JWT_SECRET`，与数据库分开备份。兼容原有[文件模式](main2main-bugfix.md#选择-git-认证方式) | 可读取所授权交付仓库的全部内容 |
| `JWT_SECRET` | API Token 签名 | `.env.production` | 可伪造任意用户 Token |
| `LITELLM_MASTER_KEY` | LLM 网关管理 | `.env.production` | 可修改 LLM 配置 |
| `WORKFLOW_ACTIONS_ENCRYPTION_KEY` | Actions 专用 GitHub Token 的 Fernet 主密钥 | 外部生产环境配置，不存 MySQL | 同时获得主密钥与数据库密文后可还原 Actions Token |

### Actions 专用 Token 与主密钥恢复

- 使用 `openssl rand -hex 32` 生成独立的 `WORKFLOW_ACTIONS_ENCRYPTION_KEY`，不要复用 `JWT_SECRET` 或 `KUBECONFIG_ENCRYPTION_KEY`。
- API 与 Scheduler 必须使用相同主密钥。部署脚本会拒绝缺失、占位或短于 32 字符的配置。
- 主密钥必须与数据库备份分开、同地安全保存；仅恢复数据库而没有主密钥时，无法解密 Actions Token。
- 轮换主密钥前先保存旧密钥，使用旧密钥解密已有 Token，再用新密钥重新加密保存。丢失主密钥后只能在授权页面重新录入 GitHub Token。
- 部署后应在“Actions 权限”页面检查专用 Token 的 configured 状态并执行连接测试，同时确认 Scheduler 已注册启用的 Cron 任务。

### 生产访问

主机清单、跳板路由、账号和认证信息由仓库外的受管配置提供。通过跳板使用已授权的独立密钥登录生产节点。不要在文档、脚本、示例或日志中保存实际地址、密码或密钥路径。

已提交过的凭据应按泄露处理，及时撤销或轮换，检查访问日志。删除当前版本中的明文无法清除历史副本。

旧版隧道和容灾工具的参数仅由运行环境提供。这些工具不属于标准部署流程。

| 工具 | 必需的私有配置 |
|---|---|
| `operations/development/tunnel-production.py` | `JUMP_HOST`、`PROD_HOST`、`SSH_KEY`、`PROD_PASS` |
| `operations/cluster/auto_failover.py` | `FAILOVER_REPLICA_PASS` |
| `operations/cluster/auto_failover_windows.py` | 上述两组配置以及 `FAILOVER_DATABASE_URL`，连接串中的凭据需进行 URL 编码 |

## 分发规则

```
Control API → CONTROL_DB_PASSWORD
Collector   → COLLECTOR_DB_PASSWORD + GITHUB_TOKEN + JWT_SECRET
Scheduler   → SCHEDULER_DB_PASSWORD + GITHUB_TOKEN + JWT_SECRET
Query       → QUERY_DB_PASSWORD
```

## 待改进

- [ ] `.env.production` 明文存储，无加密
- [ ] 无凭据轮换机制
- [ ] 备份中包含明文密码（SQL dump 含 GTID_PURGED 等元数据）
- [ ] JWT_SECRET 和 GITHUB_TOKEN 未定期轮换
- [ ] 生产 SSH 密码登录应改为仅密钥登录
