import { Descriptions, Space, Tag, Typography } from 'antd'

const { Text } = Typography

const INTERNAL_RIGHT_TOKENS = new Set([
  'lockfile',
  'resolved',
  'declared',
  'lockfile-constraints',
])

const KIND_LABELS: Record<string, string> = {
  declared_vs_resolved: '声明约束与锁文件版本不一致',
  declared_unsatisfiable: '多个声明来源约束不可同时满足',
  multi_version: '同一提交解析出多个版本',
  edge_vs_resolved: '父依赖约束与解析版本不一致',
  edge_unsatisfiable: '锁文件入边约束无法同时满足',
  metric_anomaly: '指标异常',
  stage_conflict: '声明与解析阶段不一致',
}

const METRIC_LABELS: Record<string, string> = {
  image_size: '镜像体积',
  duration: '构建时长',
  dependency_size: '依赖总体积',
}

function metricValue(metric: string, value: unknown): string {
  if (value == null || typeof value !== 'number') return '—'
  if (metric === 'duration') return `${Math.round(value / 60)} 分钟`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

interface FindingLike {
  left_component?: string | null
  right_component?: string | null
  evidence?: Record<string, unknown>
}

export function FindingComponentCell({ finding }: { finding: FindingLike }) {
  const left = finding.left_component || '—'
  const right = finding.right_component || null
  const kind = String(finding.evidence?.kind || '')
  const internalRight = !!right && INTERNAL_RIGHT_TOKENS.has(right)
  return (
    <Space size={6} wrap>
      <Tag color="blue" style={{ marginInlineEnd: 0 }}>{left}</Tag>
      {right && !internalRight && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          关联 <Tag style={{ marginInlineEnd: 0 }}>{right}</Tag>
        </Text>
      )}
      {internalRight && kind && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {KIND_LABELS[kind] || kind}
        </Text>
      )}
    </Space>
  )
}

const SEVERITY_RANK: Record<string, number> = { block: 0, warn: 1, info: 2 }
const KIND_RANK: Record<string, number> = {
  declared_vs_resolved: 0,
  declared_unsatisfiable: 0,
  multi_version: 0,
  edge_vs_resolved: 0,
  edge_unsatisfiable: 0,
  metric_anomaly: 1,
  stage_conflict: 2,
}

export function sortPreflightFindings<
  T extends { severity?: string; status?: string; evidence?: Record<string, unknown> },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const aPass = a.status === 'pass' || a.status === 'not_applicable'
    const bPass = b.status === 'pass' || b.status === 'not_applicable'
    if (aPass !== bPass) return aPass ? 1 : -1
    const severityDiff = (SEVERITY_RANK[a.severity || ''] ?? 9) - (SEVERITY_RANK[b.severity || ''] ?? 9)
    if (severityDiff !== 0) return severityDiff
    const aKind = KIND_RANK[String(a.evidence?.kind || '')] ?? 9
    const bKind = KIND_RANK[String(b.evidence?.kind || '')] ?? 9
    return aKind - bKind
  })
}

function MetricEvidence({ evidence }: { evidence: Record<string, unknown> }) {
  const metric = String(evidence.metric || '')
  return (
    <Descriptions size="small" column={2} bordered>
      <Descriptions.Item label="指标">{METRIC_LABELS[metric] || metric || '—'}</Descriptions.Item>
      <Descriptions.Item label="运行">
        {evidence.run_id != null ? String(evidence.run_id) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="实际值">{metricValue(metric, evidence.actual)}</Descriptions.Item>
      <Descriptions.Item label="基线中位数">{metricValue(metric, evidence.baseline)}</Descriptions.Item>
      <Descriptions.Item label="阈值">{metricValue(metric, evidence.threshold)}</Descriptions.Item>
      <Descriptions.Item label="样本数">
        {evidence.samples != null ? String(evidence.samples) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="比例">
        {evidence.ratio != null ? String(evidence.ratio) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="MAD">{metricValue(metric, evidence.mad)}</Descriptions.Item>
    </Descriptions>
  )
}

function constraintText(constraint: unknown): string {
  if (constraint == null) return '—'
  if (typeof constraint === 'string') return constraint
  if (typeof constraint !== 'object') return String(constraint)
  const item = constraint as Record<string, unknown>
  const parts: string[] = []
  if (item.parent) parts.push(`父依赖 ${String(item.parent)}`)
  if (item.specifier) parts.push(`要求 ${String(item.specifier)}`)
  if (item.source_file) parts.push(`来源 ${String(item.source_file)}`)
  if (parts.length === 0) return JSON.stringify(item)
  return parts.join(' · ')
}

function DependencyEvidence({ evidence }: { evidence: Record<string, unknown> }) {
  const resolvedVersions = Array.isArray(evidence.resolved_versions)
    ? evidence.resolved_versions.map(String)
    : Array.isArray(evidence.versions)
      ? evidence.versions.map(String)
      : []
  const constraints = Array.isArray(evidence.constraints) ? evidence.constraints : []
  const sourceFiles = Array.isArray(evidence.source_files)
    ? evidence.source_files.map(String)
    : []
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {resolvedVersions.length > 0 && (
        <Space wrap size={4}>
          <Text strong>解析版本</Text>
          {resolvedVersions.map((version) => (
            <Tag key={version} color="blue">{version}</Tag>
          ))}
        </Space>
      )}
      {constraints.length > 0 && (
        <div>
          <Text strong>约束来源</Text>
          <div style={{ marginTop: 4 }}>
            {constraints.map((constraint, index) => (
              <div key={index} style={{ fontSize: 12, lineHeight: 1.7 }}>
                {constraintText(constraint)}
              </div>
            ))}
          </div>
        </div>
      )}
      {evidence.parent != null && (
        <Text>
          父依赖：<Text strong>{String(evidence.parent)}</Text>
          {evidence.parent_version ? ` @ ${String(evidence.parent_version)}` : ''}
          {evidence.specifier ? ` · 要求 ${String(evidence.specifier)}` : ''}
        </Text>
      )}
      {evidence.specifier != null && evidence.parent == null && (
        <Text>约束：{String(evidence.specifier)}</Text>
      )}
      {evidence.source_file != null && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          来源：{String(evidence.source_file)}
        </Text>
      )}
      {sourceFiles.length > 0 && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          相关文件：{sourceFiles.join('，')}
        </Text>
      )}
      {evidence.note != null && (
        <Text type="secondary" style={{ fontSize: 12 }}>{String(evidence.note)}</Text>
      )}
    </Space>
  )
}

export function FindingEvidenceView({ evidence }: { evidence?: Record<string, unknown> }) {
  if (!evidence || Object.keys(evidence).length === 0) {
    return <Text type="secondary">暂无证据</Text>
  }
  const kind = String(evidence.kind || '')
  if (kind === 'metric_anomaly') {
    return <MetricEvidence evidence={evidence} />
  }
  if (
    kind === 'declared_vs_resolved'
    || kind === 'declared_unsatisfiable'
    || kind === 'multi_version'
    || kind === 'edge_vs_resolved'
    || kind === 'edge_unsatisfiable'
  ) {
    return <DependencyEvidence evidence={evidence} />
  }
  return (
    <pre
      style={{
        margin: 0,
        padding: 10,
        maxHeight: 320,
        overflow: 'auto',
        background: '#fafafa',
        borderRadius: 6,
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}
    >
      {JSON.stringify(evidence, null, 2)}
    </pre>
  )
}
