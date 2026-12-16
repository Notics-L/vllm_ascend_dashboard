import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DatePicker, Dropdown, Empty, Input, Space, Tabs, Tag, Tooltip, Typography } from 'antd'
import { DownOutlined, EditOutlined } from '@ant-design/icons'
import { ProTable, type ProColumns } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import {
  getAnalysisPage, getInterceptions, type AnalysisRow, type EvaluatedCase,
  type InterceptionRow,
} from '../../../services/dailyAnalysis'
import DailyCasePage from '../cases/DailyCasePage'
import { collectionGithubLink, formatCollectionTime } from '../collection/collectionDisplay'
import { ClassificationTag } from '../processing-progress/AnalysisAdvice'
import { dailyTableRefresh } from '../shared/dailyTableRefresh'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import { useDailyTabOpening } from '../shared/useDailyTabOpening'
import EvaluationDrawer from './EvaluationDrawer'
import { useInlineEvaluation } from './useInlineEvaluation'
import '../collection/Collection.css'
import './AgentEvaluation.css'

function commonColumns<T extends EvaluatedCase>(
  widths: { time: string; name: string; job: string },
): ProColumns<T>[] {
  return [
    { title: 'Daily 轮次', width: widths.time, key: 'time', render: (_, row) => <div>
      {formatCollectionTime(row.triggeredAt).slice(0, 16)}
      <div className="daily-evaluation-meta">Run {row.runId}</div>
    </div> },
    { title: '用例名称', width: widths.name, key: 'case', render: (_, row) => <div style={{ overflowWrap: 'anywhere' }}>
      <Link className="daily-collection-history-link" target="_blank" rel="noreferrer"
        to={'/daily-pipeline/issue-tracking/cases/' + row.failureId + '/progress'}>{row.name}</Link>
      <div className="daily-evaluation-meta">{[row.hardware, row.vllmVersion].filter(Boolean).join(' · ')}</div>
    </div> },
    { title: 'Job', key: 'job', width: widths.job, render: (_, row) => collectionGithubLink(row.jobUrl) },
  ]
}

const ratings = [
  { key: 'bingo', label: 'Bingo', symbol: '✓', color: 'success' },
  { key: 'garbage', label: 'Garbage', symbol: '✕', color: 'error' },
] as const

function ReasonCell({ value, onSave }: { value: string; onSave: (reason: string) => void }) {
  const [editing, setEditing] = useState(false)
  if (!editing) return <button type="button" className="daily-evaluation-reason"
    aria-label="编辑不准确原因分析" title={value || '点击编辑'} onClick={() => setEditing(true)}>
    <span>{value || '—'}</span><EditOutlined />
  </button>

  return <Input.TextArea autoFocus aria-label="不准确原因分析" placeholder="填写原因（选填）"
    maxLength={1000} autoSize={{ minRows: 1, maxRows: 4 }} defaultValue={value}
    onBlur={e => {
      const reason = e.currentTarget.value.trim()
      setEditing(false)
      if (reason !== value) onSave(reason)
    }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') setEditing(false)
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        e.currentTarget.blur()
      }
    }} />
}

function analysisColumns(open: (row: AnalysisRow) => void, editable: boolean,
  { drafts, update }: ReturnType<typeof useInlineEvaluation>): ProColumns<AnalysisRow>[] {
  const rating = (row: AnalysisRow, field: 'classification' | 'localization') => {
    if (!row.analysis[field]) return '—'
    const value = (drafts[row.id] ?? row.review)?.[field] ?? null
    const selected = ratings.find(item => item.key === value)
    if (!editable) return selected ? <Tag color={selected.color} title={selected.label}>{selected.symbol}</Tag> : '—'
    return <Dropdown trigger={['click']} menu={{
      selectable: true, selectedKeys: value ? [value] : [],
      items: ratings.map(item => ({
        key: item.key,
        label: <Tag className="daily-rating-option" color={item.color} title={item.label} aria-label={item.label}>{item.symbol}</Tag>,
        onClick: () => update(row, { [field]: item.key === value ? null : item.key }),
      })),
    }}>
      <button type="button" className="daily-evaluation-rating" aria-haspopup="menu"
        aria-label={[row.name, field === 'classification' ? '分类评价' : '定位评价', selected?.label ?? '选择评价'].join(' ')}>
        <Tag color={selected?.color ?? 'default'}>{selected?.symbol ?? '—'}<DownOutlined /></Tag>
      </button>
    </Dropdown>
  }
  return [
    ...commonColumns<AnalysisRow>({ time: '12%', name: '20%', job: '5%' }),
    { title: '分析时间', width: '13%', key: 'createdAt', render: (_, row) => <Tooltip title="查看分析结果">
      <Typography.Link onClick={() => open(row)}>{formatCollectionTime(row.createdAt)}</Typography.Link>
    </Tooltip> },
    { title: '问题分类', key: 'classification', width: '9%', render: (_, { analysis }) =>
      analysis.classification ? <ClassificationTag category={analysis.classification.category} /> : '—' },
    { title: '分类评价', key: 'classificationRating', width: '7%', render: (_, row) => rating(row, 'classification') },
    { title: 'PR 定位', key: 'localization', width: '9%', render: (_, { analysis }) => {
      if (!analysis.localization) return analysis.localization_error ? '定位未完成' : '—'
      if (!analysis.localization.candidate_prs.length) return '无候选 PR'
      return <Space wrap size={4}>{analysis.localization.candidate_prs.map(pr =>
        <a key={pr.url} href={pr.url} target="_blank" rel="noreferrer">#{pr.url.split('/').filter(Boolean).pop()}</a>)}</Space>
    } },
    { title: '定位评价', key: 'localizationRating', width: '7%', render: (_, row) => rating(row, 'localization') },
    { title: '不准确原因分析', key: 'reason', render: (_, row) => {
      const value = (drafts[row.id] ?? row.review)?.reason ?? ''
      if (!editable) return value || '—'
      return <ReasonCell value={value} onSave={reason => update(row, { reason })} />
    } },
  ]
}

const interceptions: ProColumns<InterceptionRow>[] = [
  ...commonColumns<InterceptionRow>({ time: '20%', name: '33%', job: '10%' }),
  { title: '推荐关联 PR', key: 'prs', width: '24%', render: (_, row) =>
    <Space wrap size={8}>{row.prNumbers.map(pr => <a key={pr} href={`https://github.com/${row.repository}/pull/${pr}`}
      target="_blank" rel="noreferrer">#{pr}</a>)}</Space> },
  { title: '状态', key: 'status', width: '13%', render: () => <Tag color="success">成功拦截</Tag> },
]

function Results({ isAnalysis }: { isAnalysis: boolean }) {
  const { data: user } = useCurrentUser()
  const editable = user?.role === 'admin' || user?.role === 'super_admin'
  const [activeId, setActiveId] = useState<string>()
  const evaluation = useInlineEvaluation()
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [name, setName] = useState('')
  const [range, setRange] = useState<string[]>([])
  const filters = { page, size, name, start: range[0], end: range[1] }
  const analyses = useQuery({
    queryKey: ['daily-pipeline', 'agent-evaluation', 'analyses', filters],
    queryFn: ({ signal }) => getAnalysisPage(filters, signal), enabled: isAnalysis, staleTime: 0,
  })
  const matches = useQuery({
    queryKey: ['daily-pipeline', 'agent-evaluation', 'interceptions', filters],
    queryFn: ({ signal }) => getInterceptions(filters, signal), enabled: !isAnalysis, staleTime: 0,
  })
  const query = isAnalysis ? analyses : matches
  const active = analyses.data?.items.find(row => row.id === activeId)
  const opening = useDailyTabOpening(true)
  useDailyQueryError(query, 'Agent 评价数据加载失败')
  const refresh = () => { void query.refetch() }
  const table = {
    className: 'daily-cases-pro-table', tableClassName: 'daily-cases-table daily-collection-table',
    size: 'small' as const, rowKey: 'id', tableLayout: 'fixed' as const,
    headerTitle: false as const, toolBarRender: false as const, cardProps: false as const, search: false as const,
    locale: { emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query.isError ? '加载失败，请刷新重试'
      : isAnalysis ? '暂无已完成的分析' : '暂无匹配的拦截记录'} /> },
    ...dailyTableRefresh(refresh, opening || query.isFetching, {
      current: page, pageSize: size, total: query.data?.total ?? 0, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'],
      onChange: (next, count) => { setPage(size === count ? next : 1); setSize(count) },
    }),
  }
  return <>
    <Space wrap size={12} className="daily-evaluation-filters">
      <DatePicker.RangePicker aria-label="Daily 轮次日期" placeholder={['开始日期', '结束日期']}
        onChange={(dates, values) => { setRange(dates ? values : []); setPage(1) }} />
      <Input.Search placeholder="输入用例名称" allowClear style={{ width: 230 }}
        onSearch={value => { setName(value.trim()); setPage(1) }} />
    </Space>
    {isAnalysis ? <ProTable<AnalysisRow> {...table} dataSource={analyses.data?.items ?? []}
      columns={analysisColumns(row => setActiveId(row.id), editable, evaluation)} scroll={{ x: 1250 }} /> :
      <ProTable<InterceptionRow> {...table} dataSource={matches.data?.items ?? []} columns={interceptions} scroll={{ x: 800 }} />}
    {active && <EvaluationDrawer row={active} onClose={() => setActiveId(undefined)} />}
  </>
}

export default function DailyAgentEvaluation() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'interceptions' ? 'interceptions' : 'analyses'
  return <DailyCasePage>
    <Tabs size="small" animated={false} activeKey={tab} onChange={key => setParams({ tab: key }, { replace: true })}
      items={[{ key: 'analyses', label: '失败分析评价' }, { key: 'interceptions', label: '推荐用例拦截记录' }]} />
    <Results key={tab} isAnalysis={tab === 'analyses'} />
  </DailyCasePage>
}
