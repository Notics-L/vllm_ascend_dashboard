import { useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts'
import {
  Button, Empty, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip, message,
} from 'antd'
import {
  ArrowUpOutlined,
  ArrowDownOutlined,
  ClearOutlined,
  FileTextOutlined,
  GithubOutlined,
  DeleteOutlined,
  MinusOutlined,
  SelectOutlined,
  StarOutlined,
} from '@ant-design/icons'
import {
  listWorkflows, getComparison, fmtDuration,
  type Workflow, type WorkflowComparison,
} from '../../services/releaseManagement'
import { useChartPalette } from '../../utils/chartPalette'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'

const { Option } = Select

type ComparePreset = {
  id: string
  name: string
  workflowIds: number[]
  daysBack: number
}

const PRESET_STORAGE_KEY = 'release_compare_presets'

function workflowPathBase(path: string): string {
  const base = path.split('/').pop() || path
  return base.replace(/\.ya?ml$/i, '')
}

function workflowLabel(w: Workflow): string {
  return `${w.workflow_name} · ${w.repo_name}/${workflowPathBase(w.workflow_path)}`
}

function loadPresets(): ComparePreset[] {
  try {
    const raw = localStorage.getItem(PRESET_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((p) => p && typeof p.name === 'string' && Array.isArray(p.workflowIds)) : []
  } catch {
    return []
  }
}

function EChartBox({ option, height = 300 }: { option: echarts.EChartsOption; height?: number }) {
  const domRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)

  useEffect(() => {
    if (!domRef.current) return
    chartRef.current?.dispose()
    chartRef.current = echarts.init(domRef.current)
    if (chartRef.current && option) {
      chartRef.current.setOption(option)
    }

    const chart = chartRef.current
    const resize = () => chart?.resize()

    // Delayed resize for Modal/Tab animation
    const timers = [0, 100, 200, 300, 400].map((t) => window.setTimeout(resize, t))
    const rafId = requestAnimationFrame(() => requestAnimationFrame(resize))

    const onResize = resize
    window.addEventListener('resize', onResize)

    let observer: ResizeObserver | null = null
    try {
      observer = new ResizeObserver(resize)
      observer.observe(domRef.current!)
    } catch { /* not available */ }

    return () => {
      timers.forEach(clearTimeout)
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      observer?.disconnect()
      chart?.dispose()
      chartRef.current = null
    }
  }, [option])

  return <div ref={domRef} style={{ width: '100%', height }} />
}

export default function ComparisonTab() {
  const palette = useChartPalette()
  const chartColors = palette.series
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [daysBack, setDaysBack] = useState(30)
  const [loading, setLoading] = useState(false)
  const [comparison, setComparison] = useState<WorkflowComparison[]>([])
  const [presets, setPresets] = useState<ComparePreset[]>(() => loadPresets())
  const [activePresetId, setActivePresetId] = useState<string | undefined>()
  const [presetName, setPresetName] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [draftIds, setDraftIds] = useState<number[]>([])
  const [pickerSearch, setPickerSearch] = useState('')

  useEffect(() => {
    listWorkflows(false).then((w) => setWorkflows(w)).catch(() => {})
  }, [])

  useEffect(() => {
    if (selectedIds.length < 2) {
      setComparison([])
      return
    }
    setLoading(true)
    getComparison(selectedIds, daysBack)
      .then((r) => setComparison(r.comparisons))
      .catch(() => setComparison([]))
      .finally(() => setLoading(false))
  }, [selectedIds, daysBack])

  const persistPresets = (next: ComparePreset[]) => {
    setPresets(next)
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(next))
    } catch { /* 忽略存储失败 */ }
  }

  const pickerWorkflows = useMemo(() => {
    const kw = pickerSearch.trim().toLowerCase()
    if (!kw) return workflows
    return workflows.filter((w) =>
      `${w.workflow_name} ${w.repo_owner}/${w.repo_name} ${w.workflow_path} #${w.workflow_id}`.toLowerCase().includes(kw),
    )
  }, [workflows, pickerSearch])

  const openPicker = () => {
    setDraftIds(selectedIds)
    setPickerSearch('')
    setPresetName('')
    setActivePresetId(undefined)
    setPickerOpen(true)
  }

  const confirmPicker = () => {
    if (draftIds.length < 2) {
      message.warning('请至少选择 2 个工作流')
      return
    }
    setSelectedIds(draftIds)
    setPickerOpen(false)
  }

  const handleClearSelection = () => {
    setSelectedIds([])
    setActivePresetId(undefined)
  }

  const handleSavePreset = () => {
    if (draftIds.length < 2) {
      message.warning('请先选择至少 2 个工作流')
      return
    }
    const name = presetName.trim()
    if (!name) {
      message.warning('请输入组合名称')
      return
    }
    const existing = presets.find((p) => p.name === name)
    const preset: ComparePreset = {
      id: existing?.id ?? `${Date.now()}`,
      name,
      workflowIds: [...draftIds],
      daysBack,
    }
    persistPresets(existing ? presets.map((p) => (p.id === preset.id ? preset : p)) : [...presets, preset])
    setActivePresetId(preset.id)
    message.success(existing ? '常用组合已更新' : '常用组合已保存')
  }

  const handleApplyPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id)
    if (!preset) return
    const validIds = preset.workflowIds.filter((wid) => workflows.some((w) => w.id === wid))
    setDraftIds(validIds)
    setDaysBack(preset.daysBack || 30)
    setActivePresetId(preset.id)
    if (validIds.length !== preset.workflowIds.length) {
      message.warning(`该组合有 ${preset.workflowIds.length - validIds.length} 个工作流已不存在，已自动忽略`)
    }
  }

  const handleDeletePreset = () => {
    if (!activePresetId) return
    persistPresets(presets.filter((p) => p.id !== activePresetId))
    setActivePresetId(undefined)
    message.success('常用组合已删除')
  }

  const workflowMap = useMemo(() => new Map(workflows.map((w) => [w.id, w])), [workflows])

  const comparisonLabel = (wid: number, fallback: string) => {
    const w = workflowMap.get(wid)
    return w ? workflowLabel(w) : fallback
  }

  const bestIn = useMemo(() => {
    if (comparison.length < 2) return {}
    const metrics: Record<string, { key: keyof typeof comparison[0]['stats']; lowerIsBetter: boolean }> = {
      success_rate: { key: 'success_rate', lowerIsBetter: false },
      avg_exec: { key: 'avg_exec', lowerIsBetter: true },
      avg_wait: { key: 'avg_wait', lowerIsBetter: true },
      cv_exec: { key: 'cv_exec', lowerIsBetter: true },
    }
    const result: Record<string, number[]> = {}
    for (const [label, { key, lowerIsBetter }] of Object.entries(metrics)) {
      const bestWfId = comparison.reduce((bestId, c) => {
        const bestVal = comparison.find((x) => x.workflow_id === bestId)?.stats[key as keyof typeof comparison[0]['stats']]
        const curVal = c.stats[key as keyof typeof comparison[0]['stats']]
        if (bestVal === undefined || bestVal === null) return c.workflow_id
        if (curVal === undefined || curVal === null) return bestId
        return (lowerIsBetter ? curVal < bestVal : curVal > bestVal) ? c.workflow_id : bestId
      }, comparison[0].workflow_id)
      result[label] = [bestWfId]
    }
    return result
  }, [comparison])

  const renderIndicator = (value: number | null, unit: string, isHigh: boolean, wfId: number, metric: string) => {
    const isBest = bestIn[metric]?.includes(wfId)
    return (
      <span style={{ fontWeight: 700, fontSize: 20, color: isHigh ? 'var(--status-success)' : 'var(--brand-text, var(--brand-700))', fontVariantNumeric: 'tabular-nums' }}>
        {value ?? '-'}{unit}
        {isBest && <Tag color="success" style={{ marginLeft: 4, fontSize: 10 }}>最优</Tag>}
      </span>
    )
  }

  if (workflows.length === 0) {
    return (
      <section className="ws-section-card">
        <LoadingState label="正在加载工作流列表…" layout="section" />
      </section>
    )
  }

  const baseTooltip = {
    trigger: 'axis' as const,
    backgroundColor: palette.tooltipBg,
    borderColor: palette.tooltipBorder,
    textStyle: { color: palette.text },
  }
  const baseXAxis = {
    axisLine: { lineStyle: { color: palette.axis } },
    axisTick: { show: false },
    axisLabel: { color: palette.textTertiary },
  }
  const baseYAxis = {
    nameTextStyle: { color: palette.textTertiary },
    axisLabel: { color: palette.textTertiary },
    splitLine: { lineStyle: { color: palette.grid, type: 'dashed' as const } },
  }

  return (
    <div className="ws-stack">
      <section className="ws-section-card" aria-label="对比工作流筛选">
        <div className="ws-section-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <Space size={8}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>对比工作流</span>
              <Tag color={selectedIds.length >= 2 ? 'processing' : 'default'} style={{ marginInlineEnd: 0 }}>
                {selectedIds.length} 个
              </Tag>
            </Space>
            <Space size={8} wrap>
              <span style={{ color: 'var(--text-secondary)' }}>天数</span>
              <Select value={daysBack} onChange={setDaysBack} style={{ width: 96 }}>
                <Option value={7}>7 天</Option>
                <Option value={14}>14 天</Option>
                <Option value={30}>30 天</Option>
                <Option value={60}>60 天</Option>
                <Option value={90}>90 天</Option>
              </Select>
              <Button type="primary" icon={<SelectOutlined />} onClick={openPicker}>
                选择工作流
              </Button>
              <Button icon={<ClearOutlined />} disabled={selectedIds.length === 0} onClick={handleClearSelection}>
                清空
              </Button>
            </Space>
          </div>
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--hairline, var(--border-subtle))' }}>
            {selectedIds.length > 0 ? (
              <Space wrap size={[6, 6]}>
                {selectedIds.map((id) => {
                  const w = workflowMap.get(id)
                  const full = w ? workflowLabel(w) : `#${id}`
                  return (
                    <Tooltip key={id} title={full}>
                      <Tag
                        closable
                        color="blue"
                        style={{ marginInlineEnd: 0, paddingInline: 8, maxWidth: 300, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        onClose={() => setSelectedIds((prev) => prev.filter((x) => x !== id))}
                      >
                        <span style={{ fontWeight: 500 }}>{w ? w.workflow_name : `#${id}`}</span>
                        {w && (
                          <span style={{ marginLeft: 6, color: 'inherit', opacity: 0.75, fontSize: 11 }}>
                            {workflowPathBase(w.workflow_path)}
                          </span>
                        )}
                      </Tag>
                    </Tooltip>
                  )
                })}
              </Space>
            ) : (
              <span style={{ color: 'var(--text-tertiary)' }}>暂未选择对比工作流，点击右上角「选择工作流」添加（至少 2 个）</span>
            )}
          </div>
        </div>
      </section>

      <Modal
        title="选择对比工作流"
        open={pickerOpen}
        onCancel={() => setPickerOpen(false)}
        onOk={confirmPicker}
        okText={`确定（已选 ${draftIds.length}）`}
        okButtonProps={{ disabled: draftIds.length < 2 }}
        cancelText="取消"
        width="92vw"
        style={{ maxWidth: 1400, top: 24 }}
        destroyOnHidden
      >
        <Space wrap style={{ marginBottom: 12 }}>
          <Input
            allowClear
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            placeholder="搜索名称 / 仓库 / 路径"
            style={{ width: 280 }}
          />
          <Select
            allowClear
            value={activePresetId}
            onChange={(v) => { if (v) handleApplyPreset(v); else setActivePresetId(undefined) }}
            placeholder="加载常用组合"
            style={{ width: 260 }}
            options={presets.map((p) => ({
              value: p.id,
              label: `${p.name}（${p.workflowIds.length} 个 · ${p.daysBack} 天）`,
            }))}
          />
          <Popconfirm title="删除该常用组合？" okText="删除" cancelText="取消" onConfirm={handleDeletePreset} disabled={!activePresetId}>
            <Button danger icon={<DeleteOutlined />} disabled={!activePresetId}>删除组合</Button>
          </Popconfirm>
          <Tag color={draftIds.length >= 2 ? 'blue' : 'default'} style={{ marginInlineEnd: 0 }}>已选 {draftIds.length} 个</Tag>
        </Space>
        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="可选对比工作流表">
          <Table
            dataSource={pickerWorkflows}
            rowKey="id"
            size="small"
            tableLayout="auto"
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 8, showTotal: (t) => `共 ${t} 个工作流` }}
            rowSelection={{ selectedRowKeys: draftIds, preserveSelectedRowKeys: true, onChange: (keys) => setDraftIds(keys.map(Number)) }}
            columns={[
              {
                title: '工作流',
                width: 280,
                render: (_: unknown, w: Workflow) => (
                  <Space size={8}>
                    <span style={{
                      display: 'inline-flex', width: 26, height: 26, borderRadius: 6,
                      alignItems: 'center', justifyContent: 'center',
                      background: 'color-mix(in srgb, var(--brand-600) 12%, transparent)',
                    }}>
                      <FileTextOutlined style={{ color: 'var(--brand-text, var(--brand-700))' }} />
                    </span>
                    <span style={{ fontWeight: 600 }}>{w.workflow_name}</span>
                    {!w.enabled && <Tag style={{ marginInlineEnd: 0 }}>停用</Tag>}
                  </Space>
                ),
              },
              {
                title: '仓库',
                width: 240,
                render: (_: unknown, w: Workflow) => (
                  <Tag icon={<GithubOutlined />} style={{ marginInlineEnd: 0 }}>
                    {w.repo_owner}/{w.repo_name}
                  </Tag>
                ),
              },
              {
                title: 'Workflow 路径',
                render: (_: unknown, w: Workflow) => (
                  <Tag
                    color="geekblue"
                    style={{
                      marginInlineEnd: 0, whiteSpace: 'normal', wordBreak: 'break-all',
                      fontFamily: 'var(--font-mono)', fontSize: 12,
                    }}
                  >
                    {w.workflow_path}
                  </Tag>
                ),
              },
              {
                title: 'ID',
                width: 140,
                render: (_: unknown, w: Workflow) => (
                  <Tag color="purple" style={{ marginInlineEnd: 0, fontFamily: 'var(--font-mono)' }}>
                    #{w.workflow_id}
                  </Tag>
                ),
              },
            ]}
          />
        </div>
        <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--hairline, var(--border-subtle))' }}>
          <Space wrap>
            <span style={{ color: 'var(--text-secondary)' }}>保存当前选择为常用组合：</span>
            <Input
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onPressEnter={handleSavePreset}
              placeholder="例如：A2/A3/A5/310P/A3-560T"
              maxLength={30}
              style={{ width: 260 }}
            />
            <Button icon={<StarOutlined />} onClick={handleSavePreset}>保存</Button>
            <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>按当前 {daysBack} 天保存，同名组合会覆盖</span>
          </Space>
        </div>
      </Modal>

      {selectedIds.length < 2 && (
        <section className="ws-section-card">
          <div className="ws-empty-state">
            <Empty
              description="请至少选择 2 个工作流进行对比"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        </section>
      )}

      {selectedIds.length >= 2 && loading && comparison.length < 2 && (
        <section className="ws-section-card">
          <LoadingState label="正在加载对比数据…" layout="section" />
        </section>
      )}

      {comparison.length >= 2 && (
        <div className="ws-stack" style={{ position: 'relative' }} aria-busy={loading}>
          {loading && <RefreshProgress label="正在刷新对比数据" />}

          {/* 统计对比带 — 单一 L1 面板内 hairline 分列 */}
          <section className="ws-kpi-band release-compare-band" aria-label="工作流对比指标">
            {comparison.map((c, idx) => (
              <div key={c.workflow_id} className="ws-kpi-item release-compare-col">
                <div className="release-compare-col__title">
                  <span
                    className="release-compare-col__dot"
                    style={{ background: chartColors[idx % chartColors.length] }}
                  />
                  <span>{comparisonLabel(c.workflow_id, c.workflow_name)}</span>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>总运行次数</div>
                  <div style={{ fontSize: 28, fontWeight: 700, color: chartColors[idx % chartColors.length], fontVariantNumeric: 'tabular-nums' }}>
                    {c.stats.total}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>成功率</div>
                  {renderIndicator(c.stats.success_rate, '%', c.stats.success_rate >= 80, c.workflow_id, 'success_rate')}
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>平均执行耗时</div>
                  {renderIndicator(c.stats.avg_exec, '', false, c.workflow_id, 'avg_exec')}
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    {fmtDuration(c.stats.avg_exec)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>平均排队耗时</div>
                  {renderIndicator(c.stats.avg_wait, '', false, c.workflow_id, 'avg_wait')}
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    {fmtDuration(c.stats.avg_wait)}
                  </div>
                </div>
              </div>
            ))}
          </section>

          {/* 共享图表 — 成功率与执行耗时 */}
          <section className="ws-bento-2col" aria-label="成功率与执行耗时对比">
            <div className="ws-section-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">成功率对比</h2>
                </div>
              </div>
              <div className="ws-section-body">
                <EChartBox height={280} option={{
                  tooltip: baseTooltip,
                  grid: { left: 50, right: 20, top: 24, bottom: 30 },
                  xAxis: {
                    type: 'category',
                    ...baseXAxis,
                    data: comparison.map((c) => { const n = comparisonLabel(c.workflow_id, c.workflow_name); return n.length > 20 ? n.slice(0, 18) + '...' : n }),
                  },
                  yAxis: { type: 'value', name: '%', max: 100, ...baseYAxis },
                  series: [{
                    type: 'bar',
                    data: comparison.map((c, i) => ({
                      value: c.stats.success_rate,
                      itemStyle: { color: chartColors[i % chartColors.length], borderRadius: [4, 4, 0, 0] },
                    })),
                    label: { show: true, position: 'top', color: palette.textSecondary, formatter: (p) => `${p.value}%` },
                  }],
                }} />
              </div>
            </div>
            <div className="ws-section-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">执行耗时对比（秒）</h2>
                </div>
              </div>
              <div className="ws-section-body">
                <EChartBox height={280} option={{
                  tooltip: {
                    ...baseTooltip,
                    formatter: (params) => { const p = Array.isArray(params) ? params[0] : params; return `${p.name}\n平均 ${fmtDuration(Number(p.value))}` },
                  },
                  grid: { left: 60, right: 20, top: 24, bottom: 60 },
                  xAxis: {
                    type: 'category',
                    ...baseXAxis,
                    data: comparison.map((c) => { const n = comparisonLabel(c.workflow_id, c.workflow_name); return n.length > 15 ? n.slice(0, 13) + '...' : n }),
                    axisLabel: { color: palette.textTertiary, rotate: 30 },
                  },
                  yAxis: { type: 'value', name: '秒', ...baseYAxis },
                  series: [{
                    type: 'bar',
                    data: comparison.map((c, i) => ({
                      value: c.stats.avg_exec,
                      itemStyle: { color: chartColors[i % chartColors.length], borderRadius: [4, 4, 0, 0] },
                    })),
                    label: { show: true, position: 'top', color: palette.textSecondary, formatter: (p) => fmtDuration(Number(p.value)) },
                  }],
                }} />
              </div>
            </div>
          </section>

          {/* 共享图表 — 耗时波动 vs 构建次数 */}
          <section className="ws-bento-2col" aria-label="耗时波动与构建次数对比">
            <div className="ws-section-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">耗时波动系数对比（CV%）</h2>
                </div>
              </div>
              <div className="ws-section-body">
                <EChartBox height={280} option={{
                  tooltip: baseTooltip,
                  grid: { left: 50, right: 20, top: 24, bottom: 30 },
                  xAxis: {
                    type: 'category',
                    ...baseXAxis,
                    data: comparison.map((c) => { const n = comparisonLabel(c.workflow_id, c.workflow_name); return n.length > 15 ? n.slice(0, 13) + '...' : n }),
                  },
                  yAxis: { type: 'value', name: '%', ...baseYAxis },
                  series: [{
                    type: 'bar',
                    data: comparison.map((c, _i) => ({
                      value: c.stats.cv_exec,
                      itemStyle: {
                        color: c.stats.cv_exec > 50 ? palette.danger : c.stats.cv_exec > 30 ? palette.warning : palette.success,
                        borderRadius: [4, 4, 0, 0],
                      },
                    })),
                    label: { show: true, position: 'top', color: palette.textSecondary, formatter: (p) => `${p.value}%` },
                  }],
                }} />
              </div>
            </div>
            <div className="ws-section-card">
              <div className="ws-section-header">
                <div className="ws-section-header__copy">
                  <h2 className="ws-section-title">构建次数对比</h2>
                </div>
              </div>
              <div className="ws-section-body">
                <EChartBox height={280} option={{
                  tooltip: baseTooltip,
                  grid: { left: 50, right: 20, top: 32, bottom: 30 },
                  xAxis: {
                    type: 'category',
                    ...baseXAxis,
                    data: comparison.map((c) => { const n = comparisonLabel(c.workflow_id, c.workflow_name); return n.length > 15 ? n.slice(0, 13) + '...' : n }),
                  },
                  yAxis: { type: 'value', name: '次数', ...baseYAxis },
                  series: [
                    { name: '成功', type: 'bar', stack: 't', data: comparison.map((c) => c.stats.successful), itemStyle: { color: palette.success } },
                    { name: '失败', type: 'bar', stack: 't', data: comparison.map((c) => c.stats.failed), itemStyle: { color: palette.danger } },
                    { name: '取消', type: 'bar', stack: 't', data: comparison.map((c) => c.stats.cancelled), itemStyle: { color: palette.neutral } },
                  ],
                  legend: { data: ['成功', '失败', '取消'], top: 0, textStyle: { color: palette.textSecondary } },
                }} />
              </div>
            </div>
          </section>

          {/* 详细数据表格 */}
          <section className="ws-section-card ws-section-card--flush release-table-card" aria-label="详细对比数据">
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">详细对比数据</h2>
              </div>
            </div>
            <div className="ws-section-body">
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="工作流详细对比表">
                <Table
                  dataSource={comparison.map((c) => ({ ...c.stats, workflow_id: c.workflow_id, workflow_name: c.workflow_name }))}
                  rowKey="workflow_id"
                  size="small"
                  scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total: number) => `共 ${total} 条` }}
                  columns={[
                    {
                      title: '工作流',
                      dataIndex: 'workflow_name',
                      width: 320,
                      fixed: 'left' as const,
                      render: (v: string, r: WorkflowComparison['stats'] & { workflow_id: number; workflow_name: string }) => comparisonLabel(r.workflow_id, v),
                    },
                    {
                      title: '总次数', dataIndex: 'total', width: 80, align: 'right' as const,
                      sorter: (a, b) => a.total - b.total,
                      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
                    },
                    { title: '成功', dataIndex: 'successful', width: 80, align: 'right' as const, render: (v: number) => <Tag color="success" style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</Tag> },
                    { title: '失败', dataIndex: 'failed', width: 80, align: 'right' as const, render: (v: number) => <Tag color="error" style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</Tag> },
                    { title: '取消', dataIndex: 'cancelled', width: 80, align: 'right' as const, render: (v: number) => <Tag color="default" style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</Tag> },
                    {
                      title: '成功率', dataIndex: 'success_rate', width: 100, align: 'right' as const,
                      sorter: (a, b) => a.success_rate - b.success_rate,
                      render: (v: number) => {
                        const icon = v >= 90 ? <ArrowUpOutlined /> : v >= 70 ? <MinusOutlined /> : <ArrowDownOutlined />
                        const color = v >= 90 ? 'var(--status-success)' : v >= 70 ? 'var(--status-warning)' : 'var(--status-danger)'
                        return <span style={{ color, fontVariantNumeric: 'tabular-nums' }}>{icon} {v}%</span>
                      },
                    },
                    { title: '平均执行', dataIndex: 'avg_exec', width: 100, align: 'right' as const, sorter: (a, b) => a.avg_exec - b.avg_exec, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
                    { title: '最短执行', dataIndex: 'min_exec', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
                    { title: '最长执行', dataIndex: 'max_exec', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
                    { title: '波动系数', dataIndex: 'cv_exec', width: 100, align: 'right' as const, sorter: (a, b) => a.cv_exec - b.cv_exec, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}%</span> },
                    { title: '平均排队', dataIndex: 'avg_wait', width: 100, align: 'right' as const, sorter: (a, b) => a.avg_wait - b.avg_wait, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDuration(v)}</span> },
                    { title: '异常慢构建', dataIndex: 'abnormal_count', width: 100, align: 'right' as const, render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v || '-'}</span> },
                  ]}
                />
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
