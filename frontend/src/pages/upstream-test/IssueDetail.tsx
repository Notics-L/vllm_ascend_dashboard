import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Card, Empty, Input, Space, Table, Tabs, Typography } from 'antd'
import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'

import { getUpstreamOverview, listUpstreamIssues } from '../../services/upstreamTest'
import { issueColumns } from './columns'
import { ISSUE_TABLE_WIDTH } from './constants'
import './upstream-test.css'

const { Title } = Typography

type IssueState = 'open' | 'resolved' | 'other'

export default function UpstreamIssueDetail() {
  const navigate = useNavigate()
  const [state, setState] = useState<IssueState>('open')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)

  const overviewQuery = useQuery({
    queryKey: ['upstream-test', 'overview'],
    queryFn: getUpstreamOverview,
  })
  const summary = overviewQuery.data?.issues?.summary || {}

  const issuesQuery = useQuery({
    queryKey: ['upstream-test', 'issues', state, keyword, page],
    queryFn: () =>
      listUpstreamIssues({ state, keyword: keyword || undefined, page, page_size: 20 }),
  })

  return (
    <div className="up-page">
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Card size="small">
          <div className="up-header-row">
            <div className="up-header-title-line">
              <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate('/upstream-test')}>
                返回
              </Button>
              <Title level={5} style={{ margin: 0 }}>
                全量 issue 情况
              </Title>
            </div>
          </div>
        </Card>

        <Card size="small">
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Tabs
              activeKey={state}
              onChange={(key) => {
                setState(key as IssueState)
                setPage(1)
              }}
              items={[
                { key: 'open', label: `未关闭 ${summary.open ?? 0}` },
                { key: 'resolved', label: `已修复 ${summary.resolved ?? 0}` },
                { key: 'other', label: `其他 ${summary.other ?? 0}` },
              ]}
            />
            <div className="up-toolbar">
              <div className="up-toolbar-filters">
                <Input.Search
                  allowClear
                  placeholder="按标题搜索"
                  style={{ width: 320, maxWidth: '100%' }}
                  onSearch={(value) => {
                    setKeyword(value)
                    setPage(1)
                  }}
                />
              </div>
              <div className="up-toolbar-actions">
                <Button icon={<ReloadOutlined />} loading={issuesQuery.isRefetching} disabled={issuesQuery.isLoading} onClick={() => issuesQuery.refetch()}>
                  刷新
                </Button>
              </div>
            </div>
            <Table
              size="small"
              rowKey="id"
              loading={issuesQuery.isLoading}
              dataSource={issuesQuery.data?.items || []}
              columns={issueColumns()}
              scroll={{ x: ISSUE_TABLE_WIDTH }}
              pagination={{
                current: page,
                pageSize: 20,
                total: issuesQuery.data?.total || 0,
                showSizeChanger: false,
                onChange: setPage,
                showTotal: (total) => `共 ${total} 条`,
              }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无数据"
                    className="up-empty-compact"
                  />
                ),
              }}
            />
          </Space>
        </Card>
      </Space>
    </div>
  )
}
