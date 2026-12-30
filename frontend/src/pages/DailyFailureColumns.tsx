import { useEffect, useState } from 'react'
import {
  Button,
  Checkbox,
  Dropdown,
  Input,
  Popconfirm,
  Popover,
  Space,
  Tag,
  Tooltip,
  Typography,
  type MenuProps,
} from 'antd'
import {
  CloseCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  GithubOutlined,
  LoadingOutlined,
  RobotOutlined,
  SyncOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { getAnalysisProgressSummary } from '../components/CIAnalysisProgress'
import type { DailyFailureJob } from '../services/ci'
import { PROBLEM_CATEGORY_MAP, type FailureAnalysis } from '../services/failureAnalysis'
import { formatTimezone } from '../utils/timezone'
import {
  formatProblemCategories,
  isProgressResolved,
  parseProblemCategories,
  resolveAnalysisCategoryDisplay,
  resolveBranch,
  resolveHardwareInfo,
  resolveModelName,
  type DailyFailureRow,
  type GroupRowIds,
  type InlineRowUpdates,
  type InlineTagOption,
  type PageRowSpans,
  type ProblemCategoryMeta,
} from './dailyFailureHelpers'

const { Text } = Typography
const { TextArea } = Input

export const STATUS_CONFIG: Record<string, { color: string; icon: React.ReactNode; label: string }> = {
  '未处理': { color: 'error', icon: <ExclamationCircleOutlined />, label: '未处理' },
  '处理中': { color: 'warning', icon: <SyncOutlined spin />, label: '处理中' },
  '已关闭': { color: 'default', icon: <CloseCircleOutlined />, label: '已关闭' },
}

export function renderPrLink(value: string | null | undefined) {
  if (!value) return <Text type="secondary">-</Text>
  const trimmed = value.trim()
  if (!trimmed) return <Text type="secondary">-</Text>
  if (/^https?:\/\//i.test(trimmed)) {
    const prMatch = trimmed.match(/\/pull\/(\d+)/)
    return (
      <a href={trimmed} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
        {prMatch ? `#${prMatch[1]}` : '查看PR'}
      </a>
    )
  }
  const normalized = trimmed.replace(/^#/, '')
  if (/^\d+$/.test(normalized)) {
    return (
      <a
        href={`https://github.com/vllm-project/vllm-ascend/pull/${normalized}`}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        #{normalized}
      </a>
    )
  }
  return <Text>{trimmed}</Text>
}

export function InlinePrCell({
  value,
  placeholder = 'PR号或链接',
  onSave,
}: {
  value: string
  placeholder?: string
  onSave: (nextValue: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  if (!editing) {
    return (
      <div
        className="ci-failure-inline-cell"
        role="button"
        tabIndex={0}
        title={value ? '点击空白处或编辑图标修改 PR' : '点击填写 PR 号或链接'}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) return
          e.stopPropagation()
          setDraft(value)
          setEditing(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setDraft(value)
            setEditing(true)
          }
        }}
      >
        {value ? (
          <Space size={4} wrap>
            {renderPrLink(value)}
            <EditOutlined style={{ fontSize: 11, color: 'var(--text-tertiary)' }} />
          </Space>
        ) : null}
      </div>
    )
  }

  const commit = () => {
    const trimmed = draft.trim()
    setEditing(false)
    if (trimmed !== value) {
      onSave(trimmed)
    }
  }

  return (
    <Input
      autoFocus
      size="small"
      value={draft}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          setDraft(value)
          setEditing(false)
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

export function InlineTextCell({
  value,
  placeholder,
  multiline = true,
  onSave,
}: {
  value: string
  placeholder: string
  multiline?: boolean
  onSave: (nextValue: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  if (!editing) {
    return (
      <div
        className="ci-failure-inline-cell"
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation()
          setDraft(value)
          setEditing(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setDraft(value)
            setEditing(true)
          }
        }}
      >
        {value ? <div className="ci-failure-wrap-text">{value}</div> : null}
      </div>
    )
  }

  const commit = () => {
    const trimmed = draft.trim()
    setEditing(false)
    if (trimmed !== value) {
      onSave(trimmed)
    }
  }

  if (!multiline) {
    return (
      <Input
        autoFocus
        size="small"
        value={draft}
        placeholder={placeholder}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            setDraft(value)
            setEditing(false)
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          }
        }}
      />
    )
  }

  return (
    <TextArea
      autoFocus
      value={draft}
      placeholder={placeholder}
      autoSize={{ minRows: 2, maxRows: 5 }}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          setDraft(value)
          setEditing(false)
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          commit()
        }
      }}
    />
  )
}

export function InlineTagSelect({
  value,
  options,
  placeholder = '请选择',
  onChange,
}: {
  value?: string
  options: InlineTagOption[]
  placeholder?: string
  onChange: (next: string | null) => void
}) {
  const selected = value
    ? (options.find((opt) => opt.value === value) || { value, label: value, color: 'default' })
    : null
  const items: MenuProps['items'] = [
    ...options.map((opt) => ({
      key: opt.value,
      label: <Tag color={opt.color} style={{ marginInlineEnd: 0 }}>{opt.label}</Tag>,
    })),
    ...(selected
      ? [
          { type: 'divider' as const },
          {
            key: '__clear__',
            label: <Text type="secondary">清空</Text>,
          },
        ]
      : []),
  ]
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <Dropdown
        trigger={['click']}
        menu={{
          selectable: true,
          selectedKeys: value ? [value] : [],
          items,
          onClick: ({ key, domEvent }) => {
            domEvent.stopPropagation()
            onChange(key === '__clear__' ? null : key)
          },
        }}
      >
        {selected ? (
          <Tag
            color={selected.color}
            title="点击修改或清空"
            style={{ cursor: 'pointer', marginInlineEnd: 0 }}
          >
            {selected.label}
          </Tag>
        ) : (
          <div className="ci-inline-tag-empty-trigger" title="点击选择">
            <Tag className="ci-inline-tag-placeholder">
              {placeholder}
            </Tag>
          </div>
        )}
      </Dropdown>
    </span>
  )
}

export function InlineMultiTagSelect({
  values,
  options,
  allOptionsMap,
  placeholder = '请选择',
  onChange,
}: {
  values: string[]
  options: InlineTagOption[]
  allOptionsMap?: Record<string, { color: string; label: string }>
  placeholder?: string
  onChange: (next: string[]) => void
}) {
  const selectedSet = new Set(values)
  const activeOptionValues = new Set(options.map((opt) => opt.value))
  const retainedDisabledValues = values.filter((val) => !activeOptionValues.has(val))

  const resolveTagInfo = (val: string) => (
    options.find((opt) => opt.value === val)
    || (allOptionsMap?.[val] ? { value: val, label: allOptionsMap[val].label, color: allOptionsMap[val].color } : null)
    || { value: val, label: val, color: 'default' }
  )

  const toggleValue = (target: string) => {
    const next = selectedSet.has(target)
      ? values.filter((v) => v !== target)
      : [...values, target]
    onChange(next)
  }

  const content = (
    <div className="ci-inline-multi-popover" onClick={(e) => e.stopPropagation()}>
      {options.length === 0 && retainedDisabledValues.length === 0 ? (
        <div style={{ padding: '4px 6px' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            暂无已启用分类，请在「分类配置」中启用
          </Text>
        </div>
      ) : (
        <>
          {options.map((opt) => {
            const checked = selectedSet.has(opt.value)
            return (
              <div
                key={opt.value}
                className="ci-inline-multi-option"
                onClick={() => toggleValue(opt.value)}
              >
                <Checkbox checked={checked} tabIndex={-1} style={{ pointerEvents: 'none' }} />
                <Tag color={opt.color} style={{ marginInlineEnd: 0 }}>{opt.label}</Tag>
              </div>
            )
          })}
          {retainedDisabledValues.map((val) => {
            const info = resolveTagInfo(val)
            return (
              <div
                key={val}
                className="ci-inline-multi-option"
                onClick={() => toggleValue(val)}
              >
                <Checkbox checked tabIndex={-1} style={{ pointerEvents: 'none' }} />
                <Tag color={info.color} style={{ marginInlineEnd: 0 }}>{info.label}</Tag>
                <Text type="secondary" style={{ fontSize: 11 }}>已停用</Text>
              </div>
            )
          })}
        </>
      )}
      {values.length > 0 && (
        <div className="ci-inline-multi-footer">
          <span>已选 {values.length} 项</span>
          <Button
            type="link"
            size="small"
            style={{ padding: 0, height: 'auto', fontSize: 12 }}
            onClick={() => onChange([])}
          >
            清空
          </Button>
        </div>
      )}
    </div>
  )

  return (
    <span onClick={(e) => e.stopPropagation()}>
      <Popover trigger="click" placement="bottomLeft" content={content}>
        {values.length > 0 ? (
          <Space size={[4, 4]} wrap style={{ cursor: 'pointer' }} title="点击修改（支持多选）">
            {values.map((val) => {
              const info = resolveTagInfo(val)
              return (
                <Tag key={val} color={info.color} style={{ cursor: 'pointer', marginInlineEnd: 0 }}>
                  {info.label}
                </Tag>
              )
            })}
          </Space>
        ) : (
          <div className="ci-inline-tag-empty-trigger" title="点击选择（支持多选）">
            <Tag className="ci-inline-tag-placeholder">
              {placeholder}
            </Tag>
          </div>
        )}
      </Popover>
    </span>
  )
}

function isCompactTableViewport(): boolean {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(max-width: 1440px)').matches
  }
  return window.innerWidth <= 1440
}

const STICKY_GROUP_LABEL_STYLE = {
  position: 'sticky' as const,
  top: 52,
}

export function buildJobColumns(
  pageRowSpans: PageRowSpans,
  groupRowIds: GroupRowIds,
  selectedIdSet: Set<number>,
  analysisByJobId: Map<number, FailureAnalysis>,
  submittingJobIds: Set<number>,
  cancellingJobIds: Set<number>,
  onToggleGroupSelect: (ids: number[]) => void,
  onAnalyzeRow: (record: DailyFailureRow) => void,
  onCancelRow: (record: DailyFailureRow) => void,
  onOpenAnalysis: (record: DailyFailureRow) => void,
  onEditRow: (record: DailyFailureRow) => void,
  onDeleteRow: (record: DailyFailureRow) => void,
  onUpdateProgress: (record: DailyFailureRow, progress: string) => void,
  onUpdateField: (record: DailyFailureRow, patch: InlineRowUpdates) => void,
  enabledCategoryOptions: InlineTagOption[],
  categoryMetaMap: Record<string, ProblemCategoryMeta>,
  can: (code: string) => boolean,
  canUpdate: (job: DailyFailureJob) => boolean,
  canSelect: boolean,
) {
  const isCompactViewport = isCompactTableViewport()
  const actionCount = [
    can('ci.failure.update'), can('ci.failure.delete'), can('ci.failure.analyze') || can('ci.failure.cancel'),
  ].filter(Boolean).length
  const groupCellProps = (
    span: number,
    ids: number[],
    groupClass: 'ci-failure-group-date' | 'ci-failure-group-branch' | 'ci-failure-group-run',
  ) => {
    const allSelected = ids.length > 0 && ids.every(id => selectedIdSet.has(id))
    return {
      rowSpan: span,
      style: { verticalAlign: 'top' as const },
      className: allSelected
        ? `ci-failure-date-cell ${groupClass} ci-failure-date-cell-selected`
        : `ci-failure-date-cell ${groupClass}`,
      onClick: (e: React.MouseEvent<HTMLElement>) => {
        if (!canSelect || (e.target as HTMLElement).closest('a')) return
        e.stopPropagation()
        onToggleGroupSelect(ids)
      },
    }
  }

  return [
    {
      title: '日期',
      dataIndex: '_date',
      key: '_date',
      width: 100,
      fixed: 'left' as const,
      onCell: (record: DailyFailureRow, index?: number) => {
        const span = index !== undefined ? (pageRowSpans.date[index] ?? 1) : 1
        const ids = groupRowIds.date.get(record._date) || []
        return groupCellProps(span, ids, 'ci-failure-group-date')
      },
      render: (date: string) => (
        <div className="ci-failure-date-label" style={STICKY_GROUP_LABEL_STYLE}>
          <Text strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            {date.replace(/-/g, '/')}
          </Text>
        </div>
      ),
    },
    {
      title: '分支',
      dataIndex: 'branch',
      key: 'branch',
      width: isCompactViewport ? 84 : 96,
      fixed: isCompactViewport ? undefined : ('left' as const),
      onCell: (record: DailyFailureRow, index?: number) => {
        const span = index !== undefined ? (pageRowSpans.branch[index] ?? 1) : 1
        const key = `${record._date}::${resolveBranch(record) || ''}`
        const ids = groupRowIds.branch.get(key) || []
        return groupCellProps(span, ids, 'ci-failure-group-branch')
      },
      render: (_: unknown, record: DailyFailureJob) => {
        const branch = resolveBranch(record)
        return (
          <div className="ci-failure-date-label" style={STICKY_GROUP_LABEL_STYLE}>
            {branch ? <Tag color="blue" style={{ marginInlineEnd: 0, whiteSpace: 'normal' }}>{branch}</Tag> : <Text type="secondary">-</Text>}
          </div>
        )
      },
    },
    {
      title: 'Run ID',
      dataIndex: 'run_id',
      key: 'run_id',
      width: isCompactViewport ? 148 : 156,
      fixed: isCompactViewport ? undefined : ('left' as const),
      onCell: (record: DailyFailureRow, index?: number) => {
        const span = index !== undefined ? (pageRowSpans.run[index] ?? 1) : 1
        const key = `${record._date}::${resolveBranch(record) || ''}::${record.run_id}`
        const ids = groupRowIds.run.get(key) || []
        return groupCellProps(span, ids, 'ci-failure-group-run')
      },
      render: (runId: number, record: DailyFailureJob) => (
        <div className="ci-failure-date-label" style={STICKY_GROUP_LABEL_STYLE}>
          <a
            href={`https://github.com/vllm-project/vllm-ascend/actions/runs/${runId}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {runId}
          </a>
          <Text type="secondary" style={{ fontSize: 11 }}>{record.workflow_name}</Text>
          {record.run_created_at && (
            <Text
              type="secondary"
              title={`首次触发时间：${formatTimezone(record.run_created_at, 'YYYY-MM-DD HH:mm:ss')}`}
              style={{ fontSize: 11, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
            >
              {formatTimezone(record.run_created_at, 'YYYY-MM-DD HH:mm:ss')}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: '测试内容（yaml）',
      dataIndex: 'job_name',
      key: 'test_yaml',
      width: isCompactViewport ? 270 : 320,
      render: (_: unknown, record: DailyFailureJob) => (
        <div className="ci-failure-wrap-text">
          <Text>{record.test_yaml || record.job_name}</Text>
        </div>
      ),
    },
    {
      title: '用例名称',
      dataIndex: 'display_name',
      key: 'test_model',
      width: 210,
      render: (_: unknown, record: DailyFailureJob) => {
        const modelName = resolveModelName(record)
        return modelName ? <div className="ci-failure-wrap-text"><Text strong>{modelName}</Text></div> : <Text type="secondary">-</Text>
      },
    },
    {
      title: '覆盖机型',
      dataIndex: 'hardware',
      key: 'hardware',
      width: 112,
      render: (_: unknown, record: DailyFailureJob) => {
        const info = resolveHardwareInfo(record)
        return info ? <Tag color={info.color} style={{ marginInlineEnd: 0 }}>{info.label}</Tag> : <Text type="secondary">-</Text>
      },
    },
    {
      title: '日志链接',
      dataIndex: 'github_job_url',
      key: 'github_job_url',
      width: 92,
      render: (url: string | null) => url ? (
        <a href={url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
          <Space size={4}>
            <GithubOutlined />
            <span>日志</span>
          </Space>
        </a>
      ) : <Text type="secondary">-</Text>,
    },
    {
      title: '模型FO',
      dataIndex: 'model_fo',
      key: 'model_fo',
      width: 96,
      render: (text: string | null) => text || <Text type="secondary">-</Text>,
    },
    {
      title: '进展',
      dataIndex: 'progress',
      key: 'progress',
      width: 240,
      onCell: (record: DailyFailureRow) => ({
        className: isProgressResolved(record) ? 'ci-failure-progress-resolved' : undefined,
      }),
      render: (_: unknown, record: DailyFailureRow) => !canUpdate(record) ? <div className="ci-failure-wrap-text">{record.progress ?? record.notes ?? '—'}</div> : (
        <InlineTextCell
          value={record.progress ?? record.notes ?? ''}
          placeholder=""
          onSave={(nextText) => onUpdateProgress(record, nextText)}
        />
      ),
    },
    {
      title: '问题描述',
      dataIndex: 'problem_description',
      key: 'problem_description',
      width: 280,
      render: (_: unknown, record: DailyFailureRow) => !canUpdate(record) ? <div className="ci-failure-wrap-text">{record.problem_description ?? '—'}</div> : (
        <InlineTextCell
          value={record.problem_description ?? ''}
          placeholder=""
          onSave={(nextText) => onUpdateField(record, { problem_description: nextText || null })}
        />
      ),
    },
    {
      title: '是否为CI问题导致失败',
      dataIndex: 'is_ci_issue',
      key: 'is_ci_issue',
      width: 155,
      render: (value: boolean | null | undefined, record: DailyFailureRow) => !canUpdate(record) ? (value == null ? '—' : value ? '是' : '否') : (
        <InlineTagSelect
          value={value === true ? 'yes' : value === false ? 'no' : undefined}
          onChange={(selected) => {
            const nextValue = selected === 'yes' ? true : selected === 'no' ? false : null
            onUpdateField(record, { is_ci_issue: nextValue })
          }}
          options={[
            { label: '是', value: 'yes', color: 'orange' },
            { label: '否', value: 'no', color: 'blue' },
          ]}
        />
      ),
    },
    {
      title: '实际问题分类',
      dataIndex: 'problem_category',
      key: 'problem_category',
      width: 186,
      render: (value: string | null | undefined, record: DailyFailureRow) => !canUpdate(record) ? (
        parseProblemCategories(value).length > 0 ? (
          <Space size={[4, 4]} wrap>
            {parseProblemCategories(value).map((code) => {
              const info = categoryMetaMap[code] || PROBLEM_CATEGORY_MAP[code] || { color: 'default', label: code }
              return (
                <Tag key={code} color={info.color} style={{ marginInlineEnd: 0 }}>
                  {info.label}
                </Tag>
              )
            })}
          </Space>
        ) : '—'
      ) : (
        <InlineMultiTagSelect
          values={parseProblemCategories(value)}
          allOptionsMap={categoryMetaMap}
          onChange={(selected) => {
            onUpdateField(record, { problem_category: formatProblemCategories(selected) })
          }}
          options={enabledCategoryOptions}
        />
      ),
    },
    {
      title: 'AI分析报告（仅供参考）',
      dataIndex: 'ai_analysis_report',
      key: 'ai_analysis_report',
      width: 190,
      render: (value: string | null | undefined, record: DailyFailureRow) => {
        const analysis = record.job_id ? analysisByJobId.get(record.job_id) : undefined
        if (!analysis) {
          return value ? <div className="ci-failure-wrap-text">{value}</div> : null
        }

        if (analysis.analysis_status === 'analyzing') {
          const progress = getAnalysisProgressSummary(analysis)
          const tip = progress.detail ? `${progress.label} · ${progress.detail}` : progress.label
          return (
            <Tooltip title={`${tip}（点击右侧展开查看进展）`}>
              <Tag
                icon={<LoadingOutlined spin />}
                color="processing"
                style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenAnalysis(record)
                }}
              >
                分析中
              </Tag>
            </Tooltip>
          )
        }

        if (analysis.analysis_status === 'completed' || analysis.analysis_status === 'reused') {
          const resolved = resolveAnalysisCategoryDisplay(analysis, categoryMetaMap, 'blue')
          const catInfo = resolved.primary ?? { color: 'success', label: '已完成' }
          return (
            <Tooltip title="点击查看分析报告">
              <Space
                size={4}
                wrap
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenAnalysis(record)
                }}
              >
                <Tag color={catInfo.color} style={{ marginInlineEnd: 0 }}>
                  {catInfo.label}
                </Tag>
                {resolved.secondary.map((secInfo) => (
                  <Tag key={secInfo.key} color={secInfo.color} style={{ marginInlineEnd: 0 }}>
                    {secInfo.label}
                  </Tag>
                ))}
              </Space>
            </Tooltip>
          )
        }

        if (analysis.analysis_status === 'failed' || analysis.analysis_status === 'cancelled') {
          const isFailed = analysis.analysis_status === 'failed'
          return (
            <Tooltip title={analysis.error_message || (isFailed ? '点击查看失败原因' : '已取消分析')}>
              <Tag
                color={isFailed ? 'error' : 'warning'}
                style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenAnalysis(record)
                }}
              >
                {isFailed ? '分析失败' : '已取消'}
              </Tag>
            </Tooltip>
          )
        }

        return value ? <div className="ci-failure-wrap-text">{value}</div> : null
      },
    },
    {
      title: 'DTS单',
      dataIndex: 'dts_ticket',
      key: 'dts_ticket',
      width: 150,
      render: (_: unknown, record: DailyFailureRow) => !canUpdate(record) ? <div className="ci-failure-wrap-text">{record.dts_ticket ?? '—'}</div> : (
        <InlineTextCell
          value={record.dts_ticket ?? ''}
          placeholder=""
          multiline={false}
          onSave={(nextText) => onUpdateField(record, { dts_ticket: nextText || null })}
        />
      ),
    },
    {
      title: '责任组PL',
      dataIndex: 'owner_group_pl',
      key: 'owner_group_pl',
      width: 100,
      render: (value: string | null | undefined) => value || <Text type="secondary">-</Text>,
    },
    {
      title: '责任人',
      dataIndex: 'owner',
      key: 'owner',
      width: 100,
      render: (owner: string | null) => {
        if (!owner) return <Text type="secondary">-</Text>
        return (
          <Space size={4}>
            <UserOutlined style={{ color: 'var(--brand-text, var(--brand-700))' }} />
            <Text>{owner}</Text>
          </Space>
        )
      },
    },
    {
      title: '引入PR',
      dataIndex: 'introduced_pr',
      key: 'introduced_pr',
      width: 120,
      render: (_: unknown, record: DailyFailureRow) => !canUpdate(record)
        ? renderPrLink(record.introduced_pr)
        : (
          <InlinePrCell
            value={record.introduced_pr ?? ''}
            onSave={(nextText) => onUpdateField(record, { introduced_pr: nextText || null })}
          />
        ),
    },
    {
      title: '修复PR',
      dataIndex: 'fixed_pr',
      key: 'fixed_pr',
      width: 120,
      render: (_: unknown, record: DailyFailureRow) => {
        const effectivePr = record.fixed_pr === null ? '' : (record.fixed_pr || record.related_pr || '')
        return !canUpdate(record)
          ? renderPrLink(effectivePr)
          : (
            <InlinePrCell
              value={effectivePr}
              onSave={(nextText) => onUpdateField(record, { fixed_pr: nextText || null })}
            />
          )
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 16 + actionCount * 72,
      fixed: 'right' as const,
      render: (_: unknown, record: DailyFailureRow) => {
        const analysis = record.job_id ? analysisByJobId.get(record.job_id) : undefined
        const isAnalyzing = analysis?.analysis_status === 'analyzing'
        const isSubmitting = Boolean(record.job_id && submittingJobIds.has(record.job_id))
        const isCancelling = Boolean(record.job_id && cancellingJobIds.has(record.job_id))
        return (
          <Space size={4}>
            {canUpdate(record) && (
              <Button
                type="link"
                size="small"
                icon={<EditOutlined />}
                style={{ paddingInline: 4 }}
                onClick={(event) => {
                  event.stopPropagation()
                  onEditRow(record)
                }}
              >
                编辑
              </Button>
            )}
            {can('ci.failure.delete') ? (
              <Popconfirm
                title="确认标记删除这条失败记录？"
                description="将从列表和综合报告统计中排除，可在「已删除」中恢复。"
                okText="标记删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={(e) => {
                  e?.stopPropagation()
                  onDeleteRow(record)
                }}
                onCancel={(e) => e?.stopPropagation()}
              >
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  style={{ paddingInline: 4 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  删除
                </Button>
              </Popconfirm>
            ) : null}
            {isAnalyzing ? (
              can('ci.failure.cancel') ? (
                <Popconfirm
                  title="确认取消当前分析任务？"
                  okText="取消分析"
                  cancelText="继续"
                  okButtonProps={{ danger: true }}
                  onConfirm={(e) => {
                    e?.stopPropagation()
                    onCancelRow(record)
                  }}
                  onCancel={(e) => e?.stopPropagation()}
                >
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<CloseCircleOutlined />}
                    loading={isCancelling}
                    disabled={!record.job_id || isCancelling}
                    style={{ paddingInline: 4 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    取消分析
                  </Button>
                </Popconfirm>
              ) : null
            ) : can('ci.failure.analyze') ? (
              <Button
                type="link"
                size="small"
                icon={isSubmitting ? <LoadingOutlined spin /> : <RobotOutlined />}
                disabled={!record.job_id || isSubmitting}
                style={{ paddingInline: 4 }}
                onClick={(e) => {
                  e.stopPropagation()
                  onAnalyzeRow(record)
                }}
              >
                分析
              </Button>
            ) : null}
          </Space>
        )
      },
    },
  ]
}
