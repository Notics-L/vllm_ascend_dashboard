import { CIReportShare } from './CIReportShare'
import { usePermissions } from '../hooks/usePermissions'
import React, { useEffect, useMemo, useState, type ReactNode } from 'react'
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
import { useDailyFailureProblemCategories } from '../hooks/useCI'
import {
  buildProblemCategoryMetaMap,
  DEFAULT_PROBLEM_CATEGORY_ITEMS,
  resolveAnalysisCategoryDisplay,
} from '../pages/dailyFailureHelpers'
import {
  CONFIDENCE_MAP,
  derivePRDetails,
  deriveStructuredConclusion,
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
  const can = usePermissions()
  const [analysisId, setAnalysisId] = useState<number | null>(
    existingAnalysis?.id || initialAnalysisId || null,
  )

  useEffect(() => {
    setAnalysisId(existingAnalysis?.id || initialAnalysisId || null)
  }, [jobId, initialAnalysisId, existingAnalysis?.id])

  const analysisQuery = useFailureAnalysis(open && can('ci.failure.report') ? analysisId : null)
  const jobQuery = useJobFailureAnalysis(open && can('ci.failure.report') && !analysisId ? jobId : null)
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
  const { data: problemCategoriesData } = useDailyFailureProblemCategories(open && can('ci.failure.read'))
  const categoryMetaMap = useMemo(
    () => buildProblemCategoryMetaMap(problemCategoriesData?.items ?? DEFAULT_PROBLEM_CATEGORY_ITEMS),
    [problemCategoriesData?.items],
  )
  const classification = isStructured ? ledger?.classification : undefined
  const localization = isStructured ? ledger?.localization : undefined
  const resolvedCategories = useMemo(
    () => resolveAnalysisCategoryDisplay(currentAnalysis, categoryMetaMap, 'blue'),
    [categoryMetaMap, currentAnalysis],
  )
  const categoryMeta = resolvedCategories.primary
  const secondaryCategoryMetas = resolvedCategories.secondary

  const conclusion = currentAnalysis
    ? deriveStructuredConclusion(classification, localization, ledger, currentAnalysis)
    : null

  const secondaryPanels: Array<{ key: string; label: string; children: ReactNode }> = []
  const { confirmedEvidence, leads } = derivePRDetails(conclusion?.prSummary ?? null, localization)
  if (confirmedEvidence.length) {
    secondaryPanels.push({
      key: 'pr-evidence',
      label: `引入 PR 的证据（${confirmedEvidence.length}）`,
      children: <EvidenceTable items={confirmedEvidence} />,
    })
  }
  if (leads.length) {
    secondaryPanels.push({
      key: 'pr-leads',
      label: '排查线索（未证实）',
      children: (
        <div className="ci-pr-card-list">
          {leads.map(pr => (
            <section key={pr.url} className="ci-pr-card">
              <div className="ci-pr-card-header">
                <a href={pr.url} target="_blank" rel="noreferrer">
                  {pr.repo} #{pr.number} ↗
                </a>
                <Tag color={CONFIDENCE_MAP[pr.confidence].color}>{CONFIDENCE_MAP[pr.confidence].label}</Tag>
              </div>
              {pr.title && <strong className="ci-pr-card-title">{renderInlineCode(pr.title)}</strong>}
              <div>{renderInlineCode(pr.reason)}</div>
              {pr.caveat && <div className="ci-pr-caveat">存疑点：{pr.caveat}</div>}
              <EvidenceTable items={pr.evidence} />
            </section>
          ))}
        </div>
      ),
    })
  }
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
          {can('ci.failure.analyze') && <Button
            size="small"
            type="primary"
            loading={analyzeMutation.isPending}
            disabled={!effectiveJobId}
            onClick={handleAnalyze}
          >
            开始分析
          </Button>}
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
                                PR #{conclusion.prSummary.prNumber} ↗
                              </a>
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

              {/* 2. 处理建议（有序步骤） */}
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

              {/* 3. 归因证据、排查线索及待核实项（折叠区） */}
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
            {can('ci.failure.share') && currentAnalysis.analysis_status === 'completed' && (
              <CIReportShare key={currentAnalysis.id} id={currentAnalysis.id} />
            )}
            {currentAnalysis.analysis_status === 'analyzing' ? can('ci.failure.cancel') && (
              <Button
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                loading={cancelMutation.isPending}
                onClick={handleCancel}
              >
                取消分析
              </Button>
            ) : can('ci.failure.analyze') && (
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
