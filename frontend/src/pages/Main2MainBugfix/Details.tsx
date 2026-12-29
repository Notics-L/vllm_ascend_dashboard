import { Alert, Button, Collapse, Descriptions, Drawer, Empty, Spin, Table, Tabs, Timeline } from 'antd'
import { useQuery } from '@tanstack/react-query'
import {
  bugfix,
  filterLabels,
  queryKey,
  type Batch,
  type Fields,
  type Ticket,
} from '../../services/main2mainBugfix'
import { formatTimezone } from '../../utils/timezone'
import type { RowEdits } from './edits'

const names: Record<string, string> = {
  ...filterLabels,
  pr_number: 'PR',
  pr_title: '标题',
  merge_sha: '合入 SHA',
  merge_time: '上游合入',
  bugfix_summary: '问题摘要',
  impact_scenario: '影响场景',
  closure_pr: '闭环 PR',
  archive_scenario: '归档场景',
  closed_at: '闭环时间',
  record_id: '记录编号',
  bug_category: '问题类别',
  upstream_fix: '上游修复',
  ascend_relation: 'Ascend 关联',
  source_reachable: '路径可达性',
  fix_enters_ascend: '修复是否生效',
  equivalent_handling: '等价处理',
  rationale: '判断依据',
  recommended_action: '建议操作',
  priority: '优先级',
  validation_advice: '验证建议',
  notes: '备注',
}

export function GithubLink({ url, label }: { url: string | null; label: string }) {
  return url && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[\da-f]+)\/?$/i.test(url) ? (
    <a href={url} target="_blank" rel="noreferrer">
      {label} ↗
    </a>
  ) : (
    <span>{label}</span>
  )
}

function Info({ fields }: { fields: Fields }) {
  return (
    <Descriptions
      column={1}
      size="small"
      bordered
      styles={{ label: { width: 'min(124px, 28vw)' } }}
      items={Object.entries(fields)
        .filter(([key, value]) => names[key] && value != null && value !== '')
        .map(([key, value]) => ({
          key,
          label: names[key],
          children: <span className="bf-value">{String(value)}</span>,
        }))}
    />
  )
}

export function HiddenConflict({
  edit,
  items,
  open,
}: {
  edit: RowEdits
  items?: Ticket[]
  open: () => void
}) {
  if (!edit.conflict || items?.some((row) => row.id === edit.id)) return null
  return (
    <Alert
      type="warning"
      showIcon
      message={`${edit.label} 保存冲突，工单不在当前列表中。草稿已保留，离开本页前请先复制。`}
      description={
        <details>
          <summary>查看草稿</summary>
          {Object.entries(edit.draft).map(([key, value]) => (
            <div key={key} className="bf-value">
              <strong>{names[key]}</strong> {value || '（已清空）'}
            </div>
          ))}
          <Button type="link" onClick={open}>
            查看最新工单
          </Button>
          <Button type="link" onClick={() => edit.discard()}>
            放弃草稿并刷新
          </Button>
        </details>
      }
    />
  )
}

export function ItemDetails({ id, close }: { id: number; close: () => void }) {
  const { data, isError } = useQuery({
    queryKey: [...queryKey, 'detail', id],
    queryFn: () => bugfix.detail(id),
  })
  return (
    <Drawer
      width="min(940px, 100vw)"
      open
      onClose={close}
      title={'工单详情 · ' + (data?.pr_number ? '#' + data.pr_number : '记录 ' + id)}
    >
      {isError ? (
        <Alert type="error" message="工单详情加载失败，请重新打开" />
      ) : !data ? (
        <Spin />
      ) : (
        <>
          <h3>{data.pr_title}</h3>
          <p>
            <GithubLink url={data.upstream_pr_url} label="上游 PR" /> · {formatTimezone(data.merge_time)} ·{' '}
            {data.merge_sha?.slice(0, 12)}
          </p>
          {data.closure_pr && (
            <p>
              <GithubLink url={data.closure_pr} label={'闭环 PR ' + data.closure_pr.split('/').pop()} /> ·{' '}
              {data.archive_scenario}
            </p>
          )}
          <Tabs
            items={[
              {
                key: 'analysis',
                label: '适配分析',
                children: (
                  <Info
                    fields={{
                      status: data.status,
                      ascend_conclusion: data.ascend_conclusion,
                      owner: data.owner,
                      special_owner: data.special_owner,
                      responsibility_area: data.responsibility_area,
                      closed_at: data.closed_at && formatTimezone(data.closed_at),
                      impact_scenario: data.impact_scenario,
                      bugfix_summary: data.bugfix_summary,
                      ...data.analysis,
                    }}
                  />
                ),
              },
              {
                key: 'changes',
                label: '修改记录 (' + data.audit.length + ')',
                children: data.audit.length ? (
                  <Timeline
                    className="bf-history"
                    items={data.audit.map((entry) => ({
                      key: entry.id,
                      children: (
                        <>
                          <b>{entry.actor}</b> · {formatTimezone(entry.at)}
                          {Object.entries(entry.changes).map(([k, [from, to]]) => (
                            <div key={k} className="bf-value">
                              {names[k] || k} · {from || '空'} → {to || '空'}
                            </div>
                          ))}
                        </>
                      ),
                    }))}
                  />
                ) : (
                  <Empty description="暂无修改记录" />
                ),
              },
              {
                key: 'snapshots',
                label: '入库快照 (' + data.snapshots.length + ')',
                children: (
                  <Collapse
                    items={data.snapshots.map((s) => ({
                      key: s.id,
                      label: '#' + s.batch + ' · ' + formatTimezone(s.at) + ' · ' + s.type,
                      children: <Info fields={s.data} />,
                    }))}
                  />
                ),
              },
            ]}
          />
        </>
      )}
    </Drawer>
  )
}

export function Imports({ close }: { close: () => void }) {
  const { data, isError, isLoading } = useQuery({
    queryKey: [...queryKey, 'imports'],
    queryFn: bugfix.imports,
  })
  return (
    <Drawer width={940} open onClose={close} title="日报入库记录">
      {isError ? (
        <Alert type="error" message="入库记录加载失败，请重新打开" />
      ) : (
        <Table<Batch>
          rowKey="id"
          size="small"
          dataSource={data}
          loading={isLoading}
          scroll={{ x: 810 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          columns={[
            { title: '批次', dataIndex: 'id', width: 60 },
            {
              title: '入库时间（北京时间）',
              dataIndex: 'imported_at',
              width: 185,
              render: (time) => formatTimezone(time),
            },
            { title: '日报文件', dataIndex: 'filename', ellipsis: true },
            ...[
              ['row_count', '总数'],
              ['new_count', '新增'],
              ['changed_count', '变化'],
              ['unchanged_count', '不变'],
              ['warnings', '警告'],
            ].map(([dataIndex, title]) => ({ title, dataIndex, width: 62 })),
          ]}
        />
      )}
    </Drawer>
  )
}
