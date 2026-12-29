import { useMemo } from 'react'
import { useCurrentUser } from './useCurrentUser'
import { permissionCheck } from '../utils/routeAccess'

export function usePermissions() {
  const { data, isError } = useCurrentUser()
  const authenticated = !isError && data?.is_active === true
  const codes = authenticated ? data.permissions : undefined
  return useMemo(() => permissionCheck(codes, authenticated), [codes, authenticated])
}
