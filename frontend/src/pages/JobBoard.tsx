import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Card, Table, Space, Tag, Select, Typography, Button, Tooltip } from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ReloadOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons'
import { BulletTrack, RangeWhisker } from '../components/charts/primitives'
import { useJobStats, useHiddenJobsList } from '../hooks/useJobOwners'
import { useDailyFailureProblemCategories } from '../hooks/useCI'
import { useFailureAnalysisList } from '../hooks/useFailureAnalysis'
import { usePermissions } from '../hooks/usePermissions'
import type { FailureAnalysis } from '../services/failureAnalysis'
import {
  buildProblemCategoryMetaMap,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  resolveAnalysisCategoryDisplay,
} from './dailyFailureHelpers'
import { formatDuration, renderConclusionTag } from '../utils/ciRenderers'
import { formatTimezone } from '../utils/timezone'
import type { JobStats } from '../services/jobOwners'

const { Text } = Typography

function formatWhiskerDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds === 0) return '0s'
  return formatDuration(seconds)
}

type JobBoardPreferences = {
  daysFilter?: number | 'all'
  workflowFilter?: string[]
  ownerFilter?: string[]
  conclusionFilter?: string[]
}

const JOB_BOARD_PREFERENCES_KEY = 'ci-job-board-preferences'

function readJobBoardPreferences(): JobBoardPreferences {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(JOB_BOARD_PREFERENCES_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return {
      daysFilter: parsed.daysFilter === 'all' || typeof parsed.daysFilter === 'number' ? parsed.daysFilter : undefined,
      workflowFilter: Array.isArray(parsed.workflowFilter) ? parsed.workflowFilter : undefined,
      ownerFilter: Array.isArray(parsed.ownerFilter) ? parsed.ownerFilter : undefined,
      conclusionFilter: Array.isArray(parsed.conclusionFilter) ? parsed.conclusionFilter : undefined,
    }
  } catch {
    return {}
  }
}

function JobBoard() {
  const navigate = useNavigate()
  const [savedPreferences] = useState(readJobBoardPreferences)
  const [daysFilter, setDaysFilter] = useState<number | 'all'>(() => savedPreferences.daysFilter ?? 7)
  const [workflowFilter, setWorkflowFilter] = useState<string[]>(() => savedPreferences.workflowFilter ?? [])
  const [ownerFilter, setOwnerFilter] = useState<string[]>(() => savedPreferences.ownerFilter ?? [])
  const [conclusionFilter, setConclusionFilter] = useState<string[]>(() => savedPreferences.conclusionFilter ?? [])

  useEffect(() => {
    window.localStorage.setItem(JOB_BOARD_PREFERENCES_KEY, JSON.stringify({
      daysFilter,
      workflowFilter,
      ownerFilter,
      conclusionFilter,
    }))
  }, [daysFilter, workflowFilter, ownerFilter, conclusionFilter])

  const { data: jobStats, isLoading, refetch } = useJobStats({
    days: daysFilter,
    workflow_name: workflowFilter.length > 0 ? workflowFilter[0] : undefined,
  })

  const can = usePermissions()
  const { data: hiddenJobsList } = useHiddenJobsList()
  const { data: analysisData } = useFailureAnalysisList({ days_back: daysFilter === 'all' ? 90 : (daysFilter as number) })
  const { data: problemCategoriesData } = useDailyFailureProblemCategories(can('ci.failure.read'))
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS),
    [problemCategoriesData?.items],
  )

  // 构建隐藏 job 的集合
  const hiddenJobs = useMemo(
    () => new Set(hiddenJobsList?.filter((v) => v.is_hidden).map((v) => `${v.workflow_name}-${v.job_name}`) || []),
    [hiddenJobsList],
  )

  const analysisByKey = new Map<string, FailureAnalysis>()
  if (analysisData?.items) {
    for (const item of analysisData.items) {
      if (item.problem_category || item.evidence_ledger) {
        const key = `${item.workflow_name}-${item.job_name}`
        if (!analysisByKey.has(key)) {
          analysisByKey.set(key, item)
        }
      }
    }
  }

  // 过滤掉已隐藏的 job
  const filteredJobStats = useMemo(() => (
    jobStats?.filter((item) => !hiddenJobs.has(`${item.workflow_name}-${item.job_name}`)) || []
  ), [jobStats, hiddenJobs])

  // 共享耗时坐标域，确保表格各行 RangeWhisker 同轴可比
  const durationDomainMax = useMemo(() => {
    let maxSeconds = 0
    for (const item of filteredJobStats) {
      if (item.max_duration_seconds != null && item.max_duration_seconds > maxSeconds) {
        maxSeconds = item.max_duration_seconds
      }
      if (item.avg_duration_seconds != null && item.avg_duration_seconds > maxSeconds) {
        maxSeconds = item.avg_duration_seconds
      }
    }
    return maxSeconds > 0 ? maxSeconds : 1
  }, [filteredJobStats])

  // 从 jobStats 中提取唯一的 workflow 名称作为过滤选项（这样只会显示有数据的启用 workflow）
  const workflowOptions = Array.from(new Set(filteredJobStats.map(item => item.workflow_name)))

  // 表格列定义
  const columns = [
    {
      title: 'Workflow',
      dataIndex: 'workflow_name',
      key: 'workflow_name',
      width: 180,
      filters: workflowOptions.map((wf) => ({
        text: wf,
        value: wf,
      })),
      filteredValue: workflowFilter,
      onFilter: (value: boolean | React.Key, record: JobStats) => record.workflow_name === value,
      render: (text: string) => <Tag color="blue">{text}</Tag>,
    },
    {
      title: 'Job 名称',
      dataIndex: 'job_name',
      key: 'job_name',
      width: 250,
      ellipsis: true,
      render: (text: string, record: JobStats) => (
        <Tooltip
          title={
            <div>
              <div><strong>Job:</strong> {text}</div>
              {record.display_name && <div><strong>显示名:</strong> {record.display_name}</div>}
            </div>
          }
          placement="topLeft"
        >
          <div style={{ maxWidth: 230 }}>
            <Space direction="vertical" size={0}>
              <Text strong ellipsis>{text}</Text>
              {record.display_name && (
                <Text style={{ fontSize: 12, color: 'var(--brand-text, var(--brand-700))', fontWeight: 500 }} ellipsis>
                  {record.display_name}
                </Text>
              )}
            </Space>
          </div>
        </Tooltip>
      ),
    },
    {
      title: '责任人',
      dataIndex: 'owner',
      key: 'owner',
      width: 120,
      filters: Array.from(new Set(filteredJobStats.map(item => item.owner || '未配置'))).map((owner) => ({
        text: owner,
        value: owner,
      })),
      filteredValue: ownerFilter,
      onFilter: (value: boolean | React.Key, record: JobStats) => (record.owner || '未配置') === value,
      render: (owner: string | null, record: JobStats) => {
        if (!owner) return <Text type="secondary">未配置</Text>
        return (
          <Space direction="vertical" size={0}>
            <Tag color="green">{owner}</Tag>
            {record.owner_email && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {record.owner_email}
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '总运行次数',
      dataIndex: 'total_runs',
      key: 'total_runs',
      width: 100,
      align: 'right' as const,
      sorter: (a: JobStats, b: JobStats) => a.total_runs - b.total_runs,
      render: (totalRuns: number) => <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{totalRuns}</Text>,
    },
    {
      title: '成功/失败',
      key: 'success_failure',
      width: 140,
      render: (_: unknown, record: JobStats) => (
        <Space size="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <Tag color={record.success_runs > 0 ? 'success' : 'default'} icon={<CheckCircleOutlined />}>
            {record.success_runs}
          </Tag>
          <Tag color={record.failure_runs > 0 ? 'error' : 'default'} icon={<CloseCircleOutlined />}>
            {record.failure_runs}
          </Tag>
        </Space>
      ),
    },
    {
      title: '成功率',
      dataIndex: 'success_rate',
      key: 'success_rate',
      width: 152,
      sorter: (a: JobStats, b: JobStats) => a.success_rate - b.success_rate,
      render: (successRate: number, record: JobStats) => {
        const tone = successRate >= 90 ? 'success' : successRate >= 70 ? 'warning' : 'danger'
        const color = tone === 'success'
          ? 'var(--success-ink)'
          : tone === 'warning'
            ? 'var(--warning-ink)'
            : 'var(--danger-ink)'
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 112 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
              <Text strong style={{ color, fontVariantNumeric: 'tabular-nums', fontSize: 13 }}>
                {successRate.toFixed(1)}%
              </Text>
              <Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                {record.success_runs}/{record.total_runs}
              </Text>
            </div>
            <BulletTrack
              value={successRate}
              max={100}
              target={90}
              ticks={[70]}
              tone={tone}
              height={6}
              ariaLabel={`成功率 ${successRate.toFixed(1)}%，70% 警示线，90% 目标线`}
            />
          </div>
        )
      },
    },
    {
      title: (
        <Tooltip title="共享量程展示各 Job 的 最小 ──●均值── 最大 耗时分布，便于跨行对比长尾波动">
          <span style={{ cursor: 'help' }}>
            耗时分布 <InfoCircleOutlined style={{ fontSize: 12, color: 'var(--text-tertiary)' }} />
          </span>
        </Tooltip>
      ),
      dataIndex: 'avg_duration_seconds',
      key: 'avg_duration_seconds',
      width: 196,
      sorter: (a: JobStats, b: JobStats) =>
        (a.avg_duration_seconds || 0) - (b.avg_duration_seconds || 0),
      render: (_: unknown, record: JobStats) => {
        const hasDuration = record.avg_duration_seconds != null
          || record.min_duration_seconds != null
          || record.max_duration_seconds != null
        if (!hasDuration) return <Text type="secondary">—</Text>
        const avg = record.avg_duration_seconds ?? record.min_duration_seconds ?? record.max_duration_seconds ?? 0
        const min = record.min_duration_seconds ?? avg
        const max = record.max_duration_seconds ?? avg
        return (
          <RangeWhisker
            min={min}
            mid={avg}
            max={max}
            domainMin={0}
            domainMax={durationDomainMax}
            format={formatWhiskerDuration}
            tone="brand"
            width={168}
            ariaLabel={`${record.job_name} 耗时分布：最小 ${formatWhiskerDuration(min)}，均值 ${formatWhiskerDuration(avg)}，最大 ${formatWhiskerDuration(max)}`}
          />
        )
      },
    },
    {
      title: '最近运行',
      dataIndex: 'last_run_at',
      key: 'last_run_at',
      width: 150,
      render: (lastRunAt: string | null) => {
        if (!lastRunAt) return '—'
        return (
          <Space direction="vertical" size={0} style={{ fontVariantNumeric: 'tabular-nums' }}>
            <Text>{formatTimezone(lastRunAt, 'YYYY-MM-DD')}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatTimezone(lastRunAt, 'HH:mm:ss')}
            </Text>
          </Space>
        )
      },
    },
    {
      title: '最近状态',
      key: 'last_status',
      width: 100,
      filters: [
        { text: '成功', value: 'success' },
        { text: '失败', value: 'failure' },
        { text: '取消', value: 'cancelled' },
        { text: '进行中', value: 'in_progress' },
        { text: '等待中', value: 'queued' },
        { text: '其他', value: 'other' },
      ],
      filteredValue: conclusionFilter,
      onFilter: (value: boolean | React.Key, record: JobStats) => {
        if (!record.last_conclusion) return value === 'other'
        if (value === 'other') {
          return record.last_conclusion !== 'success' && record.last_conclusion !== 'failure' && record.last_conclusion !== 'cancelled'
        }
        return record.last_conclusion === value
      },
      render: (_: unknown, record: JobStats) => {
        if (!record.last_conclusion) return '—'
        return renderConclusionTag(record.last_conclusion)
      },
    },
    {
      title: '问题分类',
      key: 'problem_category',
      width: 100,
      render: (_: unknown, record: JobStats) => {
        const key = `${record.workflow_name}-${record.job_name}`
        const catInfo = resolveAnalysisCategoryDisplay(analysisByKey.get(key), categoryMetaMap, 'default').primary
        if (!catInfo) return '—'
        return <Tag color={catInfo.color}>{catInfo.label}</Tag>
      },
    },
  ]

  return (
    <div>
      {/* 操作区 */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <Space>
          <Select
            value={daysFilter}
            onChange={setDaysFilter}
            options={[
              { label: '最近 7 天', value: 7 },
              { label: '最近 14 天', value: 14 },
              { label: '最近 30 天', value: 30 },
              { label: '全部数据', value: 'all' },
            ]}
            style={{ width: 120 }}
          />
          <Button
            icon={<ReloadOutlined />}
            onClick={() => refetch()}
          >
            刷新
          </Button>
        </Space>
      </div>

      {/* 汇总指标带 */}
      {(() => {
        const longestJob = filteredJobStats.length > 0
          ? filteredJobStats.reduce((max, j) => (j.max_duration_seconds || 0) > (max?.max_duration_seconds || 0) ? j : max, filteredJobStats[0])
          : undefined
        const avgSumMinutes = Math.round(filteredJobStats.reduce((sum, j) => sum + (j.avg_duration_seconds || 0), 0) / 60)
        return (
          <div className="ws-kpi-band ws-kpi-band--cols-4" style={{ marginBottom: 16 }}>
            <div className="ws-kpi-item">
              <span className="ws-kpi-label">Job 总数</span>
              <span className="ws-kpi-value">
                {filteredJobStats.length}
                <span style={{ fontSize: '0.6em', fontWeight: 500, color: 'var(--text-tertiary)', marginLeft: 4 }}>个</span>
              </span>
            </div>
            <div className="ws-kpi-item">
              <span className="ws-kpi-label">有耗时数据</span>
              <span className="ws-kpi-value">
                {filteredJobStats.filter(j => j.avg_duration_seconds != null).length}
                <span style={{ fontSize: '0.6em', fontWeight: 500, color: 'var(--text-tertiary)', marginLeft: 4 }}>个</span>
              </span>
            </div>
            <div className="ws-kpi-item">
              <span className="ws-kpi-label">
                <Tooltip title="各 Job 平均时长的累加值，反映总计算负载，非流水线壁钟时长">
                  <span style={{ cursor: 'help', borderBottom: '1px dashed var(--border-strong)' }}>
                    平均时长之和 <InfoCircleOutlined style={{ fontSize: 12, color: 'var(--text-tertiary)' }} />
                  </span>
                </Tooltip>
              </span>
              <span className="ws-kpi-value">
                {avgSumMinutes}
                <span style={{ fontSize: '0.6em', fontWeight: 500, color: 'var(--text-tertiary)', marginLeft: 4 }}>分钟</span>
              </span>
            </div>
            <div className="ws-kpi-item">
              <span className="ws-kpi-label">最长 Job</span>
              <Tooltip title={longestJob?.job_name}>
                <span
                  className="ws-kpi-value"
                  style={{ fontSize: 15, lineHeight: '28px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block', maxWidth: '100%' }}
                >
                  {longestJob?.job_name || '—'}
                </span>
              </Tooltip>
              <span className="ws-kpi-meta">
                {longestJob ? formatDuration(longestJob.max_duration_seconds) : '—'}
              </span>
            </div>
          </div>
        )
      })()}

      {/* 统计表格 */}
      <Card>
        <Table
          columns={columns}
          dataSource={filteredJobStats}
          loading={isLoading}
          rowKey={(record) => `${record.workflow_name}-${record.job_name}`}
          pagination={{
            pageSize: 20,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 条记录`,
          }}
          scroll={{ x: 1400 }}
          size="middle"
          onChange={(_, filters) => {
            if (filters.workflow_name) {
              setWorkflowFilter(filters.workflow_name as string[])
            } else {
              setWorkflowFilter([])
            }
            if (filters.owner) {
              setOwnerFilter(filters.owner as string[])
            } else {
              setOwnerFilter([])
            }
            if (filters.last_status) {
              setConclusionFilter(filters.last_status as string[])
            } else {
              setConclusionFilter([])
            }
          }}
          onRow={(record: JobStats) => ({
            onClick: () => navigate(`/ci/jobs/${encodeURIComponent(record.workflow_name)}/${encodeURIComponent(record.job_name)}`),
            style: { cursor: 'pointer' },
          })}
        />
      </Card>
    </div>
  )
}

export default JobBoard
