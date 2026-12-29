import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Tabs, Table, Statistic, Row, Col, Tag, Empty, Typography, Select, message, Button, Input, Space, Alert, Modal, Breadcrumb, Tooltip, Popover } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import { usePermissions } from '../hooks/usePermissions'
import { DownloadOutlined, SyncOutlined, ArrowRightOutlined, ThunderboltOutlined, FileTextOutlined, FunctionOutlined, BarsOutlined, GithubOutlined, LinkOutlined } from '@ant-design/icons'
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend,
  BarChart, Bar,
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
import { EChartBox, type EChartsOption } from '../components/charts/EChartBox'
import {
  ScoreArcStrip,
  SegmentedRatioBar,
  type ScoreArcItem,
  type SegmentedRatioSegment,
} from '../components/charts/primitives'
import { useChartPalette } from '../utils/chartPalette'
import './CodeMetricsBoard.css'

const { Text, Paragraph } = Typography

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

interface ModuleTreemapNode {
  name: string
  moduleKey?: string
  value?: number
  itemStyle?: { color: string }
  label?: { color: string }
  children?: ModuleTreemapNode[]
}

const LANG_GROUP_ORDER = ['C/C++', 'Python', 'CMake/Shell/YAML', 'JavaScript', 'Go', 'Java', 'Others'] as const

const RISK_RAMP_LIGHT = [
  { maxRatio: 0, label: '0%', bg: '#dbe7f6', ink: '#12233f' },
  { maxRatio: 0.15, label: '≤15%', bg: '#9bc0ee', ink: '#12233f' },
  { maxRatio: 0.3, label: '≤30%', bg: '#f3c072', ink: '#12233f' },
  { maxRatio: 0.5, label: '≤50%', bg: '#e6725a', ink: '#ffffff' },
  { maxRatio: Infinity, label: '>50%', bg: '#e02e3d', ink: '#ffffff' },
] as const

const RISK_RAMP_DARK = [
  { maxRatio: 0, label: '0%', bg: '#22334d', ink: '#eef4ff' },
  { maxRatio: 0.15, label: '≤15%', bg: '#2b5284', ink: '#eef4ff' },
  { maxRatio: 0.3, label: '≤30%', bg: '#8f611c', ink: '#fef3c7' },
  { maxRatio: 0.5, label: '≤50%', bg: '#b53d49', ink: '#fff1f2' },
  { maxRatio: Infinity, label: '>50%', bg: '#e03e4d', ink: '#ffffff' },
] as const

function resolveRiskRampStep(ratio: number, isDark: boolean) {
  const ramp = isDark ? RISK_RAMP_DARK : RISK_RAMP_LIGHT
  for (const step of ramp) {
    if (ratio <= step.maxRatio) return step
  }
  return ramp[ramp.length - 1]
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatCompactLoc(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}k`
  return value.toLocaleString()
}

function pickTileTextColor(color: string): string {
  const trimmed = color.trim()
  let rgb: [number, number, number] | null = null
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    if (hex.length === 6) {
      const n = Number.parseInt(hex, 16)
      if (!Number.isNaN(n)) rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    }
  } else {
    const m = trimmed.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i)
    if (m) rgb = [Number.parseFloat(m[1]), Number.parseFloat(m[2]), Number.parseFloat(m[3])]
  }
  if (!rgb) return '#ffffff'
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.36 ? '#0f172a' : '#ffffff'
}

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

const LOC_LANG_COLUMNS: ColumnsType<{ name: string; value: number; pct: number }> = [
  { title: '语言', dataIndex: 'name', width: 100, render: (v: string) => <Tag color="processing">{v}</Tag> },
  { title: '代码行数', dataIndex: 'value', width: 120, render: (v: number) => <span className="cm-tabular">{v.toLocaleString()}</span> },
  { title: '占比', dataIndex: 'pct', width: 80, render: (v: number) => <span className="cm-tabular">{v.toFixed(1)}%</span> },
  { title: '操作', width: 80, render: () => <a>下钻 →</a> },
]

const LOC_MOD_COLUMNS: ColumnsType<{ name: string; value: number; pct: number }> = [
  { title: '模块', dataIndex: 'name', width: 120, render: (v: string) => <Tag color="success">{v}</Tag> },
  { title: '代码行数', dataIndex: 'value', width: 120, render: (v: number) => <span className="cm-tabular">{v.toLocaleString()}</span> },
  { title: '占比', dataIndex: 'pct', width: 80, render: (v: number) => <span className="cm-tabular">{v.toFixed(1)}%</span> },
  { title: '操作', width: 80, render: () => <a>下钻 →</a> },
]

const FUNCTIONS_COLUMNS: ColumnsType<FunctionDetailItem> = [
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
]

const DRILLDOWN_TOP_FILES_COLUMNS: ColumnsType<FileAggItem> = [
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
]

const DRILLDOWN_TOP_FUNCTIONS_COLUMNS: ColumnsType<FunctionDetailItem> = [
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
]

const MODAL_COMPLEXITY_COLUMNS: ColumnsType<ComplexityItem> = [
  { title: '函数', dataIndex: 'function_name', width: 200 },
  { title: '文件', dataIndex: 'file_path', ellipsis: true },
  { title: '复杂度', dataIndex: 'cyclomatic_complexity', width: 80, render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : 'warning'}>{v}</Tag> },
]

const MODAL_DUPLICATION_COLUMNS: ColumnsType<DuplicationItem> = [
  { title: '文件 A', dataIndex: 'file_a', ellipsis: true },
  { title: '文件 B', dataIndex: 'file_b', ellipsis: true },
  { title: '重复行数', dataIndex: 'lines', width: 100 },
  { title: '代码片段', dataIndex: 'fragment', ellipsis: true, width: 300 },
]

const COMPLEXITY_EXPANDED_COLUMNS = [
  { title: '函数', dataIndex: 'function_name', width: 250 },
  { title: '复杂度', dataIndex: 'cyclomatic_complexity', width: 80 },
  { title: '嵌套深度', dataIndex: 'max_nesting_depth', width: 80 },
  { title: '行数', dataIndex: 'function_lines', width: 80 },
  { title: '起始行', dataIndex: 'start_line', width: 80 },
]

const COMPLEXITY_COLUMNS: ColumnsType<ComplexityItem> = [
  { title: '函数', dataIndex: 'function_name', width: 200 },
  { title: '文件', dataIndex: 'file_path', width: 300, ellipsis: true },
  { title: '语言', dataIndex: 'language', width: 80, render: (v: string) => v ? <Tag color={v === 'Python' ? 'processing' : 'warning'}>{v}</Tag> : '—' },
  { title: '圈复杂度', dataIndex: 'cyclomatic_complexity', width: 100, sorter: (a: ComplexityItem, b: ComplexityItem) => (a.cyclomatic_complexity || 0) - (b.cyclomatic_complexity || 0), render: (v: number) => <Tag color={(v || 0) > 20 ? 'error' : (v || 0) > 15 ? 'warning' : 'success'}>{v}</Tag> },
  { title: '嵌套深度', dataIndex: 'max_nesting_depth', width: 100 },
  { title: '函数行数', dataIndex: 'function_lines', width: 100 },
]

const DUPLICATION_COLUMNS: ColumnsType<DuplicationItem> = [
  { title: '文件 A', dataIndex: 'file_a', ellipsis: true },
  { title: '文件 B', dataIndex: 'file_b', ellipsis: true },
  { title: '重复行数', dataIndex: 'lines', width: 100, sorter: (a: DuplicationItem, b: DuplicationItem) => a.lines - b.lines },
  { title: '代码片段', dataIndex: 'fragment', ellipsis: true, width: 300 },
]

const HEATMAP_COLUMNS: ColumnsType<HeatmapItem> = [
  {
    title: '文件路径',
    dataIndex: 'file_path',
    ellipsis: true,
    render: (v: string) => toRepoRelativePath(v),
  },
  {
    title: '变更次数',
    dataIndex: 'change_count',
    width: 100,
    align: 'right',
    sorter: (a: HeatmapItem, b: HeatmapItem) => a.change_count - b.change_count,
    render: (v: number) => <Tag className="cm-tabular" color={v > 20 ? 'error' : v > 10 ? 'warning' : 'processing'}>{v}</Tag>,
  },
  {
    title: 'Bug 修复次数',
    dataIndex: 'bug_fix_count',
    width: 118,
    align: 'right',
    sorter: (a: HeatmapItem, b: HeatmapItem) => a.bug_fix_count - b.bug_fix_count,
    render: (v: number) => <span className="cm-tabular">{v}</span>,
  },
  {
    title: 'Bug 占比',
    key: 'bug_ratio',
    width: 100,
    align: 'right',
    sorter: (a: HeatmapItem, b: HeatmapItem) =>
      a.bug_fix_count / Math.max(a.change_count, 1) - b.bug_fix_count / Math.max(b.change_count, 1),
    render: (_: unknown, r: HeatmapItem) => {
      const pct = Math.round((r.bug_fix_count / Math.max(r.change_count, 1)) * 100)
      const color = pct > 50 ? 'error' : pct > 25 ? 'warning' : 'default'
      return <Tag className="cm-tabular" color={color}>{pct}%</Tag>
    },
  },
  { title: '最后变更', dataIndex: 'last_changed', width: 170, render: (v: string | null) => <span className="cm-tabular">{v || '—'}</span> },
  {
    title: 'GitHub',
    key: 'github',
    width: 72,
    align: 'center',
    render: (_: unknown, r: HeatmapItem) => (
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
]

const TREND_PERIOD_OPTIONS = [
  { label: '近 30 天', value: 30 },
  { label: '近 90 天', value: 90 },
  { label: '近 180 天', value: 180 },
  { label: '近 365 天', value: 365 },
]

const LocBreakdownView = memo(function LocBreakdownView({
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
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])

  const langRows = useMemo(() => {
    const groupedLang = groupLanguageLoc(languageLoc)
    const totalLang = Object.values(groupedLang).reduce((a, b) => a + b, 0) || 1
    return Object.entries(groupedLang)
      .map(([name, value]) => ({ name, value, pct: (value / totalLang) * 100 }))
      .sort((a, b) => b.value - a.value)
  }, [languageLoc])

  const modRows = useMemo(() => {
    const totalMod = Object.values(moduleLoc).reduce((a, b) => a + b, 0) || 1
    return Object.entries(moduleLoc)
      .map(([name, value]) => ({ name, value, pct: (value / totalMod) * 100 }))
      .sort((a, b) => b.value - a.value)
  }, [moduleLoc])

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
                <CartesianGrid {...gridProps} horizontal={false} vertical />
                <XAxis type="number" {...axisProps} />
                <YAxis type="category" dataKey="name" width={80} {...axisProps} />
                <RechartsTooltip
                  {...tooltipProps}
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
              columns={LOC_LANG_COLUMNS}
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
                <CartesianGrid {...gridProps} horizontal={false} vertical />
                <XAxis type="number" {...axisProps} />
                <YAxis type="category" dataKey="name" width={90} {...axisProps} />
                <RechartsTooltip
                  {...tooltipProps}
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
              columns={LOC_MOD_COLUMNS}
            />
          </div>
        </div>
      </section>
    </div>
  )
})

const FilesListView = memo(function FilesListView({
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

  const columns: ColumnsType<FileAggItem> = useMemo(
    () => [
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
    ],
    [onOpenFile],
  )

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
            columns={columns}
          />
        </div>
      )}
    </div>
  )
})

const FunctionsListView = memo(function FunctionsListView({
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
            columns={FUNCTIONS_COLUMNS}
          />
        </div>
      )}
    </div>
  )
})

const DrilldownView = memo(function DrilldownView({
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
                columns={DRILLDOWN_TOP_FILES_COLUMNS}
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
                columns={DRILLDOWN_TOP_FUNCTIONS_COLUMNS}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  )
})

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
  const can = usePermissions()
  const canDetail = can('code.detail')
  const canSync = can('code.sync')
  const ct = useChartTheme()
  const palette = useChartPalette()
  const axisProps = useMemo(() => rechartsAxisProps(ct), [ct])
  const gridProps = useMemo(() => rechartsGridProps(ct), [ct])
  const tooltipProps = useMemo(() => rechartsTooltipProps(ct), [ct])
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState('overview')
  const [period, setPeriod] = useState(30)
  const [activeLangKey, setActiveLangKey] = useState<string | null>(null)
  const [heatmapSearch, setHeatmapSearch] = useState('')

  const [compareResult, setCompareResult] = useState<CompareResult | null>(null)
  const [tagA, setTagA] = useState('')
  const [tagB, setTagB] = useState('')
  const [comparing, setComparing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [triggering, setTriggering] = useState(false)

  const [detailModal, setDetailModal] = useState<{ visible: boolean; title: string; content: ReactNode; requiresDetail?: boolean }>({ visible: false, title: '', content: null })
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
  const complexity = useMemo(() => complexityQuery.data ?? [], [complexityQuery.data])
  const duplication = useMemo(() => duplicationQuery.data ?? [], [duplicationQuery.data])
  const heatmap = useMemo(() => heatmapQuery.data ?? [], [heatmapQuery.data])
  const trends = trendsQuery.data ?? []
  const ciCorrelation = ciCorrelationQuery.data ?? []

  const filteredHeatmap = useMemo(() => {
    const q = heatmapSearch.trim().toLowerCase()
    if (!q) return heatmap
    return heatmap.filter((item) => item.file_path.toLowerCase().includes(q))
  }, [heatmap, heatmapSearch])

  const openDrill = useCallback(
    (title: string, view: DrillView) => setDrillState({ open: true, title, stack: [view] }),
    [],
  )

  const openHeatmapFileDetail = useCallback(async (filePath: string) => {
    if (!canDetail) {
      window.open(githubFileUrl(filePath), '_blank', 'noopener,noreferrer')
      return
    }
    try {
      const detail = await getFileHeatmapDetail(filePath)
      const changeCount = detail.change_count || 0
      const bugFixCount = detail.bug_fix_count || 0
      const bugRatio = changeCount > 0 ? Math.round((bugFixCount / changeCount) * 100) : 0
      const url = githubFileUrl(filePath)
      setDetailModal({
        visible: true,
        requiresDetail: true,
        title: `文件变更详情: ${toRepoRelativePath(filePath)}`,
        content: (
          <div className="ws-stack ws-stack--sm">
            <div className="ws-kpi-band ws-kpi-band--cols-4">
              <div className="ws-kpi-item ws-kpi-item--quiet">
                <span className="ws-kpi-label">变更次数</span>
                <span className="ws-kpi-value">{changeCount}</span>
              </div>
              <div className={`ws-kpi-item ${bugFixCount > 0 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
                <span className="ws-kpi-label">Bug 修复次数</span>
                <span className="ws-kpi-value">{bugFixCount}</span>
              </div>
              <div className={`ws-kpi-item ${bugRatio > 50 ? 'ws-kpi-item--danger' : bugRatio > 25 ? 'ws-kpi-item--warning' : 'ws-kpi-item--quiet'}`}>
                <span className="ws-kpi-label">Bug 占比</span>
                <span className="ws-kpi-value">{bugRatio}%</span>
              </div>
              <div className="ws-kpi-item ws-kpi-item--quiet">
                <span className="ws-kpi-label">最后变更</span>
                <span className="ws-kpi-value" style={{ fontSize: 14 }}>{detail.last_changed || 'N/A'}</span>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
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
            </div>
          </div>
        ),
      })
    } catch {
      message.error('加载详情失败')
    }
  }, [canDetail])

  const openTrendSnapshotModal = useCallback((data: TrendItem & { fixme_count?: number; hack_count?: number }) => {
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
  }, [])

  const ensureComplexity = useCallback(async () => {
    try {
      return await queryClient.ensureQueryData({
        queryKey: ['code-metrics-complexity'],
        queryFn: () => getComplexity(100).then(r => r.items),
      })
    } catch {
      return complexity
    }
  }, [complexity, queryClient])

  const ensureDuplication = useCallback(async () => {
    try {
      return await queryClient.ensureQueryData({
        queryKey: ['code-metrics-duplication'],
        queryFn: () => getDuplication(100).then(r => r.items),
      })
    } catch {
      return duplication
    }
  }, [duplication, queryClient])

  const healthScoreItems = useMemo<ScoreArcItem[]>(() => {
    const hs = overview?.health_scores
    if (!hs) return []
    return [
      { key: 'complexity', label: '圈复杂度', score: Math.round(hs.complexity ?? 0), max: 100, weight: 0.2, target: 80 },
      { key: 'security', label: '安全规范', score: Math.round(hs.security ?? 0), max: 100, weight: 0.2, target: 80 },
      { key: 'duplication', label: '代码重复率', score: Math.round(hs.duplication ?? 0), max: 100, weight: 0.15, target: 80 },
      { key: 'method_size', label: '函数体量', score: Math.round(hs.method_size ?? 0), max: 100, weight: 0.15, target: 80 },
      { key: 'tech_debt', label: '技术债务', score: Math.round(hs.tech_debt ?? 0), max: 100, weight: 0.15, target: 80 },
      { key: 'lint', label: 'Lint 规范', score: Math.round(hs.lint ?? 0), max: 100, weight: 0.15, target: 80 },
    ]
  }, [overview?.health_scores])

  const languageBreakdown = useMemo(() => {
    if (!overview?.language_loc) {
      return {
        items: [] as Array<{ name: string; value: number; pct: number; color: string }>,
        segments: [] as SegmentedRatioSegment[],
        total: 0,
      }
    }
    const entries = Object.entries(groupLanguageLoc(overview.language_loc))
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
    const total = entries.reduce((sum, [, value]) => sum + value, 0)
    const items = entries.map(([name, value], idx) => ({
      name,
      value,
      pct: total > 0 ? (value / total) * 100 : 0,
      color: palette.series[idx % palette.series.length],
    }))
    const segments: SegmentedRatioSegment[] = items.map((item) => ({
      key: item.name,
      label: item.name,
      value: item.value,
      color: item.color,
      title: `${item.name}: ${item.value.toLocaleString()} 行 (${item.pct.toFixed(1)}%)`,
    }))
    return { items, segments, total }
  }, [overview?.language_loc, palette.series])

  const moduleEntries = useMemo(() => {
    if (!overview?.module_loc) return []
    return Object.entries(overview.module_loc)
      .filter(([, value]) => value > 0)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
  }, [overview?.module_loc])

  const moduleTreemapOption = useMemo<EChartsOption>(() => {
    const totalLoc = moduleEntries.reduce((sum, item) => sum + item.value, 0) || 1
    const hasNested = moduleEntries.some((item) => item.name.includes('/'))
    const topEntries = moduleEntries.slice(0, 14)
    const tailSum = moduleEntries.slice(14).reduce((sum, item) => sum + item.value, 0)
    const normalizedEntries = tailSum > 0 ? [...topEntries, { name: '其他模块', value: tailSum }] : topEntries

    let seriesData: ModuleTreemapNode[]
    if (hasNested) {
      const grouped = new Map<string, Array<{ name: string; fullName: string; value: number }>>()
      for (const item of normalizedEntries) {
        const parts = item.name.split('/').filter(Boolean)
        const root = parts[0] || item.name
        const leaf = parts.length > 1 ? parts.slice(1).join('/') : root
        const bucket = grouped.get(root) ?? []
        bucket.push({ name: leaf, fullName: item.name, value: item.value })
        grouped.set(root, bucket)
      }
      seriesData = [...grouped.entries()].map(([root, children], idx) => {
        const color = palette.series[idx % palette.series.length]
        const textInk = pickTileTextColor(color)
        if (children.length === 1 && children[0].name === root) {
          return {
            name: root,
            moduleKey: root,
            value: children[0].value,
            itemStyle: { color },
            label: { color: textInk },
          }
        }
        return {
          name: root,
          moduleKey: root,
          itemStyle: { color },
          children: children.map((child) => ({
            name: child.name,
            moduleKey: child.fullName,
            value: child.value,
            itemStyle: { color },
            label: { color: textInk },
          })),
        }
      })
    } else {
      seriesData = normalizedEntries.map((item, idx) => {
        const color = palette.series[idx % palette.series.length]
        return {
          name: item.name,
          moduleKey: item.name === '其他模块' ? undefined : item.name,
          value: item.value,
          itemStyle: { color },
          label: { color: pickTileTextColor(color) },
        }
      })
    }

    return {
      animation: false,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (raw: unknown) => {
          const params = raw as { name?: string; value?: number; data?: { moduleKey?: string } }
          const label = escapeHtml(params.data?.moduleKey ?? params.name ?? '')
          const val = Number(params.value ?? 0)
          const pct = ((val / totalLoc) * 100).toFixed(1)
          const hint = canDetail && params.data?.moduleKey
            ? `<div style="margin-top:4px;color:${palette.textTertiary};font-size:11px">点击下钻查看模块文件与复杂度</div>`
            : ''
          return `<div><div style="font-weight:600;margin-bottom:2px">${label}</div><div style="font-variant-numeric:tabular-nums">${val.toLocaleString()} 行 (${pct}%)</div>${hint}</div>`
        },
      },
      series: [
        {
          type: 'treemap',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          leafDepth: 2,
          squareRatio: 0.618,
          itemStyle: {
            borderColor: palette.surface,
            borderWidth: 2,
            gapWidth: 2,
            borderRadius: 4,
          },
          upperLabel: {
            show: hasNested,
            height: 20,
            color: palette.textSecondary,
            backgroundColor: palette.isDark ? '#141e30' : '#f1f5f9',
            padding: [0, 6],
            fontSize: 11,
          },
          label: {
            show: true,
            position: 'insideTopLeft',
            padding: [6, 8],
            overflow: 'truncate',
            formatter: (raw: unknown) => {
              const params = raw as { name?: string; value?: number }
              const val = Number(params.value ?? 0)
              const pct = ((val / totalLoc) * 100).toFixed(1)
              return `${params.name ?? ''}\n${formatCompactLoc(val)} (${pct}%)`
            },
            fontSize: 12,
            lineHeight: 16,
            fontWeight: 500,
          },
          levels: [
            {
              itemStyle: {
                borderColor: palette.surface,
                borderWidth: 2,
                gapWidth: 2,
                borderRadius: 4,
              },
            },
            {
              itemStyle: {
                borderColor: palette.surface,
                borderWidth: 1,
                gapWidth: 1,
                borderRadius: 3,
              },
            },
          ],
          data: seriesData,
        },
      ],
    }
  }, [canDetail, moduleEntries, palette])

  const moduleTreemapEvents = useMemo(
    () =>
      canDetail
        ? {
            click: (raw: unknown) => {
              const params = raw as { data?: { moduleKey?: string }; name?: string }
              const modKey = params.data?.moduleKey
              if (modKey) {
                openDrill(`模块下钻: ${modKey}`, { kind: 'drilldown', module: modKey })
              }
            },
          }
        : undefined,
    [canDetail, openDrill],
  )

  const hotspotTreemapOption = useMemo<EChartsOption>(() => {
    const groups = new Map<string, Array<{
      name: string
      value: [number, number, number]
      filePath: string
      relPath: string
      changeCount: number
      bugFixCount: number
      bugRatio: number
      lastChanged: string | null
      itemStyle: { color: string }
      label: { color: string }
    }>>()

    for (const item of filteredHeatmap) {
      const rel = toRepoRelativePath(item.file_path)
      const parts = rel.split('/').filter(Boolean)
      const groupName = parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts.length === 2 ? parts[0] : '根目录'
      const fileName = parts[parts.length - 1] || rel
      const changeCount = Math.max(item.change_count, 1)
      const bugFixCount = Math.max(item.bug_fix_count, 0)
      const bugRatio = bugFixCount / changeCount
      const step = resolveRiskRampStep(bugRatio, palette.isDark)
      const list = groups.get(groupName) ?? []
      list.push({
        name: fileName,
        value: [changeCount, bugFixCount, Math.round(bugRatio * 100)],
        filePath: item.file_path,
        relPath: rel,
        changeCount: item.change_count,
        bugFixCount,
        bugRatio,
        lastChanged: item.last_changed,
        itemStyle: { color: step.bg },
        label: { color: step.ink },
      })
      groups.set(groupName, list)
    }

    const treeData = [...groups.entries()].map(([groupName, children]) => ({
      name: groupName,
      children,
    }))

    return {
      animation: false,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (raw: unknown) => {
          const params = raw as {
            name?: string
            data?: {
              relPath?: string
              changeCount?: number
              bugFixCount?: number
              bugRatio?: number
              lastChanged?: string | null
              children?: unknown[]
            }
          }
          if (!params.data?.relPath) {
            return `<div style="font-weight:600">${escapeHtml(params.name ?? '')}</div>`
          }
          const pct = Math.round((params.data.bugRatio ?? 0) * 100)
          const hint = canDetail ? '点击查看文件变更详情与 GitHub 链接' : '点击在 GitHub 查看文件'
          return [
            `<div style="font-weight:600;margin-bottom:4px;word-break:break-all">${escapeHtml(params.data.relPath)}</div>`,
            `<div style="font-variant-numeric:tabular-nums">变更次数：<strong>${params.data.changeCount ?? 0}</strong></div>`,
            `<div style="font-variant-numeric:tabular-nums">Bug 修复：<strong>${params.data.bugFixCount ?? 0}</strong> (${pct}%)</div>`,
            params.data.lastChanged
              ? `<div style="color:${palette.textSecondary};font-variant-numeric:tabular-nums">最后变更：${escapeHtml(params.data.lastChanged)}</div>`
              : '',
            `<div style="margin-top:4px;color:${palette.textTertiary};font-size:11px">${hint}</div>`,
          ].join('')
        },
      },
      series: [
        {
          type: 'treemap',
          left: 0,
          right: 0,
          top: 0,
          bottom: 28,
          roam: false,
          nodeClick: false,
          leafDepth: 2,
          squareRatio: 0.618,
          breadcrumb: {
            show: true,
            bottom: 0,
            height: 22,
            itemStyle: {
              color: palette.isDark ? '#202f46' : '#f1f5f9',
              borderColor: palette.tooltipBorder,
              borderWidth: 1,
              textStyle: { color: palette.textSecondary, fontSize: 11 },
            },
          },
          upperLabel: {
            show: true,
            height: 22,
            color: palette.textSecondary,
            backgroundColor: palette.isDark ? '#141e30' : '#f1f5f9',
            padding: [0, 6],
            fontSize: 11,
            fontWeight: 600,
          },
          label: {
            show: true,
            position: 'insideTopLeft',
            padding: [5, 7],
            overflow: 'truncate',
            formatter: (raw: unknown) => {
              const params = raw as {
                name?: string
                data?: { changeCount?: number; bugRatio?: number }
              }
              if (params.data?.changeCount === undefined) return params.name ?? ''
              const pct = Math.round((params.data.bugRatio ?? 0) * 100)
              return `${params.name ?? ''}\n${params.data.changeCount}次 · ${pct}% bug`
            },
            fontSize: 11,
            lineHeight: 15,
            fontWeight: 500,
          },
          levels: [
            {
              itemStyle: {
                borderColor: palette.surface,
                borderWidth: 2,
                gapWidth: 2,
                borderRadius: 4,
              },
            },
            {
              itemStyle: {
                borderColor: palette.surface,
                borderWidth: 1,
                gapWidth: 1,
                borderRadius: 3,
              },
            },
          ],
          data: treeData,
        },
      ],
    }
  }, [canDetail, filteredHeatmap, palette])

  const hotspotTreemapEvents = useMemo(
    () => ({
      click: (raw: unknown) => {
        const params = raw as { data?: { filePath?: string } }
        if (params.data?.filePath) {
          void openHeatmapFileDetail(params.data.filePath)
        }
      },
    }),
    [openHeatmapFileDetail],
  )

  const compareDataSource = useMemo(() => {
    if (!compareResult?.a || !compareResult?.b) return []
    return Object.keys(compareResult.a)
      .filter((k) => k !== 'tag' && k !== 'snapshot_date')
      .map((k) => {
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
      })
  }, [compareResult])

  const compareColumns = useMemo(
    () => [
      { title: '指标', dataIndex: 'metric', width: 200 },
      { title: compareResult?.a?.tag || 'A', dataIndex: 'a', width: 150, render: (v: unknown) => <span className="cm-tabular">{String(v ?? '-')}</span> },
      { title: compareResult?.b?.tag || 'B', dataIndex: 'b', width: 150, render: (v: unknown) => <span className="cm-tabular">{String(v ?? '-')}</span> },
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
                borderColor: `color-mix(in oklab, ${statusColor} 32%, transparent)`,
                background: `color-mix(in oklab, ${statusColor} 12%, transparent)`,
              }}
            >
              {v > 0 ? '+' : ''}{formatted}
            </Tag>
          )
        },
      },
    ],
    [compareResult?.a?.tag, compareResult?.b?.tag],
  )

  const renderDrillMetric = (title: string, value: number, hint: string, drillTitle: string, view: DrillView) => {
    const metric = <Statistic title={title} value={value} />
    if (!canDetail) return <div className="ws-kpi-item ws-kpi-item--quiet">{metric}</div>
    return (
      <button
        type="button"
        className="ws-kpi-item ws-kpi-item--quiet ws-kpi-item--interactive"
        onClick={() => openDrill(drillTitle, view)}
      >
        {metric}
        <Text type="secondary" style={{ fontSize: 12 }}>{hint}</Text>
      </button>
    )
  }

  const renderOverviewTab = () => {
    const healthScoreVal = overview?.health_score ?? null
    const healthGrade =
      healthScoreVal === null ? undefined : healthScoreVal >= 80 ? '健康' : healthScoreVal >= 60 ? '需关注' : '告警'
    const ccHugeCount = overview?.metrics?.cc_huge_count || 0
    const dupRatio = overview?.metrics?.dup_ratio || 0

    return (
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
              <div
                className={`ws-kpi-item ${
                  (overview.health_score || 0) >= 80
                    ? 'ws-kpi-item--success'
                    : (overview.health_score || 0) >= 60
                      ? 'ws-kpi-item--warning'
                      : 'ws-kpi-item--danger'
                }`}
              >
                <span className="ws-kpi-label">
                  <span className="ws-kpi-dot" aria-hidden="true" />
                  健康度评分
                </span>
                <span className="ws-kpi-value">
                  {overview.health_score || 0}
                  <span className="cm-kpi-suffix">/100</span>
                </span>
              </div>
              {renderDrillMetric('代码行数', overview.metrics?.total_loc || 0, '点击查看语言/模块分布', '代码行数分布', { kind: 'loc-breakdown' })}
              {renderDrillMetric('函数总数', overview.metrics?.total_functions || 0, '点击查看函数列表', '函数总数明细', { kind: 'functions' })}
              {renderDrillMetric('文件总数', overview.metrics?.total_files || 0, '点击查看文件列表', '文件总数明细', { kind: 'files' })}
              <button
                type="button"
                className={`ws-kpi-item ws-kpi-item--interactive ${ccHugeCount > 0 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}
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
                          columns={MODAL_COMPLEXITY_COLUMNS}
                          pagination={{ pageSize: 10 }}
                        />
                      </div>
                    ),
                  })
                }}
              >
                <span className="ws-kpi-label">
                  {ccHugeCount > 0 && <span className="ws-kpi-dot" aria-hidden="true" />}
                  超大复杂度函数
                </span>
                <span className="ws-kpi-value">{ccHugeCount.toLocaleString()}</span>
              </button>
              <button
                type="button"
                className={`ws-kpi-item ws-kpi-item--interactive ${dupRatio > 10 ? 'ws-kpi-item--danger' : 'ws-kpi-item--quiet'}`}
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
                          columns={MODAL_DUPLICATION_COLUMNS}
                          pagination={{ pageSize: 10 }}
                        />
                      </div>
                    ),
                  })
                }}
              >
                <span className="ws-kpi-label">
                  {dupRatio > 10 && <span className="ws-kpi-dot" aria-hidden="true" />}
                  重复率
                </span>
                <span className="ws-kpi-value">
                  {dupRatio.toFixed(2)}
                  <span className="cm-kpi-suffix">%</span>
                </span>
              </button>
            </section>

            <div className="ws-bento-5-7 ws-bento-align-start">
              <section className="ws-section-card">
                <div className="ws-section-header">
                  <div className="ws-section-header__copy">
                    <div className="ws-section-title">健康度评估拆解</div>
                    <div className="ws-section-subtitle">六维加权门禁评分（目标 ≥ 80）</div>
                  </div>
                </div>
                <div className="ws-section-body">
                  {healthScoreItems.length > 0 ? (
                    <ScoreArcStrip
                      score={healthScoreVal}
                      max={100}
                      size={128}
                      subtitle="综合健康分"
                      grade={healthGrade}
                      thresholds={[60, 80]}
                      items={healthScoreItems}
                      layout="horizontal"
                      ariaLabel="代码健康度六维评分"
                    />
                  ) : (
                    <div className="ws-empty-state">
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无健康度评分数据" />
                    </div>
                  )}
                </div>
              </section>

              <div className="ws-stack">
                <section className="ws-section-card">
                  <div className="ws-section-header">
                    <div className="ws-section-header__copy">
                      <div className="ws-section-title">语言分布</div>
                      {languageBreakdown.total > 0 && (
                        <div className="ws-section-subtitle cm-tabular">
                          共 {languageBreakdown.total.toLocaleString()} 行代码
                        </div>
                      )}
                    </div>
                    {canDetail && languageBreakdown.items.length > 0 && (
                      <div className="ws-section-actions">
                        <Text type="secondary" style={{ fontSize: 12 }}>点击分段下钻</Text>
                      </div>
                    )}
                  </div>
                  <div className="ws-section-body">
                    {languageBreakdown.items.length > 0 ? (
                      <div className="cm-lang-bar-wrap">
                        <SegmentedRatioBar
                          segments={languageBreakdown.segments}
                          height={24}
                          minSlicePx={6}
                          inlineLabelMinPct={10}
                          activeKey={activeLangKey}
                          onHover={setActiveLangKey}
                          onSelect={
                            canDetail
                              ? (lang) => openDrill(`语言下钻: ${lang}`, { kind: 'drilldown', language: lang })
                              : undefined
                          }
                          ariaLabel="语言代码行数比例分布"
                        />
                        <div className="cm-lang-legend" role="list" aria-label="语言代码行数图例">
                          {languageBreakdown.items.map((item) => {
                            const isDimmed = activeLangKey !== null && activeLangKey !== item.name
                            const cls = `cm-lang-chip${canDetail ? ' is-clickable' : ''}${isDimmed ? ' is-dimmed' : ''}`
                            const content = (
                              <>
                                <span className="cm-lang-dot" style={{ backgroundColor: item.color }} aria-hidden="true" />
                                <span className="cm-lang-name">{item.name}</span>
                                <span className="cm-lang-val cm-tabular">{formatCompactLoc(item.value)}</span>
                                <span className="cm-lang-pct cm-tabular">({item.pct.toFixed(1)}%)</span>
                              </>
                            )
                            return canDetail ? (
                              <button
                                key={item.name}
                                type="button"
                                role="listitem"
                                className={cls}
                                onMouseEnter={() => setActiveLangKey(item.name)}
                                onMouseLeave={() => setActiveLangKey(null)}
                                onClick={() => openDrill(`语言下钻: ${item.name}`, { kind: 'drilldown', language: item.name })}
                              >
                                {content}
                              </button>
                            ) : (
                              <span
                                key={item.name}
                                role="listitem"
                                className={cls}
                                onMouseEnter={() => setActiveLangKey(item.name)}
                                onMouseLeave={() => setActiveLangKey(null)}
                              >
                                {content}
                              </span>
                            )
                          })}
                        </div>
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
                      <div className="ws-section-title">模块分布（Treemap）</div>
                      <div className="ws-section-subtitle">面积映射模块代码行数占比</div>
                    </div>
                    {canDetail && moduleEntries.length > 0 && (
                      <div className="ws-section-actions">
                        <Text type="secondary" style={{ fontSize: 12 }}>点击区块下钻</Text>
                      </div>
                    )}
                  </div>
                  <div className="ws-section-body">
                    {moduleEntries.length > 0 ? (
                      <EChartBox
                        option={moduleTreemapOption}
                        height={240}
                        onEvents={moduleTreemapEvents}
                        ariaLabel="模块代码行数 Treemap 分布"
                      />
                    ) : (
                      <div className="ws-empty-state">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无模块分布数据" />
                      </div>
                    )}
                  </div>
                </section>
              </div>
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
    )
  }

  const renderComplexityTab = () => (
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
              expandable={canDetail ? {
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
                      columns={COMPLEXITY_EXPANDED_COLUMNS}
                      pagination={false}
                    />
                  </div>
                ),
              } : undefined}
              columns={COMPLEXITY_COLUMNS}
              pagination={{ pageSize: 20 }}
            />
          </div>
        )}
      </div>
    </section>
  )

  const renderDuplicationTab = () => (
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
              columns={DUPLICATION_COLUMNS}
              pagination={{ pageSize: 20 }}
            />
          </div>
        )}
      </div>
    </section>
  )

  const renderHeatmapTab = () => {
    const riskRamp = palette.isDark ? RISK_RAMP_DARK : RISK_RAMP_LIGHT
    return (
      <div className="ws-stack" style={{ position: 'relative' }} aria-busy={heatmapQuery.isFetching || undefined}>
        {heatmapQuery.isFetching && !heatmapQuery.isLoading && <RefreshProgress label="正在刷新热力图数据" />}
        <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="热力图操作栏">
          <div className="ws-command-bar__start">
            <Input.Search
              placeholder="搜索文件路径或模块"
              allowClear
              value={heatmapSearch}
              onChange={(e) => setHeatmapSearch(e.target.value)}
              style={{ width: 260, maxWidth: '100%' }}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              面积 = 变更频次 · 颜色 = Bug 修复占比{canDetail ? '，点击区块或行查看详情' : '，点击区块跳转 GitHub'}
            </Text>
          </div>
          <div className="ws-command-bar__end">
            {canSync && <Button icon={<SyncOutlined />} loading={syncing} onClick={async () => {
              setSyncing(true)
              try {
                const r = await syncHeatmap(30)
                message.success(`同步完成: ${r.updated} 个文件`)
                await queryClient.invalidateQueries({ queryKey: ['code-metrics-heatmap'] })
              } catch { message.error('同步失败') }
              finally { setSyncing(false) }
            }}>从 PR 数据同步热力图</Button>}
          </div>
        </div>

        <section className="ws-section-card">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">文件变更热点 Treemap</div>
              <div className="ws-section-subtitle">
                按目录聚类展示高频变更与高 Bug 修复率热点文件（共 {filteredHeatmap.length} 个文件）
              </div>
            </div>
            <div className="ws-section-actions">
              <div className="cm-risk-legend" aria-label="Bug 修复占比风险色阶">
                <span className="cm-risk-legend-title">Bug 占比</span>
                {riskRamp.map((step) => (
                  <span key={step.label} className="cm-risk-legend-step">
                    <span className="cm-risk-swatch" style={{ backgroundColor: step.bg }} aria-hidden="true" />
                    <span className="cm-tabular">{step.label}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="ws-section-body">
            {heatmapQuery.isLoading && heatmap.length === 0 ? (
              <LoadingState layout="section" label="正在加载热点热力图…" />
            ) : filteredHeatmap.length === 0 ? (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的热点文件数据" />
              </div>
            ) : (
              <div className={heatmapQuery.isPlaceholderData ? 'ws-stale' : undefined}>
                <EChartBox
                  option={hotspotTreemapOption}
                  height={360}
                  onEvents={hotspotTreemapEvents}
                  ariaLabel="文件变更热点 Treemap 热力图"
                />
              </div>
            )}
          </div>
        </section>

        <section className="ws-section-card ws-section-card--flush">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <div className="ws-section-title">热点文件明细</div>
            </div>
            <div className="ws-section-actions">
              <Text type="secondary" className="cm-tabular" style={{ fontSize: 12 }}>
                共 {filteredHeatmap.length} 条
              </Text>
            </div>
          </div>
          <div className="ws-section-body">
            {heatmapQuery.isLoading && heatmap.length === 0 ? (
              <LoadingState layout="section" label="正在加载热力图数据…" />
            ) : filteredHeatmap.length === 0 ? (
              <div className="ws-empty-state">
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无热力图数据" />
              </div>
            ) : (
              <div className={`ws-table-scroll${heatmapQuery.isPlaceholderData ? ' ws-stale' : ''}`} tabIndex={0} role="region" aria-label="代码变更热力图表格">
                <Table
                  dataSource={filteredHeatmap}
                  rowKey="file_path"
                  size="small"
                  scroll={{ x: 760 }}
                  columns={HEATMAP_COLUMNS}
                  onRow={canDetail ? (record: HeatmapItem) => ({
                    style: { cursor: 'pointer' },
                    onClick: () => {
                      void openHeatmapFileDetail(record.file_path)
                    },
                  }) : undefined}
                  pagination={{ pageSize: 20 }}
                />
              </div>
            )}
          </div>
        </section>
      </div>
    )
  }

  const renderTrendsTab = () => (
    <div className="ws-stack" style={{ position: 'relative' }} aria-busy={trendsQuery.isFetching || undefined}>
      {trendsQuery.isFetching && !trendsQuery.isLoading && <RefreshProgress label="正在刷新代码趋势" />}
      <div className="ws-command-bar ws-command-bar--subtle" role="toolbar" aria-label="趋势周期筛选">
        <div className="ws-command-bar__start">
          <Select
            aria-label="趋势统计周期"
            value={period}
            onChange={setPeriod}
            style={{ width: 130 }}
            options={TREND_PERIOD_OPTIONS}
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
                      <CartesianGrid {...gridProps} />
                      <XAxis dataKey="date" {...axisProps} />
                      <YAxis yAxisId="left" {...axisProps} tick={{ fill: ct.primary }} axisLine={{ stroke: ct.primary }} />
                      <YAxis yAxisId="right" orientation="right" {...axisProps} tick={{ fill: ct.success }} axisLine={{ stroke: ct.success }} />
                      <RechartsTooltip {...tooltipProps} />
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
                      <CartesianGrid {...gridProps} />
                      <XAxis dataKey="date" {...axisProps} />
                      <YAxis yAxisId="left" domain={[0, 100]} {...axisProps} tick={{ fill: ct.primary }} axisLine={{ stroke: ct.primary }} />
                      <YAxis yAxisId="right" orientation="right" {...axisProps} />
                      <RechartsTooltip {...tooltipProps} />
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
  )

  const renderCompareTab = () => (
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
            } catch { message.error('对比失败') }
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
                dataSource={compareDataSource}
                columns={compareColumns}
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
  )

  const renderCICorrelationTab = () => (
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
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="date" {...axisProps} />
                    <YAxis yAxisId="left" {...axisProps} />
                    <YAxis yAxisId="right" orientation="right" {...axisProps} />
                    <RechartsTooltip {...tooltipProps} />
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
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="date" {...axisProps} />
                    <YAxis yAxisId="left" {...axisProps} />
                    <YAxis yAxisId="right" orientation="right" {...axisProps} />
                    <RechartsTooltip {...tooltipProps} />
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
  )

  const tabItems = [
    { key: 'overview', label: '总览', children: activeTab === 'overview' ? renderOverviewTab() : null },
    { key: 'complexity', label: '复杂度', children: activeTab === 'complexity' ? renderComplexityTab() : null },
    { key: 'duplication', label: '重复率', children: activeTab === 'duplication' ? renderDuplicationTab() : null },
    { key: 'heatmap', label: '热力图', children: activeTab === 'heatmap' ? renderHeatmapTab() : null },
    { key: 'trends', label: '趋势', children: activeTab === 'trends' ? renderTrendsTab() : null },
    { key: 'compare', label: '版本对比', children: activeTab === 'compare' ? renderCompareTab() : null },
    { key: 'ci-correlation', label: 'CI 关联', children: activeTab === 'ci-correlation' ? renderCICorrelationTab() : null },
  ]

  const canExport = can('code.export')

  return (
    <div className="cm-page ws-container-scope ws-stack">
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
      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={tabItems}
        tabBarExtraContent={(canSync || canExport) ? (
          <Space size={8}>
            {canSync && (
              <Button icon={<ThunderboltOutlined />} loading={triggering} onClick={async () => {
                setTriggering(true)
                try {
                  const r = await triggerCollection('main')
                  if (r.status === 'triggered') message.success('采集任务已触发')
                  else message.warning(r.message || '触发失败')
                } catch { message.error('触发失败') }
                finally { setTriggering(false) }
              }}>手动采集</Button>
            )}
            {canExport && (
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
            )}
          </Space>
        ) : undefined}
      />
      {(!detailModal.requiresDetail || canDetail) && (
        <Modal
          open={detailModal.visible}
          title={detailModal.title}
          onCancel={() => setDetailModal({ ...detailModal, visible: false })}
          footer={null}
          width={800}
        >
          {detailModal.content}
        </Modal>
      )}
      {canDetail && (
        <DrillModal
          state={drillState}
          onClose={() => setDrillState((s) => ({ ...s, open: false }))}
          languageLoc={overview?.language_loc || {}}
          moduleLoc={overview?.module_loc || {}}
        />
      )}
    </div>
  )
}

export default CodeMetricsBoard
