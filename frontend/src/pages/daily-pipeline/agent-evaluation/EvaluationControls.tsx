import { useState } from 'react'
import { Dropdown, Input, Space, Tag } from 'antd'
import { DownOutlined, EditOutlined } from '@ant-design/icons'
import type { Evaluatable, useInlineEvaluation } from './useInlineEvaluation'
import './AgentEvaluation.css'

type Field = 'classification' | 'localization'
type Props = {
  row: Evaluatable
  evaluation: ReturnType<typeof useInlineEvaluation>
}

const ratings = [
  { key: 'bingo', label: 'Bingo', symbol: '✓', color: 'success' },
  { key: 'garbage', label: 'Garbage', symbol: '✕', color: 'error' },
] as const

function ReasonCell({ value, onSave }: { value: string; onSave: (reason: string) => void }) {
  const [editing, setEditing] = useState(false)
  if (!editing) return <button type="button" className="daily-evaluation-reason"
    aria-label="编辑不准确原因分析" title={value || '点击编辑'} onClick={() => setEditing(true)}>
    <span>{value || '—'}</span><EditOutlined />
  </button>

  return <Input.TextArea autoFocus aria-label="不准确原因分析" placeholder="填写原因（选填）"
    maxLength={1000} autoSize={{ minRows: 1, maxRows: 4 }} defaultValue={value}
    onBlur={e => {
      const reason = e.currentTarget.value.trim()
      setEditing(false)
      if (reason !== value) onSave(reason)
    }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') setEditing(false)
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        e.currentTarget.blur()
      }
    }} />
}

export function Rating({ row, field, name = '', evaluation: { drafts, update, editable } }: Props & {
  field: Field
  name?: string
}) {
  if (!row.analysis?.[field]) return '—'
  const value = (drafts[row.id] ?? row.review)?.[field] ?? null
  const selected = ratings.find(item => item.key === value)
  if (!editable) return selected ? <Tag color={selected.color} title={selected.label}>{selected.symbol}</Tag> : '—'
  return <Dropdown trigger={['click']} menu={{
    selectable: true, selectedKeys: value ? [value] : [],
    items: ratings.map(item => ({
      key: item.key,
      label: <Tag className="daily-rating-option" color={item.color} title={item.label} aria-label={item.label}>{item.symbol}</Tag>,
      onClick: () => update(row, { [field]: item.key === value ? null : item.key }),
    })),
  }}>
    <button type="button" className="daily-evaluation-rating" aria-haspopup="menu"
      aria-label={[name, field === 'classification' ? '分类评价' : '定位评价', selected?.label ?? '选择评价'].join(' ')}>
      <Tag color={selected?.color ?? 'default'}>{selected?.symbol ?? '—'}<DownOutlined /></Tag>
    </button>
  </Dropdown>
}

export function Reason({ row, evaluation: { drafts, update, editable } }: Props) {
  const value = (drafts[row.id] ?? row.review)?.reason ?? ''
  if (!editable) return value || '—'
  return <ReasonCell value={value} onSave={reason => update(row, { reason })} />
}

export function ResultEvaluation({ row, evaluation, field }: Props & { field?: Field }) {
  const fields: Field[] = field ? [field] : ['classification', 'localization']
  const available = fields.filter(key => row.analysis?.[key])
  if (!available.length || (!evaluation.editable && !row.review)) return null
  return <div className="daily-result-evaluation">
    <Space wrap size={20}>
      {available.map(key => <Space key={key} size={8}>
        {key === 'classification' ? '分类评价' : '定位评价'}
        <Rating row={row} field={key} evaluation={evaluation} />
      </Space>)}
    </Space>
  </div>
}
