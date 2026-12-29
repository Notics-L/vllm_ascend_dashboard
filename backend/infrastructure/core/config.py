"""
核心配置模块
"""

from ipaddress import ip_address

from pydantic import AnyHttpUrl, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """应用配置"""

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=True, extra="ignore")

    # 应用配置
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    LOG_LEVEL: str = "INFO"

    # GitHub 配置
    # Optional bootstrap value; runtime changes are stored in MySQL.
    GITHUB_TOKEN: str = ""
    # 贡献者采集时并发预取 PR 详情的批大小，复用 Token 池提高吞吐。
    CONTRIBUTOR_PR_PREFETCH: int = 4
    GITHUB_OWNER: str = "vllm-project"
    GITHUB_REPO: str = "vllm-ascend"
    # GitHub Webhook HMAC 密钥；为空时拒绝 webhook 请求（fail-closed）
    GITHUB_WEBHOOK_SECRET: str = ""
    # 前端访问地址，用于拼装 Check Run / 通知中的详情链接
    DASHBOARD_PUBLIC_URL: str = ""
    # 发布件通知：是否实际投递渠道（默认只落事件到通知中心）
    RELEASE_NOTIFY_ENABLED: bool = False
    # 发布件通知收件人邮箱，逗号分隔；为空时取启用的通知联系人
    RELEASE_NOTIFY_EMAILS: str = ""
    # 允许阻断的分支模式，逗号分隔；其余分支即使门禁 block 也降级为告警
    RELEASE_BLOCK_BRANCHES: str = "main,release/*"
    # webhook 是否后台处理（大仓库采集避免请求超时）
    RELEASE_WEBHOOK_ASYNC: bool = False
    # 三方件下载量定时刷新开关与间隔（分钟）
    RELEASE_METRICS_REFRESH_ENABLED: bool = True
    RELEASE_METRICS_REFRESH_INTERVAL_MINUTES: int = 360
    # 三方件日级下载量历史采集（用于月度/年度趋势）
    RELEASE_DOWNLOAD_HISTORY_ENABLED: bool = True
    RELEASE_DOWNLOAD_HISTORY_INTERVAL_MINUTES: int = 1440
    # 历史构建依赖树补解析
    RELEASE_TREE_BACKFILL_ENABLED: bool = True
    RELEASE_TREE_BACKFILL_INTERVAL_MINUTES: int = 1440
    # 待合入 PR 风险巡检
    RELEASE_PR_PATROL_ENABLED: bool = True
    RELEASE_PR_PATROL_INTERVAL_MINUTES: int = 360
    # 历史构建耗时收敛修复
    RELEASE_DURATION_REPAIR_ENABLED: bool = True
    RELEASE_DURATION_REPAIR_INTERVAL_MINUTES: int = 1440
    RELEASE_DURATION_REPAIR_LIMIT: int = 100
    # 组件基线变更通知
    RELEASE_BASELINE_CHANGE_NOTIFY_ENABLED: bool = True
    # 依赖治理报告定时归档
    RELEASE_GOVERNANCE_REPORT_ENABLED: bool = True
    RELEASE_GOVERNANCE_REPORT_INTERVAL_MINUTES: int = 1440
    RELEASE_GOVERNANCE_REPORT_DAYS: int = 30
    RELEASE_GOVERNANCE_REPORT_FORMAT: str = "xlsx"
    RELEASE_GOVERNANCE_REPORT_DIR: str = "reports/governance"
    RELEASE_GOVERNANCE_REPORT_NOTIFY_ENABLED: bool = True
    RELEASE_GOVERNANCE_REPORT_RETENTION_DAYS: int = 30
    RELEASE_GOVERNANCE_REPORT_MAX_FILES: int = 100
    # 三方件健康指标基线口径
    RELEASE_METRIC_BASELINE_WINDOW: int = 20
    RELEASE_METRIC_BASELINE_MIN_SAMPLES: int = 5
    RELEASE_METRIC_IMAGE_RATIO: float = 0.2
    RELEASE_METRIC_DURATION_RATIO: float = 0.5
    RELEASE_METRIC_DEPENDENCY_RATIO: float = 0.3

    # Daily 模块独立调度服务的内部控制地址。
    DAILY_PIPELINE_SCHEDULER_URL: str = "http://daily-catalog:9001"

    # 数据库配置
    DATABASE_URL: str = "mysql+aiomysql://dashboard@localhost:3306/vllm_dashboard"
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 15
    DB_POOL_TIMEOUT: int = 60

    # Phase B 拆分逻辑数据库后的独立 URL（第一阶段指向同一实例）
    CONTROL_DATABASE_URL: str = ""
    COLLECTION_DATABASE_URL: str = ""
    TELEMETRY_DATABASE_URL: str = ""

    # JWT 配置
    JWT_SECRET: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440  # 24 小时
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    # 认证限流与反向代理配置
    # 容器内 frontend Nginx 之前若还有外层反向代理/网关，X-Forwarded-For 形如
    # "<真实客户端IP>, <外层网关IP>"，默认剥离末尾 1 跳可信代理避免全站共用限流桶。
    AUTH_TRUSTED_PROXY_HOPS: int = 1
    # 可选显式可信代理 IP/CIDR 列表（逗号分隔）；配置后优先按网段从右向左剥离。
    AUTH_TRUSTED_PROXY_IPS: str = ""
    AUTH_RATE_LIMIT_OAUTH_MAX: int = 120
    AUTH_RATE_LIMIT_LOGIN_MAX: int = 30
    AUTH_RATE_LIMIT_REGISTER_MAX: int = 30
    KUBECONFIG_ENCRYPTION_KEY: str | None = None
    WORKFLOW_ACTIONS_ENCRYPTION_KEY: str | None = None
    # A dedicated, non-login credential restricted to Daily pull delivery.
    DAILY_NOTIFICATION_CONSUMER_TOKEN: SecretStr | None = None

    # Resource metrics can be collected through the production API when the
    # local Docker host cannot reach the Kubernetes API networks directly.
    RESOURCE_METRICS_REMOTE_URL: str = ""
    RESOURCE_METRICS_REMOTE_USERNAME: str = ""
    RESOURCE_METRICS_REMOTE_PASSWORD: str = ""
    RESOURCE_METRICS_REMOTE_TIMEOUT_SECONDS: int = 60

    # Development-only dashboard replay.  When explicitly configured, the
    # resource and NPU queue endpoints return a captured, sanitized response
    # instead of contacting Kubernetes or relying on local CI data.
    NPU_DASHBOARD_REPLAY_SNAPSHOT: str = ""
    NPU_QUEUE_SNAPSHOT_INTERVAL_MINUTES: int = 5
    NPU_QUEUE_SNAPSHOT_RETENTION_DAYS: int = 14
    # Runner collection is expensive and depends on remote Kubernetes APIs.
    # Short-lived single-flight caching plus last-known persistence keeps page
    # reads responsive while a slow cluster is timing out.
    RUNNER_COLLECTION_TIMEOUT_SECONDS: int = 90
    RUNNER_COLLECTION_CACHE_SECONDS: int = 15
    RUNNER_COLLECTION_FAILURE_COOLDOWN_SECONDS: int = 60

    NPU_OCCUPANCY_UPSTREAM_URL: str = "https://pod-history-api.test.osinfra.cn/api/v1/envs/history"
    NPU_OCCUPANCY_TIMEOUT_SECONDS: int = 180
    NPU_OCCUPANCY_VERIFY_TLS: bool = True
    NPU_OCCUPANCY_MAX_WINDOW_SECONDS: int = 2_592_000
    NPU_OCCUPANCY_SYNC_INTERVAL_MINUTES: int = 60
    NPU_OCCUPANCY_SYNC_LOOKBACK_HOURS: int = 6
    # A failed upstream call must not leave the durable sync state in
    # ``running`` forever.  This bounds one invocation; a stale-state lease
    # below is deliberately a little longer to avoid taking over healthy work.
    NPU_OCCUPANCY_SYNC_TIMEOUT_SECONDS: int = 1_200
    NPU_OCCUPANCY_SYNC_LEASE_SECONDS: int = 1_800
    NPU_OCCUPANCY_METADATA_BACKFILL_BATCH_SIZE: int = 500
    NPU_OCCUPANCY_METADATA_BACKFILL_CONCURRENCY: int = 10
    NPU_OCCUPANCY_METADATA_BACKFILL_MAX_PAGES_PER_REPOSITORY: int = 60
    # Page reads reuse a bounded window cache.  It is deliberately short: a
    # successful sync invalidates it immediately, while repeated page opens do
    # not repeatedly parse the same persisted JSON snapshot.
    NPU_OCCUPANCY_RECORDS_CACHE_TTL_SECONDS: int = 60

    # 上游测试（vllm-ascend/upstream-test）配置。
    # 上游用例结果来自该公共仓库的 CSV，无需 token；CI 执行情况来自
    # vllm-project/vllm-ascend 的 E2E-upstream workflow，需要 API 调用。
    UPSTREAM_TEST_ENABLED: bool = True
    UPSTREAM_TEST_SYNC_HOUR: int = 7
    UPSTREAM_TEST_SYNC_MINUTE: int = 30
    UPSTREAM_TEST_CI_OWNER: str = "vllm-project"
    UPSTREAM_TEST_CI_REPO: str = "vllm-ascend"
    UPSTREAM_TEST_CI_WORKFLOW_ID: int | None = 317272094

    # CORS 配置
    # 生产环境应明确指定允许的域名，不要使用 "*"
    CORS_ORIGINS: list[str] = [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://localhost:5000",
        "http://localhost:5173",
        "http://localhost:5174",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:3001",
        "http://127.0.0.1:5000",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
    ]

    # 数据目录
    DATA_DIR: str = "data"  # 数据文件存储目录

    # Agent / Docker LiteLLM routing. Declaring these settings also makes
    # backend/.env work for a locally launched uvicorn process.
    LITELLM_PROXY_URL: str = ""
    LITELLM_MASTER_KEY: str = ""
    LITELLM_CONFIG_FILE: str = "/app/litellm_config.yaml"
    LITELLM_CONTAINER_NAME: str = "vllm-dashboard-litellm"
    AGENT_SERVICE_ENABLED: bool = False
    AGENT_PROXY_ONLY: bool = False
    AGENT_PROXY_ALLOWED_HOSTS: str = "litellm,vllm-dashboard-litellm,vllm-litellm-dev"

    # 数据同步配置
    CI_SYNC_INTERVAL_MINUTES: int = 30  # CI 数据同步间隔（分钟），与生产默认调度保持一致
    CI_SYNC_DAYS_BACK: int = 7  # 自动同步时采集最近 N 天的数据
    CI_SYNC_MAX_RUNS_PER_WORKFLOW: int = 100  # 每个 workflow 最多采集多少条记录
    CI_SYNC_FORCE_FULL_REFRESH: bool = False  # 是否强制全量覆盖刷新
    # Failure analysis spawns a DSH Node.js + MCP Python subprocess (~450-520 MiB).
    # Cap concurrency at 2 by default so a 2 GiB Collector container stays well
    # under its memory limit (~1.3 GiB peak) without risking OOM kills.
    CI_AUTO_FAILURE_ANALYSIS_ENABLED: bool = True
    CI_AUTO_FAILURE_ANALYSIS_MAX_CONCURRENT: int = 2
    NIGHTLY_DATA_SYNC_INTERVAL_MINUTES: int = 120
    DATA_RETENTION_DAYS: int = 365

    # 测试用例退出阈值：超过此天数未运行的用例标记为「已退出」，从监控看板隐藏
    # 与 CI 夜间测试周期对齐——超过一个周期未运行说明用例已不在 vllm-ascend CI 中
    TEST_CASE_STALE_DAYS: int = 7

    # 模型同步配置
    MODEL_SYNC_INTERVAL_MINUTES: int = 60  # 模型报告同步间隔（分钟），默认 1 小时
    MODEL_SYNC_RUNS_LIMIT: int = 100
    MODEL_SYNC_DAYS_BACK: int = 3

    PR_PIPELINE_SYNC_INTERVAL_MINUTES: int = 30
    PR_PIPELINE_DAYS_BACK: int = 7
    # Scheduled PR sync uses an updated_at watermark.  The first run falls
    # back to PR_PIPELINE_DAYS_BACK, then each run is bounded by this cap.
    PR_PIPELINE_MAX_ITEMS_PER_SYNC: int = 50
    PR_PIPELINE_INCREMENTAL_LOOKBACK_MINUTES: int = 15

    # Project Dashboard 配置
    # Git repositories are persistent analysis inputs. Refreshing them once a
    # day is sufficient; individual analyses must use the local snapshot.
    PROJECT_DASHBOARD_CACHE_INTERVAL_MINUTES: int = 1440
    GITHUB_CACHE_DIR: str = ""  # Git 镜像/worktree 存储根目录，默认使用 DATA_DIR

    # External coverage.py artifact synchronization. The upstream CI format
    # remains unchanged; the collector reads coverage.tar and writes the
    # normalized result to MySQL.
    COVERAGE_SYNC_INTERVAL_MINUTES: int = 60
    COVERAGE_DAILY_SYNC_HOUR: int = 3
    COVERAGE_DAILY_SYNC_MINUTE: int = 15
    # Coverage archives are source artifacts: retaining the newest complete
    # daily snapshot is sufficient after normalized data reaches MySQL.
    COVERAGE_ARCHIVE_RETENTION_DAYS: int = 1
    CLAUDE_LOG_RETENTION_DAYS: int = 7
    PR_COVERAGE_TAR_URL: str = "https://vllm-ascend.obs.cn-north-4.myhuaweicloud.com/ci/precision-test/coverage.tar"
    PR_COVERAGE_DOWNLOAD_TIMEOUT_SECONDS: int = 300
    PR_COVERAGE_DOWNLOAD_RETRIES: int = 3
    PR_COVERAGE_LINE_ENABLED: bool = True

    # 每日总结配置
    DAILY_SUMMARY_ENABLED: bool = True  # 是否启用每日总结生成任务
    DAILY_SUMMARY_CRON_HOUR: int = 8  # 每日总结生成时间（小时），默认早上 8 点
    DAILY_SUMMARY_CRON_MINUTE: int = 0  # 每日总结生成时间（分钟）

    # 镜像构建监控与通知
    IMAGE_BUILD_MONITOR_ENABLED: bool = True
    IMAGE_BUILD_MONITOR_INTERVAL_MINUTES: int = 10
    IMAGE_BUILD_MONITOR_SYNC_REMOTE: bool = True
    IMAGE_BUILD_MONITOR_AUTO_ANALYZE_ENABLED: bool = True
    IMAGE_BUILD_MONITOR_AUTO_ANALYZE_MAX_AGE_HOURS: int = 24

    # 每日运行报告邮件推送配置（调度相关）
    REPORT_ENABLED: bool = True
    REPORT_SCHEDULE_HOUR: int = 8
    REPORT_SCHEDULE_MINUTE: int = 30
    REPORT_SUBJECT_TEMPLATE: str = "vLLM Ascend 运行报告 - {date}"
    # SMTP 配置存储在数据库（ProjectDashboardConfig 表），不放在 .env 文件中

    # 上游支持矩阵同步配置
    SUPPORT_MATRIX_SYNC_ENABLED: bool = True
    SUPPORT_MATRIX_SYNC_CRON_HOUR: int = 6
    SUPPORT_MATRIX_SYNC_CRON_MINUTE: int = 0
    SUPPORT_MATRIX_MODELS_PATH: str = "docs/source/user_guide/support_matrix/supported_models.md"
    SUPPORT_MATRIX_FEATURES_PATH: str = "docs/source/user_guide/support_matrix/supported_features.md"
    SUPPORT_MATRIX_COMPAT_PATH: str = "docs/source/user_guide/support_matrix/feature_matrix.md"
    TEST_BOARD_CASE_MATRIX_PATH: str = "resources/test-board/e2e_feature_matrix.csv"

    # 贡献者评估系统配置
    CONTRIBUTOR_SYNC_INTERVAL_MINUTES: int = 360  # 6小时增量采集
    CONTRIBUTOR_QUADRANT_UPDATE_HOUR: int = 2     # 每日 2:00 全量重新评估
    CONTRIBUTOR_QUADRANT_UPDATE_MINUTE: int = 0
    BUILD_OPTIMIZATION_ENABLED: bool = True
    # 多仓库采集配置: owner/repo,owner/repo,... 默认为 GITHUB_OWNER/GITHUB_REPO
    CONTRIBUTOR_REPOS: str = ""
    # 工号提取正则: 从 GitHub email 或 bio 中匹配内部工号
    EMPLOYEE_ID_PATTERN: str = r"\bZ?\d{7,8}\b"

    @field_validator("JWT_SECRET")
    @classmethod
    def validate_jwt_secret(cls, v: str) -> str:
        """验证 JWT 密钥长度"""
        if len(v) < 32:
            raise ValueError("JWT_SECRET must be at least 32 characters long")
        return v

    @field_validator("GITHUB_TOKEN")
    @classmethod
    def validate_github_token(cls, v: str) -> str:
        """验证 GitHub Token 格式"""
        if not v:
            return v
        if not (v.startswith("ghp_") or v.startswith("github_pat_") or len(v) >= 10):
            raise ValueError("GITHUB_TOKEN must be a valid GitHub token (ghp_*, github_pat_*, or valid length)")
        return v

    @property
    def is_production(self) -> bool:
        """是否为生产环境"""
        return self.ENVIRONMENT == "production"

    def report_base_url(self, override: str = "") -> str:
        """报表优先使用公开地址，兼容以前只配置 CORS 来源的部署。"""
        for candidate in (override, self.DASHBOARD_PUBLIC_URL, *self.CORS_ORIGINS):
            if not candidate or "*" in candidate:
                continue
            try:
                url = AnyHttpUrl(candidate)
            except ValidationError:
                continue
            if url.username or url.password or url.query or url.fragment:
                continue
            if self.is_production:
                host = (url.host or "").strip("[]").rstrip(".")
                if host == "localhost" or host.endswith(".localhost"):
                    continue
                try:
                    address = ip_address(host)
                except ValueError:
                    pass  # 域名
                else:
                    if address.is_loopback or address.is_unspecified:
                        continue
            return str(url).rstrip("/")
        return ""


# 全局配置实例
settings = Settings()
