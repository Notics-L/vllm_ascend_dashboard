import React, { useEffect, useState, type ReactNode } from 'react'
import { LoadingState } from './LoadingFeedback'
import { QueryFailure } from './QueryFailure'
import { useDailyRefreshFeedback } from '../pages/daily-pipeline/shared/useDailyRefreshFeedback'
import {
  Button,
  Collapse,
  Drawer,
  Empty,
  Space,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  CloseCircleOutlined,
  GithubOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import {
  useAnalyzeFailedJob,
  useCancelAnalysis,
  useFailureAnalysis,
  useJobFailureAnalysis,
} from '../hooks/useFailureAnalysis'
import {
  getAnalysisStatusInfo,
  type FailureAnalysis,
} from '../services/failureAnalysis'
import { responseErrorText } from '../utils/requestError'
import {
  CATEGORY_MAP,
  CONFIDENCE_MAP,
  derivePRView,
  deriveStructuredConclusion,
  parsePrLink,
  type StructuredPayload,
} from './ciAnalysisHelpers'
import {
  CIAnalysisActivityCard,
  ComparisonInline,
  EvidenceTable,
  renderInlineCode,
  renderLabeledPoint,
} from './CIAnalysisWidgets'
import './CIAnalysisDrawer.css'

const { Text } = Typography

export interface CIAnalysisDrawerProps {
  open: boolean
  onClose: () => void
  jobId: number | null
  initialAnalysisId?: number | null
  caseName?: string
  runId?: number
  jobUrl?: string | null
  existingAnalysis?: FailureAnalysis | null
}

export const CIAnalysisDrawer: React.FC<CIAnalysisDrawerProps> = ({
  open,
  onClose,
  jobId,
  initialAnalysisId,
  caseName,
  runId,
  jobUrl,
  existingAnalysis,
}) => {
  const [analysisId, setAnalysisId] = useState<number | null>(
    existingAnalysis?.id || initialAnalysisId || null,
  )

  useEffect(() => {
    setAnalysisId(existingAnalysis?.id || initialAnalysisId || null)
  }, [jobId, initialAnalysisId, existingAnalysis?.id])

  const analysisQuery = useFailureAnalysis(open ? analysisId : null)
  const jobQuery = useJobFailureAnalysis(open && !analysisId ? jobId : null)
  const recordQuery = analysisId ? analysisQuery : jobQuery
  const currentAnalysis = recordQuery.data || (analysisId && existingAnalysis?.id !== analysisId ? null : existingAnalysis) || null
  const effectiveJobId = jobId || currentAnalysis?.job_id || null

  const analyzeMutation = useAnalyzeFailedJob()
  const cancelMutation = useCancelAnalysis()

  const handleAnalyze = () => {
    if (!effectiveJobId) return
    const force = Boolean(
      currentAnalysis && (currentAnalysis.analysis_status === 'completed' || currentAnalysis.analysis_status === 'reused'),
    )
    analyzeMutation.mutate(
      { jobId: effectiveJobId, force },
      {
        onSuccess: (created) => {
          setAnalysisId(created.id)
          message.success('已提交分析任务')
        },
        onError: (err) => {
          message.error(responseErrorText(err) || '触发分析失败')
        },
      },
    )
  }

  const handleCancel = () => {
    if (!effectiveJobId) return
    cancelMutation.mutate(effectiveJobId, {
      onSuccess: () => message.success('已取消分析'),
      onError: (err) => message.error(responseErrorText(err) || '取消失败'),
    })
  }

  const refresh = useDailyRefreshFeedback(recordQuery.refetch)

  const statusInfo = currentAnalysis ? getAnalysisStatusInfo(currentAnalysis) : null

  const ledger = (currentAnalysis?.evidence_ledger || null) as StructuredPayload | null
  const isStructured = Boolean(
    ledger
    && (ledger.schema_version === 'ci-dsh-v1' || ledger.schema_version === 'ci-dsh-v2')
    && ledger.classification,
  )
  const classification = isStructured ? ledger?.classification : undefined
  const localization = isStructured ? ledger?.localization : undefined
  const categoryKey = classification?.category || currentAnalysis?.problem_category || ''
  const categoryMeta = categoryKey ? (CATEGORY_MAP[categoryKey] || { label: categoryKey, color: 'blue' }) : null
  const secondaryCategoryMetas = (classification?.secondary_categories || [])
    .filter((key) => key && key !== categoryKey)
    .map((key) => ({ key, ...(CATEGORY_MAP[key] || { label: key, color: 'default' }) }))

  const conclusion = currentAnalysis
    ? deriveStructuredConclusion(classification, localization, ledger, currentAnalysis)
    : null

  const secondaryPanels: Array<{ key: string; label: string; children: ReactNode }> = []
  if (classification?.evidence && classification.evidence.length > 0) {
    secondaryPanels.push({
      key: 'evidence',
      label: `分类依据（${classification.evidence.length}）`,
      children: <EvidenceTable items={classification.evidence} />,
    })
  }
  if (classification?.missing_information && classification.missing_information.length > 0) {
    secondaryPanels.push({
      key: 'missing',
      label: `待核实（${classification.missing_information.length}）`,
      children: (
        <table className="ci-evidence-table">
          <thead>
            <tr>
              <th style={{ width: 48 }}>#</th>
              <th>待核实项</th>
            </tr>
          </thead>
          <tbody>
            {classification.missing_information.map((item, idx) => (
              <tr key={idx}>
                <td className="ci-evidence-index">{idx + 1}</td>
                <td>{renderInlineCode(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ),
    })
  }

  const hasCiIssueMeta = classification?.is_ci_issue !== undefined && classification?.is_ci_issue !== null
    || classification?.reached_test_step !== undefined && classification?.reached_test_step !== null

  const hasKvMeta = Boolean(
    hasCiIssueMeta
    || conclusion?.prSummary
    || conclusion?.directCause
    || conclusion?.failedStep
    || conclusion?.errorSignal
    || (localization?.comparisons && localization.comparisons.length > 0),
  )

  const effectiveCaseName = caseName || ledger?.case_name || currentAnalysis?.job_name || undefined
  const effectiveRunId = runId || currentAnalysis?.run_id || undefined
  const effectiveJobUrl = jobUrl
    || ledger?.failure_url
    || (effectiveRunId && effectiveJobId
      ? `https://github.com/vllm-project/vllm-ascend/actions/runs/${effectiveRunId}/job/${effectiveJobId}`
      : undefined)

  return (
    <Drawer
      className="ci-analysis-drawer"
      placement="right"
      width={900}
      styles={{ wrapper: { maxWidth: '94vw' } }}
      open={open}
      onClose={onClose}
      title={
        <Space size={8} wrap>
          <span>AI 分析</span>
          {statusInfo && <Tag color={statusInfo.color} style={{ marginInlineEnd: 0 }}>{statusInfo.label}</Tag>}
          {(currentAnalysis?.analysis_status === 'completed' || currentAnalysis?.analysis_status === 'reused') && categoryMeta && (
            <Tag color={categoryMeta.color} style={{ marginInlineEnd: 0 }}>{categoryMeta.label}</Tag>
          )}
          {(currentAnalysis?.analysis_status === 'completed' || currentAnalysis?.analysis_status === 'reused') && secondaryCategoryMetas.map((meta) => (
            <Tag key={meta.key} color={meta.color} style={{ marginInlineEnd: 0 }}>{meta.label}</Tag>
          ))}
        </Space>
      }
    >
      {(effectiveCaseName || effectiveRunId || effectiveJobUrl) && (
        <div className="ci-analysis-meta">
          <div className="ci-analysis-meta-info">
            {effectiveCaseName && <strong>{effectiveCaseName}</strong>}
            {effectiveRunId && <span>Run #{effectiveRunId}</span>}
            {effectiveJobUrl && (
              <a href={effectiveJobUrl} target="_blank" rel="noreferrer">
                <Space size={4}><GithubOutlined /><span>GitHub 日志 ↗</span></Space>
              </a>
            )}
          </div>
        </div>
      )}

      {!currentAnalysis && recordQuery.isLoading ? (
        <LoadingState label="正在加载分析记录…" />
      ) : !currentAnalysis && recordQuery.isError ? (
        <QueryFailure subject="分析记录" error={recordQuery.error} retrying={recordQuery.isFetching} onRetry={recordQuery.refetch} />
      ) : !currentAnalysis ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={analyzeMutation.isPending ? '正在提交分析任务…' : '暂无分析记录'}
          style={{ padding: '48px 0' }}
        >
          <Button
            size="small"
            type="primary"
            loading={analyzeMutation.isPending}
            disabled={!effectiveJobId}
            onClick={handleAnalyze}
          >
            开始分析
          </Button>
        </Empty>
      ) : (
        <div>
          <CIAnalysisActivityCard analysis={currentAnalysis} />

          {(currentAnalysis.analysis_status === 'completed' || currentAnalysis.analysis_status === 'reused') && conclusion && (
            <div className="ci-analysis-conclusion">
              {/* 1. 核心结论概览卡 */}
              <section className="ci-summary-card">
                <div className="ci-summary-card-label">核心结论</div>
                <div className="ci-summary-headline">{renderInlineCode(conclusion.headline)}</div>
                {hasKvMeta && (
                  <dl className="ci-kv-grid">
                    {hasCiIssueMeta && (
                      <div className="ci-kv-row">
                        <dt>CI 问题</dt>
                        <dd>
                          <Space size={6} wrap>
                            {classification?.is_ci_issue === true ? (
                              <Tag color="orange" style={{ marginInlineEnd: 0 }}>是</Tag>
                            ) : classification?.is_ci_issue === false ? (
                              <Tag color="blue" style={{ marginInlineEnd: 0 }}>否</Tag>
                            ) : (
                              <Tag style={{ marginInlineEnd: 0 }}>待确认</Tag>
                            )}
                            {classification?.reached_test_step === false && (
                              <Tag color="gold" style={{ marginInlineEnd: 0 }}>未走到用例测试</Tag>
                            )}
                            {classification?.reached_test_step === true && (
                              <Tag style={{ marginInlineEnd: 0 }}>已走到用例测试</Tag>
                            )}
                            {classification?.ci_issue_reason && (
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                {renderInlineCode(classification.ci_issue_reason)}
                              </Text>
                            )}
                          </Space>
                        </dd>
                      </div>
                    )}
                    {conclusion.prSummary && (
                      <div className="ci-kv-row">
                        <dt>引入 PR</dt>
                        <dd>
                          <Space size={6} wrap>
                            <Tag color={conclusion.prSummary.color} style={{ marginInlineEnd: 0 }}>
                              {conclusion.prSummary.label}
                            </Tag>
                            {conclusion.prSummary.prUrl && (
                              <a
                                href={conclusion.prSummary.prUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ fontWeight: 500 }}
                              >
                                {conclusion.prSummary.prNumber ? `PR #${conclusion.prSummary.prNumber} ↗` : '查看 PR ↗'}
                              </a>
                            )}
                            {conclusion.prSummary.note && (
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                {conclusion.prSummary.note}
                              </Text>
                            )}
                          </Space>
                        </dd>
                      </div>
                    )}
                    {conclusion.directCause && (
                      <div className="ci-kv-row">
                        <dt>直接原因</dt>
                        <dd>{renderInlineCode(conclusion.directCause)}</dd>
                      </div>
                    )}
                    {conclusion.failedStep && (
                      <div className="ci-kv-row">
                        <dt>失败步骤</dt>
                        <dd><code className="ci-analysis-code">{conclusion.failedStep}</code></dd>
                      </div>
                    )}
                    {conclusion.errorSignal && (
                      <div className="ci-kv-row">
                        <dt>关键报错</dt>
                        <dd><code className="ci-analysis-code is-error">{conclusion.errorSignal}</code></dd>
                      </div>
                    )}
                    {localization?.comparisons && localization.comparisons.length > 0 && (
                      <div className="ci-kv-row">
                        <dt>代码对比</dt>
                        <dd>
                          <ComparisonInline
                            items={localization.comparisons}
                            commitDiffBySha={conclusion.commitDiffBySha}
                          />
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
              </section>

              {/* 2. 疑似引入 PR */}
              {localization?.candidate_prs && localization.candidate_prs.length > 0 && (
                <section className="ci-section-card">
                  <h4 className="ci-section-card-title">
                    疑似引入 PR（{localization.candidate_prs.length}）
                  </h4>
                  <div className="ci-pr-card-list">
                    {localization.candidate_prs.map((pr, idx) => {
                      const parsed = parsePrLink(pr.url)
                      const view = derivePRView(pr)
                      const confMeta = view.confidence ? CONFIDENCE_MAP[view.confidence] : null
                      const innerPanels: Array<{ key: string; label: string; children: ReactNode }> = []
                      if (view.caveat) {
                        innerPanels.push({
                          key: 'pr-caveat',
                          label: '存疑点',
                          children: <div className="ci-pr-caveat">{renderInlineCode(view.caveat)}</div>,
                        })
                      }
                      if (pr.evidence && pr.evidence.length > 0) {
                        innerPanels.push({
                          key: 'pr-ev',
                          label: `证据链（${pr.evidence.length}）`,
                          children: <EvidenceTable items={pr.evidence} />,
                        })
                      }
                      return (
                        <div key={`${pr.url}-${idx}`} className="ci-pr-card">
                          <div className="ci-pr-card-header">
                            <Space size={6} wrap>
                              {parsed ? (
                                <Tag color="blue" style={{ marginInlineEnd: 0 }}>PR #{parsed.number}</Tag>
                              ) : (
                                <Tag color="blue" style={{ marginInlineEnd: 0 }}>候选 PR</Tag>
                              )}
                              {confMeta && (
                                <Tag color={confMeta.color} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  {confMeta.label}
                                </Tag>
                              )}
                              {parsed && <Text type="secondary" style={{ fontSize: 12 }}>{parsed.repo}</Text>}
                            </Space>
                            {/^https:\/\//i.test(pr.url || '') && (
                              <a href={pr.url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                                查看 PR ↗
                              </a>
                            )}
                          </div>
                          {view.title && (
                            <div className="ci-pr-card-title">{renderInlineCode(view.title)}</div>
                          )}
                          {(view.reason || view.points.length > 0) && (
                            <dl className="ci-pr-kv">
                              {view.reason && (
                                <div className="ci-pr-kv-row">
                                  <dt>关联原因</dt>
                                  <dd>{renderInlineCode(view.reason)}</dd>
                                </div>
                              )}
                              {view.points.length > 0 && (
                                <div className="ci-pr-kv-row">
                                  <dt>分析说明</dt>
                                  <dd>
                                    <ul className="ci-point-list is-tight">
                                      {view.points.map((pt, pIdx) => (
                                        <li key={pIdx}>{renderLabeledPoint(pt)}</li>
                                      ))}
                                    </ul>
                                  </dd>
                                </div>
                              )}
                            </dl>
                          )}
                          {innerPanels.length > 0 && (
                            <Collapse
                              size="small"
                              ghost
                              className="ci-inner-collapse"
                              items={innerPanels}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}

              {/* 4. 处理建议（有序步骤） */}
              {conclusion.suggestions.length > 0 && (
                <section className="ci-section-card is-suggestion">
                  <h4 className="ci-section-card-title">处理建议</h4>
                  <ol className="ci-suggestion-list">
                    {conclusion.suggestions.map((item, idx) => (
                      <li key={idx}>
                        <span className="ci-step-badge">{idx + 1}</span>
                        <div className="ci-step-text">{renderLabeledPoint(item)}</div>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* 5. 分类依据 & 待核实（折叠区） */}
              {secondaryPanels.length > 0 && (
                <Collapse
                  size="small"
                  className="ci-secondary-collapse"
                  items={secondaryPanels}
                />
              )}
            </div>
          )}

          <div className="ci-analysis-actions">
            {currentAnalysis.analysis_status === 'analyzing' ? (
              <Button
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                loading={cancelMutation.isPending}
                onClick={handleCancel}
              >
                取消分析
              </Button>
            ) : (
              <Button
                size="small"
                type="primary"
                loading={analyzeMutation.isPending}
                disabled={!effectiveJobId}
                onClick={handleAnalyze}
              >
                重新分析
              </Button>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={refresh.pending}
              disabled={analyzeMutation.isPending || cancelMutation.isPending}
              onClick={() => void refresh.run()}
            >
              刷新
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  )
}

export default CIAnalysisDrawer
