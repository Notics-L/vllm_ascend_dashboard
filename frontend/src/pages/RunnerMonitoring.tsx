import { useMemo } from 'react'
import { Button, Space, Tabs } from 'antd'
import { useSearchParams } from 'react-router-dom'
import { usePermissions } from '../hooks/usePermissions'
import ResourceInventoryTab from './resource-inventory/ResourceInventoryTab'
import OverviewTab from './runner-monitoring/OverviewTab'
import InstancesTab from './runner-monitoring/InstancesTab'
import PoolsTab from './runner-monitoring/PoolsTab'
import JobsTab from './runner-monitoring/JobsTab'
import CapacityTab from './runner-monitoring/CapacityTab'
import AlertsTab from './runner-monitoring/AlertsTab'
import CollectionTab from './runner-monitoring/CollectionTab'
import type { RunnerInstanceFilters, RunnerJobFilters } from '../services/runnerMonitoring'

const DOC_CLUSTER_URL = 'https://ascend-gha-runners.github.io/docs/Cluster/'
const DOC_RESOURCES_URL = 'https://ascend-gha-runners.github.io/docs/cluster-resources/'
const DOC_SOURCE_URL = 'https://github.com/ascend-gha-runners/docs'

const TAB_KEYS = ['overview', 'instances', 'pools', 'jobs', 'capacity', 'alerts', 'collection', 'inventory']

export default function RunnerMonitoring() {
  const [searchParams, setSearchParams] = useSearchParams()
  const queryString = searchParams.toString()
  const canViewInventory = usePermissions()('resource.read')
  const tab = searchParams.get('tab') || 'overview'
  const activeTab = TAB_KEYS.includes(tab) && (tab !== 'inventory' || canViewInventory) ? tab : 'overview'

  const navigate = (tab: string, params: Record<string, string> = {}) => {
    const next = new URLSearchParams()
    next.set('tab', tab)
    Object.entries(params).forEach(([key, value]) => {
      if (value) next.set(key, value)
    })
    setSearchParams(next, { replace: true })
  }

  const handleTabChange = (key: string) => {
    navigate(key)
  }

  const instanceFilters = useMemo<RunnerInstanceFilters>(() => ({
    status: searchParams.get('status') || undefined,
    cluster: searchParams.get('cluster') || undefined,
    repository: searchParams.get('repository') || undefined,
    label: searchParams.get('label') || undefined,
    q: searchParams.get('q') || undefined,
  }), [searchParams])
  const jobFilters = useMemo<RunnerJobFilters>(() => ({
    status: searchParams.get('status') || undefined,
    repository: searchParams.get('repository') || undefined,
    pool: searchParams.get('pool') || undefined,
  }), [searchParams])
  const focusCluster = searchParams.get('cluster')

  const tabKey = (key: string) => `${key}-${queryString}`

  const isViewportTab = activeTab === 'instances' || activeTab === 'jobs' || activeTab === 'alerts'

  return (
    <div className={`ws-container-scope ws-stack${isViewportTab ? ' ws-viewport-page' : ''}`}>
      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={handleTabChange}
        tabBarExtraContent={(
          <Space wrap size={8}>
            <Button size="small" href={DOC_CLUSTER_URL} target="_blank" rel="noreferrer">Cluster Map</Button>
            <Button size="small" href={DOC_RESOURCES_URL} target="_blank" rel="noreferrer">资源台账文档</Button>
            <Button size="small" href={DOC_SOURCE_URL} target="_blank" rel="noreferrer">文档源码</Button>
          </Space>
        )}
        items={[
          {
            key: 'overview',
            label: '总览',
            children: (
              <OverviewTab
                key={tabKey('overview')}
                active={activeTab === 'overview'}
                onNavigate={navigate}
                onOpenCollection={() => navigate('collection')}
              />
            ),
          },
          {
            key: 'instances',
            label: 'Runner 实例',
            children: (
              <InstancesTab
                key={tabKey('instances')}
                active={activeTab === 'instances'}
                initialFilters={instanceFilters}
                onOpenCollection={() => navigate('collection')}
              />
            ),
          },
          {
            key: 'pools',
            label: '资源池',
            children: (
              <PoolsTab
                key={tabKey('pools')}
                active={activeTab === 'pools'}
                onNavigate={navigate}
              />
            ),
          },
          {
            key: 'jobs',
            label: '队列与任务',
            children: (
              <JobsTab
                key={tabKey('jobs')}
                active={activeTab === 'jobs'}
                initialFilters={jobFilters}
              />
            ),
          },
          {
            key: 'capacity',
            label: '容量分析',
            children: <CapacityTab active={activeTab === 'capacity'} />,
          },
          {
            key: 'alerts',
            label: '告警',
            children: <AlertsTab active={activeTab === 'alerts'} />,
          },
          {
            key: 'collection',
            label: '采集状态',
            children: (
              <CollectionTab
                key={tabKey('collection')}
                active={activeTab === 'collection'}
              />
            ),
          },
          ...(canViewInventory ? [{
            key: 'inventory',
            label: '资源拓扑',
            children: (
              <ResourceInventoryTab
                key={tabKey('inventory')}
                focusCluster={activeTab === 'inventory' ? focusCluster : null}
              />
            ),
          }] : []),
        ]}
      />
    </div>
  )
}
