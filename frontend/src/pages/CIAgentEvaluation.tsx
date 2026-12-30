import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Card,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import type { TableColumnsType } from 'antd'
import {
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  GithubOutlined,
} from '@ant-design/icons'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import dayjs, { type Dayjs } from 'dayjs'
import { useCurrentDay } from '../hooks/useCurrentDay'
import { usePermissions } from '../hooks/usePermissions'
import CIDateRefreshBar, { type CIDatePreset } from '../components/CIDateRefreshBar'
import { getDateRangeForPreset } from '../components/workflowDateRanges'
import { confirmedPrLink, isUnlocatedCodeIssue } from '../components/ciAnalysisHelpers'
import { CIAnalysisDrawer } from '../components/CIAnalysisDrawer'
import { RefreshButton, RefreshLayout } from './daily-pipeline/shared/DailyTableRefreshLayout'
import { QueryFailure } from '../components/QueryFailure'
import { useDailyFailureProblemCategories } from '../hooks/useCI'
import {
  buildProblemCategoryMetaMap,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  getUnclassifiedCategoryNames,
  resolveProblemCategoryMeta,
} from './dailyFailureHelpers'
import {
  deleteCIAgentEvaluation,
  deleteCIAgentEvaluations,
  getCIAgentEvaluations,
  saveCIAgentEvaluation,
  type CIEvaluationPageResponse,
  type CIEvaluationRatingStatus,
  type CIEvaluationReview,
  type CIEvaluationRow,
  type CIEvaluationVerdict,
} from '../services/ciAgentEvaluation'
import { formatTimezone } from '../utils/timezone'
import { responseErrorText } from '../utils/requestError'
import './daily-pipeline/cases/DailyCases.css'
import './CIAgentEvaluation.css'

const { Text } = Typography

const CI_EVAL_QUERY_PREFIX = ['ci-agent-evaluation', 'analyses'] as const

const RATINGS = [
  { key: 'bingo' as const, label: 'Bingo（准确）', symbol: '✓', color: 'success' },
  { key: 'garbage' as const, label: 'Garbage（不准确）', symbol: '✕', color: 'error' },
]

type RatingField = 'classification' | 'localization'
type DraftState = {
  classification: CIEvaluationVerdict
  localization: CIEvaluationVerdict
  reason: string
}

function updateCachedPage(
  page: CIEvaluationPageResponse | undefined,
  evalId: number,
  saved: CIEvaluationReview | null,
): CIEvaluationPageResponse | undefined {
  if (!page) return page
  if (!page.items.some((item) => item.id === evalId)) return page
  return {
    ...page,
    items: page.items.map((item) => (item.id === evalId ? { ...item, review: saved } : item)),
  }
}

function useInlineCIEvaluation() {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<Record<number, DraftState>>({})
  const draftsRef = useRef<Record<number, DraftState>>({})
  const pendingRef = useRef(new Map<number, Promise<CIEvaluationReview | null>>())
  const lastSavedRef = useRef(new Map<number, CIEvaluationReview | null>())

  const update = useCallback((row: CIEvaluationRow, change: Partial<DraftState>) => {
    const { id, review } = row
    const current = draftsRef.current[id] ?? review
    const nextDraft: DraftState = {
      classification: current?.classification ?? null,
      localization: current?.localization ?? null,
      reason: current?.reason ?? '',
      ...change,
    }
    draftsRef.current = { ...draftsRef.current, [id]: nextDraft }
    setDrafts(draftsRef.current)

    const previous = pendingRef.current.get(id) ?? Promise.resolve(review)
    const request = previous
      .catch(() => lastSavedRef.current.get(id) ?? review)
      .then((last) =>
        saveCIAgentEvaluation(id, {
          ...nextDraft,
          previous_updated_at: last?.updated_at ?? null,
        }),
      )
    pendingRef.current.set(id, request)

    void request
      .then((saved) => {
        lastSavedRef.current.set(id, saved)
        queryClient.setQueriesData<CIEvaluationPageResponse>(
          { queryKey: CI_EVAL_QUERY_PREFIX },
          (page) => updateCachedPage(page, id, saved),
        )
      })
      .catch((error: unknown) => {
        if (pendingRef.current.get(id) !== request) return
        const detail = isAxiosError(error) ? error.response?.data?.detail : null
        void message.error(typeof detail === 'string' ? detail : '评价保存失败，请刷新后重试')
        void queryClient.invalidateQueries({ queryKey: CI_EVAL_QUERY_PREFIX })
      })
      .finally(() => {
        if (pendingRef.current.get(id) !== request) return
        pendingRef.current.delete(id)
        lastSavedRef.current.delete(id)
        const next = { ...draftsRef.current }
        delete next[id]
        draftsRef.current = next
        setDrafts(next)
      })
  }, [queryClient])

  return { drafts, update }
}

function ReasonCell({
  value,
  reviewer,
  updatedAt,
  onSave,
}: {
  value: string
  reviewer?: string | null
  updatedAt?: string | null
  onSave: (reason: string) => void
}) {
  const [editing, setEditing] = useState(false)

  if (!editing) {
    const title = [
      value || '点击填写不准确原因',
      reviewer && updatedAt ? `上次评价：${reviewer} · ${formatTimezone(updatedAt, 'YYYY-MM-DD HH:mm')}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    return (
      <button
        type="button"
        className="ci-eval-reason"
        aria-label="编辑不准确原因分析"
        title={title}
        onClick={() => setEditing(true)}
      >
        <span>{value || '—'}</span>
        <EditOutlined />
      </button>
    )
  }

  return (
    <Input.TextArea
      autoFocus
      aria-label="不准确原因分析"
      placeholder="填写不准确原因（选填，Enter 保存）"
      maxLength={1000}
      autoSize={{ minRows: 1, maxRows: 4 }}
      defaultValue={value}
      onBlur={(e) => {
        const nextVal = e.currentTarget.value.trim()
        setEditing(false)
        if (nextVal !== value) onSave(nextVal)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') setEditing(false)
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
    />
  )
}

export default function CIAgentEvaluation() {
  const queryClient = useQueryClient()
  const can = usePermissions()
  const editable = can('ci.evaluation.rate')
  const canDelete = can('ci.evaluation.delete')
  const canOpen = can('ci.failure.report')
  const { data: problemCategoriesData } = useDailyFailureProblemCategories(can('ci.failure.read'))
  const configuredCategories = useMemo(
    () => problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS,
    [problemCategoriesData?.items],
  )
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(configuredCategories),
    [configuredCategories],
  )
  const categoryFilterOptions = useMemo(
    () => configuredCategories.map((item) => ({
      label: item.enabled ? item.name : `${item.name}（已停用）`,
      value: item.name,
    })),
    [configuredCategories],
  )
  const unclassifiedNames = useMemo(
    () => getUnclassifiedCategoryNames(configuredCategories),
    [configuredCategories],
  )

  const [datePreset, setDatePreset] = useState<CIDatePreset | 'custom'>('all')
  const [customDateRange, setCustomDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(null)
  const { currentDay, syncCurrentDay } = useCurrentDay()
  const dateRange = useMemo<[Dayjs | null, Dayjs | null] | null>(() => {
    if (datePreset === 'custom') return customDateRange
    return getDateRangeForPreset(datePreset, dayjs(currentDay))
  }, [currentDay, customDateRange, datePreset])
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [category, setCategory] = useState<string | undefined>(undefined)
  const [ratingStatus, setRatingStatus] = useState<CIEvaluationRatingStatus>('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([])
  const [drawerRow, setDrawerRow] = useState<CIEvaluationRow | null>(null)
  const drawerMutatedRef = useRef(false)

  const { drafts, update } = useInlineCIEvaluation()

  useEffect(() => {
    if (!drawerRow) return
    drawerMutatedRef.current = false
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success') {
        drawerMutatedRef.current = true
      }
    })
    return unsubscribe
  }, [drawerRow, queryClient])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = keywordInput.trim()
      setKeyword((prev) => {
        if (prev !== next) setPage(1)
        return next
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [keywordInput])

  const startDate = dateRange?.[0]?.format('YYYY-MM-DD')
  const endDate = dateRange?.[1]?.format('YYYY-MM-DD')

  const queryParams = useMemo(() => ({
    page,
    page_size: pageSize,
    start_date: startDate,
    end_date: endDate,
    keyword: keyword || undefined,
    category: category || undefined,
    rating_status: ratingStatus,
  }), [category, endDate, keyword, page, pageSize, ratingStatus, startDate])

  const query = useQuery({
    queryKey: [...CI_EVAL_QUERY_PREFIX, queryParams],
    queryFn: ({ signal }) => getCIAgentEvaluations(queryParams, signal),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const deleteOneMutation = useMutation({
    mutationFn: (evalId: number) => deleteCIAgentEvaluation(evalId),
  })

  const deleteBatchMutation = useMutation({
    mutationFn: (ids: number[]) => deleteCIAgentEvaluations(ids),
  })

  const afterDeleted = useCallback((deletedIds: number[]) => {
    const deletedSet = new Set(deletedIds)
    setSelectedRowKeys((prev) => prev.filter((k) => !deletedSet.has(Number(k))))
    const remainingOnPage = (query.data?.items || []).filter((item) => !deletedSet.has(item.id)).length
    if (remainingOnPage === 0 && page > 1) {
      setPage((prev) => Math.max(1, prev - 1))
    } else {
      void query.refetch()
    }
  }, [page, query])

  const handleDeleteOne = useCallback(async (row: CIEvaluationRow) => {
    try {
      await deleteOneMutation.mutateAsync(row.id)
      message.success('已删除评价记录')
      afterDeleted([row.id])
    } catch (error) {
      message.error(responseErrorText(error) || '删除失败')
    }
  }, [afterDeleted, deleteOneMutation])

  const handleBatchDelete = () => {
    const ids = selectedRowKeys.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    if (ids.length === 0) return
    Modal.confirm({
      title: `确认删除选中的 ${ids.length} 条评价记录？`,
      content: '仅删除 Agent 评价表中的记录，不影响每日失败追踪中的分析报告。',
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await deleteBatchMutation.mutateAsync(ids)
          message.success(res.message || `已删除 ${res.deleted} 条评价记录`)
          afterDeleted(ids)
        } catch (error) {
          message.error(responseErrorText(error) || '删除失败')
        }
      },
    })
  }

  const handlePresetSelect = (preset: CIDatePreset) => {
    const todayNow = syncCurrentDay()
    const unchanged = page === 1 && datePreset === preset && todayNow === currentDay
    setPage(1)
    setDatePreset(preset)
    setCustomDateRange(null)
    if (unchanged) void query.refetch()
  }

  const handleRangeChange = (nextStart: Dayjs | null, nextEnd: Dayjs | null) => {
    if (!nextStart && !nextEnd) {
      handlePresetSelect('all')
      return
    }
    const nextStartStr = nextStart?.format('YYYY-MM-DD')
    const nextEndStr = nextEnd?.format('YYYY-MM-DD')
    const unchanged = page === 1 && datePreset === 'custom' && nextStartStr === startDate && nextEndStr === endDate
    setPage(1)
    setDatePreset('custom')
    setCustomDateRange([nextStart, nextEnd])
    if (unchanged) void query.refetch()
  }

  const handleToday = () => {
    handlePresetSelect('today')
  }

  const handleAll = () => {
    handlePresetSelect('all')
  }

  const renderRatingCell = useCallback((row: CIEvaluationRow, field: RatingField, available: boolean) => {
    if (!available) return <Text type="secondary">—</Text>
    const value = (drafts[row.id] ?? row.review)?.[field] ?? null
    const selected = RATINGS.find((item) => item.key === value)
    const fieldLabel = field === 'classification' ? '分类评价' : '定位评价'

    if (!editable) {
      return selected
        ? <Tag color={selected.color} title={selected.label} style={{ marginInlineEnd: 0 }}>{selected.symbol}</Tag>
        : <Text type="secondary">—</Text>
    }

    return (
      <Dropdown
        trigger={['click']}
        menu={{
          selectable: true,
          selectedKeys: value ? [value] : [],
          items: RATINGS.map((item) => ({
            key: item.key,
            label: (
              <Tag
                className="ci-eval-rating-option"
                color={item.color}
                title={item.label}
                aria-label={item.label}
              >
                {item.symbol}
              </Tag>
            ),
            onClick: () => update(row, { [field]: item.key === value ? null : item.key }),
          })),
        }}
      >
        <button
          type="button"
          className="ci-eval-rating"
          aria-haspopup="menu"
          aria-label={`${row.case_name} ${fieldLabel} ${selected?.label ?? '未评价'}`}
        >
          <Tag color={selected?.color ?? 'default'}>
            {selected?.symbol ?? '—'}
            <DownOutlined />
          </Tag>
        </button>
      </Dropdown>
    )
  }, [drafts, editable, update])

  const columns = useMemo<TableColumnsType<CIEvaluationRow>>(() => {
    const base: TableColumnsType<CIEvaluationRow> = [
      {
        title: 'CI 轮次',
        key: 'round',
        width: 155,
        render: (_, row) => (
          <div>
            <div>{row.failure_date ? formatTimezone(row.failure_date, 'YYYY-MM-DD HH:mm') : '—'}</div>
            <div className="ci-eval-meta">
              <a href={row.run_url} target="_blank" rel="noreferrer">Run #{row.run_id}</a>
              {row.workflow_name ? ` · ${row.workflow_name}` : ''}
            </div>
          </div>
        ),
      },
      {
        title: '用例名称',
        key: 'case_name',
        width: 230,
        render: (_, row) => (
          <div>
            {canOpen ? <button
              type="button"
              className="ci-eval-case-link"
              onClick={() => setDrawerRow(row)}
            >
              {row.case_name}
            </button> : row.case_name}
            <div className="ci-eval-meta">
              {[row.branch, row.hardware].filter(Boolean).join(' · ') || '—'}
            </div>
          </div>
        ),
      },
      {
        title: 'Job',
        key: 'job_url',
        width: 64,
        align: 'center',
        render: (_, row) => (
          <a href={row.job_url} target="_blank" rel="noreferrer" title="查看 GitHub Job 日志">
            <GithubOutlined />
          </a>
        ),
      },
      {
        title: '分析时间',
        key: 'analyzed_at',
        width: 150,
        render: (_, row) => (
          <div>
            {canOpen ? <Tooltip title="点击查看完整 AI 分析抽屉">
              <Typography.Link onClick={() => setDrawerRow(row)}>
                {row.analyzed_at ? formatTimezone(row.analyzed_at, 'YYYY-MM-DD HH:mm') : '查看报告'}
              </Typography.Link>
            </Tooltip> : (row.analyzed_at ? formatTimezone(row.analyzed_at, 'YYYY-MM-DD HH:mm') : '—')}
            {row.llm_model && <div className="ci-eval-meta">{row.llm_model}</div>}
          </div>
        ),
      },
      {
        title: '问题分类',
        key: 'problem_category',
        width: 145,
        render: (_, row) => {
          if (!row.has_classification) {
            return (
              <Tooltip title={row.headline || 'AI 分析异常失败，自动计为失败'}>
                <Tag color="error" style={{ marginInlineEnd: 0 }}>分析失败</Tag>
              </Tooltip>
            )
          }
          const primary = row.problem_category || '未能分类'
          const catInfo = resolveProblemCategoryMeta(primary, categoryMetaMap, 'blue')
            ?? { color: 'blue', label: primary }
          const seenSecondary = new Set<string>([catInfo.label])
          const secondaryMetas: Array<{ key: string; color: string; label: string }> = []
          for (const code of row.secondary_categories || []) {
            const secInfo = resolveProblemCategoryMeta(code, categoryMetaMap, 'default')
            if (!secInfo || seenSecondary.has(secInfo.label)) continue
            seenSecondary.add(secInfo.label)
            secondaryMetas.push({ key: `${code}:${secInfo.label}`, ...secInfo })
          }
          return (
            <Space size={4} wrap>
              <Tag color={catInfo.color} style={{ marginInlineEnd: 0 }}>{catInfo.label}</Tag>
              {secondaryMetas.map((secInfo) => (
                <Tag key={secInfo.key} color={secInfo.color} style={{ marginInlineEnd: 0 }}>
                  {secInfo.label}
                </Tag>
              ))}
            </Space>
          )
        },
      },
      {
        title: '分类评价',
        key: 'classification_rating',
        width: 86,
        align: 'center',
        render: (_, row) => {
          if (!row.has_classification || unclassifiedNames.has((row.problem_category || '').trim())) {
            return (
              <Tooltip title={`${row.unlocated_reason || '未能定位问题'}，自动计为失败`}>
                <Tag color="error" style={{ marginInlineEnd: 0 }}>未定位</Tag>
              </Tooltip>
            )
          }
          return renderRatingCell(row, 'classification', row.has_classification)
        },
      },
      {
        title: 'PR 定位',
        key: 'localization',
        width: 130,
        render: (_, row) => {
          if (row.pr_verdict === 'not_applicable') return <Text type="secondary">不适用</Text>
          if (!row.has_localization) return <Text type="secondary">—</Text>
          const pr = confirmedPrLink(row.pr_verdict, row.culprit_pr_url)
          if (pr) {
            return (
              <a href={pr.url} target="_blank" rel="noreferrer" title={pr.repo}>
                #{pr.number}
              </a>
            )
          }
          return <Text type="secondary">{row.pr_verdict === 'suspected' ? '未证实' : '证据不足'}</Text>
        },
      },
      {
        title: '定位评价',
        key: 'localization_rating',
        width: 86,
        align: 'center',
        render: (_, row) => {
          if (isUnlocatedCodeIssue(row)) {
            return (
              <Tooltip title="代码问题未定位到具体 PR，自动计为失败">
                <Tag color="error" style={{ marginInlineEnd: 0 }}>未定位</Tag>
              </Tooltip>
            )
          }
          return renderRatingCell(row, 'localization', row.has_localization)
        },
      },
      {
        title: '不准确原因分析',
        key: 'reason',
        width: 240,
        render: (_, row) => {
          const value = (drafts[row.id] ?? row.review)?.reason ?? ''
          if (!editable) {
            return value ? <div style={{ overflowWrap: 'anywhere' }}>{value}</div> : <Text type="secondary">—</Text>
          }
          return (
            <ReasonCell
              value={value}
              reviewer={row.review?.reviewer}
              updatedAt={row.review?.updated_at}
              onSave={(reason) => update(row, { reason })}
            />
          )
        },
      },
    ]

    if (canDelete) {
      base.push({
        title: '操作',
        key: 'actions',
        width: 76,
        align: 'center',
        render: (_, row) => (
          <Popconfirm
            title="确认删除这条评价记录？"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => { void handleDeleteOne(row) }}
          >
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              style={{ paddingInline: 4 }}
            >
              删除
            </Button>
          </Popconfirm>
        ),
      })
    }

    return base
  }, [categoryMetaMap, drafts, editable, canDelete, canOpen, handleDeleteOne, renderRatingCell, unclassifiedNames, update])

  return (
    <div className="ci-board-section daily-cases-pro-table ci-viewport-section">
      <Card className="ci-filter-card" bordered={false}>
        <CIDateRefreshBar
          startDate={dateRange?.[0] ?? null}
          endDate={dateRange?.[1] ?? null}
          activePreset={datePreset}
          onPresetSelect={handlePresetSelect}
          onRangeChange={handleRangeChange}
          onToday={handleToday}
          onAll={handleAll}
          showRefreshButton={false}
          showAutoRefresh={false}
          allowClear
        />
        <div className="ci-filter-divider" />
        <div className="ci-eval-filter-row">
          <Input.Search
            allowClear
            placeholder="搜索用例名称 / Workflow / Run ID"
            style={{ width: 260 }}
            value={keywordInput}
            onChange={(e) => {
              const val = e.target.value
              setKeywordInput(val)
              if (!val) {
                setKeyword('')
                setPage(1)
              }
            }}
            onSearch={(val) => {
              const next = val.trim()
              const unchanged = page === 1 && next === keyword
              setKeywordInput(val)
              setKeyword(next)
              setPage(1)
              if (unchanged) void query.refetch()
            }}
          />
          <Select
            allowClear
            placeholder="问题分类"
            style={{ width: 165 }}
            value={category}
            onChange={(nextVal) => {
              setCategory(nextVal)
              setPage(1)
            }}
            options={categoryFilterOptions}
          />
          <Select
            style={{ width: 140 }}
            value={ratingStatus}
            onChange={(nextVal) => {
              setRatingStatus(nextVal)
              setPage(1)
            }}
            options={[
              { label: '全部评价状态', value: 'all' },
              { label: '待评价', value: 'unrated' },
              { label: '已评价', value: 'rated' },
              { label: '含不准确 (✕)', value: 'garbage' },
            ]}
          />
        </div>
      </Card>

      <Card bordered={false} className="ci-viewport-table-card">
        {canDelete && (
          <div className="ci-eval-toolbar">
            <Space size={8}>
              <Button
                danger
                size="small"
                icon={<DeleteOutlined />}
                disabled={selectedRowKeys.length === 0 || query.isPlaceholderData || !query.data}
                loading={deleteBatchMutation.isPending}
                onClick={handleBatchDelete}
              >
                删除
              </Button>
              {selectedRowKeys.length > 0 && (
                <Button size="small" onClick={() => setSelectedRowKeys([])}>
                  清空已选（{selectedRowKeys.length}）
                </Button>
              )}
            </Space>
          </div>
        )}
        {query.isError && (
          <QueryFailure subject="Agent 评价" error={query.error} hasData={!!query.data} retrying={query.isFetching} onRetry={query.refetch} />
        )}
        {(!query.isError || query.data) && <RefreshLayout
          refresh={() => query.refetch()}
          refreshing={query.isFetching}
          initialLoading={query.isLoading}
          stale={query.isPlaceholderData}
          table={(
            <Table<CIEvaluationRow>
              rowKey="id"
              size="middle"
              columns={columns}
              dataSource={query.data?.items ?? []}
              loading={query.isLoading}
              rowSelection={canDelete ? {
                selectedRowKeys,
                preserveSelectedRowKeys: true,
                onChange: setSelectedRowKeys,
              } : undefined}
              scroll={{ x: 'max-content' }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无已完成的 CI 分析评价记录"
                  />
                ),
              }}
              pagination={{
                current: page,
                pageSize,
                total: query.data?.total ?? 0,
                hideOnSinglePage: false,
                showSizeChanger: true,
                showQuickJumper: true,
                pageSizeOptions: ['10', '20', '50'],
                onChange: (nextPage, nextSize) => {
                  setPage(nextSize !== pageSize ? 1 : nextPage)
                  if (nextSize !== pageSize) setPageSize(nextSize)
                },
                showTotal: (total, range) => (
                  <span className="daily-table-pagination-total">
                    <RefreshButton disabled={query.isFetching} />
                    <span>
                      {total > 0 ? `第 ${range[0]}-${range[1]} 条 / 共 ${total} 条` : '共 0 条'}
                    </span>
                  </span>
                ),
              }}
            />
          )}
        />}
      </Card>

      <CIAnalysisDrawer
        open={Boolean(drawerRow)}
        onClose={() => {
          const shouldRefetch = drawerMutatedRef.current
          drawerMutatedRef.current = false
          setDrawerRow(null)
          if (shouldRefetch) void query.refetch()
        }}
        jobId={drawerRow?.job_id ?? null}
        initialAnalysisId={drawerRow?.analysis_id ?? null}
        caseName={drawerRow?.case_name}
        runId={drawerRow?.run_id}
        jobUrl={drawerRow?.job_url}
      />
    </div>
  )
}
