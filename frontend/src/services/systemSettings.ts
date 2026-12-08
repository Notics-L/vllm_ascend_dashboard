import { request } from '@umijs/max';
import type { ApiResponse } from '@/requestErrorConfig';

export type EmailSenderMode = 'smtp' | 'console';

export type EmailAuthSettings = {
  enabled: boolean;
  sender_mode: EmailSenderMode;
  smtp_host?: string | null;
  smtp_port: number;
  smtp_username?: string | null;
  has_smtp_password: boolean;
  smtp_from?: string | null;
  smtp_use_tls: boolean;
};

export type GitHubOAuthSettings = {
  enabled: boolean;
  client_id?: string | null;
  has_client_secret: boolean;
  redirect_uri?: string | null;
};

export type AuthSettingsData = {
  email: EmailAuthSettings;
  github: GitHubOAuthSettings;
};

export async function getAuthSettings(): Promise<AuthSettingsData> {
  const result = await request<ApiResponse<AuthSettingsData>>(
    '/api/v1/system/auth-settings',
  );
  return result.data;
}

export async function updateEmailAuthSettings(payload: {
  enabled: boolean;
  sender_mode: EmailSenderMode;
  smtp_host?: string;
  smtp_port: number;
  smtp_username?: string;
  smtp_password?: string;
  smtp_from?: string;
  smtp_use_tls: boolean;
}): Promise<EmailAuthSettings> {
  const result = await request<ApiResponse<EmailAuthSettings>>(
    '/api/v1/system/auth-settings/email',
    {
      method: 'PUT',
      data: payload,
    },
  );
  return result.data;
}

export async function sendTestEmail(toEmail: string): Promise<string> {
  const result = await request<ApiResponse<null>>(
    '/api/v1/system/auth-settings/email/test',
    {
      method: 'POST',
      data: { to_email: toEmail },
    },
  );
  return result.message;
}

export async function updateGitHubAuthSettings(payload: {
  enabled: boolean;
  client_id?: string;
  client_secret?: string;
  redirect_uri?: string;
}): Promise<GitHubOAuthSettings> {
  const result = await request<ApiResponse<GitHubOAuthSettings>>(
    '/api/v1/system/auth-settings/github',
    {
      method: 'PUT',
      data: payload,
    },
  );
  return result.data;
}
