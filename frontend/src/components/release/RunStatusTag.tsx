import { Tag } from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  SyncOutlined,
} from '@ant-design/icons'

export default function RunStatusTag({ status }: { status?: string }) {
  const map: Record<string, { color: string; label: string; icon?: React.ReactNode }> = {
    success: { color: 'success', label: '成功', icon: <CheckCircleOutlined /> },
    failure: { color: 'error', label: '失败', icon: <ExclamationCircleOutlined /> },
    cancelled: { color: 'default', label: '已取消', icon: <CloseCircleOutlined /> },
    skipped: { color: 'default', label: '已跳过' },
    in_progress: { color: 'processing', label: '进行中', icon: <SyncOutlined spin /> },
    queued: { color: 'warning', label: '排队中' },
    timed_out: { color: 'error', label: '超时' },
    startup_failure: { color: 'error', label: '启动失败' },
    action_required: { color: 'warning', label: '待处理' },
  }
  const info = map[status || ''] || { color: 'default', label: status ? '未知' : '—' }
  return <Tag color={info.color}>{info.icon} {info.label}</Tag>
}
