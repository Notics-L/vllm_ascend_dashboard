import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  BranchesOutlined,
  DownOutlined,
  InboxOutlined,
  RedoOutlined,
  RightOutlined,
  SettingOutlined,
  SwapOutlined,
  VerticalAlignBottomOutlined,
} from '@ant-design/icons'
import {
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import { useCreateWorkflowBranchArchive } from '../hooks/useCI'
import type {
  WorkflowBranchArchiveItem,
  WorkflowBranchCard,
  WorkflowBranchWorkflowSummary,
  WorkflowStatusBranchCardsResponse,
  WorkflowStatusRun,
} from '../services/ci'
import { formatTimezone } from '../utils/timezone'

const { Text } = Typography

const OVERRIDES_STORAGE_KEY = 'ci-workflow-branch-card-overrides-v1'

interface BranchWorkflowOverride {
  offlinedRunIds: number[]
  replacedRunId?: number
  baselineLatestRunId?: number
}

type BranchWorkflowOverrideMap = Record<string, BranchWorkflowOverride>

function loadBranchOverrides(): BranchWorkflowOverrideMap {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(OVERRIDES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const sanitized: BranchWorkflowOverrideMap = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue
      const obj = val as Record<string, unknown>
      const offlinedRunIds = Array.isArray(obj.offlinedRunIds)
        ? obj.offlinedRunIds.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : []
      const replacedRunId = typeof obj.replacedRunId === 'number' && Number.isFinite(obj.replacedRunId)
        ? obj.replacedRunId
        : undefined
      const baselineLatestRunId = typeof obj.baselineLatestRunId === 'number' && Number.isFinite(obj.baselineLatestRunId)
        ? obj.baselineLatestRunId
        : undefined
      if (offlinedRunIds.length > 0 || replacedRunId !== undefined) {
        sanitized[key] = { offlinedRunIds, replacedRunId, baselineLatestRunId }
      }
    }
    return sanitized
  } catch {
    return {}
  }
}

function saveBranchOverrides(overrides: BranchWorkflowOverrideMap): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

interface ResolvedWorkflowDisplay {
  activeRun: WorkflowStatusRun | null
  runs: WorkflowStatusRun[]
  offlinedSet: Set<number>
  isReplaced: boolean
  isFullyOfflined: boolean
}

function resolveWorkflowDisplay(
  workflow: WorkflowBranchWorkflowSummary,
  override?: BranchWorkflowOverride,
): ResolvedWorkflowDisplay {
  const rawLatest = workflow.latest_run
  const runs = workflow.runs.length > 0 ? workflow.runs : [rawLatest]
  const offlinedSet = new Set<number>(override?.offlinedRunIds ?? [])

  // Auto-expire a manual replacement once a strictly newer run arrives
  const hasNewerRun = override?.baselineLatestRunId !== undefined
    && rawLatest.run_id > override.baselineLatestRunId

  let activeRun: WorkflowStatusRun | null = null
  let isReplaced = false

  if (!hasNewerRun && override?.replacedRunId !== undefined) {
    const candidate = runs.find((r) => r.run_id === override.replacedRunId)
    if (candidate && !offlinedSet.has(candidate.run_id)) {
      activeRun = candidate
      isReplaced = candidate.run_id !== rawLatest.run_id
    }
  }

  if (!activeRun) {
    activeRun = runs.find((r) => !offlinedSet.has(r.run_id)) ?? null
  }

  return {
    activeRun,
    runs,
    offlinedSet,
    isReplaced,
    isFullyOfflined: activeRun === null,
  }
}

interface WorkflowBranchCardsViewProps {
  data?: WorkflowStatusBranchCardsResponse
  loading: boolean
  canOperateActions: boolean
  refreshingRunId: number | null
  rerunningRunId: number | null
  hasDateFilter: boolean
  onClearDateFilter: () => void
  onRefreshRun: (run: WorkflowStatusRun) => void
  onRerunFailedJobs: (run: WorkflowStatusRun) => void
}

function getRunHealthTone(run: WorkflowStatusRun): 'success' | 'failure' | 'running' | 'neutral' {
  if (run.conclusion === 'success') return 'success'
  if (run.conclusion === 'skipped' || run.conclusion === 'neutral') return 'neutral'
  if (run.status !== 'completed' && run.status !== 'success') return 'running'
  return 'failure'
}

function getCardAccentClass(counts: {
  failure_workflows: number
  running_workflows: number
  success_workflows: number
}): string {
  if (counts.failure_workflows > 0) return 'ci-branch-card--failure'
  if (counts.running_workflows > 0) return 'ci-branch-card--running'
  if (counts.success_workflows > 0) return 'ci-branch-card--success'
  return 'ci-branch-card--neutral'
}

function renderRunStateTag(run: WorkflowStatusRun) {
  if (run.status !== 'completed') {
    const color = run.status === 'in_progress'
      ? 'processing'
      : run.status === 'queued' || run.status === 'waiting'
        ? 'warning'
        : 'default'
    return <Tag color={color} style={{ marginInlineEnd: 0 }}>{run.status || '--'}</Tag>
  }
  const conclusion = run.conclusion
  const color = conclusion === 'success'
    ? 'success'
    : conclusion === 'failure' || conclusion === 'timed_out'
      ? 'error'
      : 'default'
  return <Tag color={color} style={{ marginInlineEnd: 0 }}>{conclusion || run.status || '--'}</Tag>
}

function renderCompactCases(run: WorkflowStatusRun) {
  const cases = run.cases
  if (!cases) return null
  return (
    <Tooltip
      title={`总用例 ${cases.total}，成功 ${cases.success}，失败 ${cases.failure}，进行中 ${cases.in_progress}，跳过 ${cases.skipped}`}
    >
      <Space size={2} style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
        <span>{cases.total}</span>
        <span style={{ color: 'var(--status-success)' }}>/✓{cases.success}</span>
        {cases.failure > 0 && <span style={{ color: 'var(--status-danger)' }}>/✗{cases.failure}</span>}
        {cases.in_progress > 0 && <span style={{ color: 'var(--status-warning)' }}>/↻{cases.in_progress}</span>}
        {cases.skipped > 0 && <span style={{ color: 'var(--text-tertiary)' }}>/⊘{cases.skipped}</span>}
      </Space>
    </Tooltip>
  )
}

function RunQuickActions({
  run,
  canOperateActions,
  refreshingRunId,
  rerunningRunId,
  onRefreshRun,
  onRerunFailedJobs,
  extra,
}: {
  run: WorkflowStatusRun
  canOperateActions: boolean
  refreshingRunId: number | null
  rerunningRunId: number | null
  onRefreshRun: (run: WorkflowStatusRun) => void
  onRerunFailedJobs: (run: WorkflowStatusRun) => void
  extra?: React.ReactNode
}) {
  const isSucceeded = run.status === 'completed' && run.conclusion === 'success'
  const hasFailures = (run.cases?.failure ?? 0) > 0
    || run.conclusion === 'failure'
    || run.conclusion === 'timed_out'
    || run.conclusion === 'cancelled'
  const canRerun = canOperateActions && run.status === 'completed' && hasFailures
  const rerunDisabledReason = !canOperateActions
    ? '需要 Actions 模块操作权限'
    : run.status !== 'completed'
      ? '运行中，暂不可重跑'
      : !hasFailures
        ? '无失败用例'
        : ''

  return (
    <Space size={4} onClick={(e) => e.stopPropagation()}>
      <Button
        size="small"
        disabled={isSucceeded}
        loading={refreshingRunId === run.run_id}
        onClick={() => onRefreshRun(run)}
      >
        Update
      </Button>
      {canRerun ? (
        <Popconfirm
          title={`确认重跑 Run #${run.run_id} 的失败用例？`}
          description="将联动 Actions 提交重跑，并在操作日志留痕。"
          okText="确认重跑"
          cancelText="取消"
          onConfirm={() => onRerunFailedJobs(run)}
        >
          <Button
            size="small"
            icon={<RedoOutlined />}
            loading={rerunningRunId === run.run_id}
          >
            重跑失败
          </Button>
        </Popconfirm>
      ) : (
        <Tooltip title={rerunDisabledReason}>
          <span>
            <Button size="small" icon={<RedoOutlined />} disabled>
              重跑失败
            </Button>
          </span>
        </Tooltip>
      )}
      {extra}
    </Space>
  )
}

function BranchWorkflowRow({
  branch,
  workflow,
  display,
  expanded,
  onToggle,
  onOfflineRun,
  onReplaceRun,
  canOperateActions,
  refreshingRunId,
  rerunningRunId,
  onRefreshRun,
  onRerunFailedJobs,
}: {
  branch: string
  workflow: WorkflowBranchWorkflowSummary
  display: ResolvedWorkflowDisplay
  expanded: boolean
  onToggle: () => void
  onOfflineRun: (runId: number, hasNextRun: boolean) => void
  onReplaceRun: (runId: number) => void
  canOperateActions: boolean
  refreshingRunId: number | null
  rerunningRunId: number | null
  onRefreshRun: (run: WorkflowStatusRun) => void
  onRerunFailedJobs: (run: WorkflowStatusRun) => void
}) {
  const { activeRun, runs, offlinedSet, isReplaced, isFullyOfflined } = display
  const tone = activeRun ? getRunHealthTone(activeRun) : 'neutral'
  const label = workflow.rule_display_name || workflow.display_name || workflow.workflow_name
  const hasNextRun = runs.filter((r) => !offlinedSet.has(r.run_id)).length > 1

  return (
    <div
      className={`ci-branch-wf-item ${expanded ? 'ci-branch-wf-item--expanded' : ''} ${isFullyOfflined ? 'ci-branch-wf-item--offlined' : ''}`}
    >
      <div
        className="ci-branch-wf-main"
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle()
          }
        }}
      >
        <div className="ci-branch-wf-left">
          <span className="ci-branch-wf-chevron" aria-hidden="true">
            {expanded ? <DownOutlined /> : <RightOutlined />}
          </span>
          <span className={`ci-branch-wf-dot ci-branch-wf-dot--${tone}`} />
          <Tooltip title={activeRun?.display_name || workflow.workflow_name}>
            <Text strong className="ci-branch-wf-name">{label}</Text>
          </Tooltip>
          {isReplaced && (
            <Tooltip title="已手动替换展示，后续有更新的 Run 采集进来时将自动切回最新">
              <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '17px', paddingInline: 4 }}>
                已替换
              </Tag>
            </Tooltip>
          )}
          {isFullyOfflined && (
            <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '17px', paddingInline: 4 }}>
              已下线
            </Tag>
          )}
        </div>

        {activeRun ? (
          <>
            <div className="ci-branch-wf-meta">
              <span className="ci-branch-wf-run-id" onClick={(e) => e.stopPropagation()}>
                {activeRun.html_url ? (
                  <a href={activeRun.html_url} target="_blank" rel="noopener noreferrer">
                    #{activeRun.run_id}
                  </a>
                ) : (
                  `#${activeRun.run_id}`
                )}
              </span>
              <span className="ci-branch-wf-state">{renderRunStateTag(activeRun)}</span>
              {activeRun.cases && (
                <span className="ci-branch-wf-cases">{renderCompactCases(activeRun)}</span>
              )}
              <Tooltip title={activeRun.created_at ? formatTimezone(activeRun.created_at, 'YYYY-MM-DD HH:mm:ss') : '--'}>
                <Text type="secondary" className="ci-branch-wf-time">
                  {activeRun.created_at ? formatTimezone(activeRun.created_at, 'MM-DD HH:mm') : '--'}
                </Text>
              </Tooltip>
            </div>

            <div className="ci-branch-wf-actions">
              <RunQuickActions
                run={activeRun}
                canOperateActions={canOperateActions}
                refreshingRunId={refreshingRunId}
                rerunningRunId={rerunningRunId}
                onRefreshRun={onRefreshRun}
                onRerunFailedJobs={onRerunFailedJobs}
                extra={
                  <Tooltip
                    title={
                      hasNextRun
                        ? '不删除数据，将当前 Run 下线并顺延下一条（仍保留在展开列表中）'
                        : '不删除数据，下线后该项将从主列表隐藏（可在卡片底部已下线折叠区恢复）'
                    }
                  >
                    <Button
                      size="small"
                      icon={<VerticalAlignBottomOutlined />}
                      onClick={() => onOfflineRun(activeRun.run_id, hasNextRun)}
                    >
                      下线
                    </Button>
                  </Tooltip>
                }
              />
            </div>
          </>
        ) : (
          <div className="ci-branch-wf-actions" onClick={(e) => e.stopPropagation()}>
            <Button
              size="small"
              icon={<SwapOutlined />}
              onClick={() => onReplaceRun(workflow.latest_run.run_id)}
            >
              恢复展示
            </Button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="ci-branch-wf-history">
          {runs.map((run, idx) => {
            const isCurrent = activeRun !== null && run.run_id === activeRun.run_id
            const isOfflined = offlinedSet.has(run.run_id)
            return (
              <div
                key={`${branch}-${workflow.workflow_key}-${run.run_id}`}
                className={`ci-branch-wf-history-row ${isOfflined ? 'ci-branch-wf-history-row--offlined' : ''} ${isCurrent ? 'ci-branch-wf-history-row--active' : ''}`}
              >
                <div className="ci-branch-wf-history-id">
                  {run.html_url ? (
                    <a href={run.html_url} target="_blank" rel="noopener noreferrer">
                      #{run.run_id}
                    </a>
                  ) : (
                    <span>#{run.run_id}</span>
                  )}
                  {idx === 0 && (
                    <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 4 }}>
                      最新
                    </Tag>
                  )}
                  {isCurrent && (
                    <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 4 }}>
                      当前
                    </Tag>
                  )}
                  {isOfflined && (
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 4 }}>
                      已下线
                    </Tag>
                  )}
                </div>
                <div className="ci-branch-wf-history-state">{renderRunStateTag(run)}</div>
                {run.cases && (
                  <div className="ci-branch-wf-history-cases">{renderCompactCases(run)}</div>
                )}
                <Text type="secondary" className="ci-branch-wf-history-time">
                  {run.created_at ? formatTimezone(run.created_at, 'YYYY-MM-DD HH:mm:ss') : '--'}
                </Text>
                <div className="ci-branch-wf-history-actions">
                  <RunQuickActions
                    run={run}
                    canOperateActions={canOperateActions}
                    refreshingRunId={refreshingRunId}
                    rerunningRunId={rerunningRunId}
                    onRefreshRun={onRefreshRun}
                    onRerunFailedJobs={onRerunFailedJobs}
                    extra={
                      <Tooltip
                        title={
                          isCurrent
                            ? '当前已在主行展示'
                            : isOfflined
                              ? '恢复该 Run 并替换为主行展示'
                              : '用该 Run 替换当前主行展示（有新 Run 采集时自动切回最新）'
                        }
                      >
                        <span>
                          <Button
                            size="small"
                            icon={<SwapOutlined />}
                            disabled={isCurrent}
                            onClick={() => onReplaceRun(run.run_id)}
                          >
                            替换
                          </Button>
                        </span>
                      </Tooltip>
                    }
                  />
                </div>
              </div>
            )
          })}
          {workflow.total_runs > runs.length && (
            <div className="ci-branch-wf-history-more">
              已展示最近 {runs.length} 次（共 {workflow.total_runs} 次）
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function WorkflowBranchCardsView({
  data,
  loading,
  canOperateActions,
  refreshingRunId,
  rerunningRunId,
  hasDateFilter,
  onClearDateFilter,
  onRefreshRun,
  onRerunFailedJobs,
}: WorkflowBranchCardsViewProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())
  const [expandedOfflinedBranches, setExpandedOfflinedBranches] = useState<Set<string>>(() => new Set())
  const [overrides, setOverrides] = useState<BranchWorkflowOverrideMap>(() => loadBranchOverrides())
  const [archivingCard, setArchivingCard] = useState<{
    branch: string
    isCustomBranch: boolean
    counts: {
      total_workflows: number
      success_workflows: number
      failure_workflows: number
      running_workflows: number
    }
    items: WorkflowBranchArchiveItem[]
  } | null>(null)
  const [archiveNote, setArchiveNote] = useState('')
  const createArchiveMutation = useCreateWorkflowBranchArchive()

  useEffect(() => {
    saveBranchOverrides(overrides)
  }, [overrides])

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleOfflinedSection = (branch: string) => {
    setExpandedOfflinedBranches((prev) => {
      const next = new Set(prev)
      if (next.has(branch)) next.delete(branch)
      else next.add(branch)
      return next
    })
  }

  const handleOfflineRun = (rowKey: string, runId: number, hasNextRun: boolean) => {
    setOverrides((prev) => {
      const cur = prev[rowKey] ?? { offlinedRunIds: [] }
      const nextOfflined = cur.offlinedRunIds.includes(runId)
        ? cur.offlinedRunIds
        : [...cur.offlinedRunIds, runId]
      const clearReplace = cur.replacedRunId === runId
      return {
        ...prev,
        [rowKey]: {
          offlinedRunIds: nextOfflined,
          replacedRunId: clearReplace ? undefined : cur.replacedRunId,
          baselineLatestRunId: clearReplace ? undefined : cur.baselineLatestRunId,
        },
      }
    })
    message.success(
      hasNextRun
        ? `已将 Run #${runId} 下线，主行已顺延下一条`
        : `已将 Run #${runId} 下线，该项已从主列表隐藏`,
    )
  }

  const handleReplaceRun = (rowKey: string, runId: number, rawLatestRunId: number) => {
    setOverrides((prev) => {
      const cur = prev[rowKey] ?? { offlinedRunIds: [] }
      const nextOfflined = cur.offlinedRunIds.filter((id) => id !== runId)
      const isRestoringLatest = runId === rawLatestRunId
      const nextEntry: BranchWorkflowOverride = isRestoringLatest
        ? { offlinedRunIds: nextOfflined }
        : {
            offlinedRunIds: nextOfflined,
            replacedRunId: runId,
            baselineLatestRunId: rawLatestRunId,
          }
      if (nextEntry.offlinedRunIds.length === 0 && nextEntry.replacedRunId === undefined) {
        const next = { ...prev }
        delete next[rowKey]
        return next
      }
      return {
        ...prev,
        [rowKey]: nextEntry,
      }
    })
    message.success(`已切换主行展示 Run #${runId}`)
  }

  const openArchiveModal = (
    card: WorkflowBranchCard,
    counts: {
      total_workflows: number
      success_workflows: number
      failure_workflows: number
      running_workflows: number
    },
    activeWorkflows: Array<{ wf: WorkflowBranchWorkflowSummary; rowKey: string; display: ResolvedWorkflowDisplay }>,
  ) => {
    const items: WorkflowBranchArchiveItem[] = activeWorkflows
      .filter(({ display }) => display.activeRun !== null)
      .map(({ wf, display }) => {
        const run = display.activeRun as WorkflowStatusRun
        return {
          workflow_key: wf.workflow_key,
          workflow_name: wf.workflow_name,
          display_name: wf.rule_display_name || wf.display_name || wf.workflow_name,
          run_id: run.run_id,
          status: run.status,
          conclusion: run.conclusion,
          created_at: run.created_at,
          html_url: run.html_url,
          cases: run.cases ?? null,
          is_replaced: display.isReplaced,
        }
      })
    if (items.length === 0) {
      message.warning('当前卡片暂无可归档的展示项')
      return
    }
    setArchiveNote('')
    setArchivingCard({
      branch: card.branch,
      isCustomBranch: card.is_custom_branch,
      counts,
      items,
    })
  }

  const handleConfirmArchive = async () => {
    if (!archivingCard) return
    try {
      await createArchiveMutation.mutateAsync({
        branch: archivingCard.branch,
        is_custom_branch: archivingCard.isCustomBranch,
        note: archiveNote.trim() || null,
        items: archivingCard.items,
      })
      message.success(`已归档「${archivingCard.branch}」（共 ${archivingCard.items.length} 项）`)
      setArchivingCard(null)
      setArchiveNote('')
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: string } } }).response?.data?.detail
      message.error(detail || '归档失败')
    }
  }

  const resolvedCards = useMemo(() => {
    const rawCards: WorkflowBranchCard[] = data?.cards || []
    return rawCards.map((card) => {
      let success = 0
      let failure = 0
      let running = 0
      const activeWorkflows: Array<{ wf: WorkflowBranchWorkflowSummary; rowKey: string; display: ResolvedWorkflowDisplay }> = []
      const offlinedWorkflows: Array<{ wf: WorkflowBranchWorkflowSummary; rowKey: string; display: ResolvedWorkflowDisplay }> = []

      for (const wf of card.workflows) {
        const rowKey = `${card.branch}::${wf.workflow_key}`
        const display = resolveWorkflowDisplay(wf, overrides[rowKey])
        if (display.isFullyOfflined || !display.activeRun) {
          offlinedWorkflows.push({ wf, rowKey, display })
          continue
        }
        const tone = getRunHealthTone(display.activeRun)
        if (tone === 'success') success += 1
        else if (tone === 'failure') failure += 1
        else if (tone === 'running') running += 1
        activeWorkflows.push({ wf, rowKey, display })
      }
      return {
        card,
        counts: {
          total_workflows: activeWorkflows.length,
          success_workflows: success,
          failure_workflows: failure,
          running_workflows: running,
        },
        activeWorkflows,
        offlinedWorkflows,
      }
    })
  }, [data?.cards, overrides])

  const aggRuleCount = data?.aggregation_rule_count ?? 0

  if (loading && !data) {
    return (
      <section className="ws-section-card">
        <div className="ws-empty-state">
          <Spin />
        </div>
      </section>
    )
  }

  if (aggRuleCount === 0) {
    return (
      <section className="ws-section-card">
        <div className="ws-empty-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="尚未在「Workflow 规则」中开启任何「参与聚合」开关"
          >
            <Link to="/ci/config?tab=rules">
              <Button type="primary" icon={<SettingOutlined />}>
                前往配置规则
              </Button>
            </Link>
          </Empty>
        </div>
      </section>
    )
  }

  if (resolvedCards.length === 0) {
    return (
      <section className="ws-section-card">
        <div className="ws-empty-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="当前时间范围内暂无符合聚合规则的运行记录"
          >
            {hasDateFilter && (
              <Button onClick={onClearDateFilter}>查看全部时间</Button>
            )}
          </Empty>
        </div>
      </section>
    )
  }

  return (
    <Spin spinning={loading}>
      <div className="ci-branch-cards-grid">
        {resolvedCards.map(({ card, counts, activeWorkflows, offlinedWorkflows }) => {
          const showOfflined = expandedOfflinedBranches.has(card.branch)
          return (
            <Card
              key={card.branch}
              variant="borderless"
              className={`ci-branch-card ${getCardAccentClass(counts)}`}
              styles={{ body: { padding: 0 } }}
            >
              <div className="ci-branch-card-header">
                <div className="ci-branch-card-title-wrap">
                  <BranchesOutlined className="ci-branch-card-icon" />
                  <Text strong className="ci-branch-card-branch" ellipsis={{ tooltip: card.branch }}>
                    {card.branch}
                  </Text>
                  {card.is_custom_branch && (
                    <Tag color="cyan" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>
                      自定义分支
                    </Tag>
                  )}
                </div>
                <Space size={6} wrap className="ci-branch-card-stats">
                  <Tag style={{ marginInlineEnd: 0 }}>{counts.total_workflows} 个</Tag>
                  {counts.success_workflows > 0 && (
                    <Tag color="success" style={{ marginInlineEnd: 0 }}>✓ {counts.success_workflows}</Tag>
                  )}
                  {counts.failure_workflows > 0 && (
                    <Tag color="error" style={{ marginInlineEnd: 0 }}>✗ {counts.failure_workflows}</Tag>
                  )}
                  {counts.running_workflows > 0 && (
                    <Tag color="processing" style={{ marginInlineEnd: 0 }}>↻ {counts.running_workflows}</Tag>
                  )}
                  <Tooltip title="将当前卡片展示的条目归档保存到历史记录">
                    <Button
                      size="small"
                      icon={<InboxOutlined />}
                      disabled={activeWorkflows.length === 0}
                      onClick={() => openArchiveModal(card, counts, activeWorkflows)}
                    >
                      归档
                    </Button>
                  </Tooltip>
                </Space>
              </div>

              <div className="ci-branch-card-body">
                {activeWorkflows.map(({ wf, rowKey, display }) => (
                  <BranchWorkflowRow
                    key={rowKey}
                    branch={card.branch}
                    workflow={wf}
                    display={display}
                    expanded={expandedKeys.has(rowKey)}
                    onToggle={() => toggleExpand(rowKey)}
                    onOfflineRun={(runId, hasNext) => handleOfflineRun(rowKey, runId, hasNext)}
                    onReplaceRun={(runId) => handleReplaceRun(rowKey, runId, wf.latest_run.run_id)}
                    canOperateActions={canOperateActions}
                    refreshingRunId={refreshingRunId}
                    rerunningRunId={rerunningRunId}
                    onRefreshRun={onRefreshRun}
                    onRerunFailedJobs={onRerunFailedJobs}
                  />
                ))}

                {offlinedWorkflows.length > 0 && (
                  <div className="ci-branch-card-offlined-section">
                    <div
                      className="ci-branch-card-offlined-toggle"
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleOfflinedSection(card.branch)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          toggleOfflinedSection(card.branch)
                        }
                      }}
                    >
                      <span className="ci-branch-wf-chevron" aria-hidden="true">
                        {showOfflined ? <DownOutlined /> : <RightOutlined />}
                      </span>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        已下线 {offlinedWorkflows.length} 项（点击{showOfflined ? '收起' : '展开恢复'}）
                      </Text>
                    </div>
                    {showOfflined && offlinedWorkflows.map(({ wf, rowKey, display }) => (
                      <BranchWorkflowRow
                        key={rowKey}
                        branch={card.branch}
                        workflow={wf}
                        display={display}
                        expanded={expandedKeys.has(rowKey)}
                        onToggle={() => toggleExpand(rowKey)}
                        onOfflineRun={(runId, hasNext) => handleOfflineRun(rowKey, runId, hasNext)}
                        onReplaceRun={(runId) => handleReplaceRun(rowKey, runId, wf.latest_run.run_id)}
                        canOperateActions={canOperateActions}
                        refreshingRunId={refreshingRunId}
                        rerunningRunId={rerunningRunId}
                        onRefreshRun={onRefreshRun}
                        onRerunFailedJobs={onRerunFailedJobs}
                      />
                    ))}
                  </div>
                )}
              </div>
            </Card>
          )
        })}
      </div>

      <Modal
        title="归档分支卡片快照"
        open={archivingCard !== null}
        okText="确认归档"
        cancelText="取消"
        confirmLoading={createArchiveMutation.isPending}
        onOk={() => void handleConfirmArchive()}
        onCancel={() => {
          if (!createArchiveMutation.isPending) {
            setArchivingCard(null)
            setArchiveNote('')
          }
        }}
        width={620}
      >
        {archivingCard && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <Space size={6}>
                <BranchesOutlined style={{ color: 'var(--brand-600)' }} />
                <Text strong>{archivingCard.branch}</Text>
                {archivingCard.isCustomBranch && <Tag color="cyan" style={{ marginInlineEnd: 0 }}>自定义分支</Tag>}
              </Space>
              <Space size={4}>
                <Tag style={{ marginInlineEnd: 0 }}>{archivingCard.counts.total_workflows} 个</Tag>
                {archivingCard.counts.success_workflows > 0 && (
                  <Tag color="success" style={{ marginInlineEnd: 0 }}>✓ {archivingCard.counts.success_workflows}</Tag>
                )}
                {archivingCard.counts.failure_workflows > 0 && (
                  <Tag color="error" style={{ marginInlineEnd: 0 }}>✗ {archivingCard.counts.failure_workflows}</Tag>
                )}
                {archivingCard.counts.running_workflows > 0 && (
                  <Tag color="processing" style={{ marginInlineEnd: 0 }}>↻ {archivingCard.counts.running_workflows}</Tag>
                )}
              </Space>
            </div>

            <div className="ci-archive-preview-list">
              {archivingCard.items.map((item) => (
                <div key={`${item.workflow_key}-${item.run_id}`} className="ci-archive-preview-row">
                  <Space size={6}>
                    <Text strong style={{ fontSize: 12 }}>{item.display_name}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>#{item.run_id}</Text>
                    {item.is_replaced && (
                      <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 4 }}>
                        已替换
                      </Tag>
                    )}
                  </Space>
                  <Space size={6}>
                    <Tag
                      color={item.conclusion === 'success' ? 'success' : item.conclusion === 'failure' ? 'error' : 'default'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {item.conclusion || item.status || '--'}
                    </Tag>
                    {item.cases && (
                      <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                        {item.cases.total}/✓{item.cases.success}
                        {item.cases.failure > 0 ? `/✗${item.cases.failure}` : ''}
                      </Text>
                    )}
                  </Space>
                </div>
              ))}
            </div>

            <Input
              allowClear
              maxLength={500}
              placeholder="备注（可选，例如：发版前验收 / 12-22 日检归档）"
              value={archiveNote}
              onChange={(e) => setArchiveNote(e.target.value)}
              onPressEnter={() => void handleConfirmArchive()}
            />
          </div>
        )}
      </Modal>
    </Spin>
  )
}
