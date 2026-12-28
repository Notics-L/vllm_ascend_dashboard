/**
 * AI 评估 Tab 页面
 * 包含评估触发区、最新评估仪表盘、历史评估列表
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import * as echarts from 'echarts'
import dayjs, { type Dayjs } from 'dayjs'
import { formatTimezone } from '@/utils/timezone'
import { errorText, responseErrorText } from '@/utils/requestError'
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  message,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import {
  ClockCircleOutlined,
  CodeOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'

import {
  triggerEvaluation,
  listEvaluations,
  getLatestEvaluation,
  getEvaluationDetail,
  trustLevelLabel,
  type AIEvaluationSummary,
  type AIEvaluation,
  type Workflow,
} from '../../services/releaseManagement'
import { useChartPalette, type ChartPalette } from '../../utils/chartPalette'
import { getLLMProviders, type LLMProvider } from '../../services/dailySummary'
import { LoadingRing, LoadingState, RefreshProgress } from '../LoadingFeedback'

const { Text, Paragraph } = Typography
const { RangePicker } = DatePicker
const { Option } = Select

const EVAL_POLL_INTERVAL_MS = 3000
const EVAL_MAX_POLL_ATTEMPTS = 60

function scoreTextColor(score: number | null): string {
  if (score === null) return 'var(--text-tertiary)'
  if (score >= 80) return 'var(--status-success)'
  if (score >= 60) return 'var(--status-warning)'
  return 'var(--status-danger)'
}

function scoreChartColor(score: number | null, p: ChartPalette): string {
  if (score === null) return p.neutral
  if (score >= 80) return p.success
  if (score >= 60) return p.warning
  return p.danger
}

function trustLevelPreset(level: string | null | undefined): string {
  const l = (level || 'low').toLowerCase()
  if (l === 'high') return 'success'
  if (l === 'medium') return 'warning'
  return 'error'
}

/* ===================== ECharts 仪表盘 ===================== */

function GaugeChart({ score, size = 'normal' }: { score: number | null; size?: 'small' | 'normal' | 'large' }) {
  const domRef = useRef<HTMLDivElement | null>(null)
  const p = useChartPalette()
  const chartColor = scoreChartColor(score, p)
  const textColor = scoreTextColor(score)

  const dimMap = {
    small: { chartH: 160, scoreFont: 28, labelFont: 11, pointerW: 6, axisW: 18 },
    normal: { chartH: 220, scoreFont: 48, labelFont: 13, pointerW: 10, axisW: 30 },
    large: { chartH: 280, scoreFont: 56, labelFont: 14, pointerW: 14, axisW: 40 },
  }
  const dim = dimMap[size]

  useEffect(() => {
    if (!domRef.current || score === null) return
    const chart = echarts.init(domRef.current)
    chart.setOption({
      series: [{
        type: 'gauge',
        min: 0,
        max: 100,
        radius: '80%',
        center: ['50%', '68%'],
        startAngle: 210,
        endAngle: -30,
        pointer: {
          show: true,
          length: '55%',
          width: dim.pointerW,
          itemStyle: { color: chartColor },
        },
        axisLine: {
          lineStyle: {
            width: dim.axisW,
            color: [
              [0.4, p.danger],
              [0.6, p.warning],
              [1, p.success],
            ],
          },
        },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        detail: { show: false },
        data: [{ value: score }],
        title: { show: false },
        animationDuration: 800,
      }],
    })
    const onResize = () => chart.resize()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      chart.dispose()
    }
  }, [score, size, chartColor, p, dim.axisW, dim.pointerW])

  return (
    <div style={{ width: '100%', textAlign: 'center' }}>
      <div ref={domRef} style={{ width: '100%', height: dim.chartH }} />
      <div style={{ fontSize: dim.scoreFont, fontWeight: 700, color: textColor, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>
        {score ?? '-'}
      </div>
      <div style={{ fontSize: dim.labelFont, color: 'var(--text-secondary)', marginTop: 4 }}>可信度评分</div>
    </div>
  )
}

/* ===================== 评估触发区 ===================== */

interface TriggerFormValues {
  workflow_id: number | undefined
  evaluation_type: string
  date_range: [Dayjs | null, Dayjs | null] | null
  model_name: string | undefined
}

function TriggerFormSelector({
  onTrigger, triggerLoading, defaultWorkflow, workflows, defaultRange, onWorkflowChange, disabled,
}: {
  onTrigger: (v: TriggerFormValues) => void
  triggerLoading: boolean
  defaultWorkflow: number | null
  workflows: Workflow[]
  defaultRange: [Dayjs | null, Dayjs | null]
  onWorkflowChange: (id: number | undefined) => void
  disabled?: boolean
}) {
  const [wfId, setWorkflowId] = useState<number | undefined>(defaultWorkflow ?? undefined)
  const [evalType, setEvalType] = useState('trustworthiness')
  const [dateRange, setDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(defaultRange ?? null)
  const [modelName, setModelName] = useState<string | undefined>(undefined)
  const [llmProviders, setLlmProviders] = useState<LLMProvider[]>([])

  useEffect(() => {
    setWorkflowId(defaultWorkflow ?? undefined)
  }, [defaultWorkflow])

  useEffect(() => {
    getLLMProviders().then(setLlmProviders).catch(() => setLlmProviders([]))
  }, [])

  const enabledProviders = llmProviders.filter(p => p.enabled && p.api_key_configured)

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
      <Space wrap size={12}>
        <Select
          value={wfId}
          onChange={(v) => { setWorkflowId(v); onWorkflowChange(v) }}
          style={{ width: 220 }}
          placeholder="选择工作流"
          showSearch
          filterOption={(input, option) =>
            String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
          }
          optionFilterProp="label"
        >
          {workflows.map((w) => (
            <Option key={w.id} value={w.id} label={w.workflow_name}>{w.workflow_name}</Option>
          ))}
        </Select>
        <Select value={evalType} onChange={setEvalType} style={{ width: 140 }}>
          <Option value="trustworthiness">可信度评估</Option>
          <Option value="release_readiness">发布就绪评估</Option>
        </Select>
        <RangePicker value={dateRange} onChange={setDateRange} style={{ width: 260 }} />
        <Select
          value={modelName}
          onChange={(v) => setModelName(v)}
          allowClear
          style={{ width: 220 }}
          placeholder="默认 LLM 模型（可选）"
        >
          {enabledProviders.map(p => (
            <Option key={p.provider} value={p.default_model}>
              {p.display_name} ({p.default_model})
            </Option>
          ))}
        </Select>
      </Space>
      <Button
        type="primary"
        icon={<PlayCircleOutlined />}
        loading={triggerLoading}
        disabled={disabled}
        onClick={() => onTrigger({
          workflow_id: wfId,
          evaluation_type: evalType,
          date_range: dateRange,
          model_name: modelName,
        })}
      >
        触发评估
      </Button>
    </div>
  )
}

/* ===================== 最新评估展示区 ===================== */

/* Parse data summary text into structured items */
function parseDataSummary(text: string): Array<{ key: string; value: string }> {
  const items: Array<{ key: string; value: string }> = []
  text.split('\n').forEach((line) => {
    const idx = line.indexOf(':')
    if (idx > 0) {
      items.push({ key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() })
    }
  })
  return items
}

function formatJsonReport(content: string | null | undefined): string {
  if (!content) return ''
  try {
    return JSON.stringify(JSON.parse(content), null, 2)
  } catch {
    return content
  }
}

function LatestEvaluationPanel({
  evaluation, reloadKey, compact, loading = false, workflows = [],
}: {
  evaluation: AIEvaluation | null
  reloadKey: number
  compact?: boolean
  loading?: boolean
  workflows?: Workflow[]
}) {
  const [detailLoading, setDetailLoading] = useState(false)
  const [detail, setDetail] = useState<AIEvaluation | null>(null)
  const [jsonVisible, setJsonVisible] = useState(false)
  const [jsonContent, setJsonContent] = useState('')

  useEffect(() => {
    if (!evaluation?.id) {
      setDetail(null)
      setJsonContent('')
      setDetailLoading(false)
      return
    }
    if (evaluation.report_content) {
      setDetail(evaluation)
      setJsonContent(formatJsonReport(evaluation.report_content))
      setDetailLoading(false)
      return
    }

    let cancelled = false
    setDetail(null)
    setJsonContent('')
    setDetailLoading(true)
    getEvaluationDetail(evaluation.id)
      .then((data) => {
        if (cancelled) return
        setDetail(data)
        setJsonContent(formatJsonReport(data.report_content))
      })
      .catch(() => {
        if (!cancelled) message.error('加载评估详情失败')
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })

    return () => { cancelled = true }
  }, [evaluation, reloadKey])

  const ev = detail && evaluation?.id && detail.id === evaluation.id ? detail : evaluation

  if (!ev || !ev.id) {
    const emptyBody = loading ? (
      <LoadingState label="正在加载最新评估…" layout="section" />
    ) : (
      <div className="ws-empty-state">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无评估数据，请先触发一次评估"
        />
      </div>
    )
    return compact ? (
      <div>{emptyBody}</div>
    ) : (
      <section className="ws-section-card">{emptyBody}</section>
    )
  }

  const score = ev.trust_score
  const gaugeSize: 'small' | 'normal' | 'large' = compact ? 'large' : 'normal'
  const workflowName = workflows.find((item) => item.id === ev.workflow_id)?.workflow_name
    || `工作流 #${ev.workflow_id}`

  /* Parse algorithm breakdown */
  let breakdown: Record<string, number> | null = null
  let dataSummaryText: string | null = null
  let complianceBasis: Record<string, unknown> | null = null
  let productionReadyReason: string | null = null
  if (ev.report_content) {
    try {
      const rpt = JSON.parse(ev.report_content)
      if (rpt.algorithm_breakdown && typeof rpt.algorithm_breakdown === 'object') {
        breakdown = rpt.algorithm_breakdown
      }
      if (rpt.data_summary) {
        dataSummaryText = rpt.data_summary
      }
      if (rpt.compliance_basis && typeof rpt.compliance_basis === 'object') {
        complianceBasis = rpt.compliance_basis
      }
      if (rpt.production_ready_reason) {
        productionReadyReason = String(rpt.production_ready_reason)
      }
    } catch { /* ignore */ }
  }

  const dimensionMap: Record<string, string> = {
    success: '成功率',
    stability: '稳定性',
    coverage: '覆盖率',
    compliance: '合规性',
    trend: '趋势',
  }
  const dimensionMax: Record<string, number> = {
    success: 30,
    stability: 25,
    coverage: 10,
    compliance: 15,
    trend: 20,
  }

  const summaryItems = dataSummaryText ? parseDataSummary(dataSummaryText) : []
  const insightCount = [
    ev.findings?.length > 0,
    ev.risk_factors?.length > 0,
    ev.recommendations?.length > 0,
  ].filter(Boolean).length
  const sectionClass = compact ? 'release-inner-section' : 'ws-section-card ws-section-card--flush'
  const paneClass = compact ? 'release-split-pane release-split-pane--compact' : 'release-split-pane'

  return (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={loading || detailLoading}>
      {(loading || detailLoading) && <RefreshProgress label="正在加载评估详情" />}

      {/* Score + Summary — single L1 panel with hairline vertical split */}
      <section className={sectionClass} aria-label="可信度评分与评估概要">
        <div className="release-split-grid release-split-grid--overview">
          <div className={paneClass}>
            <div className="release-inner-section__header">
              <h3 className="release-inner-section__title">可信度评分</h3>
            </div>
            <GaugeChart score={score} size={gaugeSize} />
            <Space style={{ marginTop: 8, justifyContent: 'center', display: 'flex', flexWrap: 'wrap', width: '100%' }}>
              <Tag color={trustLevelPreset(ev.trust_level)} style={{ fontSize: 14, padding: '2px 10px' }}>
                {trustLevelLabel(ev.trust_level)}
              </Tag>
              {ev.production_ready ? (
                <Tag color="success" style={{ fontSize: 14, padding: '2px 10px' }}>
                  可上线
                </Tag>
              ) : (
                <Tag color="error" style={{ fontSize: 14, padding: '2px 10px' }}>
                  不建议上线
                </Tag>
              )}
              {ev.llm_model === 'algorithm_only' && (
                <Tag color="default" style={{ fontSize: 12 }}>仅算法评分</Tag>
              )}
            </Space>
          </div>
          <div className={paneClass}>
            <div className="release-inner-section__header">
              <h3 className="release-inner-section__title">评估概要</h3>
              {ev.report_content ? (
                <Button size="small" icon={<CodeOutlined />} onClick={() => setJsonVisible(true)}>
                  查看 JSON 详情
                </Button>
              ) : null}
            </div>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="评估类型">
                {{
                  trustworthiness: '可信度评估',
                  release_readiness: '发布就绪评估',
                  production_ready: '生产就绪评估',
                  trend: '趋势评估',
                }[ev.evaluation_type] || ev.evaluation_type}
              </Descriptions.Item>
              <Descriptions.Item label="工作流">{workflowName}</Descriptions.Item>
              <Descriptions.Item label="覆盖次数">
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{ev.run_count} 次</span>
              </Descriptions.Item>
              <Descriptions.Item label="评估周期">
                {ev.period_start || ev.period_end
                  ? `${ev.period_start || '—'} ~ ${ev.period_end || '—'}`
                  : '未限定周期'}
              </Descriptions.Item>
              <Descriptions.Item label="评估模型">
                {ev.llm_model === 'algorithm_only' ? '仅算法评分' : (ev.llm_model || '-')}
              </Descriptions.Item>
              <Descriptions.Item label="生成时间">
                {formatTimezone(ev.generated_at)}
              </Descriptions.Item>
              <Descriptions.Item label="生成人">{ev.generated_by || '—'}</Descriptions.Item>
            </Descriptions>
            {ev.llm_model === 'algorithm_only' && (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 10 }}
                message="当前结果仅基于算法评分生成，未调用 LLM 综合分析"
              />
            )}
            {productionReadyReason && (
              <Paragraph
                style={{
                  marginTop: 8,
                  marginBottom: 0,
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                生产就绪依据：{productionReadyReason}
              </Paragraph>
            )}
            {ev.executive_summary && (
              <Paragraph
                style={{
                  marginTop: 12,
                  marginBottom: 0,
                  padding: '6px 12px',
                  borderInlineStart: '2px solid var(--hairline, var(--border-subtle))',
                  color: 'var(--text-primary)',
                }}
                ellipsis={{ rows: 4, expandable: true, symbol: '展开' }}
              >
                {ev.executive_summary}
              </Paragraph>
            )}
          </div>
        </div>
      </section>

      {/* Algorithm Breakdown + Data Summary — single L1 panel with hairline split */}
      {(breakdown || summaryItems.length > 0 || complianceBasis) && (
        <section className={sectionClass} aria-label="算法评分明细与数据摘要">
          <div className={`release-split-grid ${breakdown && summaryItems.length > 0 ? 'release-split-grid--2' : 'release-split-grid--1'}`}>
            {breakdown && (
              <div className={paneClass}>
                <div className="release-inner-section__header">
                  <h3 className="release-inner-section__title">算法评分明细</h3>
                </div>
                <Descriptions column={1} size="small" bordered>
                  {Object.entries(breakdown).map(([key, value]) => (
                    <Descriptions.Item
                      key={key}
                      label={`${dimensionMap[key] || key}${dimensionMax[key] ? `（满分 ${dimensionMax[key]}）` : ''}`}
                    >
                      <Text strong style={{ color: scoreTextColor(value), fontVariantNumeric: 'tabular-nums' }}>
                        {dimensionMax[key] ? `${value} / ${dimensionMax[key]}` : value}
                      </Text>
                    </Descriptions.Item>
                  ))}
                  <Descriptions.Item label="总分">
                    <Text strong style={{ color: scoreTextColor(score), fontSize: 16, fontVariantNumeric: 'tabular-nums' }}>
                      {score}
                    </Text>
                  </Descriptions.Item>
                </Descriptions>
                {complianceBasis && (
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
                    合规性依据：{String(complianceBasis.note || '')}
                    {complianceBasis.preflights
                      ? `（预检 ${String(complianceBasis.preflights)} 次：通过 ${String(complianceBasis.pass || 0)} / 告警 ${String(complianceBasis.warn || 0)} / 阻断 ${String(complianceBasis.block || 0)}）`
                      : ''}
                  </Text>
                )}
              </div>
            )}
            {summaryItems.length > 0 && (
              <div className={paneClass}>
                <div className="release-inner-section__header">
                  <h3 className="release-inner-section__title">数据摘要</h3>
                </div>
                <Descriptions column={1} size="small" bordered>
                  {summaryItems.map((item) => (
                    <Descriptions.Item key={item.key} label={item.key}>
                      <Text>{item.value}</Text>
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Findings + Risks + Recommendations + Data quality issues — single L1 panel */}
      {(insightCount > 0 || (ev.data_quality_issues?.length ?? 0) > 0) && (
        <section className={sectionClass} aria-label="评估洞察与改进建议">
          {insightCount > 0 && (
            <div className={`release-split-grid release-split-grid--${insightCount}`}>
              {ev.findings?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">核心发现</h3>
                  </div>
                  {ev.findings.map((f) => (
                    <div key={f.id} className="release-hairline-row">
                      <Space>
                        <Tag color={
                          f.severity === 'high' ? 'error' :
                          f.severity === 'medium' ? 'warning' : 'default'
                        }>
                          {f.severity === 'high' ? '高' : f.severity === 'medium' ? '中' : '低'}
                        </Tag>
                        <Text strong>{f.title}</Text>
                      </Space>
                      <Paragraph style={{ marginTop: 4, marginBottom: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
                        {f.description}
                      </Paragraph>
                    </div>
                  ))}
                </div>
              )}

              {ev.risk_factors?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">风险因子</h3>
                  </div>
                  {ev.risk_factors.map((r, i) => (
                    <div key={i} className="release-hairline-row">
                      <Text strong style={{ display: 'block' }}>{r.name}</Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>{r.description}</Text>
                      <div>
                        <Tag color="warning" style={{ marginTop: 4 }}>影响: {r.impact}</Tag>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {ev.recommendations?.length > 0 && (
                <div className={paneClass}>
                  <div className="release-inner-section__header">
                    <h3 className="release-inner-section__title">改进建议</h3>
                  </div>
                  {ev.recommendations.map((r, i) => (
                    <div key={i} className="release-hairline-row">
                      <Space>
                        <Tag color={
                          r.priority === 'high' ? 'error' :
                          r.priority === 'medium' ? 'warning' : 'processing'
                        }>
                          {r.priority}
                        </Tag>
                        <Text strong>{r.title}</Text>
                      </Space>
                      <Paragraph style={{ marginTop: 2, marginBottom: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
                        {r.description}
                      </Paragraph>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {ev.data_quality_issues?.length > 0 && (
            <div className={insightCount > 0 ? 'release-split-footer' : paneClass}>
              <div className="release-inner-section__header">
                <h3 className="release-inner-section__title">数据质量问题</h3>
              </div>
              <Space wrap>
                {ev.data_quality_issues.map((issue, i) => (
                  <Tag key={i} color="warning" style={{ fontSize: 12 }}>{issue}</Tag>
                ))}
              </Space>
            </div>
          )}
        </section>
      )}

      {/* JSON Raw Detail Modal */}
      <Modal
        title="完整报告 (JSON)"
        open={jsonVisible}
        onCancel={() => setJsonVisible(false)}
        footer={null}
        width={800}
      >
        <pre className="release-code-block" style={{ maxHeight: 600 }}>
          {jsonContent}
        </pre>
      </Modal>
    </div>
  )
}

/* ===================== 历史评估列表 ===================== */

function HistoryTable({
  workflowId, reloadKey, workflows,
}: {
  workflowId: number | null
  onEvalClick: (ev: AIEvaluationSummary) => void
  reloadKey: number
  workflows: Workflow[]
}) {
  const [loading, setLoading] = useState(false)
  const [evaluations, setEvaluations] = useState<AIEvaluationSummary[]>([])
  const [total, setTotal] = useState(0)
  const [pageState, setPageState] = useState<{ workflowId: number | null; page: number }>({
    workflowId,
    page: 1,
  })
  const [pageSize, setPageSize] = useState(20)
  const [evalTypeFilter, setEvalTypeFilter] = useState<string | undefined>()
  const [dateRangeFilter, setDateRangeFilter] = useState<[Dayjs | null, Dayjs | null] | null>(null)
  const [viewingEv, setViewingEv] = useState<AIEvaluationSummary | null>(null)
  const [viewLoading, setViewLoading] = useState(false)
  const [viewDetail, setViewDetail] = useState<AIEvaluation | null>(null)
  const [jsonModalVisible, setJsonModalVisible] = useState(false)
  const [jsonText, setJsonText] = useState('')
  const [drawerKey, setDrawerKey] = useState(0)
  const requestIdRef = useRef(0)

  const page = pageState.workflowId === workflowId ? pageState.page : 1
  const setPage = useCallback((nextPage: number) => {
    setPageState({ workflowId, page: nextPage })
  }, [workflowId])

  const loadData = useCallback(async () => {
    const reqId = ++requestIdRef.current
    setLoading(true)
    try {
      const result = await listEvaluations(workflowId, page, pageSize, {
        evaluation_type: evalTypeFilter,
        start_date: dateRangeFilter?.[0]?.format('YYYY-MM-DD'),
        end_date: dateRangeFilter?.[1]?.format('YYYY-MM-DD'),
      })
      if (requestIdRef.current !== reqId) return
      setEvaluations(result.evaluations)
      setTotal(result.total)
    } catch {
      if (requestIdRef.current === reqId) {
        message.error('加载评估列表失败')
      }
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false)
      }
    }
  }, [workflowId, page, pageSize, evalTypeFilter, dateRangeFilter])

  useEffect(() => {
    void loadData()
  }, [loadData, reloadKey])

  const handleViewReport = async (record: AIEvaluationSummary) => {
    setViewingEv(record)
    setViewLoading(true)
    setViewDetail(null)
    try {
      const d = await getEvaluationDetail(record.id)
      setViewDetail(d)
      setDrawerKey((k) => k + 1)
      setViewLoading(false)
      setViewingEv(null)
    } catch {
      message.error('加载评估详情失败')
      setViewLoading(false)
    }
  }

  const handleViewJson = async (record: AIEvaluationSummary) => {
    try {
      const d = await getEvaluationDetail(record.id)
      if (d.report_content) {
        setJsonText(formatJsonReport(d.report_content))
        setJsonModalVisible(true)
      } else {
        message.info('该评估没有完整报告')
      }
    } catch {
      message.error('加载评估详情失败')
    }
  }

  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      width: 50,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    {
      title: '评估类型',
      dataIndex: 'evaluation_type',
      width: 120,
      render: (v: string) => v === 'trustworthiness' ? '可信度评估' : '发布就绪评估',
    },
    {
      title: '工作流',
      dataIndex: 'workflow_id',
      width: 180,
      ellipsis: true,
      render: (v: number) => workflows.find((item) => item.id === v)?.workflow_name || `#${v}`,
    },
    {
      title: '评估周期',
      key: 'period',
      width: 190,
      render: (_: unknown, record: AIEvaluationSummary) => (
        record.period_start || record.period_end
          ? `${record.period_start || '—'} ~ ${record.period_end || '—'}`
          : '未限定'
      ),
    },
    {
      title: '可信度评分',
      dataIndex: 'trust_score',
      width: 90,
      align: 'right' as const,
      render: (s: number | null) => (
        <Text strong style={{ color: scoreTextColor(s), fontVariantNumeric: 'tabular-nums' }}>
          {s ?? '-'}
        </Text>
      ),
    },
    {
      title: '信任等级',
      dataIndex: 'trust_level',
      width: 70,
      render: (v: string | null) => (
        <Tag color={trustLevelPreset(v)}>
          {trustLevelLabel(v)}
        </Tag>
      ),
    },
    {
      title: '可上线',
      dataIndex: 'production_ready',
      width: 60,
      render: (v: boolean) => v ? <Tag color="success">是</Tag> : <Tag color="error">否</Tag>,
    },
    {
      title: '覆盖次数',
      dataIndex: 'run_count',
      width: 70,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    { title: '模型', dataIndex: 'llm_model', width: 90, ellipsis: true },
    { title: '生成人', dataIndex: 'generated_by', width: 100, ellipsis: true },
    {
      title: '生成时间',
      dataIndex: 'generated_at',
      width: 160,
      render: (v: string | null) => formatTimezone(v),
    },
    {
      title: '操作',
      key: 'action',
      width: 140,
      render: (_: unknown, record: AIEvaluationSummary) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            loading={viewLoading && viewingEv?.id === record.id}
            onClick={() => { void handleViewReport(record) }}
          >
            查看
          </Button>
          <Button
            type="link"
            size="small"
            icon={<CodeOutlined />}
            onClick={() => { void handleViewJson(record) }}
          >
            JSON
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <>
      <section className="ws-section-card ws-section-card--flush release-table-card" aria-label="历史评估">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">
              <ClockCircleOutlined />
              <span>历史评估 ({total})</span>
            </h2>
          </div>
          <div className="ws-section-actions">
            <Select
              allowClear
              placeholder="全部类型"
              value={evalTypeFilter}
              onChange={(value) => {
                setEvalTypeFilter(value)
                setPage(1)
              }}
              style={{ width: 150 }}
              options={[
                { value: 'trustworthiness', label: '可信度评估' },
                { value: 'release_readiness', label: '发布就绪评估' },
              ]}
            />
            <RangePicker
              value={dateRangeFilter}
              onChange={(value) => {
                setDateRangeFilter(value)
                setPage(1)
              }}
              style={{ width: 260 }}
            />
            <Button icon={<ReloadOutlined />} onClick={() => { void loadData() }}>
              刷新
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="历史评估表">
            <Table
              dataSource={evaluations}
              rowKey="id"
              size="small"
              loading={loading}
              scroll={{ x: 'max-content' }}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                showTotal: (t) => `共 ${t} 条`,
                onChange: (p, ps) => {
                  setPage(ps !== pageSize ? 1 : p)
                  if (ps !== pageSize) setPageSize(ps)
                },
              }}
              columns={columns}
            />
          </div>
        </div>
      </section>

      {/* View report drawer */}
      <Drawer
        title="评估报告详情"
        open={!!viewDetail}
        onClose={() => setViewDetail(null)}
        width={800}
        destroyOnHidden
      >
        {viewDetail && (
          <LatestEvaluationPanel
            evaluation={viewDetail}
            reloadKey={drawerKey}
            workflows={workflows}
            compact
          />
        )}
      </Drawer>

      {/* JSON Modal */}
      <Modal
        title="完整报告 (JSON)"
        open={jsonModalVisible}
        onCancel={() => setJsonModalVisible(false)}
        footer={null}
        width={800}
      >
        <pre className="release-code-block" style={{ maxHeight: 600 }}>
          {jsonText}
        </pre>
      </Modal>
    </>
  )
}

/* ===================== 主组件 ===================== */

interface AIEvaluationTabProps {
  selectedIds: number[] | null
  workflows: Workflow[]
}

interface PendingEvaluationTask {
  taskId: string | number
  workflowId: number
  previousEvalId: number | null
  previousGeneratedAt: string | null
  targetEvalId: number | null
}

export default function AIEvaluationTab({ selectedIds, workflows }: AIEvaluationTabProps) {
  const [latest, setLatest] = useState<AIEvaluation | null>(null)
  const [latestLoading, setLatestLoading] = useState(false)
  const [latestError, setLatestError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [triggerLoading, setTriggerLoading] = useState(false)
  const [pendingTask, setPendingTask] = useState<PendingEvaluationTask | null>(null)
  const [aiWorkflowId, setAiWorkflowIdState] = useState<number | null>(selectedIds?.[0] ?? null)
  const latestRequestIdRef = useRef(0)

  const setAiWorkflowId = (id: number | undefined) => {
    setAiWorkflowIdState(id ?? null)
  }

  // Sync with external selection when it changes
  useEffect(() => {
    setAiWorkflowIdState(selectedIds?.[0] ?? null)
  }, [selectedIds])

  const loadLatest = useCallback(async (targetWorkflowId: number | null = aiWorkflowId) => {
    const reqId = ++latestRequestIdRef.current
    setLatestLoading(true)
    setLatestError(null)
    try {
      const data = await getLatestEvaluation(targetWorkflowId)
      if (latestRequestIdRef.current !== reqId) return null
      setLatest(data ?? null)
      return data ?? null
    } catch (err) {
      if (latestRequestIdRef.current === reqId) {
        setLatestError(responseErrorText(err) || errorText(err) || '加载最新评估失败，请稍后重试')
      }
      return undefined
    } finally {
      if (latestRequestIdRef.current === reqId) {
        setLatestLoading(false)
      }
    }
  }, [aiWorkflowId])

  useEffect(() => {
    setLatest(null)
    setLatestError(null)
    void loadLatest(aiWorkflowId)
  }, [aiWorkflowId, loadLatest])

  // Poll cleanly while an async evaluation is running; pause when tab hidden, stop on completion/unmount.
  useEffect(() => {
    if (!pendingTask) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempts = 0

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    const scheduleNext = () => {
      if (cancelled || document.visibilityState === 'hidden') return
      clearTimer()
      timer = setTimeout(() => { void pollOnce() }, EVAL_POLL_INTERVAL_MS)
    }

    const pollOnce = async () => {
      if (cancelled || document.visibilityState === 'hidden') return
      attempts += 1
      const data = await loadLatest(pendingTask.workflowId)
      if (cancelled) return

      const isCompleted = Boolean(
        data
        && data.trust_score != null
        && (
          (pendingTask.targetEvalId != null && data.id === pendingTask.targetEvalId)
          || data.id !== pendingTask.previousEvalId
          || data.generated_at !== pendingTask.previousGeneratedAt
        ),
      )

      if (isCompleted) {
        setPendingTask(null)
        setReloadKey((k) => k + 1)
        message.success('AI 评估已完成')
        return
      }

      if (attempts >= EVAL_MAX_POLL_ATTEMPTS) {
        setPendingTask(null)
        message.info('评估仍在后台运行，请稍后手动刷新查看最新结果')
        return
      }

      scheduleNext()
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce()
      } else {
        clearTimer()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    scheduleNext()

    return () => {
      cancelled = true
      clearTimer()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [pendingTask, loadLatest])

  const handleTrigger = async (v: TriggerFormValues) => {
    if (!v.workflow_id) { message.warning('请选择工作流'); return }
    const periodStart = v.date_range?.[0]?.toISOString() ?? null
    const periodEnd = v.date_range?.[1]?.toISOString() ?? null
    const prevEvalId = latest?.workflow_id === v.workflow_id ? latest.id : null
    const prevGeneratedAt = latest?.workflow_id === v.workflow_id ? latest.generated_at : null

    if (v.workflow_id !== aiWorkflowId) {
      setAiWorkflowIdState(v.workflow_id)
    }

    setTriggerLoading(true)
    try {
      const result = await triggerEvaluation(
        v.workflow_id,
        v.evaluation_type,
        periodStart,
        periodEnd,
        v.model_name || null,
      )
      const isPendingAsync = result?.trust_score == null
        || result?.status === 'pending'
        || result?.status === 'running'

      if (isPendingAsync) {
        message.success(`评估已提交 (任务 ${result?.task_id ?? '-'})，正在后台计算并自动刷新结果`)
        setPendingTask({
          taskId: result?.task_id ?? '-',
          workflowId: v.workflow_id,
          previousEvalId: prevEvalId,
          previousGeneratedAt: prevGeneratedAt,
          targetEvalId: typeof result?.evaluation_id === 'number' ? result.evaluation_id : null,
        })
      } else {
        message.success(
          `评估已完成 (任务 ${result.task_id}) · 可信度: ${result.trust_score}`,
        )
        setPendingTask(null)
        setReloadKey((k) => k + 1)
        await loadLatest(v.workflow_id)
      }
    } catch (err) {
      message.error(responseErrorText(err) || errorText(err) || '触发评估失败')
    } finally {
      setTriggerLoading(false)
    }
  }

  return (
    <div className="ws-stack">
      {/* Trigger Area */}
      <section className="ws-section-card" aria-label="触发评估">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h2 className="ws-section-title">触发评估</h2>
          </div>
        </div>
        <div className="ws-section-body">
          <TriggerFormSelector
            onTrigger={(v) => { void handleTrigger(v) }}
            triggerLoading={triggerLoading}
            disabled={triggerLoading || Boolean(pendingTask)}
            defaultWorkflow={aiWorkflowId}
            workflows={workflows}
            defaultRange={[dayjs().subtract(30, 'day'), dayjs()]}
            onWorkflowChange={setAiWorkflowId}
          />
        </div>
      </section>

      {(triggerLoading || pendingTask) && (
        <Alert
          type="info"
          showIcon
          message={
            <Space size={8}>
              <LoadingRing />
              <span>
                {triggerLoading
                  ? '正在执行 AI 评估，请稍候...'
                  : `评估任务 ${pendingTask?.taskId} 正在后台运行，页面将自动刷新结果...`}
              </span>
            </Space>
          }
          action={
            pendingTask ? (
              <Space size="small">
                <Button size="small" icon={<ReloadOutlined />} onClick={() => { void loadLatest(pendingTask.workflowId) }}>
                  立即刷新
                </Button>
                <Button size="small" onClick={() => setPendingTask(null)}>
                  停止跟踪
                </Button>
              </Space>
            ) : undefined
          }
        />
      )}

      {latestError && (
        <Alert
          type="error"
          showIcon
          message="加载最新评估失败"
          description={latestError}
          action={
            <Button size="small" onClick={() => { void loadLatest(aiWorkflowId) }}>
              重试
            </Button>
          }
        />
      )}

      {/* Latest Evaluation */}
      <LatestEvaluationPanel
        evaluation={latest}
        reloadKey={reloadKey}
        loading={latestLoading}
        workflows={workflows}
      />

      {/* History Table */}
      <HistoryTable
        workflowId={aiWorkflowId}
        onEvalClick={() => {}}
        reloadKey={reloadKey}
        workflows={workflows}
      />
    </div>
  )
}
