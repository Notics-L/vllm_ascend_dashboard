import { memo, useMemo, useState } from 'react'
import { Alert, Card, Empty, Input, Select, Space, Table, Tag, Typography } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'

import { useTestCaseFeatureMatrix } from '../hooks/useTestBoard'
import type { TestCaseFeatureColumn, TestCaseFeatureMatrixRow } from '../services/testBoard'

const { Text } = Typography

const DIRECTORY_COLORS: Record<string, string> = {
  nightly: 'blue',
  pull_request: 'purple',
  weekly: 'cyan',
}

function renderFeatureCell(value: string | undefined) {
  if (!value) {
    return <span className="matrix-cell-empty" aria-hidden="true">—</span>
  }

  return (
    <span className="matrix-cell-hit" title={value} aria-label={value}>
      ✓
    </span>
  )
}

function TestCaseFeatureMatrixTab() {
  const { data, isLoading } = useTestCaseFeatureMatrix()
  const [searchText, setSearchText] = useState('')
  const [directoryFilter, setDirectoryFilter] = useState<string[]>([])
  const [cardCountFilter, setCardCountFilter] = useState<string[]>([])
  const [remarkFilter, setRemarkFilter] = useState<string[]>([])
  const [featureFilter, setFeatureFilter] = useState<string[]>([])

  const featureColumns = useMemo(() => data?.feature_columns ?? [], [data?.feature_columns])
  const rows = useMemo(() => data?.rows ?? [], [data?.rows])
  const stats = data?.statistics
  const normalizedSearch = searchText.trim().toLowerCase()

  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      if (normalizedSearch) {
        const haystack = [row.directory, row.case_name, row.card_count, row.remark]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()

        if (!haystack.includes(normalizedSearch)) {
          return false
        }
      }

      if (directoryFilter.length > 0 && !directoryFilter.includes(row.directory)) {
        return false
      }

      if (cardCountFilter.length > 0 && !cardCountFilter.includes(row.card_count || '')) {
        return false
      }

      if (remarkFilter.length > 0 && !remarkFilter.includes(row.remark || '')) {
        return false
      }

      if (featureFilter.length > 0 && !featureFilter.every((key) => Boolean(row.features[key]))) {
        return false
      }

      return true
    })
  }, [rows, normalizedSearch, directoryFilter, cardCountFilter, remarkFilter, featureFilter])

  const columns = useMemo<ColumnsType<TestCaseFeatureMatrixRow>>(() => [
    {
      title: '目录',
      dataIndex: 'directory',
      key: 'directory',
      fixed: 'left',
      width: 120,
      render: (directory: string) => (
        <Tag color={DIRECTORY_COLORS[directory] || 'default'}>
          {directory}
        </Tag>
      ),
    },
    {
      title: '测试用例',
      dataIndex: 'case_name',
      key: 'case_name',
      fixed: 'left',
      width: 360,
      ellipsis: true,
      render: (caseName: string) => (
        <Text style={{ fontFamily: "'SFMono-Regular', Consolas, monospace", fontSize: 12 }}>
          {caseName}
        </Text>
      ),
    },
    {
      title: '几卡',
      dataIndex: 'card_count',
      key: 'card_count',
      width: 90,
      render: (cardCount: string | null) => cardCount ? <Tag>{cardCount}</Tag> : '-',
    },
    {
      title: '命中特性',
      dataIndex: 'marked_feature_count',
      key: 'marked_feature_count',
      width: 90,
      align: 'right' as const,
      sorter: (a, b) => a.marked_feature_count - b.marked_feature_count,
      render: (count: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>,
    },
    {
      title: '备注',
      dataIndex: 'remark',
      key: 'remark',
      width: 150,
      render: (remark: string | null) => {
        if (!remark) {
          return <Text type="secondary">-</Text>
        }

        return (
          <Tag color={remark.includes('未直接命中') ? 'orange' : 'default'}>
            {remark}
          </Tag>
        )
      },
    },
    ...featureColumns.map((column: TestCaseFeatureColumn) => ({
      title: <span title={`命中 ${column.count} 条用例`}>{column.title}</span>,
      key: column.key,
      width: 74,
      align: 'center' as const,
      render: (_value: unknown, row: TestCaseFeatureMatrixRow) => renderFeatureCell(row.features[column.key]),
    })),
  ], [featureColumns])

  const directoryOptions = useMemo(
    () => Object.entries(stats?.by_directory || {}).map(([key, count]) => ({ label: `${key} (${count})`, value: key })),
    [stats?.by_directory],
  )
  const cardCountOptions = useMemo(
    () => Object.entries(stats?.by_card_count || {}).map(([key, count]) => ({ label: `${key} (${count})`, value: key })),
    [stats?.by_card_count],
  )
  const remarkOptions = useMemo(
    () => Object.entries(stats?.by_remark || {}).map(([key, count]) => ({ label: `${key} (${count})`, value: key })),
    [stats?.by_remark],
  )
  const featureOptions = useMemo(
    () => featureColumns.map((column) => ({ label: `${column.title} (${column.count})`, value: column.key })),
    [featureColumns],
  )

  return (
    <div>
      {data && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={`已导入 ${data.source_file} · 更新时间 ${dayjs(data.updated_at).format('YYYY-MM-DD HH:mm')} · 共 ${stats?.total_cases || 0} 条测试用例`}
        />
      )}

      <Card size="small" className="test-board-filter-card">
        <Space size={[10, 10]} wrap align="center">
          <Input
            placeholder="搜索目录、用例或备注"
            prefix={<SearchOutlined />}
            style={{ width: 260 }}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="目录"
            style={{ minWidth: 150 }}
            value={directoryFilter}
            onChange={setDirectoryFilter}
            options={directoryOptions}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="几卡"
            style={{ minWidth: 120 }}
            value={cardCountFilter}
            onChange={setCardCountFilter}
            options={cardCountOptions}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="备注"
            style={{ minWidth: 180 }}
            value={remarkFilter}
            onChange={setRemarkFilter}
            options={remarkOptions}
            allowClear
          />
          <Select
            mode="multiple"
            placeholder="特性"
            style={{ minWidth: 220 }}
            value={featureFilter}
            onChange={setFeatureFilter}
            options={featureOptions}
            allowClear
          />
        </Space>
      </Card>

      {stats && (
        <Card size="small" className="test-board-card">
          <Space size={[20, 8]} wrap style={{ fontVariantNumeric: 'tabular-nums' }}>
            <Text type="secondary">当前结果 <Text strong>{filteredRows.length}</Text></Text>
            <Text type="secondary">总用例 <Text strong>{stats.total_cases}</Text></Text>
            <Text type="secondary">特性列 <Text strong>{stats.total_features}</Text></Text>
            <Text type="secondary">未直接命中 <Text strong>{stats.unmatched_cases}</Text></Text>
            {Object.entries(stats.by_directory).map(([key, count]) => (
              <Tag key={key} color={DIRECTORY_COLORS[key] || 'default'}>{key}: {count}</Tag>
            ))}
          </Space>
        </Card>
      )}

      <Card>
        <Table
          columns={columns}
          dataSource={filteredRows}
          loading={isLoading}
          rowKey="id"
          pagination={{ pageSize: 30, showSizeChanger: false, showTotal: (total) => `共 ${total} 条` }}
          scroll={{ x: 840 + featureColumns.length * 74 }}
          size="small"
          locale={{
            emptyText: <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无测试用例矩阵数据" />,
          }}
        />
      </Card>
    </div>
  )
}

export default memo(TestCaseFeatureMatrixTab)
