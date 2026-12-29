import { useMemo, useState } from 'react'
import {
  Alert,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import { useCoverageBreadth, useCoverageLines, useCoverageSyncStatus } from '../../hooks/useTestBoard'
import type { CoverageFileMatrixItem, CoverageJob } from '../../services/testBoard'
import { BulletTrack, type BulletTone } from '../charts/primitives'
import { EChartBox, type EChartsOption } from '../charts/EChartBox'
import { useChartPalette } from '../../utils/chartPalette'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'

const { Text } = Typography

function coverageFillColor(value: number) {
  if (value >= 80) return 'var(--success-fill, var(--status-success))'
  if (value >= 50) return 'var(--warning-fill, var(--status-warning))'
  return 'var(--danger-fill, var(--status-danger))'
}

function coverageInkColor(value: number) {
  if (value >= 80) return 'var(--success-ink, var(--status-success))'
  if (value >= 50) return 'var(--warning-ink, var(--status-warning))'
  return 'var(--danger-ink, var(--status-danger))'
}

function coverageTone(value: number): BulletTone {
  if (value >= 80) return 'success'
  if (value >= 50) return 'warning'
  return 'danger'
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderCoverageBullet(value: number, label: string) {
  const pct = Number.isFinite(value) ? Number(value.toFixed(1)) : 0
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <BulletTrack
        value={pct}
        max={100}
        target={80}
        ticks={[50, 80]}
        tone={coverageTone(pct)}
        height={8}
        ariaLabel={`${label}覆盖率 ${pct.toFixed(1)}%`}
      />
      <span
        style={{
          minWidth: 44,
          textAlign: 'right',
          fontSize: 12,
          fontWeight: 600,
          fontVariantNumeric: 'tabular-nums',
          color: coverageInkColor(pct),
        }}
      >
        {pct.toFixed(1)}%
      </span>
    </div>
  )
}

interface UTCoverageTabProps {
  active?: boolean
}

export default function UTCoverageTab({ active = true }: UTCoverageTabProps) {
  const palette = useChartPalette()
  const { data: breadth, isLoading: breadthLoading, isFetching: breadthFetching } = useCoverageBreadth({ per_page: 500 }, active)
  const { data: lines, isLoading: linesLoading, isFetching: linesFetching } = useCoverageLines({
    per_page: 500,
    sort: 'percent_covered',
    order: 'asc',
  }, active)
  const { data: syncStatus } = useCoverageSyncStatus(active)
  const [search, setSearch] = useState('')
  const [hardware, setHardware] = useState<string>()

  const jobs = useMemo(() => {
    return (breadth?.jobs ?? []).filter((job) => {
      if (job.test_type !== 'ut') return false
      if (hardware && job.hardware !== hardware) return false
      if (search && !job.test_path.toLowerCase().includes(search.toLowerCase())) return false
      return true
    })
  }, [breadth?.jobs, hardware, search])

  const fileMatrix = useMemo(() => {
    return (breadth?.file_matrix ?? []).filter((file) => {
      return !search || file.source_path.toLowerCase().includes(search.toLowerCase())
    })
  }, [breadth?.file_matrix, search])

  const lineFiles = useMemo(() => {
    return (lines?.files ?? []).filter((file) => {
      return !search || file.path.toLowerCase().includes(search.toLowerCase())
    })
  }, [lines?.files, search])

  const summary = lines?.totals
  const utJobCount = breadth?.summary.by_test_type?.ut ?? jobs.length
  const status = lines?.status ?? 'unknown'

  const moduleOverview = useMemo(() => {
    const raw = lines?.by_module ?? []
    const enriched = raw.map((item) => ({
      ...item,
      missing: Math.max(0, item.statements - item.covered),
    }))
    const criticalCount = enriched.filter((item) => item.percent < 50).length
    const warningCount = enriched.filter((item) => item.percent >= 50 && item.percent < 80).length
    const healthyCount = enriched.filter((item) => item.percent >= 80).length
    const totalMissing = enriched.reduce((sum, item) => sum + item.missing, 0)

    const lowestModules = [...enriched]
      .sort((a, b) => a.percent - b.percent || b.missing - a.missing)
      .slice(0, 8)

    const topDebtModules = [...enriched]
      .filter((item) => item.missing > 0)
      .sort((a, b) => b.missing - a.missing || a.percent - b.percent)
      .slice(0, 8)

    const topDebtSum = topDebtModules.reduce((sum, item) => sum + item.missing, 0)
    const topDebtShare = totalMissing > 0 ? Math.round((topDebtSum / totalMissing) * 1000) / 10 : 0

    return {
      rows: enriched,
      criticalCount,
      warningCount,
      healthyCount,
      totalMissing,
      lowestModules,
      topDebtModules,
      topDebtShare,
    }
  }, [lines?.by_module])

  const debtChartOption = useMemo<EChartsOption>(() => {
    const rows = moduleOverview.topDebtModules
    const totalMissing = moduleOverview.totalMissing || 1
    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        extraCssText: `border-radius: 10px; box-shadow: ${palette.isDark ? '0 10px 28px rgba(0,0,0,0.45)' : '0 10px 28px rgba(18,35,63,0.12)'};`,
        formatter: (raw: unknown) => {
          const list = Array.isArray(raw) ? raw : [raw]
          const first = list[0] as { dataIndex?: number } | undefined
          const item = first?.dataIndex !== undefined ? rows[first.dataIndex] : undefined
          if (!item) return ''
          const debtShare = ((item.missing / totalMissing) * 100).toFixed(1)
          const pctColor =
            item.percent >= 80
              ? palette.successInk
              : item.percent >= 50
                ? palette.warningInk
                : palette.dangerInk
          return [
            `<div style="font-weight:600;margin-bottom:4px;color:${palette.text}">${escapeHtml(item.module)}</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}">未覆盖行：<strong style="color:${palette.text}">${item.missing.toLocaleString()}</strong>（占总债务 ${debtShare}%）</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}">已覆盖 / 语句：${item.covered.toLocaleString()} / ${item.statements.toLocaleString()}（${item.files} 文件）</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${pctColor};font-weight:600;margin-top:2px">行覆盖率：${item.percent.toFixed(1)}%</div>`,
          ].join('')
        },
      },
      grid: {
        top: 8,
        left: 8,
        right: 98,
        bottom: 18,
        containLabel: true,
      },
      xAxis: {
        type: 'value',
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
        axisLabel: { color: palette.textTertiary, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rows.map((row) => row.module),
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 12,
          width: 150,
          overflow: 'truncate',
        },
      },
      series: [
        {
          name: '未覆盖行',
          type: 'bar',
          barMaxWidth: 14,
          itemStyle: { borderRadius: [0, 3, 3, 0] },
          label: {
            show: true,
            position: 'right',
            distance: 6,
            color: palette.textSecondary,
            fontSize: 11,
            formatter: (raw: unknown) => {
              const idx = (raw as { dataIndex?: number }).dataIndex
              const item = idx !== undefined ? rows[idx] : undefined
              return item ? `${item.missing.toLocaleString()} 行 (${item.percent.toFixed(0)}%)` : ''
            },
          },
          data: rows.map((row) => ({
            value: row.missing,
            itemStyle: {
              color:
                row.percent >= 80
                  ? palette.success
                  : row.percent >= 50
                    ? palette.warning
                    : palette.danger,
            },
          })),
        },
      ],
    }
  }, [moduleOverview.topDebtModules, moduleOverview.totalMissing, palette])

  const debtChartHeight = Math.max(210, moduleOverview.topDebtModules.length * 34 + 34)

  const jobColumns = [
    { title: '测试路径', dataIndex: 'test_path', key: 'test_path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '硬件', dataIndex: 'hardware', key: 'hardware', width: 80, render: (value: string) => <Tag>{value}</Tag> },
    { title: '卡数', dataIndex: 'card_count', key: 'card_count', width: 70, align: 'right' as const },
    { title: '覆盖文件', dataIndex: 'source_files_covered', key: 'source_files_covered', width: 90, align: 'right' as const },
    { title: '执行次数', dataIndex: 'covdata_count', key: 'covdata_count', width: 90, align: 'right' as const },
    { title: 'arcs', dataIndex: 'arcs', key: 'arcs', width: 100, align: 'right' as const, render: (value: number) => value.toLocaleString() },
    { title: '生成时间', dataIndex: 'latest_when', key: 'latest_when', width: 180, render: (value: string | null) => value || '—' },
  ]

  const fileMatrixColumns = [
    { title: '源码文件', dataIndex: 'source_path', key: 'source_path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '模块', dataIndex: 'module', key: 'module', width: 180, ellipsis: true },
    { title: '被覆盖作业数', dataIndex: 'covered_by_jobs', key: 'covered_by_jobs', width: 120, align: 'right' as const },
    {
      title: '覆盖硬件',
      dataIndex: 'covered_by_hardware',
      key: 'covered_by_hardware',
      width: 160,
      render: (values: string[]) => <Space size={[4, 4]} wrap>{values.map((value) => <Tag key={value}>{value}</Tag>)}</Space>,
    },
  ]

  const lineColumns = [
    { title: '文件', dataIndex: 'path', key: 'path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '模块', dataIndex: 'module', key: 'module', width: 180, ellipsis: true },
    { title: '语句', dataIndex: 'statements', key: 'statements', width: 80, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    { title: '已覆盖', dataIndex: 'covered', key: 'covered', width: 80, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    { title: '未覆盖', dataIndex: 'missing', key: 'missing', width: 80, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    {
      title: '覆盖率（50% / 80% 门禁）',
      dataIndex: 'percent_covered',
      key: 'percent_covered',
      width: 210,
      render: (value: number, row: { path: string }) => renderCoverageBullet(value, row.path),
    },
  ]

  const moduleColumns = [
    { title: '模块', dataIndex: 'module', key: 'module', width: 220, fixed: 'left' as const, ellipsis: true },
    { title: '文件数', dataIndex: 'files', key: 'files', width: 80, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    { title: '语句', dataIndex: 'statements', key: 'statements', width: 85, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    { title: '已覆盖', dataIndex: 'covered', key: 'covered', width: 85, align: 'right' as const, render: (v: number) => v.toLocaleString() },
    {
      title: '未覆盖',
      dataIndex: 'missing',
      key: 'missing',
      width: 85,
      align: 'right' as const,
      render: (value: number, row: { percent: number }) => (
        <span
          style={{
            fontVariantNumeric: 'tabular-nums',
            color: value > 0 && row.percent < 50 ? 'var(--danger-ink, var(--status-danger))' : 'var(--text-secondary)',
            fontWeight: value > 0 && row.percent < 50 ? 600 : 400,
          }}
        >
          {value.toLocaleString()}
        </span>
      ),
    },
    {
      title: '覆盖率（50% / 80% 门禁）',
      dataIndex: 'percent',
      key: 'percent',
      width: 220,
      render: (value: number, row: { module: string }) => renderCoverageBullet(value, row.module),
    },
  ]

  const kpiInitialLoading = (linesLoading && !lines) && (breadthLoading && !breadth)
  const kpiFetching = linesFetching || breadthFetching

  return (
    <div className="ws-stack">
      <div className="ws-command-bar ws-command-bar--subtle">
        <div className="ws-command-bar__start">
          <Input.Search placeholder="搜索 UT 路径或源码文件" allowClear style={{ width: 280 }} onChange={(event) => setSearch(event.target.value)} />
          <Select
            placeholder="硬件"
            allowClear
            style={{ width: 120 }}
            value={hardware}
            onChange={setHardware}
            options={['A2', 'A3', '310P', 'A5'].map((value) => ({ label: value, value }))}
          />
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            最近同步：{syncStatus?.last_check_at ? new Date(syncStatus.last_check_at).toLocaleString() : '—'}
          </Text>
        </div>
      </div>

      {status === 'partial' && lines?.warning && (
        <Alert type="warning" showIcon message="覆盖率为近似值" description={lines.warning} />
      )}
      {status === 'failed' && (
        <Alert type="error" showIcon message="UT 覆盖率同步失败" description={lines?.warning || '请先执行覆盖率同步'} />
      )}

      {kpiInitialLoading ? (
        <section className="ws-section-card">
          <LoadingState layout="section" label="正在加载 UT 覆盖率" />
        </section>
      ) : (
        <div className="ws-kpi-band ws-kpi-band--cols-5" aria-busy={kpiFetching}>
          {kpiFetching && <RefreshProgress label="正在刷新 UT 覆盖率" />}
          <div className="ws-kpi-item">
            <span className="ws-kpi-label">UT 行覆盖率</span>
            <span className="ws-kpi-value" style={{ color: coverageFillColor(summary?.percent_covered ?? 0) }}>
              {(summary?.percent_covered ?? 0).toFixed(1)}
              <span style={{ fontSize: '0.7em', color: 'var(--text-tertiary)', marginInlineStart: 2 }}>%</span>
            </span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">语句总数</span>
            <span className="ws-kpi-value">{(summary?.num_statements ?? 0).toLocaleString()}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">已覆盖行</span>
            <span className="ws-kpi-value">{(summary?.covered_lines ?? 0).toLocaleString()}</span>
          </div>
          <div className={`ws-kpi-item ${(summary?.missing_lines ?? 0) > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}>
            <span className="ws-kpi-label">未覆盖行</span>
            <span className="ws-kpi-value">{(summary?.missing_lines ?? 0).toLocaleString()}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">UT 作业</span>
            <span className="ws-kpi-value">{utJobCount.toLocaleString()}</span>
          </div>
        </div>
      )}

      {moduleOverview.rows.length > 0 && (
        <div className="ws-bento-2col ws-bento-align-start">
          <section className="ws-section-card" aria-busy={linesFetching}>
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">低覆盖模块门禁</h3>
                <p className="ws-section-subtitle">
                  按行覆盖率升序展示前 {moduleOverview.lowestModules.length} 个模块（刻度 50% / 80%）
                </p>
              </div>
              <div className="ws-section-actions">
                <Space size={4} wrap>
                  {moduleOverview.criticalCount > 0 && (
                    <Tag color="error" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
                      &lt;50% · {moduleOverview.criticalCount}
                    </Tag>
                  )}
                  {moduleOverview.warningCount > 0 && (
                    <Tag color="warning" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
                      50–80% · {moduleOverview.warningCount}
                    </Tag>
                  )}
                  {moduleOverview.healthyCount > 0 && (
                    <Tag color="success" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
                      ≥80% · {moduleOverview.healthyCount}
                    </Tag>
                  )}
                </Space>
              </div>
            </div>
            <div className="ws-section-body">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {moduleOverview.lowestModules.map((mod) => (
                  <div key={mod.module} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <span
                        title={mod.module}
                        style={{
                          fontWeight: 500,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          minWidth: 0,
                        }}
                      >
                        {mod.module}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 8, flex: 'none' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                          未覆盖 {mod.missing.toLocaleString()} 行
                        </span>
                        <span style={{ fontWeight: 600, minWidth: 42, textAlign: 'right', color: coverageInkColor(mod.percent) }}>
                          {mod.percent.toFixed(1)}%
                        </span>
                      </span>
                    </div>
                    <BulletTrack
                      value={Number(mod.percent.toFixed(1))}
                      max={100}
                      target={80}
                      ticks={[50, 80]}
                      tone={coverageTone(mod.percent)}
                      height={8}
                      ariaLabel={`${mod.module} 覆盖率 ${mod.percent.toFixed(1)}%，未覆盖 ${mod.missing} 行`}
                    />
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="ws-section-card" aria-busy={linesFetching}>
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h3 className="ws-section-title">未覆盖行数债务排行</h3>
                <p className="ws-section-subtitle">
                  按未覆盖语句数降序聚焦最大补测缺口，颜色按覆盖率档位着色
                </p>
              </div>
              {moduleOverview.topDebtModules.length > 0 && (
                <div className="ws-section-actions">
                  <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                    前 {moduleOverview.topDebtModules.length} 占总债务 {moduleOverview.topDebtShare}%
                  </Text>
                </div>
              )}
            </div>
            <div className="ws-section-body">
              {moduleOverview.topDebtModules.length > 0 ? (
                <EChartBox
                  option={debtChartOption}
                  height={debtChartHeight}
                  ariaLabel="各模块未覆盖语句数债务水平排行图"
                />
              ) : (
                <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无未覆盖行数债务" />
              )}
            </div>
          </section>
        </div>
      )}

      <section className="ws-section-card ws-section-card--flush" aria-busy={linesFetching}>
        {linesFetching && !linesLoading && <RefreshProgress label="正在刷新按模块汇总" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">按模块汇总</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {linesLoading && !lines ? (
            <LoadingState layout="section" label="正在加载模块覆盖率" />
          ) : moduleOverview.rows.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="按模块汇总表格">
              <Table dataSource={moduleOverview.rows} rowKey="module" columns={moduleColumns} size="small" pagination={false} scroll={{ x: 880 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无模块覆盖率数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={linesFetching}>
        {linesFetching && !linesLoading && <RefreshProgress label="正在刷新 UT 文件覆盖率" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">UT 文件覆盖率</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {linesLoading && !lines ? (
            <LoadingState layout="section" label="正在加载 UT 文件覆盖率" />
          ) : lineFiles.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="UT 文件覆盖率表格">
              <Table dataSource={lineFiles} rowKey="path" columns={lineColumns} size="small" pagination={{ pageSize: 20, showTotal: (total) => `共 ${total} 个文件` }} scroll={{ x: 1000 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 UT 行覆盖率数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={breadthFetching}>
        {breadthFetching && !breadthLoading && <RefreshProgress label="正在刷新 UT 覆盖广度" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">UT 覆盖广度</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {breadthLoading && !breadth ? (
            <LoadingState layout="section" label="正在加载 UT 覆盖广度" />
          ) : jobs.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="UT 覆盖广度表格">
              <Table dataSource={jobs} rowKey={(row: CoverageJob) => `${row.job_dir}-${row.hardware}`} columns={jobColumns} size="small" pagination={{ pageSize: 15, showTotal: (total) => `共 ${total} 个作业` }} scroll={{ x: 1100 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 UT 覆盖作业数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={breadthFetching}>
        {breadthFetching && !breadthLoading && <RefreshProgress label="正在刷新源码反向矩阵" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">源码反向矩阵</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {breadthLoading && !breadth ? (
            <LoadingState layout="section" label="正在加载源码反向矩阵" />
          ) : fileMatrix.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="源码反向矩阵表格">
              <Table dataSource={fileMatrix} rowKey={(row: CoverageFileMatrixItem) => row.source_path} columns={fileMatrixColumns} size="small" pagination={{ pageSize: 15, showTotal: (total) => `共 ${total} 个文件` }} scroll={{ x: 900 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无覆盖源码文件" />
          )}
        </div>
      </section>
    </div>
  )
}
