import { request } from '@umijs/max';
import type { ApiResponse } from '@/requestErrorConfig';

export type UserRole = 'admin' | 'maintainer' | 'user';

export type UserRecord = {
  id: number;
  username: string;
  email?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  github_id?: number | null;
  role: UserRole;
  is_active: boolean;
  last_login_at?: string | null;
  created_at: string;
};

export type PageData<T> = {
  items: T[];
  total: number;
  page: number;
  page_size: number;
};

export async function listUsers(params: {
  page?: number;
  page_size?: number;
  keyword?: string;
  role?: UserRole;
}): Promise<PageData<UserRecord>> {
  const result = await request<ApiResponse<PageData<UserRecord>>>(
    '/api/v1/users',
    { params },
  );
  return (
    result.data ?? {
      items: [],
      total: 0,
      page: params.page ?? 1,
      page_size: params.page_size ?? 20,
    }
  );
}

export async function createUser(payload: {
  username: string;
  password: string;
  role: UserRole;
  email?: string;
  display_name?: string;
}): Promise<UserRecord> {
  const result = await request<ApiResponse<UserRecord>>('/api/v1/users', {
    method: 'POST',
    data: payload,
  });
  return result.data;
}

export async function updateUser(
  userId: number,
  payload: { role?: UserRole; is_active?: boolean },
): Promise<UserRecord> {
  const result = await request<ApiResponse<UserRecord>>(
    `/api/v1/users/${userId}`,
    {
      method: 'PATCH',
      data: payload,
    },
  );
  return result.data;
}

export type RoleMeta = {
  name: string;
  label: string;
  description: string;
  permissions: string[];
};

export type PermissionItem = {
  code: string;
  label: string;
  group: string;
  roles_expression: string;
  allowed_roles: string[];
};

export type RoleMatrix = {
  roles: RoleMeta[];
  permissions: PermissionItem[];
};

export async function getRoleMatrix(): Promise<RoleMatrix> {
  const result = await request<ApiResponse<RoleMatrix>>(
    '/api/v1/users/role-matrix',
  );
  return result.data ?? { roles: [], permissions: [] };
}

export async function resetUserPassword(
  userId: number,
  newPassword: string,
): Promise<void> {
  await request<ApiResponse<null>>(`/api/v1/users/${userId}/reset-password`, {
    method: 'POST',
    data: { new_password: newPassword },
  });
}
