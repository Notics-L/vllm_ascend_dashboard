import { useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import { DownloadOutlined, GithubOutlined } from '@ant-design/icons'
import { useCoverageSyncStatus, useE2ECoverage } from '../../hooks/useTestBoard'
import type { E2ETestItem } from '../../services/testBoard'
import { BulletTrack, GeometricStatusGlyph } from '../charts/primitives'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'

const { Text } = Typography

const DIM_ORDER = ['arch', 'feature', 'parallel', 'deploy', 'hardware', 'quantization', 'graph_mode'] as const
type DimKey = typeof DIM_ORDER[number]

const DIM_LABEL: Record<DimKey, string> = {
  arch: '架构',
  feature: '特性',
  parallel: '并行',
  deploy: '部署',
  hardware: '硬件',
  quantization: '量化',
  graph_mode: '图模式',
}

const DIM_COLOR: Record<DimKey, string> = {
  arch: 'blue',
  feature: 'magenta',
  parallel: 'green',
  deploy: 'gold',
  hardware: 'purple',
  quantization: 'red',
  graph_mode: 'cyan',
}

const DIM_PRESETS: Record<string, DimKey[]> = {
  '架构 × 量化 × 图模式': ['arch', 'quantization', 'graph_mode'],
  '架构 × 特性 × 硬件': ['arch', 'feature', 'hardware'],
  '特性 × 并行 × 图模式': ['feature', 'parallel', 'graph_mode'],
  '全部维度': [...DIM_ORDER],
}

interface ComboRow {
  key: string
  combo: string[]
  count: number
}

interface ComboComputationResult {
  rows: ComboRow[]
  coveredCount: number
  blindSpotCount: number
  truncatedCartesian: boolean
  totalSpace: number
}

const MAX_CARTESIAN_ROWS = 2000

function computeCombos(
  tests: E2ETestItem[],
  dimensions: DimKey[],
  taxonomy?: Record<string, string[]>,
): ComboComputationResult {
  if (!dimensions.length) {
    return { rows: [], coveredCount: 0, blindSpotCount: 0, truncatedCartesian: false, totalSpace: 0 }
  }
  const observedRows = new Map<string, ComboRow>()
  const observedValuesByDim = dimensions.map(() => new Set<string>())

  for (const test of tests) {
    const valueSets = dimensions.map((dimension) => test.coverage[dimension] ?? [])
    valueSets.forEach((vals, idx) => {
      vals.forEach((v) => observedValuesByDim[idx].add(v))
    })
    if (valueSets.some((values) => !values.length)) continue

    let combinations: string[][] = [[]]
    for (const values of valueSets) {
      combinations = combinations.flatMap((combination) => values.map((value) => [...combination, value]))
    }
    for (const combination of combinations) {
      const key = combination.join('\u0001')
      const row = observedRows.get(key) ?? { key, combo: combination, count: 0 }
      row.count += 1
      observedRows.set(key, row)
    }
  }

  const domainByDim = dimensions.map((dim, idx) => {
    const ordered: string[] = []
    const seen = new Set<string>()
    for (const v of taxonomy?.[dim] ?? []) {
      if (!seen.has(v)) {
        seen.add(v)
        ordered.push(v)
      }
    }
    for (const v of observedValuesByDim[idx]) {
      if (!seen.has(v)) {
        seen.add(v)
        ordered.push(v)
      }
    }
    return ordered
  })

  const hasNonEmptyDomains = domainByDim.every((vals) => vals.length > 0)
  let totalSpace = hasNonEmptyDomains ? 1 : 0
  if (hasNonEmptyDomains) {
    for (const vals of domainByDim) {
      totalSpace *= vals.length
      if (totalSpace > MAX_CARTESIAN_ROWS * 100) break
    }
  }

  if (hasNonEmptyDomains && totalSpace <= MAX_CARTESIAN_ROWS) {
    let allCombinations: string[][] = [[]]
    for (const vals of domainByDim) {
      allCombinations = allCombinations.flatMap((prefix) => vals.map((val) => [...prefix, val]))
    }
    const merged = new Map<string, ComboRow>()
    for (const combo of allCombinations) {
      const key = combo.join('\u0001')
      const existing = observedRows.get(key)
      merged.set(key, existing ?? { key, combo, count: 0 })
    }
    for (const [key, row] of observedRows.entries()) {
      if (!merged.has(key)) merged.set(key, row)
    }
    const rows = [...merged.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    const coveredCount = rows.filter((r) => r.count > 0).length
    return {
      rows,
      coveredCount,
      blindSpotCount: rows.length - coveredCount,
      truncatedCartesian: false,
      totalSpace,
    }
  }

  const rows = [...observedRows.values()].sort((a, b) => b.count - a.count)
  return {
    rows,
    coveredCount: rows.length,
    blindSpotCount: Math.max(0, totalSpace - rows.length),
    truncatedCartesian: hasNonEmptyDomains && totalSpace > MAX_CARTESIAN_ROWS,
    totalSpace,
  }
}

function sourceUrl(commit: string | null | undefined, filepath: string) {
  if (!commit) return undefined
  return `https://github.com/vllm-project/vllm-ascend/blob/${commit}/tests/e2e/${filepath}`
}

interface E2ECoverageTabProps {
  active?: boolean
}

export default function E2ECoverageTab({ active = true }: E2ECoverageTabProps) {
  const { data, isLoading, isFetching, error } = useE2ECoverage(active)
  const { data: syncStatus } = useCoverageSyncStatus(active)
  const [search, setSearch] = useState('')
  const [card, setCard] = useState<string>()
  const [arch, setArch] = useState<string>()
  const [graphMode, setGraphMode] = useState<string>()
  const [showUnmarked, setShowUnmarked] = useState(false)
  const [explorerDims, setExplorerDims] = useState<DimKey[]>(['arch', 'quantization', 'graph_mode'])
  const [explorerView, setExplorerView] = useState<'all' | 'blind'>('all')
  const [comboFilter, setComboFilter] = useState<Record<string, string> | null>(null)

  const tests = useMemo(() => data?.tests ?? [], [data?.tests])
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return tests.filter((test) => {
      if (!showUnmarked && !test.is_marked) return false
      if (card && String(test.card_count) !== card) return false
      if (arch && !(test.coverage.arch ?? []).includes(arch)) return false
      if (graphMode && !(test.coverage.graph_mode ?? []).includes(graphMode)) return false
      if (!keyword) return true
      return [
        test.filepath,
        test.test_name,
        ...test.models,
        ...Object.values(test.coverage).flat(),
      ].some((value) => value.toLowerCase().includes(keyword))
    })
  }, [arch, card, graphMode, search, showUnmarked, tests])

  const explorerResult = useMemo(
    () => computeCombos(tests, explorerDims, data?.taxonomy),
    [data?.taxonomy, explorerDims, tests],
  )
  const visibleExplorerRows = useMemo(() => {
    if (explorerView === 'blind') {
      return explorerResult.rows.filter((row) => row.count === 0)
    }
    return explorerResult.rows
  }, [explorerResult.rows, explorerView])
  const comboCoveragePct = explorerResult.rows.length > 0 && !explorerResult.truncatedCartesian
    ? Math.round((explorerResult.coveredCount / explorerResult.rows.length) * 100)
    : null
  const explorerFiltered = useMemo(() => {
    if (!comboFilter) return filtered
    return filtered.filter((test) => Object.entries(comboFilter).every(([dimension, value]) => {
      return (test.coverage[dimension] ?? []).includes(value)
    }))
  }, [comboFilter, filtered])

  const grouped = useMemo(() => {
    const cards = [...new Set(explorerFiltered.map((test) => test.card_count))].sort((a, b) => a - b)
    return cards.map((cardCount) => ({
      card: cardCount,
      items: explorerFiltered.filter((test) => test.card_count === cardCount),
    }))
  }, [explorerFiltered])

  const summary = data?.summary
  const archOptions = (data?.taxonomy?.arch ?? []).map((value) => ({ label: value, value }))
  const graphOptions = (data?.taxonomy?.graph_mode ?? []).map((value) => ({ label: value, value }))
  const repoCommit = data?.repo_commit
  const lastSync = syncStatus?.e2e?.updated_at || data?.updated_at

  const columns = [
    {
      title: '文件',
      dataIndex: 'filepath',
      key: 'filepath',
      width: 280,
      fixed: 'left' as const,
      ellipsis: true,
      render: (filepath: string) => {
        const url = sourceUrl(repoCommit, filepath)
        return url ? (
          <Tooltip title="在 GitHub 查看">
            <Button type="link" size="small" icon={<GithubOutlined />} href={url} target="_blank">
              {filepath}
            </Button>
          </Tooltip>
        ) : filepath
      },
    },
    { title: '测试用例', dataIndex: 'test_name', key: 'test_name', width: 260, ellipsis: true },
    {
      title: '模型',
      dataIndex: 'models',
      key: 'models',
      width: 180,
      render: (models: string[]) => models.length ? (
        <Space size={2} wrap>{models.map((model) => <Tag key={model} color="green">{model}</Tag>)}</Space>
      ) : <Text type="secondary">-</Text>,
    },
    ...DIM_ORDER.map((dimension) => ({
      title: DIM_LABEL[dimension],
      key: dimension,
      width: 130,
      render: (_value: unknown, test: E2ETestItem) => {
        const values = test.coverage[dimension] ?? []
        return values.length ? (
          <Space size={2} wrap>{values.map((value) => <Tag key={value} color={DIM_COLOR[dimension]}>{value}</Tag>)}</Space>
        ) : (
          <Tooltip title={`${DIM_LABEL[dimension]} 未标记 / 零覆盖`}>
            <span className="e2e-dim-empty-cell">
              <GeometricStatusGlyph status="untested" size={13} ariaLabel={`${DIM_LABEL[dimension]} 未覆盖`} />
            </span>
          </Tooltip>
        )
      },
    })),
  ]

  const exportCsv = () => {
    const header = ['文件', '测试用例', '卡数', '模型', ...DIM_ORDER.map((dimension) => DIM_LABEL[dimension])]
    const escapeCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
    const rows = [header, ...explorerFiltered.map((test) => [
      test.filepath,
      test.test_name,
      test.card_count,
      test.models.join(';'),
      ...DIM_ORDER.map((dimension) => (test.coverage[dimension] ?? []).join(';')),
    ])]
    const csv = '\uFEFF' + rows.map((row) => row.map(escapeCell).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'e2e_coverage.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="ws-stack">
      {error && <Alert type="error" showIcon message="E2E 覆盖率加载失败" description={String(error)} />}

      {isLoading && !data ? (
        <section className="ws-section-card">
          <LoadingState layout="section" label="正在加载 E2E 覆盖率" />
        </section>
      ) : (
        <div className="ws-kpi-band ws-kpi-band--cols-6" aria-busy={isFetching}>
          {isFetching && <RefreshProgress label="正在刷新 E2E 覆盖率" />}
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">E2E 测试总数</span>
            <span className="ws-kpi-value">{summary?.total_tests ?? 0}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">已标记测试</span>
            <span className="ws-kpi-value">{summary?.marked_tests ?? 0}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--brand">
            <span className="ws-kpi-label">标记覆盖率</span>
            <span className="ws-kpi-value">
              {Math.round((summary?.marked_ratio ?? 0) * 100)}
              <span className="test-kpi-suffix">%</span>
            </span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">1 卡</span>
            <span className="ws-kpi-value">{summary?.by_card?.['1'] ?? 0}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">2 卡</span>
            <span className="ws-kpi-value">{summary?.by_card?.['2'] ?? 0}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--quiet">
            <span className="ws-kpi-label">4 卡</span>
            <span className="ws-kpi-value">{summary?.by_card?.['4'] ?? 0}</span>
          </div>
        </div>
      )}

      <div className="ws-command-bar ws-command-bar--subtle">
        <div className="ws-command-bar__start">
          <Input.Search placeholder="搜索测试名、模型或覆盖标签" allowClear style={{ width: 260 }} value={search} onChange={(event) => setSearch(event.target.value)} />
          <Select placeholder="卡数" allowClear style={{ width: 104 }} value={card} onChange={setCard} options={[1, 2, 4].map((value) => ({ label: `${value} 卡`, value: String(value) }))} />
          <Select placeholder="架构" allowClear style={{ width: 140 }} value={arch} onChange={setArch} options={archOptions} />
          <Select placeholder="图模式" allowClear style={{ width: 150 }} value={graphMode} onChange={setGraphMode} options={graphOptions} />
          <Checkbox checked={showUnmarked} onChange={(event) => setShowUnmarked(event.target.checked)}>显示未标记</Checkbox>
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            最近同步：{lastSync ? new Date(lastSync).toLocaleString() : '—'}
          </Text>
          <span className="ws-command-bar__divider" aria-hidden="true" />
          <Button icon={<DownloadOutlined />} onClick={exportCsv} disabled={!explorerFiltered.length}>导出 CSV</Button>
        </div>
      </div>

      <section className="ws-section-card ws-section-card--flush" aria-busy={isFetching}>
        {isFetching && !isLoading && <RefreshProgress label="正在刷新交叉覆盖探索" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">交叉覆盖探索</h3>
            <p className="ws-section-subtitle">显式暴露零覆盖盲区组合，支持一键聚焦未覆盖项</p>
          </div>
          <div className="ws-section-actions">
            <div className="e2e-explorer-summary">
              <Text type="secondary">
                已覆盖 <Text strong>{explorerResult.coveredCount}</Text>
                {!explorerResult.truncatedCartesian && ` / ${explorerResult.rows.length}`}
              </Text>
              {comboCoveragePct !== null && (
                <div className="e2e-explorer-meter">
                  <BulletTrack
                    value={comboCoveragePct}
                    max={100}
                    target={80}
                    tone="auto"
                    height={6}
                    ariaLabel={`组合覆盖率 ${comboCoveragePct}%`}
                  />
                </div>
              )}
              {!explorerResult.truncatedCartesian && (
                <span className={`e2e-explorer-gap-badge${explorerResult.blindSpotCount > 0 ? ' has-gaps' : ''}`}>
                  <GeometricStatusGlyph status="untested" size={12} ariaLabel="盲区" />
                  盲区 {explorerResult.blindSpotCount}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="test-coverage-controls">
            <div className="e2e-explorer-controls-row">
              <Space wrap>
                {DIM_ORDER.map((dimension) => (
                  <Checkbox
                    key={dimension}
                    checked={explorerDims.includes(dimension)}
                    onChange={(event) => {
                      setComboFilter(null)
                      setExplorerDims(event.target.checked ? [...explorerDims, dimension] : explorerDims.filter((item) => item !== dimension))
                    }}
                  >
                    {DIM_LABEL[dimension]}
                  </Checkbox>
                ))}
              </Space>
              <Segmented
                size="small"
                aria-label="交叉覆盖视图切换"
                value={explorerView}
                onChange={(val) => setExplorerView(val as 'all' | 'blind')}
                options={[
                  { label: `全部 (${explorerResult.rows.length})`, value: 'all' },
                  {
                    label: explorerResult.truncatedCartesian
                      ? '仅盲区 (0)'
                      : `仅盲区 (0) · ${explorerResult.blindSpotCount}`,
                    value: 'blind',
                  },
                ]}
              />
            </div>
            <Space wrap>
              {Object.entries(DIM_PRESETS).map(([label, dimensions]) => (
                <Button
                  key={label}
                  size="small"
                  type={dimensions.length === explorerDims.length && dimensions.every((dimension) => explorerDims.includes(dimension)) ? 'primary' : 'default'}
                  onClick={() => { setComboFilter(null); setExplorerDims(dimensions) }}
                >
                  {label}
                </Button>
              ))}
              {comboFilter && (
                <Tag color="blue" closable onClose={() => setComboFilter(null)}>
                  组合筛选：{Object.entries(comboFilter).map(([dimension, value]) => `${DIM_LABEL[dimension as DimKey] ?? dimension}=${value}`).join(' & ')}
                </Tag>
              )}
            </Space>
            {explorerResult.truncatedCartesian && (
              <Alert
                type="info"
                showIcon
                message={`所选维度笛卡尔组合空间共 ${explorerResult.totalSpace.toLocaleString()} 种，当前仅列举已覆盖组合；请选择 2–3 个维度以完整排查零覆盖盲区。`}
              />
            )}
          </div>
          {isLoading && !data ? (
            <LoadingState layout="section" label="正在加载覆盖组合" />
          ) : visibleExplorerRows.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="交叉覆盖探索表格">
              <Table<ComboRow>
                dataSource={visibleExplorerRows}
                rowKey="key"
                rowClassName={(row) => (row.count === 0 ? 'e2e-blindspot-row' : '')}
                size="small"
                pagination={{ pageSize: 10, showTotal: (total) => `共 ${total} 个组合` }}
                scroll={{ x: 600 }}
                columns={[
                  ...explorerDims.map((dimension, index) => ({
                    title: DIM_LABEL[dimension],
                    key: dimension,
                    render: (_value: unknown, row: ComboRow) => (
                      <Tag color={row.count === 0 ? 'default' : DIM_COLOR[dimension]}>
                        {row.combo[index]}
                      </Tag>
                    ),
                  })),
                  {
                    title: '覆盖状态 / 测试数',
                    dataIndex: 'count',
                    key: 'count',
                    align: 'right' as const,
                    sorter: (a: ComboRow, b: ComboRow) => a.count - b.count,
                    render: (count: number, row: ComboRow) => (
                      count === 0 ? (
                        <Tooltip title="该维度组合在 E2E 用例中暂无覆盖（盲区）">
                          <span className="e2e-blindspot-cell">
                            <GeometricStatusGlyph status="untested" size={13} label="0 · 盲区" />
                          </span>
                        </Tooltip>
                      ) : (
                        <Space size={6}>
                          <GeometricStatusGlyph status="supported" size={13} ariaLabel="已覆盖" />
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 2, fontVariantNumeric: 'tabular-nums' }}
                            onClick={() => {
                              const filter: Record<string, string> = {}
                              explorerDims.forEach((dimension, index) => { filter[dimension] = row.combo[index] })
                              setComboFilter(filter)
                            }}
                          >
                            {count}
                          </Button>
                        </Space>
                      )
                    ),
                  },
                ]}
              />
            </div>
          ) : (
            <Empty
              className="test-board-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                explorerView === 'blind'
                  ? explorerResult.truncatedCartesian
                    ? '请减少所选维度至 2–3 个以展示零覆盖盲区'
                    : '当前所选维度组合无零覆盖盲区'
                  : '暂无可用的覆盖组合'
              }
            />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={isFetching}>
        {isFetching && !isLoading && <RefreshProgress label="正在刷新 E2E 覆盖明细" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">E2E 覆盖明细（{explorerFiltered.length}）</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {isLoading && !data ? (
            <LoadingState layout="section" label="正在加载 E2E 覆盖明细" />
          ) : !data ? (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 E2E 覆盖数据，请先同步覆盖率" />
          ) : grouped.length ? (
            grouped.map((group) => (
              <div key={group.card} className="test-coverage-group">
                <div className="test-coverage-group-head">
                  <Text strong className="test-board-group-title">{group.card} 卡测试（{group.items.length}）</Text>
                </div>
                <div className="ws-table-scroll" role="region" tabIndex={0} aria-label={`${group.card} 卡 E2E 测试表格`}>
                  <Table<E2ETestItem>
                    dataSource={group.items}
                    rowKey={(row) => `${row.filepath}-${row.test_name}`}
                    columns={columns}
                    size="small"
                    pagination={false}
                    scroll={{ x: 1500 }}
                  />
                </div>
              </div>
            ))
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的 E2E 测试" />
          )}
        </div>
      </section>
    </div>
  )
}
