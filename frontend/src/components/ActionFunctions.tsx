import { usePermissions } from '../hooks/usePermissions'
import { lazy, Suspense, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Button, Form, Input, Modal, Space, Spin, Switch, Tabs, Tag, Typography, message } from 'antd'
import { ArrowLeftOutlined, CodeOutlined, FileTextOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { ProTable } from '@ant-design/pro-components'
import DailyCasePage from '../pages/daily-pipeline/cases/DailyCasePage'
import { dailyTableRefresh } from '../pages/daily-pipeline/shared/dailyTableRefresh'
import '../pages/daily-pipeline/collection/Collection.css'
import api from '../services/api'
import nightlyExample from './nightly_dispatch.py?raw'
import ActionFunctionQuickRun, {
  ParamFormFields,
  buildParamInitialValues,
  type FunctionParam,
} from './ActionFunctionQuickRun'
import ActionFunctionParamsEditor, {
  fromEditableParamRows,
  toEditableParamRows,
  type EditableParamRow,
} from './ActionFunctionParamsEditor'
import { getMyActionsPermission, getWorkflowActionError } from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'

import './ActionFunctionEditor.css'

const FunctionSourceEditor = lazy(() => import('./FunctionSourceEditor'))
const listUrl = '/workflow-actions/commands'
const endpoint = '/action-functions'
const starter = 'def handler(event, context):\n    return {"message": event.get("message", "Hello")}\n'
type Definition = {
  name: string
  source: string
  enabled: boolean
  cron?: string | null
  quick?: boolean
  description?: string | null
  params?: FunctionParam[]
}
type EditorFormValues = Omit<Definition, 'params'> & { paramRows?: EditableParamRow[] }
type FunctionRow = {
  id: number
  name: string
  enabled: boolean
  cron: string | null
  quick: boolean
  params: FunctionParam[]
  updated_by: string
  updated_at: string
}
type Result = { status: 'queued' | 'running' | 'failed' | 'succeeded'; output: string | null }

function usePermission() {
  return useQuery({ queryKey: ['workflow-actions-permission'], queryFn: getMyActionsPermission })
}
function useFunction(id?: number) {
  return useQuery({
    queryKey: ['action-function', id], enabled: id !== undefined,
    queryFn: async () => (await api.get<Definition>(`${endpoint}/${id}`)).data,
  })
}

export function WorkflowCreatePage() {
  const { id } = useParams()
  const [form] = Form.useForm<EditorFormValues>()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const permission = usePermission()
  const can = usePermissions()
  const canEdit = can('actions.command.edit') && permission.data === true && !permission.isError
  const canSchedule = can('actions.command.run') && can('actions.command.schedule')
  const existing = useFunction(id && canEdit ? Number(id) : undefined)
  const back = () => navigate(listUrl, { replace: true })
  const save = useMutation({
    mutationFn: (values: EditorFormValues) => {
      const payload = {
        name: values.name,
        source: values.source,
        enabled: values.enabled,
        cron: values.cron ?? null,
        quick: Boolean(values.quick),
        description: values.description?.trim() || null,
        params: fromEditableParamRows(values.paramRows),
      }
      return id ? api.put(`${endpoint}/${id}`, payload) : api.post(endpoint, payload)
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['action-functions'] })
      void cache.invalidateQueries({ queryKey: ['action-functions-quick'] })
      void cache.invalidateQueries({ queryKey: ['action-function', Number(id)] })
      void cache.invalidateQueries({ queryKey: ['workflow-action-logs'] })
    },
  })
  const ready = canEdit && (!existing.data?.cron || canSchedule) && (!id || !!existing.data) && !existing.isError
  return <section className="function-workspace">
    <header className="function-workspace-header">
      <Button aria-label="返回函数列表" title="返回函数列表" icon={<ArrowLeftOutlined />} onClick={back} disabled={save.isPending} />
      <h1>{id ? '编辑函数' : '新建'}</h1>
    </header>
    {permission.isPending ? <div className="quick-action-state"><Spin /></div> : !canEdit ?
      <Alert type="warning" showIcon message={permission.isError ? '权限加载失败' : '需要 Actions 模块操作权限'} /> :
      existing.isError ? <Alert type="error" showIcon message={getWorkflowActionError(existing.error)} /> :
      id && !existing.data ? <div className="quick-action-state"><Spin /></div> :
      existing.data?.cron && !canSchedule ? <Alert type="warning" showIcon message="编辑定时函数还需要执行与调度权限" /> :
      <Form id="action-function-editor" className="function-form-panel" form={form} key={id ?? 'new'}
        layout="vertical"
        initialValues={
          existing.data
            ? {
                ...existing.data,
                paramRows: toEditableParamRows(existing.data.params),
              }
            : { name: '', source: starter, enabled: true, quick: false, description: '', paramRows: [] }
        }
        onFinish={(values: EditorFormValues) => { if (ready) save.mutate(values, { onSuccess: back }) }}>
        {save.isError && <Alert type="error" showIcon message={getWorkflowActionError(save.error)} />}
        <div className="function-identity">
          <Form.Item name="name" label={<><span>名称</span>：</>} colon={false} rules={[{ required: true, whitespace: true, message: '请输入名称' }]}>
            <Input maxLength={160} placeholder="例如 nightly-dispatch" />
          </Form.Item>
          <Form.Item name="cron" label={<><span>Cron</span>：</>} colon={false}
            normalize={(value: string) => value || null}
            extra={canSchedule ? '按北京时间执行，留空时仅手动运行。' : '当前仅可创建手动执行的函数。'}>
            <Input disabled={!canSchedule} maxLength={100} placeholder="选填，例如 0 2 * * *" />
          </Form.Item>
          <Form.Item name="enabled" label={<><span>状态</span>：</>} colon={false} valuePropName="checked">
            <Switch className="function-status-switch" size="small" aria-label="函数启用状态" />
          </Form.Item>
          <Form.Item name="quick" label={<><span>快捷</span>：</>} colon={false} valuePropName="checked"
            extra="开启后在「快捷执行」卡片页展示，支持填参直接运行。">
            <Switch className="function-status-switch" size="small" aria-label="在快捷执行中显示" />
          </Form.Item>
        </div>
        <ActionFunctionParamsEditor />
        <div className="function-editor-grid">
          <section className="function-code-panel">
            <div className="function-editor-bar">
              <h2>函数代码</h2>
              {!id && <Button size="small" icon={<FileTextOutlined />} onClick={() => Modal.confirm({
                title: '将代码替换为 Nightly 调度示例？', okText: '载入', cancelText: '取消',
                onOk: () => form.setFieldValue('source', nightlyExample),
              })}>载入 Nightly 示例</Button>}
            </div>
            <div className="function-editor-surface">
              <div className="function-editor-file"><CodeOutlined />function.py</div>
              <Suspense fallback={<div className="quick-action-state"><Spin /></div>}>
                <Form.Item name="source" rules={[
                  { required: true, whitespace: true, message: '请输入函数代码' },
                  { max: 16000, message: '函数代码最多 16000 个字符' },
                ]}>
                  <FunctionSourceEditor />
                </Form.Item>
              </Suspense>
            </div>
          </section>
          <aside className="function-reference">
            <h2>运行说明</h2>
            <dl>
              <dt>参数传入方式</dt>
              <dd>
                在上方「运行参数配置」中配置的参数，会在运行时通过 <code>event</code> 传入 <code>handler(event, context)</code>，同时自动覆盖代码中同名的顶层变量（如 <code>RUN_ID</code>、<code>PR_NUMBER</code>、<code>LABEL</code>），无需修改原有函数代码。
              </dd>
              <dt>GitHub Token（可选）</dt>
              <dd>
                在「系统配置 → Actions 权限 → Actions GitHub Token」配置后，可通过 <code>GITHUB_TOKEN</code> 获取本次运行的调度凭据。
                <pre><code>token = context.getUserData(<wbr />"GITHUB_TOKEN")</code></pre>
              </dd>
              <dt>返回值与日志</dt>
              <dd><code>return</code> 的值须能转换为 JSON，显示在「返回值」中。<code>print()</code> 的输出显示在「执行日志」中。</dd>
            </dl>
          </aside>
        </div>
        <footer className="function-form-footer daily-cases-actions">
          <Button type="primary" htmlType="submit"
            loading={save.isPending} disabled={!ready}>保存</Button>
          <Button htmlType="button" onClick={back} disabled={save.isPending}>取消</Button>
        </footer>
      </Form>}
  </section>
}

type RunOutput = {
  result?: unknown
  logs?: string
  error?: string
  github_runs?: { repository: string; workflow: string; run_id: string | null }[]
}

function RunOutputView({ output, failed }: { output: string; failed: boolean }) {
  let data: RunOutput
  try {
    const parsed = JSON.parse(output)
    data = parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    data = {}
  }
  const runs = Array.isArray(data.github_runs) ? data.github_runs : []
  return <div className="function-run-output">
    {failed && <Alert type="error" showIcon message="执行失败" description={<pre>{data.error ?? output}</pre>} />}
    {runs.length > 0 && <section>
      <h3>已触发的工作流</h3>
      <ul>{runs.map(({ repository, workflow, run_id }, index) => <li key={index}>
        <div>{workflow}<small>{repository}</small></div>
        {run_id ? <a href={`https://github.com/${repository}/actions/runs/${run_id}`} target="_blank" rel="noreferrer">
          Run ID {run_id}
        </a> : <span>GitHub 未返回 Run ID</span>}
      </li>)}</ul>
    </section>}
    {data.logs && <section><h3>执行日志</h3><pre>{data.logs}</pre></section>}
    {data.result != null && <section><h3>返回值</h3>
      <pre>{typeof data.result === 'string' ? data.result : JSON.stringify(data.result, null, 2)}</pre>
    </section>}
    {!failed && !runs.length && !data.logs && data.result == null && <Typography.Text>执行完成</Typography.Text>}
  </div>
}

function FunctionRunResult({ name, runId, submitError, close }: {
  name: string
  runId?: number
  submitError: Error | null
  close: () => void
}) {
  const result = useQuery({
    queryKey: ['action-function-run', runId], enabled: !!runId,
    queryFn: async () => (await api.get<Result>(`${endpoint}/runs/${runId}`)).data,
    refetchInterval: (query) => ['succeeded', 'failed'].includes(query.state.data?.status ?? '') ? false : 1000,
  })
  const error = submitError ?? result.error
  const pending = !error && !['succeeded', 'failed'].includes(result.data?.status ?? '')
  const output = result.data?.output
  return <Modal open width={660} title={`运行 · ${name}`} onCancel={close} footer={<Button onClick={close}>关闭</Button>}>
    {error && <Alert type="error" showIcon message={getWorkflowActionError(error)} />}
    {pending && <Typography.Text>{result.data?.status === 'running' ? '执行中…' : '等待执行…'}</Typography.Text>}
    {(result.data?.status === 'failed' || result.data?.status === 'succeeded') &&
      <RunOutputView output={output ?? ''} failed={result.data.status === 'failed'} />}
  </Modal>
}

function FunctionRowSwitch({ row, allowed }: { row: FunctionRow; allowed: boolean }) {
  const cache = useQueryClient()
  const change = useMutation({
    mutationFn: async (enabled: boolean) =>
      (await api.patch<{ enabled: boolean }>(`${endpoint}/${row.id}/enabled`, { enabled })).data,
    onSuccess: ({ enabled }) => {
      cache.setQueryData<FunctionRow[]>(['action-functions'], rows =>
        rows?.map(item => item.id === row.id ? { ...item, enabled } : item))
      void cache.invalidateQueries({ queryKey: ['workflow-action-logs'] })
    },
    onError: error => { message.error(getWorkflowActionError(error)) },
    onSettled: () => Promise.all([
      cache.invalidateQueries({ queryKey: ['action-functions'] }),
      cache.invalidateQueries({ queryKey: ['action-function', row.id] }),
    ]),
  })
  return <Switch className="function-status-switch" size="small" aria-label={`${row.name} 启用状态`}
    checked={row.enabled} disabled={!allowed || change.isPending} loading={change.isPending}
    onChange={enabled => change.mutate(enabled)} />
}

function FunctionParamRunModal({
  row,
  submitting,
  onCancel,
  onSubmit,
}: {
  row: FunctionRow
  submitting: boolean
  onCancel: () => void
  onSubmit: (event: Record<string, unknown>) => void
}) {
  const [form] = Form.useForm<Record<string, unknown>>()
  return (
    <Modal
      open
      title={`填写参数 · ${row.name}`}
      okText="执行"
      cancelText="取消"
      confirmLoading={submitting}
      onCancel={onCancel}
      onOk={() => form.submit()}
    >
      <Form
        form={form}
        layout="vertical"
        size="small"
        initialValues={buildParamInitialValues(row.params)}
        onFinish={onSubmit}
      >
        <ParamFormFields params={row.params} />
      </Form>
    </Modal>
  )
}

export default function ActionFunctions() {
  const navigate = useNavigate()
  const cache = useQueryClient()
  const permission = usePermission()
  const can = usePermissions()
  const allowed = permission.data === true && !permission.isError
  const canRun = allowed && can('actions.command.run')
  const canEdit = allowed && can('actions.command.edit')
  const canDelete = allowed && can('actions.command.delete')
  const mayEdit = (row: FunctionRow) => canEdit && (!row.cron || (canRun && can('actions.command.schedule')))
  const [activeTab, setActiveTab] = useState<'quick' | 'manage'>('quick')
  const [ids, setIds] = useState<number[]>([])
  const [showRun, setShowRun] = useState(false)
  const [paramRunTarget, setParamRunTarget] = useState<FunctionRow | null>(null)
  const run = useMutation({
    mutationFn: async ({ id, event }: { id: number; name: string; event: Record<string, unknown> }) =>
      (await api.post<{ id: number }>(`${endpoint}/${id}/runs`, { event })).data,
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['workflow-action-logs'] }) },
  })
  const triggerRun = (target: { id: number; name: string }, event: Record<string, unknown>) => {
    if (!canRun) return
    run.mutate({ id: target.id, name: target.name, event })
    setShowRun(true)
  }
  const [modal, context] = Modal.useModal()
  const functions = useQuery({ queryKey: ['action-functions'],
    queryFn: async () => (await api.get<{ items: FunctionRow[] }>(endpoint)).data.items })
  const selected = (functions.data ?? []).filter(row => ids.includes(row.id))
  const remove = useMutation({
    mutationFn: (keys: number[]) => api.delete(endpoint, { data: { ids: keys } }),
    onSuccess: () => {
      setIds([])
      void functions.refetch()
      void cache.invalidateQueries({ queryKey: ['action-functions-quick'] })
      void cache.invalidateQueries({ queryKey: ['workflow-action-logs'] })
    },
  })
  const manageTab = (
    <div className="daily-collection-page">
      <Space wrap className="daily-cases-actions" style={{ marginBottom: 12 }}>
        {canEdit && <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => navigate(listUrl + '/new')}>新建</Button>}
        {canEdit && <Button size="small" icon={<EditOutlined />} disabled={selected.length !== 1 || !mayEdit(selected[0])}
          onClick={() => navigate(listUrl + '/' + selected[0].id + '/edit')}>编辑</Button>}
        {canDelete && <Button size="small" danger icon={<DeleteOutlined />} disabled={!selected.length || remove.isPending}
          onClick={() => modal.confirm({ title: `删除选中的 ${selected.length} 个函数？`, okText: '删除',
            cancelText: '取消', okButtonProps: { danger: true }, onOk: () => remove.mutateAsync(selected.map(row => row.id)) })}>删除</Button>}
        {!permission.isPending && !canEdit && !canDelete && !canRun && <Typography.Text type="secondary">只读。请联系超级管理员检查角色权限和 Actions 专项授权。</Typography.Text>}
      </Space>
      {(functions.isError || permission.isError || remove.isError) && <Alert type="error" showIcon
        message={getWorkflowActionError(functions.error ?? permission.error ?? remove.error)} />}
      <ProTable<FunctionRow> className="daily-collection-table" size="small" rowKey="id" search={false}
        cardProps={false} toolBarRender={false} tableAlertRender={false} dataSource={functions.data ?? []}
        scroll={{ x: 760 }}
        rowSelection={canEdit || canDelete ? { selectedRowKeys: selected.map(row => row.id), preserveSelectedRowKeys: true,
          onChange: keys => setIds(keys.map(Number)) } : undefined}
        {...dailyTableRefresh(functions.refetch, functions.isFetching, { defaultPageSize: 10, showSizeChanger: true }, functions)}
        columns={[
          { title: '名称', dataIndex: 'name' },
          { title: '快捷执行', dataIndex: 'quick', width: 96, render: (_, row) => (
            row.quick ? <Tag color="blue">已加入</Tag> : '—'
          ) },
          { title: 'Cron（北京时间）', dataIndex: 'cron', render: (_, row) => row.cron || '—' },
          { title: '状态', dataIndex: 'enabled', render: (_, row) => (
            <FunctionRowSwitch row={row} allowed={mayEdit(row)} />
          ) },
          { title: '更新人', dataIndex: 'updated_by' },
          { title: '更新时间', dataIndex: 'updated_at', render: (_, row) => formatTimezone(row.updated_at) },
          { title: '操作', key: 'actions', render: (_, row) => <Button type="link" size="small"
            disabled={!canRun || run.isPending} onClick={() => {
              if (row.params.length > 0) {
                setParamRunTarget(row)
              } else {
                triggerRun(row, {})
              }
            }}>运行</Button> },
        ]} />
    </div>
  )
  return <DailyCasePage viewport={activeTab === 'manage'}>
    {context}
    <Tabs
      className="action-commands-tabs"
      activeKey={activeTab}
      onChange={(key) => setActiveTab(key as 'quick' | 'manage')}
      items={[
        {
          key: 'quick',
          label: '快捷执行',
          children: (
            <ActionFunctionQuickRun
              allowed={canRun}
              runningId={run.isPending ? (run.variables?.id ?? null) : null}
              onRun={triggerRun}
              onSwitchToManage={() => setActiveTab('manage')}
            />
          ),
        },
        {
          key: 'manage',
          label: '函数管理',
          children: manageTab,
        },
      ]}
    />
    {canRun && paramRunTarget && (
      <FunctionParamRunModal
        row={paramRunTarget}
        submitting={run.isPending}
        onCancel={() => setParamRunTarget(null)}
        onSubmit={(event) => {
          const target = paramRunTarget
          setParamRunTarget(null)
          triggerRun(target, event)
        }}
      />
    )}
    {showRun && run.variables && <FunctionRunResult name={run.variables.name} runId={run.data?.id}
      submitError={run.error} close={() => setShowRun(false)} />}
  </DailyCasePage>
}
