/**
 * Dynamic permission map driven directly by backend `permissions.json` via `/api/v1/auth/me`.
 * Adding a new page/permission only requires updating `backend/permissions.json` and `config/routes.ts`.
 * @see https://umijs.org/docs/max/access#access
 */
export default function access(
  initialState: { currentUser?: API.CurrentUser } | undefined,
) {
  const perms = initialState?.currentUser?.permissions ?? [];
  const permMap: Record<string, boolean> = {};
  for (const code of perms) {
    permMap[code] = true;
  }

  return {
    ...permMap,
    canAdmin: Boolean(permMap['system.users:manage']),
    hasPermission: (code: string) => Boolean(permMap[code]),
  };
}
