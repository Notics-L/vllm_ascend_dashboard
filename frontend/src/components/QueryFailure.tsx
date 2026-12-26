import { Alert, Button } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'

interface QueryFailureProps {
  subject: string
  retrying: boolean
  onRetry: () => unknown
  hasData?: boolean
  error?: unknown
}

function hintFor(error: unknown) {
  if (!isAxiosError(error)) return undefined
  switch (error.response?.status) {
    case 403: return '当前账号没有访问权限。'
    case 404: return '接口未找到（404），请检查后端版本。'
    case 502:
    case 503:
    case 504: return '服务暂时不可用，请稍后重试。'
    case undefined: return '无法连接服务，请检查网络或稍后重试。'
  }
}

/** Render outside horizontally scrolling tables so the retry action stays in view. */
export function QueryFailure({ subject, retrying, onRetry, hasData, error }: QueryFailureProps) {
  return (
    <Alert
      className="workspace-query-failure"
      type={hasData ? 'warning' : 'error'}
      showIcon
      message={hasData ? `${subject}刷新失败，当前显示上次加载的结果` : `${subject}加载失败`}
      description={hintFor(error)}
      action={(
        <Button size="small" icon={<ReloadOutlined />} loading={retrying} onClick={() => void onRetry()}>
          重试
        </Button>
      )}
    />
  )
}
