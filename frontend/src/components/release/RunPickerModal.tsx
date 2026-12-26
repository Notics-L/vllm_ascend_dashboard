import { useEffect, useMemo, useState } from 'react'
import { Button, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd'
import { ReloadOutlined, SwapOutlined } from '@ant-design/icons'
import type { ThirdPartyRunItem } from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'
import RunStatusTag from './RunStatusTag'

const { Text } = Typography

export interface RunPickerModalProps {
  open: boolean
  runs: ThirdPartyRunItem[]
  loading?: boolean
  selectedRunId?: number
  title?: string
  emptyText?: string
  onClose: () => void
  onSelect: (run: ThirdPartyRunItem) => void
  onRefresh?: () => void
}

export default function RunPickerModal({
  open,
  runs,
  loading = false,
  selectedRunId,
  title = '选择构建执行',
  emptyText = '暂无可选构建执行',
  onClose,
  onSelect,
  onRefresh,
}: RunPickerModalProps) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')

  useEffect(() => {
    if (!open) {
      setSearch('')
      setStatusFilter('all')
    }
  }, [open])

  const filteredRuns = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return runs.filter((run) => {
      if (statusFilter !== 'all' && run.status !== statusFilter) return false
      if (!keyword) return true
      return [
        `#${run.github_run_id}`,
        String(run.github_run_id),
        run.branch || '',
        run.commit_sha || '',
      ].some((value) => value.toLowerCase().includes(keyword))
    })
  }, [runs, search, statusFilter])

  return (
    <Modal
      title={<span><SwapOutlined style={{ marginRight: 6, color: 'var(--brand-text, var(--brand-700))' }} />{title}</span>}
      open={open}
      onCancel={onClose}
      footer={null}
      width={980}
      style={{ maxWidth: '95vw', top: 24 }}
      destroyOnHidden
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
        <Space wrap size={12}>
          <Input
            allowClear
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索 Run ID / 分支 / Commit"
            style={{ width: 280 }}
          />
          <Select
            value={statusFilter}
            onChange={setStatusFilter}
            style={{ width: 150 }}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '成功', value: 'success' },
              { label: '失败', value: 'failure' },
              { label: '已取消', value: 'cancelled' },
              { label: '进行中', value: 'in_progress' },
              { label: '排队中', value: 'queued' },
            ]}
          />
          <Text type="secondary">共 {filteredRuns.length} 次执行</Text>
        </Space>
        {onRefresh && (
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>
            刷新
          </Button>
        )}
      </div>
      <Table
        dataSource={filteredRuns}
        rowKey="id"
        size="small"
        loading={loading}
        pagination={{ pageSize: 10, showTotal: (total) => `共 ${total} 次执行` }}
        scroll={{ x: 'max-content', y: 420 }}
        onRow={(record) => ({
          onClick: () => onSelect(record),
          style: { cursor: 'pointer' },
        })}
        rowClassName={(record) => (record.id === selectedRunId ? 'run-picker-selected' : '')}
        locale={{ emptyText }}
        columns={[
          {
            title: 'Run #',
            dataIndex: 'github_run_id',
            width: 130,
            render: (value: number) => <Tag color="blue">#{value}</Tag>,
          },
          {
            title: '执行时间',
            dataIndex: 'created_at',
            width: 180,
            render: (value: string | null) => (value ? formatTimezone(value) : '—'),
          },
          {
            title: '分支',
            dataIndex: 'branch',
            width: 180,
            render: (value: string | null) => (value ? <Tag>{value}</Tag> : '—'),
          },
          {
            title: 'Commit',
            dataIndex: 'commit_sha',
            width: 100,
            render: (value: string) => (value ? <code style={{ fontSize: 13 }}>{value}</code> : '—'),
          },
          {
            title: '组件数',
            dataIndex: 'component_count',
            width: 90,
            align: 'right' as const,
            render: (value: number) => <Tag style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</Tag>,
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 110,
            render: (value: string) => <RunStatusTag status={value} />,
          },
          {
            title: '操作',
            width: 90,
            align: 'center' as const,
            render: (_: unknown, record: ThirdPartyRunItem) => (
              <Button
                type="link"
                size="small"
                onClick={(event) => {
                  event.stopPropagation()
                  onSelect(record)
                }}
              >
                {record.id === selectedRunId ? '已选择' : '选择'}
              </Button>
            ),
          },
        ]}
      />
    </Modal>
  )
}
