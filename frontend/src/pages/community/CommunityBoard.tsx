import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { Button, Input, Table, Tag, type TableColumnsType } from 'antd'
import { useMemo, useState } from 'react'
import { LoadingState, RefreshProgress } from '../../components/LoadingFeedback'
import { QueryFailure } from '../../components/QueryFailure'
import type { CommunityPage } from '../../utils/routeAccess'
import { formatTimezone } from '../../utils/timezone'
import { reports, summaryQuery, type Cell, type Field, type SummaryRow } from './data'

const links = { pr: 'pull', issue: 'issues', run: 'actions/runs' }
const labels = new Map([
  ['open', '开放中'], ['merged', '已合入'], ['closed', '已关闭'],
  ['success', '成功'], ['failure', '失败'], ['running', '运行中'],
  ['in_progress', '运行中'], ['queued', '排队中'], ['completed', '已完成'],
  ['cancelled', '已取消'], ['skipped', '跳过'], ['timed_out', '超时'],
])
const colors = new Map([
  ['success', 'success'], ['open', 'success'], ['merged', 'purple'],
  ['failure', 'error'], ['timed_out', 'error'], ['queued', 'warning'],
  ['running', 'processing'], ['in_progress', 'processing'],
])

function display(value: Cell, format: Field[2]) {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (format === 'time') return formatTimezone(String(value), 'YYYY-MM-DD HH:mm')
  if (format === 'status') return labels.get(String(value)) ?? String(value)
  if (format === 'scope') return value === 'weekly' ? '周度' : '版本'
  if (typeof value === 'number') {
    if (format === 'ratio' || format === 'percent') {
      return (format === 'ratio' ? value * 100 : value).toFixed(2) + '%'
    }
    if (format === 'seconds') return value + ' 秒'
  }
  return String(value)
}

function renderCell(value: Cell, format: Field[2]) {
  const text = display(value, format)
  if (text === '—') return text
  if (format === 'status') return <Tag color={colors.get(String(value))}>{text}</Tag>
  if (format === 'pr' || format === 'issue' || format === 'run') {
    if (!/^[1-9]\d*$/.test(text)) return '—'
    return <a href={`https://github.com/vllm-project/vllm-ascend/${links[format]}/${text}`}
      target="_blank" rel="noopener noreferrer">#{text}</a>
  }
  return text
}

function columnsFor(fields: Field[]): TableColumnsType<SummaryRow> {
  return fields.map(([key, title, format]) => ({
    title, dataIndex: key, key,
    render: (value: Cell) => renderCell(value, format),
    sorter: (a, b) => {
      const x = a[key], y = b[key]
      return typeof x === 'number' && typeof y === 'number'
        ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'zh-CN', { numeric: true })
    },
    onCell: () => ['name', 'title', 'model_name', 'suite_name', 'workflow_name'].includes(key)
      ? { style: { maxWidth: 480, overflowWrap: 'anywhere' } } : {},
  }))
}

export default function CommunityBoard({ page }: { page: CommunityPage }) {
  const query = useQuery(summaryQuery(page.source))
  const { fields, scope } = reports[page.source]
  const [search, setSearch] = useState('')
  const columns = useMemo(() => columnsFor(fields), [fields])
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^#(?=\d)/, '')
    return (query.data ?? []).map((row, key) => ({ ...row, key } as SummaryRow)).filter(row =>
      !needle || fields.some(([key, , format]) =>
        display(row[key], format).toLowerCase().includes(needle) ||
        String(row[key] ?? '').toLowerCase().includes(needle)))
  }, [query.data, fields, search])

  return (
    <div className="ws-container-scope ws-stack ws-viewport-page">
      <h1 className="visually-hidden">{page.title}</h1>
      {query.isError && <QueryFailure subject={page.title} error={query.error} hasData={!!query.data}
        retrying={query.isFetching} onRetry={() => query.refetch()} />}
      {query.isLoading && <LoadingState layout="section" label={`正在加载${page.title}`} />}
      {query.data && (
        <section className="ws-section-card" aria-label={page.title} aria-busy={query.isFetching}>
          {query.isRefetching && <RefreshProgress label={`正在刷新${page.title}`} />}
          <div className="ws-section-header">
            <Input prefix={<SearchOutlined />} value={search} allowClear style={{ width: 320, maxWidth: '100%' }}
              onChange={e => setSearch(e.target.value)} aria-label="搜索当前结果" placeholder="搜索当前结果" />
            <div className="ws-section-actions">
              <span className="ws-section-subtitle" aria-live="polite">共 {rows.length} 条 · {scope} · 社区只读</span>
              <Button icon={<ReloadOutlined />} onClick={() => void query.refetch()}
                disabled={query.isLoading} loading={query.isRefetching}>刷新</Button>
            </div>
          </div>
          <div className="ws-section-body">
            <Table<SummaryRow> size="small" columns={columns} dataSource={rows} scroll={{ x: 'max-content' }}
              pagination={{ defaultPageSize: 20, hideOnSinglePage: true, responsive: true }}
              locale={{ emptyText: search.trim() ? '没有匹配的记录' : '暂无数据' }} />
          </div>
        </section>
      )}
    </div>
  )
}
