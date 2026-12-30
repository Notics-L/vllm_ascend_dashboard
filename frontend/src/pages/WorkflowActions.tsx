import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Table, Tag } from 'antd'
import { getWorkflowActionLogs, type WorkflowActionLog } from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'
import ActionFunctions from '../components/ActionFunctions'

const triggerEvents: Record<string, string> = {
  '运行函数': '手动运行',
  '定时运行函数': 'Cron 触发',
  '失败用例重跑': '失败用例重跑',
}

const functionStates = {
  queued: { label: '排队中', color: 'default' },
  running: { label: '执行中', color: 'processing' },
  succeeded: { label: '执行成功', color: 'success' },
  failed: { label: '执行失败', color: 'error' },
}

export function WorkflowActionLogs() {
  const [page, setPage] = useState(1)
  const logsQuery = useQuery({
    queryKey: ['workflow-action-logs', page],
    queryFn: () => getWorkflowActionLogs(page),
    refetchInterval: query => query.state.data?.items.some(
      item => item.function_status === 'queued' || item.function_status === 'running',
    ) ? 2000 : false,
  })

  return (
    <div className="ws-viewport-page">
      <Table<WorkflowActionLog>
        className="workspace-table"
        scroll={{ x: 940 }}
        rowKey="id"
        loading={logsQuery.isLoading}
        dataSource={logsQuery.data?.items || []}
        columns={[
          { title: '触发者', dataIndex: 'username', width: 118 },
          {
            title: '触发时间',
            dataIndex: 'created_at',
            width: 184,
            render: (value: string) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatTimezone(value)}</span>,
          },
          {
            title: '触发事件', key: 'event', width: 120,
            render: (_, row) => triggerEvents[row.action] ?? row.action,
          },
          { title: '操作内容', dataIndex: 'command_text' },
          {
            title: '执行状态', key: 'status', width: 110,
            render: (_, row) => {
              const state = row.function_status && functionStates[row.function_status]
              return state ? <Tag color={state.color}>{state.label}</Tag> : '—'
            },
          },
          {
            title: '工作流 / GitHub Run ID', key: 'github_runs', width: 300,
            render: (_, row) => row.github_runs?.length ? row.github_runs.map((run, index) => (
              <div key={index} style={{ marginBlock: 4, overflowWrap: 'anywhere' }}>
                <div>{run.workflow}</div>
                <small>{run.repository} · {run.run_id
                  ? <a href={`https://github.com/${run.repository}/actions/runs/${run.run_id}`}
                      target="_blank" rel="noreferrer">#{run.run_id}</a>
                  : '未返回 Run ID'}</small>
              </div>
            )) : '—',
          },
        ]}
        pagination={{
          current: page,
          pageSize: 20,
          total: logsQuery.data?.total || 0,
          showSizeChanger: false,
          hideOnSinglePage: true,
          onChange: setPage,
        }}
      />
    </div>
  )
}

export function WorkflowCommands() {
  return <ActionFunctions />
}
