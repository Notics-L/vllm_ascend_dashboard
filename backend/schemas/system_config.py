from pydantic import BaseModel, Field, SecretStr


class AppConfigData(BaseModel):
    environment: str
    debug: bool
    log_level: str
    timezone: str


class AppConfigUpdate(BaseModel):
    environment: str | None = None
    debug: bool | None = None
    log_level: str | None = None
    timezone: str | None = None


class GitHubConfigData(BaseModel):
    owner: str
    repo: str
    token_configured: bool


class GitHubConfigUpdate(BaseModel):
    owner: str | None = None
    repo: str | None = None
    token: SecretStr | None = None
    clear_token: bool = False


class SyncConfigData(BaseModel):
    ci_sync_interval_minutes: int
    ci_sync_days_back: int
    ci_sync_max_runs_per_workflow: int
    ci_sync_force_full_refresh: bool
    ci_auto_failure_analysis_enabled: bool
    model_sync_interval_minutes: int
    model_sync_days_back: int
    model_sync_runs_limit: int
    data_retention_days: int
    project_dashboard_cache_interval_minutes: int
    github_cache_dir: str


class SyncConfigUpdate(BaseModel):
    ci_sync_interval_minutes: int | None = Field(default=None, ge=1)
    ci_sync_days_back: int | None = Field(default=None, ge=1)
    ci_sync_max_runs_per_workflow: int | None = Field(default=None, ge=1)
    ci_sync_force_full_refresh: bool | None = None
    ci_auto_failure_analysis_enabled: bool | None = None
    model_sync_interval_minutes: int | None = Field(default=None, ge=1)
    model_sync_days_back: int | None = Field(default=None, ge=1)
    model_sync_runs_limit: int | None = Field(default=None, ge=1)
    data_retention_days: int | None = Field(default=None, ge=1)
    project_dashboard_cache_interval_minutes: int | None = Field(default=None, ge=1)
    github_cache_dir: str | None = None


class SmtpConfigData(BaseModel):
    enabled: bool
    host: str
    port: int
    username: str
    has_password: bool
    from_address: str
    use_tls: bool


class SmtpConfigUpdate(BaseModel):
    enabled: bool | None = None
    host: str | None = None
    port: int | None = Field(default=None, ge=1, le=65535)
    username: str | None = None
    password: SecretStr | None = None
    from_address: str | None = None
    use_tls: bool | None = None


class SystemConfigData(BaseModel):
    app: AppConfigData
    github: GitHubConfigData
    sync: SyncConfigData
    smtp: SmtpConfigData


class SystemStatusData(BaseModel):
    environment: str
    database_connected: bool
    github_configured: bool
    ci_sync_interval_minutes: int
