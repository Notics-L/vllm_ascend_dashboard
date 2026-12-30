import { useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Empty,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import {
  ArrowRightOutlined,
  BugOutlined,
  ClockCircleOutlined,
  MailOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { usePermissions } from '../hooks/usePermissions'

import {
  getUpstreamOverview,
  listUpstreamIssues,
  syncUpstreamTest,
  type UpstreamTestsStat,
} from '../services/upstreamTest'
import { ISSUE_TABLE_WIDTH } from './upstream-test/constants'
import { issueColumns } from './upstream-test/columns'
import { FailureReasonList, MigrationFunnelBar, StatusBar } from './upstream-test/shared'
import ReportEmailModal from './upstream-test/ReportEmailModal'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import './upstream-test/upstream-test.css'

const { Text } = Typography

const CONCLUSION_META: Record<string, { label: string; color: string }> = {
  success: { label: '成功', color: 'success' },
  failure: { label: '失败', color: 'error' },
  cancelled: { label: '已取消', color: 'default' },
  in_progress: { label: '运行中', color: 'processing' },
  queued: { label: '排队中', color: 'warning' },
}

function ConclusionTag({ value }: { value: string | null | undefined }) {
  if (!value) return <Tag color="processing">运行中</Tag>
  const meta = CONCLUSION_META[value] || { label: value, color: 'default' }
  return <Tag color={meta.color}>{meta.label}</Tag>
}

/** 百分比展示：分母缺失或无意义时显示 "-" */
function formatPercent(numerator: number, denominator: number | null | undefined) {
  if (!denominator || denominator <= 0) return '-'
  return `${((numerator / denominator) * 100).toFixed(1)}%`
}

/**
 * 总览：最新分析版本的用例规模与两个核心比率。
 *
 * 口径（页面上要写清楚，否则数字无法解读）：
 * - 总用例：vLLM 主社区仓库 vllm-project/vllm 在对应版本 tag 下 tests/ 目录递归
 *   所有以 test_ 开头、.py 结尾的文件个数（Git 树 blob 计数）
 * - 可迁移率 = CI 用例数量 / 总用例数量
 * - 可迁移通过率 = CI 用例通过数 / CI 用例数量
 */
function OverviewStats({
  versionName,
  ciTotal,
  ciPassed,
  versionTotal,
  openIssues,
  upstreamTests,
}: {
  versionName: string | null
  ciTotal: number
  ciPassed: number
  versionTotal: number
  openIssues: number
  upstreamTests?: UpstreamTestsStat
}) {
  const totalUpstream = upstreamTests?.available ? upstreamTests.count ?? null : null
  return (
    <>
      <div className="ws-section-body">
        <div className="ws-kpi-band ws-kpi-band--cols-6 up-embedded-kpi-band" role="region" aria-label="上游测试核心指标">
          <Statistic
            title={<Text style={{ fontSize: 12 }}>最新分析版本</Text>}
            value={versionName || '-'}
            valueStyle={{ fontSize: 20 }}
          />
          <Statistic
            title={<Text style={{ fontSize: 12 }}>总用例（上游 tests）</Text>}
            value={totalUpstream ?? '-'}
            valueStyle={{ fontSize: 20 }}
          />
          <Statistic
            title={<Text style={{ fontSize: 12 }}>可迁移率</Text>}
            value={formatPercent(ciTotal, totalUpstream)}
            valueStyle={{ fontSize: 20 }}
          />
          <Statistic
            title={<Text style={{ fontSize: 12 }}>可迁移通过率</Text>}
            value={formatPercent(ciPassed, ciTotal)}
            valueStyle={{ fontSize: 20 }}
          />
          <Statistic
            title={<Text style={{ fontSize: 12 }}>新增用例</Text>}
            value={versionTotal}
            valueStyle={{ fontSize: 20 }}
          />
          <Statistic
            title={<Text style={{ fontSize: 12 }}>开启中 issue</Text>}
            value={openIssues}
            valueStyle={{ fontSize: 20, color: openIssues > 0 ? 'var(--up-danger)' : undefined }}
          />
        </div>
        <MigrationFunnelBar
          totalUpstream={totalUpstream}
          migratedCount={ciTotal}
          passedCount={ciPassed}
          stageLabels={['上游全量', 'CI 已迁移', 'CI 通过']}
          sliceLabels={['CI 已通过', '已迁移未通过', '尚未或不可迁移']}
          ariaLabel="上游全量到 CI 迁移通过的三阶段漏斗"
        />
      </div>
      <div className="ws-section-footer">
        <Text type="secondary" style={{ fontSize: 12 }}>
          统计口径：总用例为{' '}
          <a
            href={`https://github.com/${upstreamTests?.repo || 'vllm-project/vllm'}/tree/${
              upstreamTests?.ref || 'main'
            }/tests`}
            target="_blank"
            rel="noreferrer"
          >
            {upstreamTests?.repo || 'vllm-project/vllm'}
            @{upstreamTests?.ref || 'main'}
          </a>{' '}
          的 tests 目录下所有 test_*.py 文件数；
          可迁移率 = CI 用例数（{ciTotal}）/ 总用例数；
          可迁移通过率 = CI 通过数（{ciPassed}）/ CI 用例数（{ciTotal}）。
          {upstreamTests?.available &&
            upstreamTests.commit_sha &&
            ` 统计 commit：${upstreamTests.commit_sha.slice(0, 8)}。`}
          {upstreamTests && !upstreamTests.available && ` 总用例未统计成功：${upstreamTests.reason || '未知原因'}`}
          {upstreamTests?.truncated && ' 注意：仓库文件树过大被 API 截断，总用例数偏小。'}
        </Text>
      </div>
    </>
  )
}

export default function UpstreamTest() {
  const { message } = App.useApp()
  const canSync = usePermissions()('upstream.sync')
  const canEmail = usePermissions()('upstream.email')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [issueState, setIssueState] = useState<'open' | 'resolved' | 'other'>('open')
  const [emailOpen, setEmailOpen] = useState(false)

  const overviewQuery = useQuery({
    queryKey: ['upstream-test', 'overview'],
    queryFn: getUpstreamOverview,
  })

  // 首页只展示前几条，取一页数据即可
  const issuesQuery = useQuery({
    queryKey: ['upstream-test', 'issues', issueState],
    queryFn: () => listUpstreamIssues({ state: issueState, page: 1, page_size: 50 }),
  })

  const syncMutation = useMutation({
    mutationFn: syncUpstreamTest,
    onSuccess: (data) => {
      if (data.success === false) {
        message.error(`同步失败：${String(data.error ?? '未知错误')}`)
      } else {
        message.success('已同步最新上游测试结果')
      }
      queryClient.invalidateQueries({ queryKey: ['upstream-test'] })
    },
    onError: (error: unknown) => {
      message.error(`同步失败：${error instanceof Error ? error.message : String(error)}`)
    },
  })

  const overview = overviewQuery.data
  const ci = overview?.ci
  const weekly = overview?.weekly
  const version = overview?.version
  const issueSummary = overview?.issues?.summary || {}
  const issueTotal = (issueSummary.open ?? 0) + (issueSummary.resolved ?? 0) + (issueSummary.other ?? 0)
  const addedIssues = overview?.issues?.added_count

  const columns = useMemo(() => issueColumns(), [])
  const previewIssues = (issuesQuery.data?.items || []).slice(0, 5)

  if (overviewQuery.isLoading) {
    return (
      <div className="up-page ws-container-scope ws-stack">
        <section className="ws-section-card">
          <LoadingState label="正在加载上游测试概览..." />
        </section>
      </div>
    )
  }

  if (overview && !overview.available) {
    return (
      <div className="up-page ws-container-scope ws-stack">
        <section className="ws-section-card">
          <div className="ws-section-body">
            <div className="up-center-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={overview.message || '尚未同步上游测试结果'}
              >
                {canSync && (
                  <Button type="primary" onClick={() => syncMutation.mutate()} loading={syncMutation.isPending}>
                    立即同步
                  </Button>
                )}
              </Empty>
            </div>
            {overview.last_error && (
              <Alert type="error" showIcon style={{ marginTop: 16 }} message="最近一次同步失败" description={overview.last_error} />
            )}
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="up-page ws-container-scope ws-stack">
      <div
        className="ws-command-bar"
        role="toolbar"
        aria-label="上游测试概览与同步操作"
      >
        <div className="ws-command-bar__start">
          <Text type="secondary" style={{ fontSize: 12 }}>
            数据来源{' '}
            <a
              href={`https://github.com/${overview?.source_repo || 'vllm-ascend/upstream-test'}`}
              target="_blank"
              rel="noreferrer"
            >
              {overview?.source_repo || 'vllm-ascend/upstream-test'}
            </a>{' '}
            · 每日自动同步
          </Text>
        </div>
        <div className="ws-command-bar__end">
          {canEmail && (
            <Button icon={<MailOutlined />} onClick={() => setEmailOpen(true)}>
              发送邮件
            </Button>
          )}
          {overview?.fetched_at && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              <ClockCircleOutlined /> 数据时间 {dayjs(overview.fetched_at).format('YYYY-MM-DD HH:mm')}
            </Text>
          )}
          {canSync && (
            <Button
              icon={<SyncOutlined spin={syncMutation.isPending} />}
              onClick={() => syncMutation.mutate()}
              loading={syncMutation.isPending}
            >
              立即同步
            </Button>
          )}
        </div>
      </div>

      {overview?.stale && (
        <Alert
          type="warning"
          showIcon
          message="数据可能已过期"
          description="超过 36 小时没有成功同步，请检查定时任务或手动触发一次同步。"
        />
      )}
      {(overview?.warnings?.length ?? 0) > 0 && (
        <Alert
          type="warning"
          showIcon
          message="本次同步有部分数据缺失"
          description={overview?.warnings?.join('；')}
        />
      )}

      {/* 总览：最新分析版本的规模与两个核心比率 */}
      <section className="ws-section-card ws-section-card--flush">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">总览</div>
          </div>
          <div className="ws-section-actions">
            <Button type="link" size="small" onClick={() => navigate('/upstream-test/landscape')}>
              上游用例全景 <ArrowRightOutlined />
            </Button>
          </div>
        </div>
        <OverviewStats
          versionName={version?.name || null}
          ciTotal={weekly?.summary?.total || 0}
          ciPassed={weekly?.summary?.passed || 0}
          versionTotal={version?.summary?.total || 0}
          openIssues={issueSummary.open ?? 0}
          upstreamTests={overview?.upstream_tests}
        />
      </section>

      {/* 板块 1 + 板块 2：并排 Bento */}
      <div className="ws-bento-2col">
        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">
                <span>最新版本新增用例执行情况</span>
                {version?.name && <Tag color="processing" style={{ margin: 0 }}>{version.name}</Tag>}
                {version?.previous_name && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    相对 {version.previous_name}
                  </Text>
                )}
              </div>
            </div>
            <div className="ws-section-actions">
              <Button type="link" size="small" onClick={() => navigate('/upstream-test/version')}>
                详情 <ArrowRightOutlined />
              </Button>
            </div>
          </div>
          <div className="ws-section-body">
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <StatusBar summary={version?.summary} />
              <FailureReasonList reasons={version?.failure_reasons} />
              <Space size={20} wrap>
                <Tooltip title="与最新版本用例关联（用例路径相同）的未关闭 issue 数">
                  <Space size={6}>
                    <BugOutlined className="up-tone-danger" />
                    <Text style={{ fontSize: 12 }}>新增 issue</Text>
                    <Text strong className="up-tabular" style={{ fontSize: 13 }}>
                      {addedIssues ?? '-'}
                    </Text>
                  </Space>
                </Tooltip>
              </Space>
            </Space>
          </div>
        </section>

        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">本周 CI 执行情况</div>
            </div>
            <div className="ws-section-actions">
              <Button type="link" size="small" onClick={() => navigate('/upstream-test/ci')}>
                详情 <ArrowRightOutlined />
              </Button>
            </div>
          </div>
          <div className="ws-section-body">
            {ci?.available ? (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                {ci.latest ? (
                  <Space size={10} wrap>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      最近一次
                    </Text>
                    <a href={ci.latest.html_url || '#'} target="_blank" rel="noreferrer">
                      #{ci.latest.run_number} {ci.workflow_name || 'E2E-upstream'}
                    </a>
                    <ConclusionTag value={ci.latest.conclusion} />
                    <Tag>{ci.latest.event || '-'}</Tag>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {ci.latest.created_at ? dayjs(ci.latest.created_at).format('YYYY-MM-DD HH:mm') : '-'}
                    </Text>
                  </Space>
                ) : (
                  <Text type="secondary">暂无运行记录</Text>
                )}
                <StatusBar summary={weekly?.summary} />
                <FailureReasonList reasons={weekly?.failure_reasons} />
                <Space size={6}>
                  <BugOutlined className="up-tone-danger" />
                  <Text style={{ fontSize: 12 }}>CI 失败用例关联的开启中 issue</Text>
                  <Text strong className="up-tabular" style={{ fontSize: 13 }}>
                    {weekly?.issue_count ?? 0}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    个（按 issue 去重）
                  </Text>
                </Space>
              </Space>
            ) : (
              <Alert
                type="info"
                showIcon
                message="CI 数据暂不可用"
                description={
                  ci?.reason || '未配置 GITHUB_TOKEN 时 GitHub API 匿名额度可能不足，可在系统配置中设置后再同步。'
                }
              />
            )}
          </div>
        </section>
      </div>

      {/* 板块 3：全量 issue 情况 */}
      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-busy={issuesQuery.isFetching}
      >
        {issuesQuery.isFetching && previewIssues.length > 0 && (
          <RefreshProgress label="正在刷新上游测试 issue 列表" />
        )}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">全量 issue 情况</div>
          </div>
          <div className="ws-section-actions">
            <Text type="secondary" className="up-tabular" style={{ fontSize: 12 }}>
              共 {issueTotal} 个
            </Text>
            <Button type="link" size="small" onClick={() => navigate('/upstream-test/issues')}>
              查看全部 <ArrowRightOutlined />
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="up-inline-tabs-bar up-inline-tabs-bar--top">
            <Tabs
              size="small"
              activeKey={issueState}
              onChange={(key) => setIssueState(key as 'open' | 'resolved' | 'other')}
              items={[
                {
                  key: 'open',
                  label: (
                    <span className="up-tab-label">
                      <span className="up-tab-dot up-tab-dot--danger" aria-hidden="true" />
                      <span>未关闭 {issueSummary.open ?? 0}</span>
                    </span>
                  ),
                },
                {
                  key: 'resolved',
                  label: (
                    <span className="up-tab-label">
                      <span className="up-tab-dot up-tab-dot--success" aria-hidden="true" />
                      <span>已修复 {issueSummary.resolved ?? 0}</span>
                    </span>
                  ),
                },
                {
                  key: 'other',
                  label: (
                    <span className="up-tab-label">
                      <span className="up-tab-dot up-tab-dot--neutral" aria-hidden="true" />
                      <span>其他 {issueSummary.other ?? 0}</span>
                    </span>
                  ),
                },
              ]}
            />
          </div>
          {issuesQuery.isLoading && previewIssues.length === 0 ? (
            <LoadingState label="正在加载 issue 列表..." />
          ) : previewIssues.length === 0 ? (
            <div className="ws-empty-state">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无数据"
              />
            </div>
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="上游测试关联 issue 列表">
              <Table
                size="small"
                rowKey="id"
                loading={false}
                dataSource={previewIssues}
                columns={columns}
                pagination={false}
                scroll={{ x: ISSUE_TABLE_WIDTH }}
              />
            </div>
          )}
        </div>
      </section>

      <ReportEmailModal open={emailOpen} onClose={() => setEmailOpen(false)} />
    </div>
  )
}
