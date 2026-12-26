import { useState, useEffect, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Tabs, Table, Statistic, Row, Col, Tag, Empty, Typography, Select, message, Button, Input, Space, Alert, Modal, Breadcrumb, Tooltip, Popover } from 'antd'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { CodeOutlined, DownloadOutlined, SyncOutlined, ArrowRightOutlined, ThunderboltOutlined, FileTextOutlined, FunctionOutlined, BarsOutlined, GithubOutlined, LinkOutlined } from '@ant-design/icons'
import {
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend,
  PieChart, Pie, Cell, BarChart, Bar,
} from 'recharts'
import {
  getOverview, getComplexity, getDuplication, getHeatmap, getTrends,
  syncHeatmap, compareVersions, exportMetrics,
  getDerivedMetrics, getAlerts, getCICorrelation, triggerCollection,
  getFileComplexity, getFileHeatmapDetail,
  listFiles, listFunctions, getDrilldown,
  type ComplexityItem, type DuplicationItem,
  type HeatmapItem, type TrendItem, type CompareResult,
  type FileAggItem, type FunctionDetailItem,
} from '../services/codeMetrics'
import {
  rechartsAxisProps,
  rechartsGridProps,
  rechartsTooltipProps,
  useChartTheme,
} from '../components/charts/chartTheme'
import './CodeMetricsBoard.css'

const { Title, Text, Paragraph } = Typography

const COMPARE_METRIC_LABELS: Record<string, string> = {
  total_loc: '代码行数',
  total_functions: '函数总数',
  total_files: '文件总数',
  cc_per_method: '平均圈复杂度',
  cc_maximum: '最大圈复杂度',
  cc_huge_count: '超大复杂度函数数',
  dup_ratio: '代码重复率 (%)',
  dup_blocks: '重复代码块数',
  health_score: '健康度评分',
  lint_errors: 'Lint 错误数',
  unsafe_functions_count: '不安全函数数',
  todo_count: 'TODO / FIXME / HACK 数',
  fixme_count: 'FIXME 数',
  hack_count: 'HACK 数',
}

const HIGHER_IS_BETTER_METRICS = new Set(['health_score'])

// vllm-ascend 仓库 GitHub 配置
const GITHUB_REPO_URL = 'https://github.com/vllm-project/vllm-ascend'
// TODO(follow-up): 当前硬编码 main 分支。若 snapshot 采集自非 main 分支或文件被改/删，
// #L<line> 锚点会指向错误位置。待 CodeMetricsSnapshot 增加 commit_sha 字段后，
// 可改用 `${repo}/blob/${sha}/${path}#L${line}` 实现精确锚点。
const GITHUB_DEFAULT_BRANCH = 'main'

const LANG_GROUP_ORDER = ['C/C++', 'Python', 'CMake/Shell/YAML', 'JavaScript', 'Go', 'Java', 'Others'] as const

function groupLanguageLoc(loc: Record<string, number>): Record<string, number> {
  const groups: Record<string, number> = {}
  LANG_GROUP_ORDER.forEach((k) => { groups[k] = 0 })
  for (const [lang, val] of Object.entries(loc)) {
    const lower = lang.toLowerCase()
    let key: string
    if (['c++', 'c', 'c/c++ header', 'c header'].includes(lower)) key = 'C/C++'
    else if (lower === 'python') key = 'Python'
    else if (['cmake', 'shell', 'bourne shell', 'c shell', 'fish shell', 'yaml', 'make'].includes(lower)) key = 'CMake/Shell/YAML'
    else if (['javascript', 'typescript'].includes(lower)) key = 'JavaScript'
    else if (lower === 'go') key = 'Go'
    else if (lower === 'java') key = 'Java'
    else key = 'Others'
    groups[key] += val
  }
  const result: Record<string, number> = {}
  LANG_GROUP_ORDER.forEach((k) => { if (groups[k] > 0) result[k] = groups[k] })
  return result
}
// 注意：与后端 backend/api/v1/code_metrics.py:_KNOWN_MODULES 保持同步，
// 新增模块时请同时修改两端。
const KNOWN_MODULE_SEGMENTS = ['vllm_ascend', 'csrc', 'tests', 'benchmarks', 'tools', 'docs', 'examples', 'configs']

/**
 * 将存储的 file_path 转换为 vllm-ascend 仓库的相对路径。
 * 存储的路径可能是绝对路径（如 /tmp/checkout/vllm-ascend/vllm_ascend/core/__init__.py）
 * 或相对路径（如 vllm_ascend/core/__init__.py）。
 * 通过定位第一个已知模块段，返回从该段开始的相对路径。
 */
function toRepoRelativePath(filePath: string): string {
  if (!filePath) return ''
  const norm = filePath.replace(/\\/g, '/')
  const parts = norm.split('/').filter((p) => p && p !== '.')
  const idx = parts.findIndex((seg) => KNOWN_MODULE_SEGMENTS.includes(seg))
  if (idx >= 0) return parts.slice(idx).join('/')
  // 没匹配到已知模块：若路径只有一段（文件名），直接返回；否则返回原样
  return parts.length === 1 ? parts[0] : norm
}

/**
 * 构造 GitHub 文件查看链接（main 分支）。
 * 可选 line 参数指定起始行号，会追加 #L<line> 锚点。
 */
function githubFileUrl(filePath: string, line?: number | null): string {
  const rel = toRepoRelativePath(filePath)
  const base = `${GITHUB_REPO_URL}/blob/${GITHUB_DEFAULT_BRANCH}/${rel}`
  return line && line > 0 ? `${base}#L${line}` : base
}

/**
 * 文件链接 Popover：点击文件行时弹出，展示 GitHub 链接并提供跳转/复制。
 * 同时提供「查看函数列表」按钮，保留原有下钻能力。
 */
function FileLinkPopover({
  filePath,
  onViewFunctions,
  children,
}: {
  filePath: string
  onViewFunctions: () => void
  children: ReactNode
}) {
  const url = githubFileUrl(filePath)
  const rel = toRepoRelativePath(filePath)
  const content = (
    <div style={{ width: 460 }}>
      <Paragraph style={{ marginBottom: 8 }}>
        <Text type="secondary">仓库路径（main 分支）：</Text>
        <br />
        <Text code copyable style={{ wordBreak: 'break-all', fontSize: 12 }}>
          {rel}
        </Text>
      </Paragraph>
      <Paragraph style={{ marginBottom: 12 }}>
        <Text type="secondary">GitHub 链接：</Text>
        <br />
        <Text code style={{ wordBreak: 'break-all', fontSize: 11 }}>
          {url}
        </Text>
      </Paragraph>
      <Space>
        <Button
          type="primary"
          size="small"
          icon={<GithubOutlined />}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
        >
          在 GitHub 查看
        </Button>
        <Button
          size="small"
          icon={<FunctionOutlined />}
          onClick={() => onViewFunctions()}
        >
          查看函数列表
        </Button>
        <Button
          size="small"
          icon={<LinkOutlined />}
          onClick={() => {
            navigator.clipboard?.writeText(url).then(
              () => message.success('链接已复制'),
              () => message.error('复制失败'),
            )
          }}
        >
          复制链接
        </Button>
      </Space>
    </div>
  )
  return (
    <Popover content={content} trigger="click" placement="leftTop" destroyOnHidden>
      {children}
    </Popover>
  )
}

// ===========================================================================
// 下钻明细弹窗：支持 LOC 分布、文件列表、函数列表、维度聚合，带面包屑导航
// ===========================================================================

type DrillView =
  | { kind: 'loc-breakdown' }
  | { kind: 'files'; language?: string; module?: string; search?: string }
  | { kind: 'functions'; language?: string; module?: string; file_path?: string; search?: string; min_complexity?: number }
  | { kind: 'drilldown'; language?: string; module?: string }

interface DrillState {
  open: boolean
  title: string
  stack: DrillView[]
}

const initialDrill: DrillState = { open: false, title: '', stack: [] }

function DrillBreadcrumb({ stack, onJump }: { stack: DrillView[]; onJump: (idx: number) => void }) {
  const labels = stack.map((v, i) => {
    if (v.kind === 'loc-breakdown') return '代码行数分布'
    if (v.kind === 'files') {
      const parts = ['文件列表']
      if (v.language) parts.push(`语言=${v.language}`)
      if (v.module) parts.push(`模块=${v.module}`)
      return parts.join(' · ')
    }
    if (v.kind === 'functions') {
      const parts = ['函数列表']
      if (v.language) parts.push(`语言=${v.language}`)
      if (v.module) parts.push(`模块=${v.module}`)
      if (v.file_path) parts.push(`文件=${v.file_path.split('/').pop()}`)
      return parts.join(' · ')
    }
    if (v.kind === 'drilldown') {
      const parts = ['维度聚合']
      if (v.language) parts.push(`语言=${v.language}`)
      if (v.module) parts.push(`模块=${v.module}`)
      return parts.join(' · ')
    }
    return `层级${i + 1}`
  })
  return (
    <Breadcrumb
      style={{ marginBottom: 12 }}
      items={labels.map((l, i) => ({
        title: i === labels.length - 1 ? <Text strong>{l}</Text> : <a onClick={() => onJump(i)}>{l}</a>,
      }))}
    />
  )
}

function LocBreakdownView({
  languageLoc,
  moduleLoc,
  onDrillLanguage,
  onDrillModule,
}: {
  languageLoc: Record<string, number>
  moduleLoc: Record<string, number>
  onDrillLanguage: (lang: string) => void
  onDrillModule: (mod: string) => void
}) {
  const ct = useChartTheme()
  const axisProps = rechartsAxisProps(ct)
  const groupedLang = groupLanguageLoc(languageLoc)
  const totalLang = Object.values(groupedLang).reduce((a, b) => a + b, 0) || 1
  const totalMod = Object.values(moduleLoc).reduce((a, b) => a + b, 0) || 1
  const langRows = Object.entries(groupedLang)
    .map(([name, value]) => ({ name, value, pct: (value / totalLang) * 100 }))
    .sort((a, b) => b.value - a.value)
  const modRows = Object.entries(moduleLoc)
    .map(([name, value]) => ({ name, value, pct: (value / totalMod) * 100 }))
    .sort((a, b) => b.value - a.value)

  return (
    <div className="ws-bento-2col">
      <section className="ws-section-card">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">语言分布（按代码行数）</div>
          </div>
          <div className="ws-section-actions">
            <FileTextOutlined aria-hidden="true" />
          </div>
        </div>
        <div className="ws-section-body">
          <div style={{ height: 220, marginBottom: 12 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={langRows} layout="vertical" margin={{ left: 20, right: 20 }}>
                <CartesianGrid {...rechartsGridProps(ct)} horizontal={false} vertical />
                <XAxis type="number" {...axisProps} />
                <YAxis type="category" dataKey="name" width={80} {...axisProps} />
                <RechartsTooltip
                  {...rechartsTooltipProps(ct)}
                  formatter={(v) => `${Number(v).toLocaleString()} 行`}
                />
                <Bar dataKey="value" name="代码行数" fill={ct.primary} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="语言代码行数分布表">
            <Table
              dataSource={langRows}
              rowKey="name"
              size="small"
              scroll={{ x: 380 }}
              pagination={false}
              onRow={(r) => ({ onClick: () => onDrillLanguage(r.name), style: { cursor: 'pointer' } })}
              columns={[
                { title: '语言', dataIndex: 'name', width: 100, render: (v: string) => <Tag color="processing">{v}</Tag> },
                { title: '代码行数', dataIndex: 'value', width: 120, render: (v: number) => <span className="cm-tabular">{v.toLocaleString()}</span> },
                { title: '占比', dataIndex: 'pct', width: 80, render: (v: number) => <span className="cm-tabular">{v.toFixed(1)}%</span> },
                { title: '操作', width: 80, render: () => <a>下钻 →</a> },
              ]}
            />
          </div>
        </div>
      </section>
      <section className="ws-section-card">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">模块分布（按代码行数）</div>
          </div>
          <div className="ws-section-actions">
            <BarsOutlined aria-hidden="true" />
          </div>
        </div>
        <div className="ws-section-body">
          <div style={{ height: 220, marginBottom: 12 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={modRows} layout="vertical" margin={{ left: 20, right: 20 }}>
                <CartesianGrid {...rechartsGridProps(ct)} horizontal={false} vertical />
                <XAxis type="number" {...axisProps} />
                <YAxis type="category" dataKey="name" width={90} {...axisProps} />
                <RechartsTooltip
                  {...rechartsTooltipProps(ct)}
                  formatter={(v) => `${Number(v).toLocaleString()} 行`}
                />
                <Bar dataKey="value" name="代码行数" fill={ct.success} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="模块代码行数分布表">
            <Table
              dataSource={modRows}
              rowKey="name"
              size="small"
              scroll={{ x: 400 }}
              pagination={false}
              onRow={(r) => ({ onClick: () => onDrillModule(r.name), style: { cursor: 'pointer' } })}
              columns={[
                { title: '模块', dataIndex: 'name', width: 120, render: (v: string) => <Tag color="success">{v}</Tag> },
                { title: '代码行数', dataIndex: 'value', width: 120, render: (v: number) => <span className="cm-tabular">{v.toLocaleString()}</span> },
                { title: '占比', dataIndex: 'pct', width: 80, render: (v: number) => <span className="cm-tabular">{v.toFixed(1)}%</span> },
                { title: '操作', width: 80, render: () => <a>下钻 →</a> },
              ]}
            />
          </div>
        </div>
      </section>
    </div>
  )
}

function FilesListView({
  language,
  module,
  search: initialSearch,
  onOpenFile,
}: {
  language?: string
  module?: string
  search?: string
  onOpenFile: (fp: string) => void
}) {
  const [search, setSearch] = useState(initialSearch || '')
  const [appliedSearch, setAppliedSearch] = useState(initialSearch || '')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const filesQuery = useQuery({
    queryKey: ['code-metrics-files', { language, module, search: appliedSearch, page, pageSize }],
    queryFn: () => listFiles({
      language,
      module,
      search: appliedSearch || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    placeholderData: keepPreviousData,
  })

  useEffect(() => {
    if (filesQuery.isError) {
      message.error('加载文件列表失败')
    }
  }, [filesQuery.isError])

  const data = filesQuery.data?.items ?? []
  const total = filesQuery.data?.total ?? 0

  return (
    <div className="ws-stack ws-stack--sm" style={{ position: 'relative' }} aria-busy={filesQuery.isFetching || undefined}>
      {filesQuery.isFetching && !filesQuery.isLoading && <RefreshProgress label="正在刷新文件列表" />}
      <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="文件列表搜索">
        <div className="ws-command-bar__start">
          <Input.Search
            placeholder="搜索文件路径"
            value={search}
            onChange={(e) => {
              const v = e.target.value
              setSearch(v)
              if (!v) {
                setPage(1)
                setAppliedSearch('')
              }
            }}
            onSearch={(v) => {
              setPage(1)
              setAppliedSearch(v)
            }}
            style={{ width: 320, maxWidth: '100%' }}
            allowClear
          />
          {(language || module) && (
            <Tag color="processing" closable={false} style={{ margin: 0 }}>
              {language ? `语言: ${language}` : `模块: ${module}`}
            </Tag>
          )}
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" className="cm-tabular">共 {total} 个文件</Text>
        </div>
      </div>
      {filesQuery.isLoading && !filesQuery.data ? (
        <LoadingState layout="section" label="正在加载文件列表…" />
      ) : (
        <div className={`ws-table-scroll${filesQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="文件列表表格">
          <Table
            dataSource={data}
            rowKey="file_path"
            size="small"
            scroll={data.length > 0 ? { x: 760 } : undefined}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 个文件`,
            onChange: (p, ps) => {
              setPage(p)
              setPageSize(ps)
            },
          }}
          columns={[
            {
              title: '文件路径',
              dataIndex: 'file_path',
              ellipsis: true,
              render: (v: string, r: FileAggItem) => (
                <FileLinkPopover filePath={v} onViewFunctions={() => onOpenFile(r.file_path)}>
                  <a onClick={(e) => e.preventDefault()} style={{ cursor: 'pointer' }}>{v}</a>
                </FileLinkPopover>
              ),
            },
            { title: '语言', dataIndex: 'language', width: 90, render: (v: string) => <Tag color="processing">{v}</Tag> },
            { title: '模块', dataIndex: 'module', width: 110, render: (v: string) => <Tag color="success">{v}</Tag> },
            { title: '函数数', dataIndex: 'function_count', width: 80, sorter: (a: FileAggItem, b: FileAggItem) => a.function_count - b.function_count },
            { title: '总复杂度', dataIndex: 'total_complexity', width: 90, sorter: (a: FileAggItem, b: FileAggItem) => a.total_complexity - b.total_complexity },
            { title: '最大复杂度', dataIndex: 'max_complexity', width: 90, render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : (v || 0) > 15 ? 'warning' : 'success'}>{v}</Tag> },
            { title: '函数行数', dataIndex: 'total_function_lines', width: 90 },
            {
              title: '操作',
              width: 140,
              render: (_: unknown, r: FileAggItem) => (
                <Space size={0} onClick={(e) => e.stopPropagation()}>
                  <Tooltip title="查看函数列表">
                    <Button
                      type="link"
                      size="small"
                      icon={<FunctionOutlined />}
                      aria-label={`查看 ${r.file_path} 的函数列表`}
                      onClick={() => onOpenFile(r.file_path)}
                    />
                  </Tooltip>
                  <Tooltip title="在 GitHub 查看（main 分支）">
                    <Button
                      type="link"
                      size="small"
                      icon={<GithubOutlined />}
                      aria-label={`在 GitHub 查看 ${r.file_path}`}
                      href={githubFileUrl(r.file_path)}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  </Tooltip>
                </Space>
              ),
            },
          ]}
        />
      </div>
      )}
    </div>
  )
}

function FunctionsListView({
  language,
  module,
  file_path,
  search: initialSearch,
  min_complexity,
}: {
  language?: string
  module?: string
  file_path?: string
  search?: string
  min_complexity?: number
}) {
  const [search, setSearch] = useState(initialSearch || '')
  const [appliedSearch, setAppliedSearch] = useState(initialSearch || '')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const functionsQuery = useQuery({
    queryKey: ['code-metrics-functions', { language, module, file_path, search: appliedSearch, min_complexity, page, pageSize }],
    queryFn: () => listFunctions({
      language,
      module,
      file_path,
      search: appliedSearch || undefined,
      min_complexity,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    placeholderData: keepPreviousData,
  })

  useEffect(() => {
    if (functionsQuery.isError) {
      message.error('加载函数列表失败')
    }
  }, [functionsQuery.isError])

  const data = functionsQuery.data?.items ?? []
  const total = functionsQuery.data?.total ?? 0

  return (
    <div className="ws-stack ws-stack--sm" style={{ position: 'relative' }} aria-busy={functionsQuery.isFetching || undefined}>
      {functionsQuery.isFetching && !functionsQuery.isLoading && <RefreshProgress label="正在刷新函数列表" />}
      <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="函数列表搜索">
        <div className="ws-command-bar__start">
          <Input.Search
            placeholder="搜索函数名或文件路径"
            value={search}
            onChange={(e) => {
              const v = e.target.value
              setSearch(v)
              if (!v) {
                setPage(1)
                setAppliedSearch('')
              }
            }}
            onSearch={(v) => {
              setPage(1)
              setAppliedSearch(v)
            }}
            style={{ width: 320, maxWidth: '100%' }}
            allowClear
          />
          {(language || module || file_path) && (
            <Tag color="processing" style={{ margin: 0 }}>
              {file_path ? `文件: ${file_path.split('/').pop()}` : language ? `语言: ${language}` : `模块: ${module}`}
            </Tag>
          )}
          {min_complexity !== undefined && <Tag color="warning" style={{ margin: 0 }}>复杂度 ≥ {min_complexity}</Tag>}
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" className="cm-tabular">共 {total} 个函数</Text>
        </div>
      </div>
      {file_path && (
        <div className="ws-command-bar ws-command-bar--subtle" role="region" aria-label="当前文件快捷操作">
          <Space wrap>
            <GithubOutlined />
            <Text strong>当前文件：</Text>
            <Text code style={{ wordBreak: 'break-all' }}>{toRepoRelativePath(file_path)}</Text>
            <Button
              type="link"
              size="small"
              icon={<GithubOutlined />}
              href={githubFileUrl(file_path)}
              target="_blank"
              rel="noopener noreferrer"
            >
              在 GitHub 查看（main 分支）
            </Button>
            <Button
              size="small"
              icon={<LinkOutlined />}
              onClick={() => {
                navigator.clipboard?.writeText(githubFileUrl(file_path)).then(
                  () => message.success('链接已复制'),
                  () => message.error('复制失败'),
                )
              }}
            >
              复制链接
            </Button>
          </Space>
        </div>
      )}
      {functionsQuery.isLoading && !functionsQuery.data ? (
        <LoadingState layout="section" label="正在加载函数列表…" />
      ) : (
        <div className={`ws-table-scroll${functionsQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="函数明细表格">
          <Table
            dataSource={data}
            rowKey={(r) => `${r.file_path}:${r.function_name}:${r.start_line ?? ''}`}
            size="small"
            scroll={data.length > 0 ? { x: 840 } : undefined}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 个函数`,
            onChange: (p, ps) => {
              setPage(p)
              setPageSize(ps)
            },
          }}
          columns={[
            { title: '函数', dataIndex: 'function_name', width: 220, ellipsis: true },
            {
              title: '文件路径',
              dataIndex: 'file_path',
              ellipsis: true,
              render: (v: string) => (
                <Tooltip title="点击在 GitHub 查看文件">
                  <a
                    href={githubFileUrl(v)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {v}
                  </a>
                </Tooltip>
              ),
            },
            { title: '语言', dataIndex: 'language', width: 80, render: (v: string) => <Tag color="processing">{v}</Tag> },
            { title: '模块', dataIndex: 'module', width: 100, render: (v: string) => <Tag color="success">{v}</Tag> },
            { title: '圈复杂度', dataIndex: 'cyclomatic_complexity', width: 90, sorter: (a: FunctionDetailItem, b: FunctionDetailItem) => (a.cyclomatic_complexity || 0) - (b.cyclomatic_complexity || 0), render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : (v || 0) > 15 ? 'warning' : 'success'}>{v}</Tag> },
            { title: '嵌套深度', dataIndex: 'max_nesting_depth', width: 90 },
            { title: '函数行数', dataIndex: 'function_lines', width: 90 },
            {
              title: '起始行',
              dataIndex: 'start_line',
              width: 100,
              render: (v: number | null, r: FunctionDetailItem) => v && v > 0 ? (
                <Tooltip title="在 GitHub 查看此函数位置">
                  <a
                    href={githubFileUrl(r.file_path, v)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <GithubOutlined /> L{v}
                  </a>
                </Tooltip>
              ) : '-',
            },
          ]}
        />
      </div>
      )}
    </div>
  )
}

function DrilldownView({
  language,
  module,
  onViewFiles,
  onViewFunctions,
  onOpenFile,
}: {
  language?: string
  module?: string
  onViewFiles: () => void
  onViewFunctions: () => void
  onOpenFile: (fp: string) => void
}) {
  const drilldownQuery = useQuery({
    queryKey: ['code-metrics-drilldown', language, module],
    queryFn: () => getDrilldown(language, module, 10),
    placeholderData: keepPreviousData,
  })

  useEffect(() => {
    if (drilldownQuery.isError) {
      message.error('加载维度聚合失败')
    }
  }, [drilldownQuery.isError])

  const data = drilldownQuery.data

  if (drilldownQuery.isLoading && !data) {
    return (
      <div className="cm-center-state">
        <LoadingState layout="section" label="正在加载维度聚合…" />
      </div>
    )
  }
  if (!data || !data.has_data) {
    return (
      <div className="cm-center-state">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />
      </div>
    )
  }

  const dim = language ? `语言: ${language}` : module ? `模块: ${module}` : '全量'
  return (
    <div style={{ position: 'relative' }} aria-busy={drilldownQuery.isFetching || undefined} className={drilldownQuery.isPlaceholderData ? 'ws-stale' : undefined}>
      {drilldownQuery.isFetching && !drilldownQuery.isLoading && <RefreshProgress label="正在刷新维度聚合" />}
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={
          <Space split={<span>·</span>} wrap>
            <Text strong>{dim}</Text>
            <span>代码行数: <b className="cm-tabular">{data.loc.toLocaleString()}</b></span>
            <span>文件数: <b className="cm-tabular">{data.file_count}</b></span>
            <span>函数数: <b className="cm-tabular">{data.function_count}</b></span>
            <span>函数总行数: <b className="cm-tabular">{data.total_function_lines.toLocaleString()}</b></span>
            <span>平均复杂度: <b className="cm-tabular">{data.avg_complexity}</b></span>
            <span>最大复杂度: <b className="cm-tabular">{data.max_complexity}</b></span>
          </Space>
        }
      />
      <Space style={{ marginBottom: 12 }}>
        <Button icon={<FileTextOutlined />} onClick={onViewFiles}>查看文件列表</Button>
        <Button icon={<FunctionOutlined />} onClick={onViewFunctions}>查看函数列表</Button>
      </Space>
      <div className="ws-bento-2col">
        <section className="ws-section-card ws-section-card--flush">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">Top 复杂度文件</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>点击查看函数 / GitHub</Text>
            </div>
          </div>
          <div className="ws-section-body">
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Top 复杂度文件表">
              <Table
                dataSource={data.top_files}
                rowKey="file_path"
                size="small"
                scroll={{ x: 520 }}
                pagination={false}
                onRow={(r) => ({ onClick: () => onOpenFile(r.file_path), style: { cursor: 'pointer' } })}
                columns={[
                  { title: '文件', dataIndex: 'file_path', ellipsis: true },
                  { title: '函数数', dataIndex: 'function_count', width: 70 },
                  { title: '总复杂度', dataIndex: 'total_complexity', width: 80 },
                  {
                    title: 'GitHub',
                    width: 70,
                    render: (_: unknown, r: FileAggItem) => (
                      <Tooltip title="在 GitHub 查看（main 分支）">
                        <Button
                          type="link"
                          size="small"
                          icon={<GithubOutlined />}
                          aria-label={`在 GitHub 查看 ${r.file_path}`}
                          href={githubFileUrl(r.file_path)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        </section>
        <section className="ws-section-card ws-section-card--flush">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">Top 复杂度函数</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" style={{ fontSize: 12 }}>点击查看文件函数</Text>
            </div>
          </div>
          <div className="ws-section-body">
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Top 复杂度函数表">
              <Table
                dataSource={data.top_functions}
                rowKey={(r) => `${r.file_path}:${r.function_name}:${r.start_line ?? ''}`}
                size="small"
                scroll={{ x: 640 }}
                pagination={false}
                onRow={(r) => ({ onClick: () => onOpenFile(r.file_path), style: { cursor: 'pointer' } })}
                columns={[
                  { title: '函数', dataIndex: 'function_name', ellipsis: true },
                  { title: '文件', dataIndex: 'file_path', ellipsis: true },
                  { title: '复杂度', dataIndex: 'cyclomatic_complexity', width: 70, render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : 'warning'}>{v}</Tag> },
                  {
                    title: 'GitHub',
                    width: 70,
                    render: (_: unknown, r: FunctionDetailItem) => (
                      <Tooltip title={r.start_line ? `在 GitHub 查看第 ${r.start_line} 行` : '在 GitHub 查看'}>
                        <Button
                          type="link"
                          size="small"
                          icon={<GithubOutlined />}
                          aria-label={r.start_line ? `在 GitHub 查看 ${r.function_name} 第 ${r.start_line} 行` : `在 GitHub 查看 ${r.function_name}`}
                          href={githubFileUrl(r.file_path, r.start_line)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                        />
                      </Tooltip>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

function DrillModal({
  state,
  onClose,
  languageLoc,
  moduleLoc,
}: {
  state: DrillState
  onClose: () => void
  languageLoc: Record<string, number>
  moduleLoc: Record<string, number>
}) {
  const [stack, setStack] = useState<DrillView[]>([])

  useEffect(() => {
    if (state.open) setStack(state.stack)
  }, [state.open, state.stack])

  const current = stack[stack.length - 1]
  const push = (v: DrillView) => setStack((s) => [...s, v])
  const jump = (idx: number) => setStack((s) => s.slice(0, idx + 1))

  const renderView = () => {
    if (!current) return null
    if (current.kind === 'loc-breakdown') {
      return (
        <LocBreakdownView
          languageLoc={languageLoc}
          moduleLoc={moduleLoc}
          onDrillLanguage={(lang) => push({ kind: 'drilldown', language: lang })}
          onDrillModule={(mod) => push({ kind: 'drilldown', module: mod })}
        />
      )
    }
    if (current.kind === 'drilldown') {
      return (
        <DrilldownView
          language={current.language}
          module={current.module}
          onViewFiles={() => push({ kind: 'files', language: current.language, module: current.module })}
          onViewFunctions={() => push({ kind: 'functions', language: current.language, module: current.module })}
          onOpenFile={(fp) => push({ kind: 'functions', language: current.language, module: current.module, file_path: fp })}
        />
      )
    }
    if (current.kind === 'files') {
      return (
        <FilesListView
          language={current.language}
          module={current.module}
          search={current.search}
          onOpenFile={(fp) => push({ kind: 'functions', file_path: fp })}
        />
      )
    }
    if (current.kind === 'functions') {
      return (
        <FunctionsListView
          language={current.language}
          module={current.module}
          file_path={current.file_path}
          search={current.search}
          min_complexity={current.min_complexity}
        />
      )
    }
    return null
  }

  return (
    <Modal
      open={state.open}
      title={state.title}
      onCancel={onClose}
      footer={null}
      width={1000}
      destroyOnHidden
    >
      {stack.length > 1 && <DrillBreadcrumb stack={stack} onJump={jump} />}
      {renderView()}
    </Modal>
  )
}

function CodeMetricsBoard() {
  const ct = useChartTheme()
  const axisProps = rechartsAxisProps(ct)
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState('overview')
  const [period, setPeriod] = useState(30)

  const [compareResult, setCompareResult] = useState<CompareResult | null>(null)
  const [tagA, setTagA] = useState('')
  const [tagB, setTagB] = useState('')
  const [comparing, setComparing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [triggering, setTriggering] = useState(false)

  const [detailModal, setDetailModal] = useState<{ visible: boolean; title: string; content: ReactNode }>({ visible: false, title: '', content: null })
  const [drillState, setDrillState] = useState<DrillState>(initialDrill)
  const [expandedFile, setExpandedFile] = useState<string | null>(null)
  const [fileFunctions, setFileFunctions] = useState<Awaited<ReturnType<typeof getFileComplexity>>['items']>([])

  const alertsQuery = useQuery({
    queryKey: ['code-metrics-alerts'],
    queryFn: () => getAlerts().then(r => r.alerts),
  })
  const overviewQuery = useQuery({
    queryKey: ['code-metrics-overview', period],
    queryFn: () => getOverview(period),
    enabled: activeTab === 'overview',
    placeholderData: keepPreviousData,
  })
  const derivedQuery = useQuery({
    queryKey: ['code-metrics-derived', period],
    queryFn: () => getDerivedMetrics(period),
    enabled: activeTab === 'overview',
    placeholderData: keepPreviousData,
  })
  const complexityQuery = useQuery({
    queryKey: ['code-metrics-complexity'],
    queryFn: () => getComplexity(100).then(r => r.items),
    enabled: activeTab === 'complexity',
    placeholderData: keepPreviousData,
  })
  const duplicationQuery = useQuery({
    queryKey: ['code-metrics-duplication'],
    queryFn: () => getDuplication(100).then(r => r.items),
    enabled: activeTab === 'duplication',
    placeholderData: keepPreviousData,
  })
  const heatmapQuery = useQuery({
    queryKey: ['code-metrics-heatmap'],
    queryFn: () => getHeatmap(50).then(r => r.items),
    enabled: activeTab === 'heatmap',
    placeholderData: keepPreviousData,
  })
  const trendsQuery = useQuery({
    queryKey: ['code-metrics-trends', period],
    queryFn: () => getTrends(period).then(r => r.items),
    enabled: activeTab === 'trends',
    placeholderData: keepPreviousData,
  })
  const ciCorrelationQuery = useQuery({
    queryKey: ['code-metrics-ci-correlation', period],
    queryFn: () => getCICorrelation(period).then(r => r.items),
    enabled: activeTab === 'ci-correlation',
    placeholderData: keepPreviousData,
  })

  useEffect(() => {
    if (
      overviewQuery.isError ||
      complexityQuery.isError ||
      duplicationQuery.isError ||
      heatmapQuery.isError ||
      trendsQuery.isError ||
      ciCorrelationQuery.isError
    ) {
      message.error('加载数据失败')
    }
  }, [
    overviewQuery.isError,
    complexityQuery.isError,
    duplicationQuery.isError,
    heatmapQuery.isError,
    trendsQuery.isError,
    ciCorrelationQuery.isError,
  ])

  const alerts = alertsQuery.data ?? []
  const overview = overviewQuery.data ?? null
  const derived = derivedQuery.data ?? null
  const complexity = complexityQuery.data ?? []
  const duplication = duplicationQuery.data ?? []
  const heatmap = heatmapQuery.data ?? []
  const trends = trendsQuery.data ?? []
  const ciCorrelation = ciCorrelationQuery.data ?? []

  const openDrill = (title: string, view: DrillView) => setDrillState({ open: true, title, stack: [view] })

  const openTrendSnapshotModal = (data: TrendItem & { fixme_count?: number; hack_count?: number }) => {
    const todoTotal = (data.todo_count ?? 0) + (data.fixme_count ?? 0) + (data.hack_count ?? 0)
    setDetailModal({
      visible: true,
      title: `快照详情: ${data.date}`,
      content: (
        <Row gutter={[16, 16]} className="cm-kpi-row">
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="代码行数" value={data.total_loc} /></div></Col>
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="函数总数" value={data.total_functions} /></div></Col>
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="健康度" value={data.health_score} /></div></Col>
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="超大复杂度" value={data.cc_huge_count} /></div></Col>
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="重复率" value={data.dup_ratio} suffix="%" /></div></Col>
          <Col xs={12} sm={8} md={6}><div className="cm-kpi-tile"><Statistic title="Lint错误" value={data.lint_errors} /></div></Col>
          <Col xs={12} sm={8} md={6}>
            <div className="cm-kpi-tile">
              <Tooltip title="趋势快照中的 TODO / FIXME / HACK 合计总数">
                <Statistic title="TODO/FIXME（含 HACK）" value={todoTotal} />
              </Tooltip>
            </div>
          </Col>
        </Row>
      ),
    })
  }

  const ensureComplexity = async () => {
    try {
      return await queryClient.ensureQueryData({
        queryKey: ['code-metrics-complexity'],
        queryFn: () => getComplexity(100).then(r => r.items),
      })
    } catch {
      return complexity
    }
  }
  const ensureDuplication = async () => {
    try {
      return await queryClient.ensureQueryData({
        queryKey: ['code-metrics-duplication'],
        queryFn: () => getDuplication(100).then(r => r.items),
      })
    } catch {
      return duplication
    }
  }

  const radarData = overview?.health_scores ? [
    { dimension: '复杂度', score: overview.health_scores.complexity || 0 },
    { dimension: '重复率', score: overview.health_scores.duplication || 0 },
    { dimension: '函数体量', score: overview.health_scores.method_size || 0 },
    { dimension: '技术债务', score: overview.health_scores.tech_debt || 0 },
    { dimension: 'Lint', score: overview.health_scores.lint || 0 },
  ] : []

  const languagePieData = overview?.language_loc
    ? Object.entries(groupLanguageLoc(overview.language_loc))
        .filter(([, value]) => value > 0)
        .map(([name, value]) => ({ name, value }))
    : []

  const modulePieData = overview?.module_loc
    ? Object.entries(overview.module_loc)
        .filter(([, value]) => value > 0)
        .map(([name, value]) => ({ name, value }))
    : []

  const tabItems = [
    {
      key: 'overview',
      label: '总览',
      children: (
        <div style={{ position: 'relative' }} aria-busy={overviewQuery.isFetching || undefined}>
          {overviewQuery.isFetching && Boolean(overview) && <RefreshProgress label="正在刷新代码度量总览" />}
          {overviewQuery.isLoading && !overview ? (
            <section className="ws-section-card">
              <LoadingState layout="section" label="正在加载代码度量总览…" />
            </section>
          ) : !overview?.has_data ? (
            <section className="ws-section-card">
              <div className="ws-empty-state">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="暂无代码度量数据，请等待 CI 采集"
                />
              </div>
            </section>
          ) : (
            <div className={`ws-stack${overviewQuery.isPlaceholderData ? ' ws-stale' : ''}`}>
              <section className="ws-kpi-band ws-kpi-band--cols-6" aria-label="代码度量核心指标">
                <div className="ws-kpi-item">
                  <Statistic
                    title="健康度评分"
                    value={overview.health_score || 0}
                    suffix="/100"
                    valueStyle={{
                      color:
                        (overview.health_score || 0) >= 80
                          ? 'var(--cm-success)'
                          : (overview.health_score || 0) >= 60
                            ? 'var(--cm-warning)'
                            : 'var(--cm-danger)',
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="ws-kpi-item ws-kpi-item--interactive"
                  onClick={() => openDrill('代码行数分布', { kind: 'loc-breakdown' })}
                >
                  <Statistic title="代码行数" value={overview.metrics?.total_loc || 0} />
                  <Text type="secondary" style={{ fontSize: 12 }}>点击查看语言/模块分布</Text>
                </button>
                <button
                  type="button"
                  className="ws-kpi-item ws-kpi-item--interactive"
                  onClick={() => openDrill('函数总数明细', { kind: 'functions' })}
                >
                  <Statistic title="函数总数" value={overview.metrics?.total_functions || 0} />
                  <Text type="secondary" style={{ fontSize: 12 }}>点击查看函数列表</Text>
                </button>
                <button
                  type="button"
                  className="ws-kpi-item ws-kpi-item--interactive"
                  onClick={() => openDrill('文件总数明细', { kind: 'files' })}
                >
                  <Statistic title="文件总数" value={overview.metrics?.total_files || 0} />
                  <Text type="secondary" style={{ fontSize: 12 }}>点击查看文件列表</Text>
                </button>
                <button
                  type="button"
                  className="ws-kpi-item ws-kpi-item--interactive"
                  onClick={async () => {
                    const items = await ensureComplexity()
                    setDetailModal({
                      visible: true,
                      title: '超大复杂度函数列表',
                      content: (
                        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="超大复杂度函数列表">
                          <Table
                            dataSource={items}
                            rowKey={(r) => `${r.file_path}:${r.function_name}`}
                            scroll={{ x: 640 }}
                            columns={[
                              { title: '函数', dataIndex: 'function_name', width: 200 },
                              { title: '文件', dataIndex: 'file_path', ellipsis: true },
                              { title: '复杂度', dataIndex: 'cyclomatic_complexity', width: 80, render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : 'warning'}>{v}</Tag> },
                            ]}
                            pagination={{ pageSize: 10 }}
                          />
                        </div>
                      ),
                    })
                  }}
                >
                  <Statistic
                    title="超大复杂度函数"
                    value={overview.metrics?.cc_huge_count || 0}
                    valueStyle={{ color: (overview.metrics?.cc_huge_count || 0) > 0 ? 'var(--cm-danger)' : 'var(--cm-success)' }}
                  />
                </button>
                <button
                  type="button"
                  className="ws-kpi-item ws-kpi-item--interactive"
                  onClick={async () => {
                    const items = await ensureDuplication()
                    setDetailModal({
                      visible: true,
                      title: '重复代码块列表',
                      content: (
                        <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="重复代码块列表">
                          <Table
                            dataSource={items}
                            rowKey={(r) => `${r.file_a}:${r.file_b}`}
                            scroll={{ x: 760 }}
                            columns={[
                              { title: '文件 A', dataIndex: 'file_a', ellipsis: true },
                              { title: '文件 B', dataIndex: 'file_b', ellipsis: true },
                              { title: '重复行数', dataIndex: 'lines', width: 100 },
                              { title: '代码片段', dataIndex: 'fragment', ellipsis: true, width: 300 },
                            ]}
                            pagination={{ pageSize: 10 }}
                          />
                        </div>
                      ),
                    })
                  }}
                >
                  <Statistic
                    title="重复率"
                    value={overview.metrics?.dup_ratio || 0}
                    precision={2}
                    suffix="%"
                    valueStyle={{ color: (overview.metrics?.dup_ratio || 0) > 10 ? 'var(--cm-danger)' : 'var(--cm-success)' }}
                  />
                </button>
              </section>

              <div className="ws-bento-3col">
                <section className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <div className="ws-section-title">健康度雷达图</div>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    {radarData.length > 0 ? (
                      <div className="ws-chart-stage">
                        <ResponsiveContainer width="100%" height={300}>
                          <RadarChart data={radarData}>
                            <PolarGrid stroke={ct.grid} />
                            <PolarAngleAxis dataKey="dimension" tick={{ fill: ct.textSecondary }} />
                            <PolarRadiusAxis domain={[0, 100]} tick={{ fill: ct.textSecondary }} axisLine={false} />
                            <RechartsTooltip {...rechartsTooltipProps(ct)} />
                            <Radar
                              name="评分"
                              dataKey="score"
                              stroke={ct.primary}
                              fill={ct.primary}
                              fillOpacity={ct.isDark ? 0.35 : 0.25}
                            />
                          </RadarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无健康度评分数据" />
                      </div>
                    )}
                  </div>
                </section>
                <section className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <div className="ws-section-title">语言分布</div>
                    </div>
                    {languagePieData.length > 0 && (
                      <div className="ws-section-actions">
                        <Text type="secondary" style={{ fontSize: 12 }}>点击扇区下钻</Text>
                      </div>
                    )}
                  </div>
                  <div className="ws-section-body">
                    {languagePieData.length > 0 ? (
                      <div className="ws-chart-stage">
                        <ResponsiveContainer width="100%" height={300}>
                          <PieChart>
                            <Pie
                              data={languagePieData}
                              dataKey="value"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={48}
                              outerRadius={82}
                              paddingAngle={1}
                              onClick={(e) => {
                                if (e && e.name) openDrill(`语言下钻: ${e.name}`, { kind: 'drilldown', language: e.name })
                              }}
                            >
                              {languagePieData.map((_, i) => <Cell key={i} fill={ct.series[i % ct.series.length]} />)}
                            </Pie>
                            <Legend wrapperStyle={{ color: ct.textSecondary }} />
                            <RechartsTooltip
                              {...rechartsTooltipProps(ct)}
                              formatter={(v) => `${Number(v).toLocaleString()} 行`}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无语言分布数据" />
                      </div>
                    )}
                  </div>
                </section>
                <section className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <div className="ws-section-title">模块分布</div>
                    </div>
                    {modulePieData.length > 0 && (
                      <div className="ws-section-actions">
                        <Text type="secondary" style={{ fontSize: 12 }}>点击扇区下钻</Text>
                      </div>
                    )}
                  </div>
                  <div className="ws-section-body">
                    {modulePieData.length > 0 ? (
                      <div className="ws-chart-stage">
                        <ResponsiveContainer width="100%" height={300}>
                          <PieChart>
                            <Pie
                              data={modulePieData}
                              dataKey="value"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={48}
                              outerRadius={82}
                              paddingAngle={1}
                              onClick={(e) => {
                                if (e && e.name) openDrill(`模块下钻: ${e.name}`, { kind: 'drilldown', module: e.name })
                              }}
                            >
                              {modulePieData.map((_, i) => <Cell key={i} fill={ct.series[i % ct.series.length]} />)}
                            </Pie>
                            <Legend wrapperStyle={{ color: ct.textSecondary }} />
                            <RechartsTooltip
                              {...rechartsTooltipProps(ct)}
                              formatter={(v) => `${Number(v).toLocaleString()} 行`}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无模块分布数据" />
                      </div>
                    )}
                  </div>
                </section>
              </div>

              <section className="ws-section-card ws-section-card--flush">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">更多指标</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  <div className="ws-kpi-band ws-kpi-band--cols-5 cm-embedded-kpi-band" aria-label="更多代码质量指标">
                    <Statistic title="平均复杂度" value={overview.metrics?.cc_per_method || 0} precision={1} />
                    <Statistic title="最大复杂度" value={overview.metrics?.cc_maximum || 0} />
                    <Statistic title="重复块数" value={overview.metrics?.dup_blocks || 0} />
                    <Statistic title="Lint 错误" value={overview.metrics?.lint_errors || 0} />
                    <button
                      type="button"
                      className="ws-kpi-item ws-kpi-item--interactive"
                      onClick={() => {
                        const todoCount = overview.metrics?.todo_count || 0
                        const fixmeCount = overview.metrics?.fixme_count || 0
                        setDetailModal({
                          visible: true,
                          title: 'TODO / FIXME 统计',
                          content: (
                            <div className="ws-kpi-band ws-kpi-band--cols-3">
                              <Statistic title="TODO/FIXME 合计" value={todoCount + fixmeCount} />
                              <Statistic title="TODO" value={todoCount} />
                              <Statistic title="FIXME" value={fixmeCount} />
                            </div>
                          ),
                        })
                      }}
                    >
                      <Statistic title="TODO/FIXME" value={(overview.metrics?.todo_count || 0) + (overview.metrics?.fixme_count || 0)} />
                      <Text type="secondary" style={{ fontSize: 12 }}>点击查看明细</Text>
                    </button>
                  </div>
                </div>
              </section>

              {derived && (
                <section className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <div className="ws-section-title">PR 衍生指标</div>
                    </div>
                  </div>
                  <div className="ws-section-body">
                    <div className="ws-stack">
                      <div className="ws-kpi-band ws-kpi-band--cols-3" aria-label="PR 变更规模">
                        <Statistic title="PR 总数" value={derived.pr_count} />
                        <Statistic title="新增行数" value={derived.total_additions} />
                        <Statistic title="删除行数" value={derived.total_deletions} />
                      </div>
                      <div className="ws-bento-2col">
                        <div className="cm-dist-box">
                          <Text strong>PR 大小分布</Text>
                          <div className="cm-dist-list">
                            {Object.entries(derived.size_distribution).map(([k, v]) => (
                              <div key={k} className="cm-dist-row">
                                <Text>{k}</Text>
                                <Tag className="cm-tabular" style={{ marginInlineEnd: 0 }}>{v}</Tag>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="cm-dist-box">
                          <Text strong>修改类型分布</Text>
                          <div className="cm-dist-list">
                            {Object.entries(derived.type_distribution).map(([k, v]) => (
                              <div key={k} className="cm-dist-row">
                                <Text>{k}</Text>
                                <Tag className="cm-tabular" style={{ marginInlineEnd: 0 }}>{v}</Tag>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              <div className="cm-snapshot-footer">
                <Text type="secondary" style={{ fontSize: 12 }}>
                  快照日期: {overview.snapshot_date} | 状态: {overview.collection_status}
                </Text>
              </div>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'complexity',
      label: '复杂度',
      children: (
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-busy={complexityQuery.isFetching || undefined}
        >
          {complexityQuery.isFetching && !complexityQuery.isLoading && <RefreshProgress label="正在刷新复杂度数据" />}
          <div className="ws-section-body">
            {complexityQuery.isLoading && complexity.length === 0 ? (
              <LoadingState layout="section" label="正在加载复杂度数据…" />
            ) : complexity.length === 0 ? (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无复杂度数据" />
              </div>
            ) : (
              <div className={`ws-table-scroll${complexityQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="函数圈复杂度列表">
                <Table
                  dataSource={complexity}
                  rowKey={(r) => `${r.file_path}:${r.function_name}`}
                  size="small"
                  scroll={{ x: 880 }}
                  expandable={{
                    expandedRowKeys: expandedFile ? [expandedFile] : [],
                    onExpand: async (expanded: boolean, record: ComplexityItem) => {
                      if (expanded) {
                        setExpandedFile(`${record.file_path}:${record.function_name}`)
                        try {
                          const r = await getFileComplexity(record.file_path)
                          setFileFunctions(r.items)
                        } catch { setFileFunctions([]) }
                      } else {
                        setExpandedFile(null)
                      }
                    },
                    expandedRowRender: () => (
                      <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="文件内函数复杂度列表">
                        <Table
                          dataSource={fileFunctions}
                          rowKey="function_name"
                          size="small"
                          scroll={{ x: 570 }}
                          columns={[
                            { title: '函数', dataIndex: 'function_name', width: 250 },
                            { title: '复杂度', dataIndex: 'cyclomatic_complexity', width: 80 },
                            { title: '嵌套深度', dataIndex: 'max_nesting_depth', width: 80 },
                            { title: '行数', dataIndex: 'function_lines', width: 80 },
                            { title: '起始行', dataIndex: 'start_line', width: 80 },
                          ]}
                          pagination={false}
                        />
                      </div>
                    ),
                  }}
                  columns={[
                    { title: '函数', dataIndex: 'function_name', width: 200 },
                    { title: '文件', dataIndex: 'file_path', width: 300, ellipsis: true },
                    { title: '语言', dataIndex: 'language', width: 80, render: (v: string) => v ? <Tag color={v === 'Python' ? 'processing' : 'warning'}>{v}</Tag> : '—' },
                    { title: '圈复杂度', dataIndex: 'cyclomatic_complexity', width: 100, sorter: (a: ComplexityItem, b: ComplexityItem) => (a.cyclomatic_complexity || 0) - (b.cyclomatic_complexity || 0), render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : (v || 0) > 15 ? 'warning' : 'success'}>{v}</Tag> },
                    { title: '嵌套深度', dataIndex: 'max_nesting_depth', width: 100 },
                    { title: '函数行数', dataIndex: 'function_lines', width: 100 },
                  ]}
                  pagination={{ pageSize: 20 }}
                />
              </div>
            )}
          </div>
        </section>
      ),
    },
    {
      key: 'duplication',
      label: '重复率',
      children: (
        <section
          className="ws-section-card ws-section-card--flush"
          style={{ position: 'relative' }}
          aria-busy={duplicationQuery.isFetching || undefined}
        >
          {duplicationQuery.isFetching && !duplicationQuery.isLoading && <RefreshProgress label="正在刷新重复率数据" />}
          <div className="ws-section-body">
            {duplicationQuery.isLoading && duplication.length === 0 ? (
              <LoadingState layout="section" label="正在加载重复率数据…" />
            ) : duplication.length === 0 ? (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无重复率数据" />
              </div>
            ) : (
              <div className={`ws-table-scroll${duplicationQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="代码重复率列表">
                <Table
                  dataSource={duplication}
                  rowKey={(r) => `${r.file_a}:${r.file_b}`}
                  size="small"
                  scroll={{ x: 760 }}
                  columns={[
                    { title: '文件 A', dataIndex: 'file_a', ellipsis: true },
                    { title: '文件 B', dataIndex: 'file_b', ellipsis: true },
                    { title: '重复行数', dataIndex: 'lines', width: 100, sorter: (a: DuplicationItem, b: DuplicationItem) => a.lines - b.lines },
                    { title: '代码片段', dataIndex: 'fragment', ellipsis: true, width: 300 },
                  ]}
                  pagination={{ pageSize: 20 }}
                />
              </div>
            )}
          </div>
        </section>
      ),
    },
    {
      key: 'heatmap',
      label: '热力图',
      children: (
        <div className="ws-stack" style={{ position: 'relative' }} aria-busy={heatmapQuery.isFetching || undefined}>
          {heatmapQuery.isFetching && !heatmapQuery.isLoading && <RefreshProgress label="正在刷新热力图数据" />}
          <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="热力图操作栏">
            <div className="ws-command-bar__start">
              <Text type="secondary">按近期 PR 变更频次统计热点文件，点击行可查看详情</Text>
            </div>
            <div className="ws-command-bar__end">
              <Button icon={<SyncOutlined />} loading={syncing} onClick={async () => {
                setSyncing(true)
                try {
                  const r = await syncHeatmap(30)
                  message.success(`同步完成: ${r.updated} 个文件`)
                  await queryClient.invalidateQueries({ queryKey: ['code-metrics-heatmap'] })
                } catch { message.error('同步失败') }
                finally { setSyncing(false) }
              }}>从 PR 数据同步热力图</Button>
            </div>
          </div>
          <section className="ws-section-card ws-section-card--flush">
            <div className="ws-section-body">
              {heatmapQuery.isLoading && heatmap.length === 0 ? (
                <LoadingState layout="section" label="正在加载热力图数据…" />
              ) : heatmap.length === 0 ? (
                <div className="ws-empty-state">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无热力图数据" />
                </div>
              ) : (
                <div className={`ws-table-scroll${heatmapQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="代码变更热力图表格">
                  <Table
                    dataSource={heatmap}
                    rowKey="file_path"
                    size="small"
                    scroll={{ x: 720 }}
                    columns={[
                      { title: '文件路径', dataIndex: 'file_path', ellipsis: true },
                      { title: '变更次数', dataIndex: 'change_count', width: 100, sorter: (a: HeatmapItem, b: HeatmapItem) => a.change_count - b.change_count, render: (v: number) => <Tag color={v > 20 ? 'error' : v > 10 ? 'warning' : 'processing'}>{v}</Tag> },
                      { title: 'Bug 修复次数', dataIndex: 'bug_fix_count', width: 120 },
                      { title: '最后变更', dataIndex: 'last_changed', width: 180 },
                    ]}
                    onRow={(record: HeatmapItem) => ({
                      style: { cursor: 'pointer' },
                      onClick: async () => {
                        try {
                          const detail = await getFileHeatmapDetail(record.file_path)
                          setDetailModal({
                            visible: true,
                            title: `文件变更详情: ${record.file_path}`,
                            content: (
                              <div className="ws-kpi-band ws-kpi-band--cols-3">
                                <Statistic title="变更次数" value={detail.change_count || 0} />
                                <Statistic title="Bug修复次数" value={detail.bug_fix_count || 0} />
                                <Statistic title="最后变更" value={detail.last_changed || 'N/A'} />
                              </div>
                            ),
                          })
                        } catch { message.error('加载详情失败') }
                      },
                    })}
                    pagination={{ pageSize: 20 }}
                  />
                </div>
              )}
            </div>
          </section>
        </div>
      ),
    },
    {
      key: 'trends',
      label: '趋势',
      children: (
        <div className="ws-stack" style={{ position: 'relative' }} aria-busy={trendsQuery.isFetching || undefined}>
          {trendsQuery.isFetching && !trendsQuery.isLoading && <RefreshProgress label="正在刷新代码趋势" />}
          <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="趋势周期筛选">
            <div className="ws-command-bar__start">
              <Select
                aria-label="趋势统计周期"
                value={period}
                onChange={setPeriod}
                style={{ width: 130 }}
                options={[
                  { label: '近 30 天', value: 30 },
                  { label: '近 90 天', value: 90 },
                  { label: '近 180 天', value: 180 },
                  { label: '近 365 天', value: 365 },
                ]}
              />
            </div>
            <div className="ws-command-bar__end">
              <Text type="secondary">点击图表数据点查看快照详情</Text>
            </div>
          </div>
          {trendsQuery.isLoading && trends.length === 0 ? (
            <section className="ws-section-card">
              <LoadingState layout="section" label="正在加载代码趋势…" />
            </section>
          ) : (
            <div className={`ws-bento-2col${trendsQuery.isPlaceholderData ? ' ws-stale' : ''}`}>
              <section className="ws-section-card">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">代码规模趋势</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  {trends.length ? (
                    <div className="ws-chart-stage">
                      <ResponsiveContainer width="100%" height={280}>
                        <LineChart data={trends} onClick={(e) => {
                          if (e && e.activePayload && e.activePayload[0]) {
                            openTrendSnapshotModal(e.activePayload[0].payload as TrendItem)
                          }
                        }}>
                          <CartesianGrid {...rechartsGridProps(ct)} />
                          <XAxis dataKey="date" {...axisProps} />
                          <YAxis yAxisId="left" {...axisProps} tick={{ fill: ct.primary }} axisLine={{ stroke: ct.primary }} />
                          <YAxis yAxisId="right" orientation="right" {...axisProps} tick={{ fill: ct.success }} axisLine={{ stroke: ct.success }} />
                          <RechartsTooltip {...rechartsTooltipProps(ct)} />
                          <Legend wrapperStyle={{ color: ct.textSecondary }} />
                          <Line yAxisId="left" type="monotone" dataKey="total_loc" name="代码行数" stroke={ct.primary} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                          <Line yAxisId="right" type="monotone" dataKey="total_functions" name="函数总数" stroke={ct.success} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="ws-empty-state">
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
                    </div>
                  )}
                </div>
              </section>
              <section className="ws-section-card">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">质量趋势</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  {trends.length ? (
                    <div className="ws-chart-stage">
                      <ResponsiveContainer width="100%" height={280}>
                        <LineChart data={trends} onClick={(e) => {
                          if (e && e.activePayload && e.activePayload[0]) {
                            openTrendSnapshotModal(e.activePayload[0].payload as TrendItem)
                          }
                        }}>
                          <CartesianGrid {...rechartsGridProps(ct)} />
                          <XAxis dataKey="date" {...axisProps} />
                          <YAxis yAxisId="left" domain={[0, 100]} {...axisProps} tick={{ fill: ct.primary }} axisLine={{ stroke: ct.primary }} />
                          <YAxis yAxisId="right" orientation="right" {...axisProps} />
                          <RechartsTooltip {...rechartsTooltipProps(ct)} />
                          <Legend wrapperStyle={{ color: ct.textSecondary }} />
                          <Line yAxisId="left" type="monotone" dataKey="health_score" name="健康度" stroke={ct.primary} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                          <Line yAxisId="right" type="monotone" dataKey="cc_per_method" name="平均复杂度" stroke={ct.warning} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                          <Line yAxisId="right" type="monotone" dataKey="dup_ratio" name="重复率(%)" stroke={ct.danger} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="ws-empty-state">
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'compare',
      label: '版本对比',
      children: (
        <div className="ws-stack">
          <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="版本对比筛选">
            <div className="ws-command-bar__start">
              <Input aria-label="基准版本 Tag A" placeholder="Tag A (如 v0.13.0)" value={tagA} onChange={e => setTagA(e.target.value)} style={{ width: 200 }} />
              <ArrowRightOutlined aria-hidden="true" style={{ color: 'var(--text-tertiary)' }} />
              <Input aria-label="目标版本 Tag B" placeholder="Tag B (如 v0.18.0)" value={tagB} onChange={e => setTagB(e.target.value)} style={{ width: 200 }} />
            </div>
            <div className="ws-command-bar__end">
              <Button type="primary" loading={comparing} disabled={!tagA || !tagB} onClick={async () => {
                setComparing(true)
                try {
                  const result = await compareVersions(tagA, tagB)
                  setCompareResult(result)
                  if (result.error) message.warning(result.error)
                } catch (e) { message.error('对比失败') }
                finally { setComparing(false) }
              }}>对比</Button>
            </div>
          </div>
          <section className="ws-section-card ws-section-card--flush">
            <div className="ws-section-body">
              {compareResult?.a && compareResult?.b ? (
                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="版本指标对比表">
                  <Table
                    size="small"
                    scroll={{ x: 620 }}
                    dataSource={Object.keys(compareResult.a)
                      .filter(k => k !== 'tag' && k !== 'snapshot_date')
                      .map(k => {
                        const aVal = compareResult.a![k]
                        const bVal = compareResult.b![k]
                        const rawDelta = compareResult.deltas[k] ?? (
                          typeof aVal === 'number' && typeof bVal === 'number' ? bVal - aVal : 0
                        )
                        return {
                          key: k,
                          metric: COMPARE_METRIC_LABELS[k] || k,
                          a: aVal,
                          b: bVal,
                          delta: Number(Number(rawDelta).toFixed(2)),
                        }
                      })}
                    columns={[
                      { title: '指标', dataIndex: 'metric', width: 200 },
                      { title: compareResult.a.tag || 'A', dataIndex: 'a', width: 150, render: (v: unknown) => <span className="cm-tabular">{String(v ?? '-')}</span> },
                      { title: compareResult.b.tag || 'B', dataIndex: 'b', width: 150, render: (v: unknown) => <span className="cm-tabular">{String(v ?? '-')}</span> },
                      {
                        title: '变化',
                        dataIndex: 'delta',
                        width: 120,
                        render: (v: number, record: { key: string }) => {
                          if (v === 0) return <Tag className="cm-tabular">0</Tag>
                          const isHigherBetter = HIGHER_IS_BETTER_METRICS.has(record.key)
                          const isGood = isHigherBetter ? v > 0 : v < 0
                          const statusColor = isGood ? 'var(--cm-success)' : 'var(--cm-danger)'
                          const formatted = Number.isInteger(v) ? String(v) : v.toFixed(2)
                          return (
                            <Tag
                              className="cm-tabular"
                              style={{
                                color: statusColor,
                                borderColor: `color-mix(in srgb, ${statusColor} 32%, transparent)`,
                                background: `color-mix(in srgb, ${statusColor} 12%, transparent)`,
                              }}
                            >
                              {v > 0 ? '+' : ''}{formatted}
                            </Tag>
                          )
                        },
                      },
                    ]}
                    pagination={false}
                  />
                </div>
              ) : compareResult?.error ? (
                <div className="ws-empty-state">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={compareResult.error} />
                </div>
              ) : (
                <div className="ws-empty-state">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="输入两个 tag 进行对比" />
                </div>
              )}
            </div>
          </section>
        </div>
      ),
    },
    {
      key: 'ci-correlation',
      label: 'CI 关联',
      children: (
        <div style={{ position: 'relative' }} aria-busy={ciCorrelationQuery.isFetching || undefined}>
          {ciCorrelationQuery.isFetching && !ciCorrelationQuery.isLoading && <RefreshProgress label="正在刷新 CI 关联数据" />}
          {ciCorrelationQuery.isLoading && ciCorrelation.length === 0 ? (
            <section className="ws-section-card">
              <LoadingState layout="section" label="正在加载 CI 关联数据…" />
            </section>
          ) : ciCorrelation.length === 0 ? (
            <section className="ws-section-card">
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无关联数据" />
              </div>
            </section>
          ) : (
            <div className={`ws-bento-2col${ciCorrelationQuery.isPlaceholderData ? ' ws-stale' : ''}`}>
              <section className="ws-section-card">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">代码质量 vs CI 成功率</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  <div className="ws-chart-stage">
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={ciCorrelation}>
                        <CartesianGrid {...rechartsGridProps(ct)} />
                        <XAxis dataKey="date" {...axisProps} />
                        <YAxis yAxisId="left" {...axisProps} />
                        <YAxis yAxisId="right" orientation="right" {...axisProps} />
                        <RechartsTooltip {...rechartsTooltipProps(ct)} />
                        <Legend wrapperStyle={{ color: ct.textSecondary }} />
                        <Line yAxisId="left" type="monotone" dataKey="health_score" name="健康度" stroke={ct.primary} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                        <Line yAxisId="right" type="monotone" dataKey="ci_success_rate" name="CI 成功率(%)" stroke={ct.success} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </section>
              <section className="ws-section-card">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">超大复杂度函数 vs CI 成功率</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  <div className="ws-chart-stage">
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={ciCorrelation}>
                        <CartesianGrid {...rechartsGridProps(ct)} />
                        <XAxis dataKey="date" {...axisProps} />
                        <YAxis yAxisId="left" {...axisProps} />
                        <YAxis yAxisId="right" orientation="right" {...axisProps} />
                        <RechartsTooltip {...rechartsTooltipProps(ct)} />
                        <Legend wrapperStyle={{ color: ct.textSecondary }} />
                        <Line yAxisId="left" type="monotone" dataKey="cc_huge_count" name="超大复杂度函数数" stroke={ct.danger} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                        <Line yAxisId="right" type="monotone" dataKey="ci_success_rate" name="CI 成功率(%)" stroke={ct.success} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      ),
    },
  ]

  return (
    <div className="cm-page ws-container-scope ws-stack">
      <div className="cm-page-header">
        <div className="cm-page-header-left">
          <Title level={3} style={{ margin: 0 }}>
            <CodeOutlined className="cm-title-icon" />
            代码度量看板
          </Title>
          <Text type="secondary">vllm-ascend 仓库代码质量量化度量 — 圈复杂度 / 重复率 / 技术债务</Text>
        </div>
        <div className="cm-page-header-actions">
          <Button icon={<ThunderboltOutlined />} loading={triggering} onClick={async () => {
            setTriggering(true)
            try {
              const r = await triggerCollection('main')
              if (r.status === 'triggered') message.success('采集任务已触发')
              else message.warning(r.message || '触发失败')
            } catch { message.error('触发失败') }
            finally { setTriggering(false) }
          }}>手动采集</Button>
          <Button icon={<DownloadOutlined />} onClick={async () => {
            try {
              const blob = await exportMetrics('csv', period)
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = 'code_metrics.csv'
              a.click()
              URL.revokeObjectURL(url)
              message.success('导出成功')
            } catch { message.error('导出失败') }
          }}>导出 CSV</Button>
        </div>
      </div>
      {alerts.length > 0 && (
        <Alert
          message={`代码度量告警 (${alerts.length})`}
          description={
            <ul className="cm-alert-list">
              {alerts.map((a, i) => (
                <li key={i}>
                  <Tag color={a.level === 'error' ? 'error' : a.level === 'warning' ? 'warning' : 'processing'}>{a.level}</Tag>
                  {a.message}
                </li>
              ))}
            </ul>
          }
          type="warning"
          showIcon
        />
      )}
      <Tabs className="workspace-tabs" activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
      <Modal
        open={detailModal.visible}
        title={detailModal.title}
        onCancel={() => setDetailModal({ ...detailModal, visible: false })}
        footer={null}
        width={800}
      >
        {detailModal.content}
      </Modal>
      <DrillModal
        state={drillState}
        onClose={() => setDrillState((s) => ({ ...s, open: false }))}
        languageLoc={overview?.language_loc || {}}
        moduleLoc={overview?.module_loc || {}}
      />
    </div>
  )
}

export default CodeMetricsBoard
