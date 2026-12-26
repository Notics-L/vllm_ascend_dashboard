import { Navigate, useSearchParams } from 'react-router-dom'
import { LoadingState } from '../components/LoadingFeedback'
import { useCurrentUser } from '../hooks/useCurrentUser'

const ADMIN_TAB_REDIRECTS: Record<string, string> = {
  users: '/admin/users',
  'workflow-actions': '/admin/users/permissions',
  config: '/admin/system',
  'project-board': '/admin/project-board-config',
  'ci-board': '/admin/ci-board-config',
  'model-board': '/admin/model-board-config',
  'resource-board': '/admin/resource-dashboard-config',
  'resource-dashboard': '/admin/resource-dashboard-config',
}

function AdminIndexRedirect() {
  const [searchParams] = useSearchParams()
  const { data: currentUser, isLoading } = useCurrentUser()

  if (isLoading && !currentUser) {
    return <LoadingState layout="page" label="正在跳转…" />
  }

  const tab = searchParams.get('tab')
  const mappedTarget = tab ? ADMIN_TAB_REDIRECTS[tab] : undefined
  const fallbackTarget = currentUser?.role === 'super_admin'
    ? '/admin/system'
    : '/admin/project-board-config'
  const targetPath = mappedTarget ?? fallbackTarget

  const nextParams = new URLSearchParams(searchParams)
  nextParams.delete('tab')
  const remainingQuery = nextParams.toString()
  const destination = remainingQuery ? `${targetPath}?${remainingQuery}` : targetPath

  return <Navigate to={destination} replace />
}

export default AdminIndexRedirect
