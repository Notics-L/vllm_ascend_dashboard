import { useState } from 'react'
import { Tabs } from 'antd'
import { usePermissions } from '../../../hooks/usePermissions'
import DailyCasePage from '../cases/DailyCasePage'
import DailyTriggerSettings from '../trigger'
import AnalysisModel from './AnalysisModel'
import NotificationConfig from './NotificationConfig'
import '../shared/DailyStableTabs.css'

export default function DailyPipelineConfiguration() {
  const [activeTab, setActiveTab] = useState('trigger')
  const can = usePermissions()
  return <DailyCasePage viewport className="daily-config-viewport-page">
    <Tabs className="daily-configuration-tabs" activeKey={activeTab} onChange={setActiveTab} animated={false} items={[
      { key: 'trigger', label: '流水线触发', forceRender: true, children: <DailyTriggerSettings active={activeTab === 'trigger'} canEdit={can('daily.config.edit')} /> },
      ...(can('daily.config.notify_view') ? [{ key: 'notification', label: '消息通知', forceRender: true, children: <NotificationConfig active={activeTab === 'notification'} canEdit={can('daily.config.notify')} /> }] : []),
      ...(can('daily.config.model_view') ? [{ key: 'analysis', label: '分析模型', forceRender: true, children: <AnalysisModel active={activeTab === 'analysis'} canEdit={can('daily.config.model_manage')} /> }] : []),
    ]} />
  </DailyCasePage>
}
