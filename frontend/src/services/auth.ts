import { request } from '@umijs/max';
import {
  type ApiResponse,
  extractApiErrorMessage,
} from '@/requestErrorConfig';

type Credentials = {
  username: string;
  password: string;
};

type SessionUser = {
  id: number;
  username: string;
  email?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  role: string;
  has_password?: boolean;
  permissions: string[];
};

export type AuthProviders = {
  email_register: boolean;
  github_oauth: boolean;
};

type RegisterByEmailPayload = {
  username: string;
  email: string;
  code: string;
  password: string;
};

type ChangePasswordPayload = {
  current_password: string;
  new_password: string;
};

const silentOptions = { skipErrorHandler: true } as const;

export async function getAuthProviders(): Promise<AuthProviders> {
  const result = await request<ApiResponse<AuthProviders>>(
    '/api/v1/auth/providers',
    silentOptions,
  );
  return result.data ?? { email_register: true, github_oauth: false };
}

export async function login(credentials: Credentials): Promise<void> {
  const result = await request<ApiResponse<null>>('/api/v1/auth/login', {
    ...silentOptions,
    method: 'POST',
    data: credentials,
  });
  if (result.code !== 'ok') {
    throw new Error(result.message || 'Unexpected login response');
  }
}

export async function sendRegisterCode(email: string): Promise<string> {
  const result = await request<ApiResponse<null>>(
    '/api/v1/auth/register/code',
    {
      ...silentOptions,
      method: 'POST',
      data: { email },
    },
  );
  return result.message;
}

export async function registerByEmail(
  payload: RegisterByEmailPayload,
): Promise<void> {
  const result = await request<ApiResponse<SessionUser>>(
    '/api/v1/auth/register',
    {
      ...silentOptions,
      method: 'POST',
      data: payload,
    },
  );
  if (result.code !== 'ok') {
    throw new Error(result.message || 'Unexpected register response');
  }
}

export function getGitHubLoginUrl(redirect?: string | null): string {
  if (redirect?.startsWith('/') && !redirect.startsWith('//')) {
    return `/api/v1/auth/github/login?redirect=${encodeURIComponent(redirect)}`;
  }
  return '/api/v1/auth/github/login';
}

export async function currentUser(): Promise<API.CurrentUser> {
  const { code, data, message } = await request<ApiResponse<SessionUser>>(
    '/api/v1/auth/me',
    silentOptions,
  );
  if (code !== 'ok' || !data) {
    throw new Error(message || 'Unexpected current user response');
  }
  return {
    userid: String(data.id),
    name: data.display_name || data.username,
    email: data.email ?? undefined,
    avatar: data.avatar_url ?? undefined,
    access: data.role,
    permissions: data.permissions ?? [],
  };
}

export async function changePassword(
  payload: ChangePasswordPayload,
): Promise<void> {
  await request<ApiResponse<null>>('/api/v1/auth/password', {
    method: 'POST',
    data: payload,
  });
}

export async function logout(): Promise<void> {
  const result = await request<ApiResponse<null>>('/api/v1/auth/logout', {
    ...silentOptions,
    method: 'POST',
  });
  if (result.code !== 'ok') {
    throw new Error(result.message || 'Unexpected logout response');
  }
}

export const authErrorMessage = extractApiErrorMessage;
