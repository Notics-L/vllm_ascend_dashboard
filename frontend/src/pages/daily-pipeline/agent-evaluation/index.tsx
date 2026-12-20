import { useEffect, useState, type Key } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button, DatePicker, Empty, Input, Modal, Space, Tabs, Tag, Tooltip, Typography, message } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'
import { ProTable, type ProColumns } from '@ant-design/pro-components'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  analysisTriggerLabel, deleteEvaluations, getAnalysisPage, getInterceptions, type AnalysisRow, type EvaluatedCase,
  type InterceptionRow,
} from '../../../services/dailyAnalysis'
import DailyCasePage from '../cases/DailyCasePage'
import { formatCollectionTime } from '../collection/collectionDisplay'
import { ClassificationTag } from '../processing-progress/AnalysisAdvice'
import { dailyTableRefresh } from '../shared/dailyTableRefresh'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import { useDailyTabOpening } from '../shared/useDailyTabOpening'
import { Rating, Reason } from './EvaluationControls'
import EvaluationDrawer from './EvaluationDrawer'
import { useInlineEvaluation } from './useInlineEvaluation'
import '../collection/Collection.css'

function commonColumns<T extends EvaluatedCase>(
  widths: { time: string; name: string; job: string },
): ProColumns<T>[] {
  return [
    { title: 'Daily 轮次', width: widths.time, key: 'time', render: (_, row) => <div>
      {formatCollectionTime(row.triggeredAt).slice(0, 16)}
      <div className="daily-evaluation-meta">Run {row.runId}</div>
    </div> },
    { title: '用例名称', width: widths.name, key: 'case', render: (_, row) => <div style={{ overflowWrap: 'anywhere' }}>
      {row.name}
      <div className="daily-evaluation-meta">{[row.hardware, row.vllmVersion].filter(Boolean).join(' · ')}</div>
    </div> },
    { title: 'Job', key: 'job', width: widths.job, render: (_, row) =>
      <Link className="daily-collection-history-link" target="_blank" rel="noreferrer"
        to={`/daily-pipeline/issue-tracking/cases/${row.failureId}/progress`}>查看流程</Link> },
  ]
}

function analysisColumns(open: (row: AnalysisRow) => void,
  evaluation: ReturnType<typeof useInlineEvaluation>): ProColumns<AnalysisRow>[] {
  const rating = (row: AnalysisRow, field: 'classification' | 'localization') =>
    <Rating row={row} field={field} name={row.name} evaluation={evaluation} />
  return [
    ...commonColumns<AnalysisRow>({ time: '11%', name: '16%', job: '6%' }),
    { title: '触发方式', width: '9%', key: 'triggerMode', render: (_, row) => analysisTriggerLabel(row) },
    { title: '分析时间', width: '12%', key: 'createdAt', render: (_, row) => <Tooltip title="查看分析结果">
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
    { title: '不准确原因分析', key: 'reason', render: (_, row) => <Reason row={row} evaluation={evaluation} /> },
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
  const [activeId, setActiveId] = useState<string>()
  const evaluation = useInlineEvaluation()
  const section = isAnalysis ? 'analyses' : 'interceptions'
  const [selected, setSelected] = useState<string[]>([])
  const [modal, contextHolder] = Modal.useModal()
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [nameInput, setNameInput] = useState('')
  const [name, setName] = useState('')
  const [range, setRange] = useState<string[]>([])
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = nameInput.trim()
      setName((prev) => {
        if (prev !== next) setPage(1)
        return next
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [nameInput])
  const filters = { page, size, name, start: range[0], end: range[1] }
  const analyses = useQuery({
    queryKey: ['daily-pipeline', 'agent-evaluation', 'analyses', filters],
    queryFn: ({ signal }) => getAnalysisPage(filters, signal), enabled: isAnalysis, staleTime: 0, refetchOnWindowFocus: true,
  })
  const matches = useQuery({
    queryKey: ['daily-pipeline', 'agent-evaluation', 'interceptions', filters],
    queryFn: ({ signal }) => getInterceptions(filters, signal), enabled: !isAnalysis, staleTime: 0,
  })
  const query = isAnalysis ? analyses : matches
  const deletion = useMutation({
    mutationFn: (ids: string[]) => deleteEvaluations(section, ids),
    onSuccess: ({ deleted }) => {
      setSelected([])
      evaluation.notifyDeletion(section)
      void message.success(`已删除 ${deleted} 条记录`)
    },
    onError: error => {
      const detail = isAxiosError(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : '删除失败，请重试')
      void query.refetch()
    },
  })
  // Keep selections on this page only, including when another tab removes a row.
  useEffect(() => {
    const visible = new Set(query.data?.items.map(row => row.id))
    setSelected(keys => keys.every(key => visible.has(key)) ? keys : keys.filter(key => visible.has(key)))
    if (query.data) {
      const last = Math.max(1, Math.ceil(query.data.total / size))
      setPage(current => Math.min(current, last))
    }
  }, [query.data, size])
  const active = analyses.data?.items.find(row => row.id === activeId)
  const opening = useDailyTabOpening(true)
  useDailyQueryError(query, 'Agent 评价数据加载失败')
  const refresh = () => { void query.refetch() }
  const busy = opening || query.isFetching || deletion.isPending
  const confirmDelete = () => {
    const label = isAnalysis ? '失败分析评价' : '推荐用例拦截记录'
    modal.confirm({
      title: `删除选中的 ${selected.length} 条${label}？`,
      content: isAnalysis ? '仅移除评价记录，保留原始分析、调用日志和处理流程。' : '仅移除拦截记录，保留推荐用例、失败记录和处理流程。',
      okText: '删除', okButtonProps: { danger: true }, cancelText: '取消',
      onOk: () => deletion.mutateAsync(selected),
    })
  }
  const table = {
    tableAlertRender: false as const,
    rowSelection: evaluation.editable ? {
      columnWidth: 48, selectedRowKeys: selected,
      onChange: (keys: Key[]) => setSelected(keys.map(String)),
    } : undefined,
    className: 'daily-cases-pro-table', tableClassName: 'daily-cases-table daily-collection-table',
    size: 'small' as const, rowKey: 'id', tableLayout: 'fixed' as const,
    headerTitle: evaluation.editable && <Space className="daily-cases-actions" size={8}>
      <Button color="danger" variant="outlined" icon={<DeleteOutlined />} onClick={confirmDelete}
        disabled={!selected.length || busy || Object.keys(evaluation.drafts).length > 0}
        loading={deletion.isPending}>删除</Button>
    </Space>,
    toolBarRender: false as const, cardProps: false as const, search: false as const,
    locale: { emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query.isError ? '加载失败，请刷新重试'
      : isAnalysis ? '暂无已完成的分析' : '暂无匹配的拦截记录'} /> },
    ...dailyTableRefresh(refresh, busy, {
      current: page, pageSize: size, total: query.data?.total ?? 0, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'],
      onChange: (next, count) => { setSelected([]); setPage(size === count ? next : 1); setSize(count) },
    }),
  }
  return <>
    {contextHolder}
    <Space wrap size={12} className="daily-evaluation-filters">
      <DatePicker.RangePicker aria-label="Daily 轮次日期" placeholder={['开始日期', '结束日期']}
        onChange={(dates, values) => { setSelected([]); setRange(dates ? values : []); setPage(1) }} />
      <Input.Search placeholder="输入用例名称" allowClear style={{ width: 230 }}
        value={nameInput}
        onChange={(e) => {
          const val = e.target.value
          setNameInput(val)
          if (!val) {
            setSelected([])
            setName('')
            setPage(1)
          }
        }}
        onSearch={value => {
          const next = value.trim()
          const unchanged = page === 1 && next === name
          setSelected([])
          setNameInput(value)
          setName(next)
          setPage(1)
          if (unchanged) {
            void query.refetch()
          }
        }} />
    </Space>
    {isAnalysis ? <ProTable<AnalysisRow> {...table} dataSource={analyses.data?.items ?? []}
      columns={analysisColumns(row => setActiveId(row.id), evaluation)} scroll={{ x: 1370 }} /> :
      <ProTable<InterceptionRow> {...table} dataSource={matches.data?.items ?? []} columns={interceptions} scroll={{ x: 800 }} />}
    {active && <EvaluationDrawer row={active} evaluation={evaluation} onClose={() => setActiveId(undefined)} />}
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
