import { request } from '@umijs/max';
import type { ApiResponse } from '@/requestErrorConfig';

export type AppConfig = {
  environment: string;
  debug: boolean;
  log_level: string;
  timezone: string;
};

export type AppConfigUpdate = Partial<AppConfig>;

export type GitHubConfig = {
  owner: string;
  repo: string;
  token_configured: boolean;
};

export type GitHubConfigUpdate = {
  owner?: string;
  repo?: string;
  token?: string;
  clear_token?: boolean;
};

export type SyncConfig = {
  ci_sync_interval_minutes: number;
  ci_sync_days_back: number;
  ci_sync_max_runs_per_workflow: number;
  ci_sync_force_full_refresh: boolean;
  ci_auto_failure_analysis_enabled: boolean;
  model_sync_interval_minutes: number;
  model_sync_days_back: number;
  model_sync_runs_limit: number;
  data_retention_days: number;
  project_dashboard_cache_interval_minutes: number;
  github_cache_dir: string;
};

export type SyncConfigUpdate = Partial<SyncConfig>;

export type SmtpConfig = {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  has_password: boolean;
  from_address: string;
  use_tls: boolean;
};

export type SmtpConfigUpdate = {
  enabled?: boolean;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  from_address?: string;
  use_tls?: boolean;
};

export type SystemConfigData = {
  app: AppConfig;
  github: GitHubConfig;
  sync: SyncConfig;
  smtp: SmtpConfig;
};

export type SystemStatus = {
  environment: string;
  database_connected: boolean;
  github_configured: boolean;
  ci_sync_interval_minutes: number;
};

export async function getSystemConfig(): Promise<SystemConfigData> {
  const result = await request<ApiResponse<SystemConfigData>>(
    '/api/v1/system/config',
  );
  return result.data;
}

export async function getSystemStatus(): Promise<SystemStatus> {
  const result = await request<ApiResponse<SystemStatus>>(
    '/api/v1/system/config/status',
  );
  return result.data;
}

export async function updateAppConfig(
  payload: AppConfigUpdate,
): Promise<AppConfig> {
  const result = await request<ApiResponse<AppConfig>>(
    '/api/v1/system/config/app',
    { method: 'PUT', data: payload },
  );
  return result.data;
}

export async function updateGitHubConfig(
  payload: GitHubConfigUpdate,
): Promise<GitHubConfig> {
  const result = await request<ApiResponse<GitHubConfig>>(
    '/api/v1/system/config/github',
    { method: 'PUT', data: payload },
  );
  return result.data;
}

export async function updateSyncConfig(
  payload: SyncConfigUpdate,
): Promise<SyncConfig> {
  const result = await request<ApiResponse<SyncConfig>>(
    '/api/v1/system/config/sync',
    { method: 'PUT', data: payload },
  );
  return result.data;
}

export async function updateSmtpConfig(
  payload: SmtpConfigUpdate,
): Promise<SmtpConfig> {
  const result = await request<ApiResponse<SmtpConfig>>(
    '/api/v1/system/config/smtp',
    { method: 'PUT', data: payload },
  );
  return result.data;
}
