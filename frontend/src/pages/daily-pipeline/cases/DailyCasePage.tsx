import type { ReactNode } from 'react'
import { Button, ConfigProvider, Space, Typography } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { ProCard } from '@ant-design/pro-components'
import '../shared/DailyViewportTable.css'
import './DailyCases.css'

interface DailyCasePageProps {
  title?: string
  saving?: boolean
  onBack?: () => void
  actions?: ReactNode
  viewport?: boolean
  className?: string
  children: ReactNode
}

function DailyCasePage({ title, saving = false, onBack, actions, viewport = false, className, children }: DailyCasePageProps) {
  const spaceClassName = [viewport && 'daily-viewport-page', className].filter(Boolean).join(' ') || undefined
  return (
    <ConfigProvider theme={{
      token: {
        controlHeight: 32, fontSize: 13,
      },
      components: {
        Button: { fontWeight: 400, primaryShadow: 'none' },
        Select: { optionFontSize: 13, optionSelectedFontWeight: 400 },
      },
    }}>
      <Space className={spaceClassName} direction="vertical" size={16} style={{ width: '100%' }}>
        {(title || onBack || actions) && <div className="daily-case-page-header">
          <Space className="daily-cases-actions" size={12}>
            {onBack && <Button icon={<ArrowLeftOutlined />} onClick={onBack} disabled={saving}>返回</Button>}
            {title && <Typography.Text strong>{title}</Typography.Text>}
          </Space>
          {actions && <Space className="daily-cases-actions" size={8}>{actions}</Space>}
        </div>}
        <ProCard>{children}</ProCard>
      </Space>
    </ConfigProvider>
  )
}

export default DailyCasePage
