import type { CSSProperties } from 'react'
import { Space, Tag, Tooltip } from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClockCircleOutlined,
  MinusCircleOutlined,
  PlayCircleOutlined,
  SyncOutlined,
  AppstoreOutlined,
} from '@ant-design/icons'
import type { CIRunJobStats } from '../services/ci'

/**
 * Dedicated semantic blue tokens for info/running statuses, decoupled from
 * user-selectable --brand-* accents (so rose/amber accents never read as errors).
 */
const INFO_TAG_STYLE: CSSProperties = {
  color: 'var(--info-text, #0969da)',
  background: 'var(--info-surface, rgba(9, 105, 218, 0.1))',
  borderColor: 'var(--info-border, rgba(9, 105, 218, 0.28))',
}

const isSemanticInfoColor = (color: string) => color === 'blue' || color === 'processing'

/**
 * Render status tag for CI workflow/job status - Stripe Design System
 */
export const renderStatusTag = (status: string) => {
  const statusMap: Record<string, { color: string; icon: React.ReactElement; text: string }> = {
    completed: { color: 'blue', icon: <CheckCircleOutlined />, text: '已完成' },
    in_progress: { color: 'processing', icon: <SyncOutlined spin />, text: '进行中' },
    queued: { color: 'default', icon: <ClockCircleOutlined />, text: '等待中' },
  }
  const config = statusMap[status] || { color: 'default', icon: <ClockCircleOutlined />, text: status }
  const isInfo = isSemanticInfoColor(config.color)
  return (
    <Tag
      color={config.color}
      icon={config.icon}
      className={isInfo ? 'stripe-ci-tag ci-tag-info' : 'stripe-ci-tag'}
      style={isInfo ? INFO_TAG_STYLE : undefined}
    >
      {config.text}
    </Tag>
  )
}

/**
 * Render conclusion tag for CI workflow/job conclusion
 * Handles all possible conclusion values from GitHub Actions - Stripe Design System
 */
export const renderConclusionTag = (conclusion: string | null) => {
  if (!conclusion) return <span className="stripe-ci-empty">-</span>

  const conclusionMap: Record<string, { color: string; icon: React.ReactElement; text: string }> = {
    success: { color: 'success', icon: <CheckCircleOutlined />, text: '成功' },
    failure: { color: 'error', icon: <CloseCircleOutlined />, text: '失败' },
    cancelled: { color: 'warning', icon: <ClockCircleOutlined />, text: '已取消' },
    skipped: { color: 'default', icon: <ClockCircleOutlined />, text: '已跳过' },
    timed_out: { color: 'error', icon: <CloseCircleOutlined />, text: '超时' },
    action_required: { color: 'warning', icon: <ClockCircleOutlined />, text: '需处理' },
    stale: { color: 'default', icon: <ClockCircleOutlined />, text: '已过期' },
    startup_failure: { color: 'error', icon: <CloseCircleOutlined />, text: '启动失败' },
    neutral: { color: 'default', icon: <ClockCircleOutlined />, text: '中性' },
  }
  const config = conclusionMap[conclusion] || { color: 'default', icon: <ClockCircleOutlined />, text: conclusion }
  return (
    <Tag
      color={config.color}
      icon={config.icon}
      className="stripe-ci-tag"
    >
      {config.text}
    </Tag>
  )
}

/**
 * Format duration in seconds to human-readable string - Stripe Design System
 */
export const formatDuration = (seconds: number | null) => {
  if (!seconds || seconds < 0) return '-'
  // 取整到秒
  const secs = Math.round(seconds)
  const hours = Math.floor(secs / 3600)
  const minutes = Math.floor((secs % 3600) / 60)
  const remainingSecs = secs % 60

  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${remainingSecs}s`
  }
  return `${remainingSecs}s`
}

/**
 * Render hardware tag with consistent colors - Stripe Design System
 */
export const renderHardwareTag = (hardware: string | null) => {
  if (!hardware || hardware === 'unknown') return '-'
  const colorMap: Record<string, string> = {
    A2: 'green',
    A3: 'blue',
    '310P': 'orange',
  }
  const color = colorMap[hardware] || 'default'
  const isInfo = isSemanticInfoColor(color)
  return (
    <Tag
      color={color}
      className={isInfo ? 'stripe-hardware-tag ci-tag-info' : 'stripe-hardware-tag'}
      style={isInfo ? INFO_TAG_STYLE : undefined}
    >
      {hardware}
    </Tag>
  )
}

export const renderRunJobStats = (stats?: CIRunJobStats | null) => {
  if (!stats) return <span className="stripe-ci-empty">-</span>
  const items = [
    { key: 'total', value: stats.total, color: 'default', icon: <AppstoreOutlined />, label: '总 Job 数' },
    { key: 'executed', value: stats.executed, color: 'blue', icon: <PlayCircleOutlined />, label: '实际执行数' },
    { key: 'skipped', value: stats.skipped, color: 'default', icon: <MinusCircleOutlined />, label: '已跳过数' },
    { key: 'success', value: stats.success, color: 'success', icon: <CheckCircleOutlined />, label: '成功数' },
    { key: 'failure', value: stats.failure, color: 'error', icon: <CloseCircleOutlined />, label: '失败数' },
    { key: 'running', value: stats.in_progress, color: 'processing', icon: <SyncOutlined spin={stats.in_progress > 0} />, label: '进行中数' },
    { key: 'cancelled', value: stats.cancelled, color: 'warning', icon: <ClockCircleOutlined />, label: '已取消数' },
  ]
  return (
    <Space size={4} wrap>
      {items.map((item) => {
        const isInfo = isSemanticInfoColor(item.color)
        return (
          <Tooltip key={item.key} title={`${item.label}：${item.value}`}>
            <Tag
              color={item.color}
              icon={item.icon}
              className={isInfo ? 'ci-tag-info' : undefined}
              style={{
                marginInlineEnd: 0,
                cursor: 'default',
                ...(isInfo ? INFO_TAG_STYLE : undefined),
              }}
            >
              <span style={{ paddingInlineStart: 6, fontVariantNumeric: 'tabular-nums' }} aria-label={String(item.value)}>{String(item.value)}</span>
            </Tag>
          </Tooltip>
        )
      })}
    </Space>
  )
}
