import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react'
import dayjs from 'dayjs'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Collapse,
  DatePicker,
  Empty,
  Input,
  Pagination,
  Select,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import { DownOutlined, LinkOutlined, ReloadOutlined, UpOutlined } from '@ant-design/icons'

import {
  getImageBuildHistory,
  getLineage,
  getRunAnalysis,
  listArchives,
  startRunAnalysis,
  type ArchiveRecord,
  type BuildFailureSummary,
  type LineageBatch,
  type LineageGroup,
  type LineageSmokeRun,
  type MonitorPublicationImage,
  type RunAnalysis,
} from '../services/imageBuildMonitor'
import { usePermissions } from '../hooks/usePermissions'
import { GeometricStatusGlyph, type GeometricStatus } from './charts/primitives'

const { Text } = Typography

function fmtTime(value: string | null | undefined) {
  return value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '-'
}

function branchSortKey(branch: string) {
  return branch === 'main' ? 0 : branch.startsWith('releases/') ? 1 : 2
}

function compareBranch(left: string, right: string) {
  return branchSortKey(left) - branchSortKey(right) || left.localeCompare(right)
}

function compareHistoryItems(
  left: { group: LineageGroup; batch: LineageBatch },
  right: { group: LineageGroup; batch: LineageBatch },
) {
  return (
    left.group.workflow_name.localeCompare(right.group.workflow_name)
    || (right.batch.build_run.created_at || '').localeCompare(left.batch.build_run.created_at || '')
  )
}

function statusColor(status: string | null | undefined) {
  const value = (status || '').toLowerCase()
  if (value === 'success' || value === 'completed') return 'success'
  if (value === 'failure' || value === 'timed_out' || value === 'startup_failure') return 'error'
  if (['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(value)) return 'processing'
  if (value === 'cancelled' || value === 'skipped') return 'default'
  return 'default'
}

function statusLabel(status: string | null | undefined) {
  const value = (status || '').toLowerCase()
  const labels: Record<string, string> = {
    success: '成功',
    completed: '完成',
    failure: '失败',
    timed_out: '超时',
    startup_failure: '启动失败',
    cancelled: '已取消',
    skipped: '已跳过',
    in_progress: '运行中',
    queued: '排队中',
    waiting: '等待中',
    requested: '请求中',
    pending: '待处理',
  }
  return labels[value] || status || '未执行'
}

const ANALYSIS_CATEGORY_ZH: Record<string, string> = {
  code: '代码问题',
  dependency: '依赖/版本问题',
  workflow: 'Workflow 执行问题',
  environment: '环境问题',
  infrastructure: '基础设施问题',
  unclassified: '未能分类',
}

const ANALYSIS_CONFIDENCE_ZH: Record<string, string> = {
  high: '高置信度',
  medium: '中等置信度',
  low: '低置信度',
}

function isActiveRunStatus(status: string | null | undefined): boolean {
  return ['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(
    (status || '').toLowerCase(),
  )
}

function hasActiveBatch(batch: LineageBatch): boolean {
  return (
    isActiveRunStatus(batch.build_run.status)
    || (batch.smoke_runs ?? []).some((smoke) => isActiveRunStatus(smoke.status))
  )
}

function ImageVersionCard({
  image,
  singleLine = false,
}: {
  image: MonitorPublicationImage
  singleLine?: boolean
}) {
  const commits = Object.entries(image.commits || {}).filter(([, sha]) => !!sha)
  const sources = image.sources || []
  return (
    <Card
      size="small"
      style={{ border: '1px solid var(--border-subtle)', background: 'var(--surface-subtle)' }}
      styles={{ body: { padding: '14px 16px' } }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <Space wrap size={6}>
          <Tag color={image.layer.toLowerCase() === 'nightly' ? 'blue' : 'default'}>{image.layer}</Tag>
          {image.presmoke_published === true && <Tag color="orange">--publish 已推送</Tag>}
          {image.presmoke_published === false && <Tag>仅预冒烟隔离仓</Tag>}
          <Text strong style={{ fontSize: 14.5 }}>{image.chip} · {image.os}</Text>
        </Space>
        {image.stable_tag && (
          <Text type="secondary" style={{ fontSize: 13.5 }}>
            稳定标签 <Text code copyable style={{ fontSize: 13 }}>{image.stable_tag}</Text>
          </Text>
        )}
      </div>
      <div
        style={{
          display: 'grid',
          gap: 10,
          fontSize: 14,
          lineHeight: 1.8,
        }}
      >
        <div style={{ display: 'grid', gap: 10, minWidth: 0 }}>
          <div>
            <Text type="secondary" style={{ display: 'inline-block', width: 80, fontSize: 13.5 }}>构建标签</Text>
            <Text code copyable>{image.tag}</Text>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'inline-block', width: 80, fontSize: 13.5 }}>Digest</Text>
            <Text code copyable>{image.digest}</Text>
          </div>
          {commits.length > 0 && (
            <div>
              <Text type="secondary" style={{ display: 'inline-block', width: 80, fontSize: 13.5 }}>源码提交</Text>
              <Space wrap size={6}>
                {commits.map(([arch, sha]) => (
                  <Tag key={arch} style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {arch}: {(sha || '').slice(0, 12)}
                  </Tag>
                ))}
              </Space>
            </div>
          )}
        </div>
        <div style={{ minWidth: 0 }}>
          {sources.length > 0 ? (
            <>
              <Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 13.5 }}>Docker 拉取命令</Text>
              <div style={{ overflowX: 'auto', paddingBottom: 2 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0, 1fr)', gap: '9px 10px', alignItems: 'center', minWidth: 0 }}>
                  {sources.map((source) => (
                    <Fragment key={`${source.key}-${source.address}`}>
                      <Tag
                        color={source.visibility === 'internal' ? 'purple' : 'blue'}
                        title={source.label}
                        style={{
                          display: 'block',
                          width: '100%',
                          marginInlineEnd: 0,
                          textAlign: 'center',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {source.label}
                      </Tag>
                      <Text
                        code
                        copyable
                        style={{
                          minWidth: 0,
                          fontSize: singleLine ? 13.5 : 13,
                          whiteSpace: 'nowrap',
                          overflowWrap: 'normal',
                        }}
                      >
                        {source.pull_command}
                      </Text>
                    </Fragment>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <Text type="secondary">当前账号无可见的镜像源</Text>
          )}
        </div>
      </div>
    </Card>
  )
}

export function ImageReferences({
  images,
  singleLine = false,
}: {
  images: MonitorPublicationImage[]
  singleLine?: boolean
}) {
  const [selectedOs, setSelectedOs] = useState<Record<string, string>>({})
  const groups = useMemo(() => {
    const order: Record<string, number> = { a2: 0, a3: 1, '310p': 2, a5: 3 }
    const grouped = new Map<string, Map<string, MonitorPublicationImage[]>>()
    for (const image of images) {
      const chip = image.chip || '-'
      const os = image.os || '-'
      const byOs = grouped.get(chip) ?? new Map<string, MonitorPublicationImage[]>()
      const list = byOs.get(os) ?? []
      list.push(image)
      byOs.set(os, list)
      grouped.set(chip, byOs)
    }
    return Array.from(grouped.entries())
      .sort(([left], [right]) => (order[left.toLowerCase()] ?? 99) - (order[right.toLowerCase()] ?? 99))
      .map(([chip, byOs]) => {
        const osList = Array.from(byOs.keys()).sort((left, right) => {
          if (left.toLowerCase() === 'ubuntu') return -1
          if (right.toLowerCase() === 'ubuntu') return 1
          return left.localeCompare(right)
        })
        return { chip, byOs, osList }
      })
  }, [images])

  if (!images.length) {
    return <Text type="secondary">未获取到镜像发布信息</Text>
  }
  return (
    <div
      style={{
        display: 'grid',
        gap: 14,
        alignItems: 'start',
        gridTemplateColumns: singleLine
          ? '1fr'
          : 'repeat(auto-fit, minmax(min(100%, 1120px), 1fr))',
      }}
    >
      {groups.map(({ chip, byOs, osList }) => {
        const activeOs = (
          selectedOs[chip] && osList.includes(selectedOs[chip])
            ? selectedOs[chip]
            : osList[0]
        )
        const osImages = byOs.get(activeOs) || []
        const nightly = osImages.filter((image) => image.layer.toLowerCase() === 'nightly')
        const base = osImages.filter((image) => image.layer.toLowerCase() !== 'nightly')
        return (
          <Card
            key={chip}
            size="small"
            style={{ border: '1px solid var(--border-subtle)' }}
            styles={{ body: { padding: 14 }, header: { paddingInline: 14 } }}
            title={
              <Space size={8}>
                <Text strong style={{ fontSize: 16 }}>{chip}</Text>
                <Tag color="blue" style={{ fontSize: 12.5 }}>{osImages.length} 个镜像</Tag>
              </Space>
            }
            extra={
              osList.length > 1 ? (
                <Segmented
                  size="small"
                  value={activeOs}
                  options={osList}
                  onChange={(value) => setSelectedOs((previous) => ({
                    ...previous,
                    [chip]: String(value),
                  }))}
                />
              ) : (
                <Tag>{activeOs}</Tag>
              )
            }
          >
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              {nightly.length > 0
                ? nightly.map((image) => (
                    <ImageVersionCard
                      key={`${image.layer}-${image.chip}-${image.os}-${image.tag}`}
                      image={image}
                      singleLine={singleLine}
                    />
                  ))
                : null}
              {base.length > 0 && (
                <Collapse
                  size="small"
                  defaultActiveKey={nightly.length ? [] : ['base']}
                  items={[
                    {
                      key: 'base',
                      label: `基础镜像（${base.length}）`,
                      children: (
                        <Space direction="vertical" size={10} style={{ width: '100%' }}>
                          {base.map((image) => (
                            <ImageVersionCard
                              key={`${image.layer}-${image.chip}-${image.os}-${image.tag}`}
                              image={image}
                              singleLine={singleLine}
                            />
                          ))}
                        </Space>
                      ),
                    },
                  ]}
                />
              )}
            </Space>
          </Card>
        )
      })}
    </div>
  )
}

function ArchiveBadge({ archived, allGreen, buildStatus }: {
  archived: boolean
  allGreen: boolean
  buildStatus: string | null | undefined
}) {
  if (archived) return <Tag color="success">已归档</Tag>
  if (allGreen) return <Tag color="processing">全绿待归档</Tag>
  const status = (buildStatus || '').toLowerCase()
  if (status && !['success', 'completed', 'in_progress', 'queued', 'waiting', 'pending'].includes(status)) {
    return <Tag color="error">构建未通过</Tag>
  }
  return <Tag>配套未完成</Tag>
}

function FailureAnalysisBlock({
  targetId,
  runId,
  attempt,
  initialAnalysis,
}: {
  targetId: number
  runId: number
  attempt: number
  initialAnalysis?: RunAnalysis | null
}) {
  const canAnalyze = usePermissions()('image.monitor.analyze')
  const queryClient = useQueryClient()
  const [requested, setRequested] = useState(false)
  const initialActive = (
    initialAnalysis?.status === 'pending'
    || initialAnalysis?.status === 'analyzing'
  )
  const analysisQuery = useQuery({
    queryKey: ['image-build-monitor-run-analysis', targetId, runId, attempt],
    queryFn: () => getRunAnalysis(targetId, runId, attempt),
    enabled: requested || initialActive,
    refetchInterval: (query) => {
      const current = query.state.data ?? initialAnalysis
      return current && ['pending', 'analyzing'].includes(current.status)
        ? 2500
        : false
    },
  })
  const analysis = analysisQuery.data ?? initialAnalysis
  const analysisStatus = analysis?.status
  const mutation = useMutation({
    mutationFn: () => startRunAnalysis(
      targetId,
      runId,
      attempt,
      analysis?.status === 'failed',
    ),
    onSuccess: (data) => {
      setRequested(true)
      message.success(
        data.status === 'completed' ? '已加载 AI 根因分析' : 'AI 根因分析已提交',
      )
    },
    onError: (error: Error) => message.error(`AI 根因分析启动失败：${error.message}`),
  })
  useEffect(() => {
    if (!analysisStatus || !['completed', 'failed'].includes(analysisStatus)) return
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-lineage'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-history'] })
    queryClient.invalidateQueries({ queryKey: ['image-build-monitor-archives'] })
  }, [analysisStatus, queryClient])

  const result = analysis?.status === 'completed' ? analysis.result : null
  return (
    <div
      style={{
        marginTop: 12,
        borderTop: '1px solid #ffe3e3',
        paddingTop: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <Space size={6} wrap>
          <Text strong style={{ fontSize: 14 }}>AI 根因分析</Text>
          {result && (
            <>
              <Tag color="blue">
                {ANALYSIS_CATEGORY_ZH[result.category] || result.category}
              </Tag>
              <Tag>
                {ANALYSIS_CONFIDENCE_ZH[result.confidence] || result.confidence}
              </Tag>
            </>
          )}
        </Space>
        {canAnalyze && !result && !initialActive && analysis?.status !== 'failed' && !requested && (
          <Button
            size="small"
            type="primary"
            loading={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            生成 AI 根因分析
          </Button>
        )}
      </div>
      {analysis && ['pending', 'analyzing'].includes(analysis.status) ? (
        <div style={{ marginTop: 8, fontSize: 13, color: '#667085' }}>
          AI 正在读取失败日志、失败步骤和代码差异，分析进行中...
        </div>
      ) : analysis?.status === 'failed' ? (
        <div style={{ marginTop: 8 }}>
          <Text type="secondary" style={{ fontSize: 13 }}>
            分析失败：{analysis.error || '未知错误'}
          </Text>
          {canAnalyze && (
            <Button
              size="small"
              type="link"
              loading={mutation.isPending}
              onClick={() => mutation.mutate()}
              style={{ padding: '0 0 0 8px', height: 'auto' }}
            >
              重试 AI 分析
            </Button>
          )}
        </div>
      ) : result ? (
        <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.8, color: '#475467' }}>
          {result.headline && (
            <div style={{ fontSize: 14, fontWeight: 600, color: '#1f2937' }}>
              {result.headline}
            </div>
          )}
          {result.root_cause && (
            <div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{result.root_cause}</div>
          )}
          {result.error_signal && (
            <div style={{ marginTop: 6 }}>
              <Text type="secondary">关键报错 </Text>
              <Text code style={{ fontSize: 12 }}>{result.error_signal}</Text>
            </div>
          )}
          {result.suggestions?.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <Text type="secondary">处理建议</Text>
              {result.suggestions.map((suggestion, index) => (
                <div key={index} style={{ marginTop: 2 }}>· {suggestion}</div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 8, fontSize: 13, color: '#667085' }}>
          {canAnalyze
            ? '尚未生成 AI 根因分析，可点击按钮基于失败日志、步骤和代码差异生成结论。'
            : '暂无 AI 根因分析记录'}
        </div>
      )}
    </div>
  )
}

function BuildFailurePanel({
  summary,
  targetId,
  runId,
  attempt,
  analysis,
}: {
  summary: BuildFailureSummary
  targetId: number
  runId: number
  attempt: number
  analysis?: RunAnalysis | null
}) {
  const failedSteps = summary.failed_jobs.reduce(
    (total, job) => total + (job.failed_steps?.length || 0),
    0,
  )
  return (
    <div
      style={{
        border: '1px solid #ffd6d6',
        background: '#fff7f7',
        borderRadius: 8,
        padding: '12px 14px',
        marginBottom: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text strong style={{ color: '#c92a2a', fontSize: 14 }}>构建失败原因</Text>
        <Tag color="error">{statusLabel(summary.status)}</Tag>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {summary.failed_jobs.length} 个失败 Job
          {failedSteps > 0 ? ` · ${failedSteps} 个失败步骤` : ''}
        </Text>
      </div>
      <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.8, color: '#475467' }}>
        {summary.message}
      </div>
      {summary.failed_jobs.length > 0 && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          {summary.failed_jobs.map((job, index) => (
            <div
              key={`${job.name}-${index}`}
              style={{
                borderTop: '1px solid #ffe3e3',
                paddingTop: 8,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text strong style={{ fontSize: 13 }}>{job.name}</Text>
                <Tag color="error">{statusLabel(job.status)}</Tag>
                {job.url && (
                  <Button
                    size="small"
                    type="link"
                    icon={<LinkOutlined />}
                    href={job.url}
                    target="_blank"
                    style={{ padding: 0, height: 'auto' }}
                  >
                    GitHub Job
                  </Button>
                )}
              </div>
              {job.failed_steps?.length > 0 && (
                <div style={{ marginTop: 4, fontSize: 12, color: '#667085', lineHeight: 1.7 }}>
                  失败步骤：
                  {job.failed_steps.map((step) => step.name).join(' / ')}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <FailureAnalysisBlock
        targetId={targetId}
        runId={runId}
        attempt={attempt}
        initialAnalysis={analysis}
      />
    </div>
  )
}

function mapGateGlyphStatus(status: string | null | undefined, success?: boolean): GeometricStatus {
  const value = (status || '').toLowerCase()
  if (success || value === 'success' || value === 'completed') return 'verified'
  if (value === 'failure' || value === 'timed_out' || value === 'startup_failure') return 'unsupported'
  if (['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(value)) return 'partial'
  if (value === 'cancelled' || value === 'skipped') return 'empty'
  return 'untested'
}

function gatePillStyle(glyph: GeometricStatus): CSSProperties {
  const base: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '2px 8px',
    borderRadius: 6,
    fontSize: 12,
    lineHeight: '18px',
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
  }
  if (glyph === 'verified' || glyph === 'supported') {
    return {
      ...base,
      background: 'var(--success-surface)',
      border: '1px solid var(--success-border)',
      color: 'var(--success-ink)',
    }
  }
  if (glyph === 'unsupported' || glyph === 'conflict') {
    return {
      ...base,
      background: 'var(--danger-surface)',
      border: '1px solid var(--danger-border)',
      color: 'var(--danger-ink)',
    }
  }
  if (glyph === 'partial') {
    return {
      ...base,
      background: 'var(--warning-surface)',
      border: '1px solid var(--warning-border)',
      color: 'var(--warning-ink)',
    }
  }
  return {
    ...base,
    background: 'var(--surface-subtle)',
    border: '1px solid var(--border-subtle)',
    color: 'var(--text-secondary)',
  }
}

function formatSmokeGateLabel(smoke: LineageSmokeRun): string {
  if (smoke.image_target) return smoke.image_target.toUpperCase()
  return smoke.workflow_name.length > 18
    ? `${smoke.workflow_name.slice(0, 17)}…`
    : smoke.workflow_name
}

function ReleaseGateStrip({
  batch,
  imageCount,
  expanded,
}: {
  batch: LineageBatch
  imageCount: number
  expanded: boolean
}) {
  const buildGlyph = mapGateGlyphStatus(batch.build_run.status)
  const smokeRuns = batch.smoke_runs ?? []
  const smokePassed = smokeRuns.filter(
    (item) => item.success || ['success', 'completed'].includes((item.status || '').toLowerCase()),
  ).length
  const archiveGlyph: GeometricStatus = batch.archived
    ? 'verified'
    : batch.all_green
      ? 'supported'
      : buildGlyph === 'unsupported'
        ? 'unsupported'
        : 'untested'

  const buildPillContent = (
    <>
      <GeometricStatusGlyph status={buildGlyph} size={13} ariaLabel={`构建：${statusLabel(batch.build_run.status)}`} />
      <span>构建 · {statusLabel(batch.build_run.status)}</span>
    </>
  )

  return (
    <div
      role="group"
      aria-label="发布门禁流水线"
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '6px 8px',
        paddingBottom: expanded ? 12 : 0,
        marginBottom: expanded ? 14 : 0,
        borderBottom: expanded ? '1px solid var(--border-divider)' : 'none',
      }}
    >
      <Tooltip title={`镜像构建 #${batch.build_run.github_run_id} · ${statusLabel(batch.build_run.status)}`}>
        {batch.build_run.url ? (
          <a
            href={batch.build_run.url}
            target="_blank"
            rel="noreferrer"
            style={gatePillStyle(buildGlyph)}
          >
            {buildPillContent}
          </a>
        ) : (
          <span style={gatePillStyle(buildGlyph)}>{buildPillContent}</span>
        )}
      </Tooltip>

      <span aria-hidden="true" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>→</span>

      {smokeRuns.length > 0 ? (
        <>
          <span
            style={{
              fontSize: 12,
              color: 'var(--text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
              whiteSpace: 'nowrap',
            }}
          >
            冒烟 {smokePassed}/{smokeRuns.length}
          </span>
          {smokeRuns.map((smoke) => {
            const smokeGlyph = mapGateGlyphStatus(smoke.status, smoke.success)
            const hasNote = smoke.required === false || smoke.image_bound === false
            const tipLines = [
              smoke.workflow_name,
              `状态：${statusLabel(smoke.status)}`,
              smoke.required ? '必选归档门禁' : '可选冒烟',
              smoke.image_bound === false ? '未绑定本次构建镜像' : null,
              smoke.github_run_id ? `Run #${smoke.github_run_id}` : null,
            ].filter(Boolean).join(' · ')
            const label = formatSmokeGateLabel(smoke)
            const content = (
              <>
                <GeometricStatusGlyph
                  status={smokeGlyph}
                  hasNote={hasNote}
                  size={13}
                  ariaLabel={`${label}：${statusLabel(smoke.status)}`}
                />
                <span>{label}</span>
              </>
            )
            return (
              <Tooltip key={`${smoke.target_id}-${smoke.github_run_id ?? smoke.workflow_name}`} title={tipLines}>
                {smoke.url ? (
                  <a
                    href={smoke.url}
                    target="_blank"
                    rel="noreferrer"
                    style={gatePillStyle(smokeGlyph)}
                  >
                    {content}
                  </a>
                ) : (
                  <span style={gatePillStyle(smokeGlyph)}>{content}</span>
                )}
              </Tooltip>
            )
          })}
        </>
      ) : (
        <span style={gatePillStyle('untested')}>
          <GeometricStatusGlyph status="untested" size={13} ariaLabel="暂无冒烟记录" />
          <span>无冒烟门禁</span>
        </span>
      )}

      <span aria-hidden="true" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>→</span>

      <span style={gatePillStyle(archiveGlyph)}>
        <GeometricStatusGlyph
          status={archiveGlyph}
          size={13}
          ariaLabel={batch.archived ? '已归档' : batch.all_green ? '全绿待归档' : '未归档'}
        />
        <span>
          {batch.archived ? '已归档' : batch.all_green ? '待归档' : '未归档'} · {imageCount} 镜像
        </span>
      </span>
    </div>
  )
}

interface BatchCardProps {
  batch: LineageBatch
  group: LineageGroup
  archivedAt?: string | null
  defaultOpen?: boolean
}

function BatchCard({ batch, group, archivedAt, defaultOpen = false }: BatchCardProps) {
  const [open, setOpen] = useState(defaultOpen)
  const publication = batch.publication
  const images = publication?.images || []
  const failureSummary = batch.failure_summary
  return (
    <Card
      key={`${group.build_target_id}-${batch.build_run.github_run_id}`}
      size="small"
      style={{ marginBottom: 16 }}
      styles={{ body: { padding: open ? '12px 16px 16px' : '10px 16px' } }}
      title={
        <Space wrap size={8}>
          <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{batch.archive_date}</span>
          <Tag>{batch.branch}</Tag>
          <ArchiveBadge
            archived={batch.archived}
            allGreen={batch.all_green}
            buildStatus={batch.build_run.status}
          />
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            {images.length} 镜像
          </Text>
        </Space>
      }
      extra={
        <Space size={8}>
          {batch.build_run.url && (
            <Button
              size="small"
              icon={<LinkOutlined />}
              href={batch.build_run.url}
              target="_blank"
            >
              GitHub Run
            </Button>
          )}
          <Button
            size="small"
            icon={open ? <UpOutlined /> : <DownOutlined />}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起' : '展开'}
          </Button>
        </Space>
      }
    >
      <ReleaseGateStrip batch={batch} imageCount={images.length} expanded={open} />
      {open && (
        <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <Space wrap size={6}>
          <Text strong>#{batch.build_run.github_run_id}</Text>
          <Tag color={statusColor(batch.build_run.status)}>{statusLabel(batch.build_run.status)}</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {fmtTime(batch.build_run.created_at)}
            {batch.build_run.completed_at ? ` → ${fmtTime(batch.build_run.completed_at)}` : ''}
          </Text>
        </Space>
        {batch.build_run.commit_sha && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            commit <Text code copyable style={{ fontSize: 12 }}>{batch.build_run.commit_sha.slice(0, 12)}</Text>
          </Text>
        )}
        {archivedAt && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            归档于 {fmtTime(archivedAt)}
          </Text>
        )}
        {publication?.report_url && (
          <Button
            size="small"
            type="link"
            icon={<LinkOutlined />}
            href={publication.report_url}
            target="_blank"
            style={{ padding: 0 }}
          >
            发布汇总产物
          </Button>
        )}
      </div>

      <div style={{ marginBottom: 8 }}>
        <Text strong>日构建镜像版本</Text>
        {images.length > 0 ? (
          <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
            {images.length} 个镜像，含构建标签、Digest 与可用拉取源
          </Text>
        ) : (
          <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
            {failureSummary
              ? '构建失败，未生成镜像发布汇总'
              : publication?.error || '暂未获取到镜像发布汇总'}
          </Text>
        )}
      </div>
      {images.length > 0 ? (
        <ImageReferences images={images} />
      ) : failureSummary ? (
        <BuildFailurePanel
          summary={failureSummary}
          targetId={group.build_target_id}
          runId={batch.build_run.github_run_id}
          attempt={batch.build_run.run_attempt}
          analysis={batch.analysis}
        />
      ) : (
        <Alert
          type="info"
          showIcon
          message="暂未获取到镜像发布汇总"
          description={publication?.error || '该运行没有可用的 build-info 产物'}
          style={{ marginBottom: 12 }}
        />
      )}

        </>
      )}
    </Card>
  )
}

function archiveToBatchCard(record: ArchiveRecord): { group: LineageGroup; batch: LineageBatch } {
  const group: LineageGroup = {
    build_target_id: record.build_target_id,
    release_workflow_id: record.build_release_workflow_id,
    repo_owner: record.repo_owner,
    repo_name: record.repo_name,
    workflow_name: record.build_workflow_name,
    workflow_path: '',
    children: [],
    batches: [],
  }
  const batch: LineageBatch = {
    archive_date: record.archive_date || '',
    branch: record.branch,
    build_run: {
      github_run_id: record.build_run_id,
      run_attempt: record.build_run_attempt,
      status: 'success',
      display_title: record.build_workflow_name,
      commit_sha: record.build_commit_sha,
      created_at: null,
      completed_at: null,
      url: record.build_run_url,
    },
    publication: {
      status: 'published',
      source_branch: record.branch,
      report_url: record.report_url,
      images: record.images,
      error: null,
      run_attempt: record.build_run_attempt,
      fetched_at: record.archived_at,
    },
    smoke_runs: record.smoke_summary,
    all_green: true,
    archived: true,
    archive_id: record.id,
  }
  return { group, batch }
}

export default function ImageBuildArchivePanel({
  days,
  mode = 'overview',
}: {
  days: number
  mode?: 'overview' | 'archives' | 'history'
}) {
  const [archivePage, setArchivePage] = useState(1)
  const [archivePageSize, setArchivePageSize] = useState(6)
  const [overviewBranch, setOverviewBranch] = useState<string | undefined>()
  const [historyDate, setHistoryDate] = useState<string | undefined>()
  const [historyBranch, setHistoryBranch] = useState<string | undefined>()
  const [historySearchInput, setHistorySearchInput] = useState('')
  const [historySearch, setHistorySearch] = useState('')
  const [historyView, setHistoryView] = useState<'date' | 'branch'>('date')
  const canInternalRegistry = usePermissions()('image.monitor.registry.internal')
  const lineageQuery = useQuery({
    queryKey: ['image-build-monitor-lineage', days],
    queryFn: () => getLineage(days),
    enabled: mode === 'overview',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const groups = query.state.data?.items ?? []
      const hasActive = groups.some((group) =>
        group.batches.some((batch) => hasActiveBatch(batch)),
      )
      return hasActive ? 60_000 : 180_000
    },
  })
  const archivesQuery = useQuery({
    queryKey: ['image-build-monitor-archives', archivePage, archivePageSize],
    queryFn: () => listArchives({ page: archivePage, page_size: archivePageSize }),
    enabled: mode === 'archives',
    refetchOnWindowFocus: true,
  })
  const historyQuery = useQuery({
    queryKey: [
      'image-build-monitor-history',
      days,
      historyDate,
      historyBranch,
      historySearch,
    ],
    queryFn: async () => {
      const items: Array<{ group: LineageGroup; batch: LineageBatch }> = []
      let branches: string[] = []
      let dates: string[] = []
      let total = 0
      for (let page = 1; page <= 20; page += 1) {
        const data = await getImageBuildHistory({
          page,
          page_size: 200,
          days_back: days,
          archive_date: historyDate,
          branch: historyBranch,
          search: historySearch || undefined,
        })
        items.push(...data.items)
        total = data.total
        branches = data.branches ?? branches
        dates = data.dates ?? dates
        if (items.length >= total || data.items.length === 0) break
      }
      return { total, items, branches, dates }
    },
    enabled: mode === 'history',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      const hasActive = items.some((item) => hasActiveBatch(item.batch))
      return hasActive ? 60_000 : 180_000
    },
  })

  const overviewItems = useMemo(() => {
    if (mode !== 'overview') return []
    const groups = lineageQuery.data?.items ?? []
    const allDates = groups.flatMap((group) => group.batches.map((batch) => batch.archive_date))
    const latestDate = allDates.sort().at(-1) || ''
    return groups.flatMap((group) =>
      group.batches
        .filter((item) => item.archive_date === latestDate)
        .map((batch) => ({ group, batch })),
    )
  }, [lineageQuery.data?.items, mode])

  const overviewAllBranchGroups = useMemo(() => {
    const grouped = new Map<string, Array<{ group: LineageGroup; batch: LineageBatch }>>()
    for (const item of overviewItems) {
      const branch = item.batch.branch || 'main'
      const items = grouped.get(branch) ?? []
      items.push(item)
      grouped.set(branch, items)
    }
    return Array.from(grouped.entries())
      .sort(([left], [right]) => compareBranch(left, right))
      .map(([branch, items]) => [
        branch,
        [...items].sort(compareHistoryItems),
      ] as const)
  }, [overviewItems])

  const overviewBranchGroups = useMemo(
    () => overviewAllBranchGroups.filter(([branch]) => !overviewBranch || branch === overviewBranch),
    [overviewAllBranchGroups, overviewBranch],
  )

  useEffect(() => {
    if (
      overviewBranch
      && !overviewAllBranchGroups.some(([branch]) => branch === overviewBranch)
    ) {
      setOverviewBranch(undefined)
    }
  }, [overviewAllBranchGroups, overviewBranch])

  const historyItems = historyQuery.data?.items ?? []

  const historyGroups = useMemo(() => {
    if (mode !== 'history') return []
    const items = historyQuery.data?.items ?? []
    if (historyView === 'branch') {
      const byBranch = new Map<string, Map<string, Array<{ group: LineageGroup; batch: LineageBatch }>>>()
      for (const item of items) {
        const branch = item.batch.branch || 'main'
        const date = item.batch.archive_date || ''
        const dates = byBranch.get(branch) ?? new Map()
        const list = dates.get(date) ?? []
        list.push(item)
        dates.set(date, list)
        byBranch.set(branch, dates)
      }
      return Array.from(byBranch.entries())
        .sort(([left], [right]) => compareBranch(left, right))
        .map(([branch, dates]) => ({
          key: `branch:${branch}`,
          label: branch,
          count: Array.from(dates.values()).reduce((sum, list) => sum + list.length, 0),
          subGroups: Array.from(dates.entries())
            .sort(([left], [right]) => right.localeCompare(left))
            .map(([date, list]) => ({
              key: `branch:${branch}:date:${date}`,
              label: date || '未记录日期',
              items: [...list].sort(compareHistoryItems),
            })),
        }))
    }

    const byDate = new Map<string, Map<string, Array<{ group: LineageGroup; batch: LineageBatch }>>>()
    for (const item of items) {
      const date = item.batch.archive_date || ''
      const branch = item.batch.branch || 'main'
      const branches = byDate.get(date) ?? new Map()
      const list = branches.get(branch) ?? []
      list.push(item)
      branches.set(branch, list)
      byDate.set(date, branches)
    }
    return Array.from(byDate.entries())
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([date, branches]) => ({
        key: `date:${date}`,
        label: date || '未记录日期',
        count: Array.from(branches.values()).reduce((sum, list) => sum + list.length, 0),
        subGroups: Array.from(branches.entries())
          .sort(([left], [right]) => compareBranch(left, right))
          .map(([branch, list]) => ({
            key: `date:${date}:branch:${branch}`,
            label: branch,
            items: [...list].sort(compareHistoryItems),
          })),
      }))
  }, [historyItems, historyView, mode])

  const latestDate = overviewItems[0]?.batch.archive_date || ''
  const today = dayjs().format('YYYY-MM-DD')
  const archiveItems = archivesQuery.data?.items ?? []

  const pagination = (
    page: number,
    pageSize: number,
    total: number,
    onPageChange: (nextPage: number, nextSize: number) => void,
  ) => (
    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
      <Pagination
        current={page}
        pageSize={pageSize}
        total={total}
        showSizeChanger
        pageSizeOptions={[6, 12, 24]}
        showTotal={(value) => `共 ${value} 条`}
        onChange={onPageChange}
      />
    </div>
  )

  if (mode === 'overview') {
    return (
      <div>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={
            latestDate
              ? `${latestDate === today ? '今日' : '最近'}日构建总览（${latestDate}）`
              : '日构建总览'
          }
          description={`聚合展示镜像构建批次、全部镜像版本与拉取命令及归档状态。${canInternalRegistry ? '当前账号可查看内部镜像源。' : '当前账号仅展示公共镜像源。'}`}
        />
        <Card
          size="small"
          title="日构建镜像配套"
          extra={
            <Space wrap>
              <Select
                allowClear
                size="small"
                placeholder="筛选分支"
                value={overviewBranch}
                onChange={setOverviewBranch}
                style={{ width: 180 }}
                options={overviewAllBranchGroups.map(([branch]) => ({ label: branch, value: branch }))}
              />
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={lineageQuery.isRefetching}
                onClick={() => lineageQuery.refetch()}
              >
                刷新
              </Button>
            </Space>
          }
        >
          {lineageQuery.isError && (
            <Alert type="error" showIcon message="日构建总览加载失败" style={{ marginBottom: 12 }} />
          )}
          {lineageQuery.isLoading ? (
            <div style={{ padding: '32px 0', textAlign: 'center' }}><Spin /></div>
          ) : overviewBranchGroups.length ? (
            <Collapse
              key={overviewBranch || 'all'}
              size="small"
              defaultActiveKey={overviewBranchGroups.length ? [`branch:${overviewBranchGroups[0][0]}`] : []}
              items={overviewBranchGroups.map(([branch, items]) => ({
                key: `branch:${branch}`,
                label: (
                  <Space size={8}>
                    <Text strong>{branch}</Text>
                    <Tag>{items.length} 个构建批次</Tag>
                  </Space>
                ),
                children: (
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    {items.map(({ group, batch }) => (
                      <BatchCard
                        key={`${group.build_target_id}-${batch.build_run.github_run_id}`}
                        group={group}
                        batch={batch}
                        defaultOpen={false}
                      />
                    ))}
                  </Space>
                ),
              }))}
            />
          ) : (
            <Empty description="所选时间范围内暂无镜像构建记录" />
          )}
        </Card>
      </div>
    )
  }

  if (mode === 'history') {
    return (
      <div>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="日构建历史记录"
          description={`保留每天的镜像构建卡片数据，便于即使当天冒烟未全绿、未归档时也能回溯镜像版本和构建结果。${canInternalRegistry ? '当前账号可查看内部镜像源。' : '当前账号仅展示公共镜像源。'}`}
        />
        <Card
          size="small"
          title="构建历史卡片"
          extra={
            <Space wrap>
              <DatePicker
                allowClear
                size="small"
                placeholder="筛选日期"
                value={historyDate ? dayjs(historyDate) : null}
                onChange={(value) => setHistoryDate(value ? value.format('YYYY-MM-DD') : undefined)}
                style={{ width: 130 }}
              />
              <Select
                allowClear
                size="small"
                placeholder="筛选分支"
                value={historyBranch}
                onChange={setHistoryBranch}
                style={{ width: 180 }}
                options={(historyQuery.data?.branches ?? []).map((branch) => ({
                  label: branch,
                  value: branch,
                }))}
              />
              <Input.Search
                allowClear
                size="small"
                placeholder="搜索工作流/分支/提交"
                value={historySearchInput}
                onChange={(event) => {
                  setHistorySearchInput(event.target.value)
                  if (!event.target.value) setHistorySearch('')
                }}
                onSearch={(value) => setHistorySearch(value.trim())}
                style={{ width: 220 }}
              />
              <Segmented
                size="small"
                value={historyView}
                onChange={(value) => setHistoryView(value as 'date' | 'branch')}
                options={[
                  { label: '按日期', value: 'date' },
                  { label: '按分支', value: 'branch' },
                ]}
              />
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={historyQuery.isRefetching}
                onClick={() => historyQuery.refetch()}
              >
                刷新
              </Button>
            </Space>
          }
        >
          {historyQuery.isError && (
            <Alert type="error" showIcon message="历史记录加载失败" style={{ marginBottom: 12 }} />
          )}
          {historyQuery.isLoading ? (
            <div style={{ padding: '32px 0', textAlign: 'center' }}><Spin /></div>
          ) : historyItems.length ? (
            <>
              <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
                共 {historyQuery.data?.total ?? 0} 个构建批次
              </Text>
              <Collapse
                key={historyView}
                size="small"
                defaultActiveKey={historyGroups.length ? [historyGroups[0].key] : []}
                items={historyGroups.map((group) => ({
                  key: group.key,
                  label: (
                    <Space size={8}>
                      <Text strong>{group.label}</Text>
                      <Tag>{group.count} 个批次</Tag>
                    </Space>
                  ),
                  children: (
                    <Space direction="vertical" size={14} style={{ width: '100%' }}>
                      {group.subGroups.map((subGroup) => (
                        <div key={subGroup.key}>
                          <Space size={8} style={{ marginBottom: 10 }}>
                            <Text strong>{subGroup.label}</Text>
                            <Tag>{subGroup.items.length} 个批次</Tag>
                          </Space>
                          <Space direction="vertical" size={12} style={{ width: '100%' }}>
                            {subGroup.items.map(({ group: itemGroup, batch }) => (
                              <BatchCard
                                key={`${itemGroup.build_target_id}-${batch.build_run.github_run_id}`}
                                group={itemGroup}
                                batch={batch}
                                defaultOpen={false}
                              />
                            ))}
                          </Space>
                        </div>
                      ))}
                    </Space>
                  ),
                }))}
              />
            </>
          ) : (
            <Empty description="暂无历史构建记录" />
          )}
        </Card>
      </div>
    )
  }

  return (
    <div>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="归档规则"
        description={`镜像构建成功并取得 build-info 发布汇总，且所有必选 Nightly 冒烟流程成功并绑定对应镜像版本后，自动生成归档卡片。PR 触发和 presmoke 运行不参与归档。${canInternalRegistry ? '当前账号可查看内部镜像源。' : '当前账号仅展示公共镜像源。'}`}
      />
      <Card
        size="small"
        title="归档版本卡片"
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={archivesQuery.isRefetching}
            onClick={() => archivesQuery.refetch()}
          >
            刷新
          </Button>
        }
      >
        {archivesQuery.isError && (
          <Alert type="error" showIcon message="归档版本加载失败" style={{ marginBottom: 12 }} />
        )}
        {archivesQuery.isLoading ? (
          <div style={{ padding: '32px 0', textAlign: 'center' }}><Spin /></div>
        ) : archiveItems.length ? (
          <>
            {archiveItems.map((record, index) => {
              const { group, batch } = archiveToBatchCard(record)
              return (
                <BatchCard
                  key={record.id}
                  group={group}
                  batch={batch}
                  archivedAt={record.archived_at}
                  defaultOpen={index === 0}
                />
              )
            })}
            {pagination(
              archivePage,
              archivePageSize,
              archivesQuery.data?.total ?? 0,
              (nextPage, nextSize) => {
                setArchivePage(nextSize === archivePageSize ? nextPage : 1)
                setArchivePageSize(nextSize)
              },
            )}
          </>
        ) : (
          <Empty description="暂无归档版本，等待镜像构建与全部 Nightly 冒烟通过" />
        )}
      </Card>
    </div>
  )
}
