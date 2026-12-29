import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Col,
  DatePicker,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  TimePicker,
  Tooltip,
  Typography,
  message,
  theme,
} from 'antd'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { DeleteOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import DailyCasePage from './daily-pipeline/cases/DailyCasePage'
import api from '../services/api'
import { usePermissions } from '../hooks/usePermissions'
import { ParamFormFields, buildParamInitialValues, type FunctionParam } from '../components/ActionFunctionQuickRun'
import {
  createCommandSchedule,
  createCommandScheduleGroup,
  deleteCommandSchedule,
  deleteCommandScheduleGroup,
  getCommandScheduleGroups,
  getCommandSchedules,
  getMyActionsPermission,
  getWorkflowActionError,
  setCommandScheduleEnabled,
  setCommandScheduleGroup,
  triggerCommandSchedule,
  updateCommandSchedule,
  type CommandSchedule,
  type CommandScheduleGroup,
  type CommandSchedulePayload,
} from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'
import './WorkflowActionSchedules.css'

const listKey = ['workflow-action-command-schedules']
const groupKey = ['workflow-action-command-schedule-groups']
const commandKey = ['action-functions']
const MAX_SCHEDULES = 20
const OTHER_GROUP = '其他'
const AUTO_GROUP = '__auto__'
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const KIND_OPTIONS = [
  { value: 'once', label: '一次' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
]
const WEEKDAY_OPTIONS = WEEKDAYS.map((label, value) => ({ value, label: `周${label}` }))
const NO_ROWS: CommandSchedule[] = []
const NO_GROUPS: CommandScheduleGroup[] = []

type CommandOption = {
  id: number
  name: string
  description: string | null
  params: FunctionParam[]
}

type EventValue = string | number | boolean | null | undefined

type ScheduleFormValues = {
  function_id?: number
  kind: 'once' | 'daily' | 'weekly'
  run_at?: Dayjs | null
  time_hhmm?: Dayjs | null
  weekdays?: number[]
  enabled: boolean
  event?: Record<string, EventValue>
}

const atTwoAm = (base: Dayjs) => base.hour(2).minute(0).second(0).millisecond(0)

const timeValue = (value: string | null) => {
  const [hour, minute] = (value ?? '02:00').split(':').map(Number)
  return dayjs().hour(hour || 0).minute(minute || 0).second(0).millisecond(0)
}

const frequencyText = (row: CommandSchedule) => {
  if (row.kind === 'once') return row.run_at ? `一次 · ${formatTimezone(row.run_at, 'MM-DD HH:mm')}` : '一次'
  if (row.kind === 'daily') return `每天 ${row.time_hhmm ?? ''}`.trim()
  return `每周 ${(row.weekdays ?? []).map(day => WEEKDAYS[day]).join('、')} ${row.time_hhmm ?? ''}`.trim()
}

const eventText = (row: CommandSchedule, command?: CommandOption) => {
  const event = row.event ?? {}
  const declared = (command?.params ?? []).filter(param => event[param.name] !== undefined && event[param.name] !== '')
    .map(param => `${param.label || param.name}=${String(event[param.name])}`)
  if (declared.length) return declared.join(' · ')
  const rest = Object.entries(event).map(([name, value]) => `${name}=${String(value)}`)
  return rest.length ? rest.join(' · ') : '无参数'
}

const nextRunText = (row: CommandSchedule) => {
  if (row.enabled && row.next_run_at) return formatTimezone(row.next_run_at)
  if (!row.enabled && row.kind === 'once' && row.last_run_at) return '已执行'
  return '已停用，不会执行'
}

const autoGroup = (row: CommandSchedule) => {
  const branch = (row.event ?? {}).BRANCH
  return (branch === undefined || branch === null ? '' : String(branch).trim()) || OTHER_GROUP
}

// main 最前，releases/* 新的在前，其余按名称，“其他”最后
const compareGroups = (a: string, b: string) => {
  const rank = (name: string) => (name === 'main' ? 0 : name === OTHER_GROUP ? 2 : 1)
  if (rank(a) !== rank(b)) return rank(a) - rank(b)
  if (a.startsWith('releases/') && b.startsWith('releases/')) return b.localeCompare(a, undefined, { numeric: true })
  return a.localeCompare(b, 'zh-CN')
}

export default function WorkflowActionSchedules() {
  const { token } = theme.useToken()
  const can = usePermissions()
  const cache = useQueryClient()
  const [form] = Form.useForm<ScheduleFormValues>()
  const [modal, context] = Modal.useModal()
  const [editingId, setEditingId] = useState<number | null>(null)
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dropGroup, setDropGroup] = useState<string | null>(null)
  const [newGroup, setNewGroup] = useState('')

  const permission = useQuery({ queryKey: ['workflow-actions-permission'], queryFn: getMyActionsPermission })
  const canRead = can('actions.schedule.read')
  const allowed = canRead && permission.data === true && !permission.isError
  const canEdit = allowed && can('actions.schedule.edit') && can('actions.command.read')
  const canGroup = allowed && can('actions.schedule.groups')
  const canToggle = allowed && can('actions.schedule.toggle') && can('actions.command.run')
  const canDelete = allowed && can('actions.schedule.delete')
  const canTrigger = allowed && can('actions.schedule.trigger') && can('actions.command.run')

  const commandsQuery = useQuery({
    queryKey: commandKey,
    enabled: canEdit,
    queryFn: async () => (await api.get<{ items: CommandOption[] }>('/action-functions')).data.items,
  })
  const schedules = useQuery({ queryKey: listKey, queryFn: getCommandSchedules, enabled: canRead, refetchInterval: 30000 })
  const groupsQuery = useQuery({ queryKey: groupKey, queryFn: getCommandScheduleGroups, enabled: canRead })

  const commands = canEdit ? commandsQuery.data ?? [] : []
  const rows = schedules.data ?? NO_ROWS
  const userGroups = groupsQuery.data ?? NO_GROUPS
  const functionId = Form.useWatch('function_id', form) as number | undefined
  const kind = Form.useWatch('kind', form) ?? 'once'
  const command = commands.find(item => item.id === functionId)
  const params = command?.params ?? []

  const groupNames = useMemo(() => {
    const names = new Set<string>(userGroups.map(group => group.name))
    for (const row of rows) names.add(row.group)
    return [...names].sort(compareGroups)
  }, [userGroups, rows])
  const grouped = useMemo(() => groupNames.map(name => ({
    name,
    id: userGroups.find(group => group.name === name)?.id,
    rows: rows.filter(row => row.group === name),
  })), [groupNames, rows, userGroups])
  const manualOptions = useMemo(() => [
    { value: AUTO_GROUP, label: '自动' },
    ...groupNames.filter(name => name !== OTHER_GROUP).map(name => ({ value: name, label: name })),
  ], [groupNames])

  const save = useMutation({
    mutationFn: ({ id, payload }: { id: number | null; payload: CommandSchedulePayload }) =>
      id === null ? createCommandSchedule(payload) : updateCommandSchedule(id, payload),
    onSuccess: () => {
      message.success(editingId === null ? '定时任务已创建' : '定时任务已修改')
      setEditingId(null)
      resetForm()
      void cache.invalidateQueries({ queryKey: listKey })
    },
  })
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) => setCommandScheduleEnabled(id, enabled),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: listKey }) },
    onError: error => { message.error(getWorkflowActionError(error)) },
  })
  const remove = useMutation({
    mutationFn: (id: number) => deleteCommandSchedule(id),
    onSuccess: (_, id) => {
      message.success('已删除')
      if (editingId === id) { setEditingId(null); resetForm() }
      void cache.invalidateQueries({ queryKey: listKey })
    },
    onError: error => { message.error(getWorkflowActionError(error)) },
  })
  const trigger = useMutation({
    mutationFn: (id: number) => triggerCommandSchedule(id),
    onSuccess: runId => { message.success(`已加入执行队列（#${runId}）`) },
    onError: error => { message.error(getWorkflowActionError(error)) },
  })
  const assign = useMutation({
    mutationFn: ({ id, group }: { id: number; group: string | null }) => setCommandScheduleGroup(id, group),
    onMutate: async ({ id, group }) => {
      await cache.cancelQueries({ queryKey: listKey })
      const previous = cache.getQueryData<CommandSchedule[]>(listKey)
      cache.setQueryData<CommandSchedule[]>(listKey, current => current?.map(row => (row.id === id
        ? { ...row, group_name: group, group: group ?? autoGroup(row) }
        : row)))
      return { previous }
    },
    onError: (error, _variables, context) => {
      if (context?.previous) cache.setQueryData(listKey, context.previous)
      message.error(getWorkflowActionError(error))
    },
    onSettled: () => { void cache.invalidateQueries({ queryKey: listKey }) },
  })
  const addGroup = useMutation({
    mutationFn: (name: string) => createCommandScheduleGroup(name),
    onSuccess: group => {
      message.success(`已添加分组「${group.name}」`)
      setNewGroup('')
      void cache.invalidateQueries({ queryKey: groupKey })
    },
    onError: error => { message.error(getWorkflowActionError(error)) },
  })
  const removeGroup = useMutation({
    mutationFn: (id: number) => deleteCommandScheduleGroup(id),
    onSuccess: () => {
      message.success('已删除分组')
      void cache.invalidateQueries({ queryKey: groupKey })
      void cache.invalidateQueries({ queryKey: listKey })
    },
    onError: error => { message.error(getWorkflowActionError(error)) },
  })

  function resetForm() {
    const first = commands[0]
    form.resetFields()
    form.setFieldsValue({
      function_id: first?.id,
      kind: 'once',
      run_at: atTwoAm(dayjs().add(1, 'day')),
      time_hhmm: atTwoAm(dayjs()),
      weekdays: [],
      enabled: canToggle,
      event: buildParamInitialValues(first?.params ?? []) as Record<string, EventValue>,
    })
  }

  useEffect(() => {
    if (!commands.length || form.getFieldValue('function_id') !== undefined) return
    resetForm()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commandsQuery.data, canEdit])

  const startEdit = (row: CommandSchedule) => {
    const target = commands.find(item => item.id === row.function_id)
    const event = row.event ?? {}
    const values: Record<string, EventValue> = {}
    for (const param of target?.params ?? []) values[param.name] = event[param.name] as EventValue
    setEditingId(row.id)
    save.reset()
    form.resetFields()
    form.setFieldsValue({
      function_id: row.function_id,
      kind: row.kind,
      run_at: row.run_at ? dayjs(formatTimezone(row.run_at, 'YYYY-MM-DD HH:mm')) : null,
      time_hhmm: timeValue(row.time_hhmm),
      weekdays: row.weekdays ?? [],
      enabled: row.enabled,
      event: values,
    })
  }

  const cancelEdit = () => {
    setEditingId(null)
    save.reset()
    resetForm()
  }

  const onFinish = (values: ScheduleFormValues) => {
    if (!canEdit || !values.function_id) return
    if (!canToggle && editingId !== null && rows.find(row => row.id === editingId)?.enabled !== false) {
      message.warning('任务状态已变化，请刷新后重试。修改启用中的任务需要启停权限。')
      return
    }
    const target = commands.find(item => item.id === values.function_id)
    const event: Record<string, unknown> = {}
    for (const param of target?.params ?? []) {
      const value = values.event?.[param.name]
      if (value !== undefined && value !== null) event[param.name] = value
    }
    const payload: CommandSchedulePayload = {
      function_id: values.function_id,
      event,
      kind: values.kind,
      run_at: values.kind === 'once' ? values.run_at?.format('YYYY-MM-DD HH:mm') ?? null : null,
      time_hhmm: values.kind === 'once' ? null : values.time_hhmm?.format('HH:mm') ?? null,
      weekdays: values.kind === 'weekly' ? values.weekdays ?? [] : [],
      enabled: canToggle && values.enabled,
    }
    save.mutate({ id: editingId, payload })
  }

  const confirmDelete = (row: CommandSchedule) => modal.confirm({
    title: `删除定时任务「${row.function_name ?? row.id}」？`,
    content: '删除后无法恢复，到点将不再触发该命令。',
    okText: '删除',
    cancelText: '取消',
    okButtonProps: { danger: true },
    onOk: () => remove.mutateAsync(row.id),
  })

  const confirmTrigger = (row: CommandSchedule) => modal.confirm({
    title: `立即执行「${row.function_name ?? row.id}」？`,
    content: '将按保存的参数立即运行一次，不影响下一次执行时间。',
    okText: '立即执行',
    cancelText: '取消',
    onOk: () => trigger.mutateAsync(row.id).catch(() => undefined),
  })

  const confirmDeleteGroup = (name: string, id: number) => modal.confirm({
    title: `删除分组「${name}」？`,
    content: '组内任务不会被删除，会回到按分支参数自动归组。',
    okText: '删除',
    cancelText: '取消',
    okButtonProps: { danger: true },
    onOk: () => removeGroup.mutateAsync(id),
  })

  const onDrop = (group: string) => {
    setDropGroup(null)
    setDraggingId(null)
    if (!canGroup || draggingId === null) return
    const row = rows.find(item => item.id === draggingId)
    const target = group === OTHER_GROUP ? null : group
    if (!row || row.group_name === target) return
    assign.mutate({ id: row.id, group: target })
  }

  if (!canRead) return null

  const pageError = schedules.error ?? (canEdit ? commandsQuery.error : null) ?? permission.error ?? groupsQuery.error
  const groupStyle = {
    '--sch-border': token.colorBorderSecondary,
    '--sch-primary': token.colorPrimary,
    '--sch-primary-bg': token.colorPrimaryBg,
    '--sch-text-secondary': token.colorTextSecondary,
    '--sch-bg': token.colorBgContainer,
  } as CSSProperties

  return (
    <DailyCasePage>
      {context}
      <div>
        {canEdit ? (
          <section style={{
            border: '1px solid var(--ant-color-border-secondary, #f0f0f0)',
            borderRadius: 8,
            padding: '12px 12px 4px',
            marginBottom: 12,
          }}>
            {save.isError && (
              <Alert type="error" showIcon message={getWorkflowActionError(save.error)} style={{ marginBottom: 12 }} />
            )}
            <Form<ScheduleFormValues> form={form} layout="vertical" size="small" onFinish={onFinish}>
              <Row gutter={12} align="bottom">
                <Col xs={24} md={8} lg={7}>
                  <Form.Item name="function_id" label="命令" rules={[{ required: true, message: '请先选择命令' }]}>
                    <Select
                      showSearch
                      optionFilterProp="label"
                      placeholder="请先选择命令"
                      options={commands.map(item => ({ value: item.id, label: item.name }))}
                      onChange={(next: number) => {
                        const target = commands.find(item => item.id === next)
                        form.setFieldsValue({ event: buildParamInitialValues(target?.params ?? []) as Record<string, EventValue> })
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col xs={12} md={5} lg={4}>
                  <Form.Item name="kind" label="频率" rules={[{ required: true }]}>
                    <Select options={KIND_OPTIONS} />
                  </Form.Item>
                </Col>
                <Col xs={12} md={6} lg={5}>
                  {kind === 'once' ? (
                    <Form.Item name="run_at" label="执行时间（北京时间）" rules={[{ required: true, message: '请选择执行时间' }]}>
                      <DatePicker showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" style={{ width: '100%' }} />
                    </Form.Item>
                  ) : (
                    <Form.Item name="time_hhmm" label="时间（北京时间）" rules={[{ required: true, message: '请选择时间' }]}>
                      <TimePicker format="HH:mm" style={{ width: '100%' }} />
                    </Form.Item>
                  )}
                </Col>
                {kind === 'weekly' && (
                  <Col xs={24} md={8} lg={6}>
                    <Form.Item name="weekdays" label="星期"
                      rules={[{ required: true, type: 'array', min: 1, message: '请至少选择一天' }]}>
                      <Select mode="multiple" options={WEEKDAY_OPTIONS} placeholder="请选择星期" />
                    </Form.Item>
                  </Col>
                )}
                <Col xs={6} md={3} lg={2}>
                  <Form.Item name="enabled" label="启用定时" valuePropName="checked">
                    <Switch size="small" disabled={!canToggle} />
                  </Form.Item>
                </Col>
              </Row>
              {params.length > 0 && <ParamFormFields params={params} namePrefix="event" />}
              <Space wrap style={{ marginBottom: 12 }}>
                <Button type="primary" htmlType="submit" loading={save.isPending}
                  disabled={editingId === null && rows.length >= MAX_SCHEDULES}>
                  {editingId === null ? '定时任务' : '保存修改'}
                </Button>
                {editingId !== null && <Button onClick={cancelEdit}>取消修改</Button>}
                {!canToggle && (
                  <Typography.Text type="secondary">仅可新建或修改停用的任务。修改启用中的任务需要启停权限。</Typography.Text>
                )}
              </Space>
            </Form>
          </section>
        ) : null}
        <Space wrap className="daily-cases-actions" style={{ marginBottom: 12 }}>
          <Button size="small" icon={<ReloadOutlined />} loading={schedules.isFetching}
            onClick={() => schedules.refetch()}>刷新</Button>
          {canGroup && (
            <>
              <Input
                size="small"
                style={{ width: 240 }}
                maxLength={100}
                placeholder="分支组名称，如 releases/v0.35.0rc"
                value={newGroup}
                onChange={event => setNewGroup(event.target.value)}
                onPressEnter={() => { if (newGroup.trim()) addGroup.mutate(newGroup.trim()) }}
              />
              <Button size="small" icon={<PlusOutlined />} loading={addGroup.isPending}
                disabled={!newGroup.trim()} onClick={() => addGroup.mutate(newGroup.trim())}>添加分组</Button>
            </>
          )}
          <Typography.Text type="secondary">
            到点由服务器自动触发（北京时间）；最多 {MAX_SCHEDULES} 个，当前 {rows.length} 个。默认按参数里的分支自动归组。
            {canGroup && '可拖动任务调整分组。'}
          </Typography.Text>
          {!permission.isPending && !canEdit && !canGroup && !canToggle && !canDelete && !canTrigger && (
            <Typography.Text type="secondary">只读。请联系超级管理员检查角色权限和 Actions 专项授权。</Typography.Text>
          )}
        </Space>
        {pageError && (
          <Alert type="error" showIcon message={getWorkflowActionError(pageError)} style={{ marginBottom: 12 }} />
        )}
        <div className="schedule-scroll">
          <div className="schedule-groups" style={groupStyle}>
            <div className="schedule-columns">
              <span />
              <span>命令</span>
              <span>参数</span>
              <span>频率</span>
              <span>下次执行</span>
              <span>上次执行</span>
              <span>定时状态</span>
              <span>分组</span>
              <span>操作</span>
            </div>
            {grouped.map(group => (
              <section
                key={group.name}
                className={`schedule-group${dropGroup === group.name ? ' drop-target' : ''}`}
                onDragOver={event => {
                  if (!canGroup || draggingId === null) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  if (dropGroup !== group.name) setDropGroup(group.name)
                }}
                onDragLeave={event => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropGroup(null)
                }}
                onDrop={event => {
                  event.preventDefault()
                  onDrop(group.name)
                }}
              >
                <header className="schedule-group-head">
                  <span className="schedule-group-name">{group.name}</span>
                  <span className="schedule-group-count">{group.rows.length} 个任务</span>
                  <span className="spacer" />
                  {group.id !== undefined && canGroup && (
                    <Button type="text" size="small" danger icon={<DeleteOutlined />}
                      aria-label={`删除分组 ${group.name}`} onClick={() => confirmDeleteGroup(group.name, group.id!)} />
                  )}
                </header>
                {group.rows.length === 0 ? (
                  <div className="schedule-group-empty">
                    {!canGroup ? '暂无定时任务' : group.name === OTHER_GROUP
                      ? '没有未归组的定时任务；把任务拖到这里可清除手动归属'
                      : `把定时任务拖到这里归入「${group.name}」`}
                  </div>
                ) : group.rows.map(row => (
                  <div
                    key={row.id}
                    className={`schedule-row${draggingId === row.id ? ' dragging' : ''}`}
                    draggable={canGroup}
                    onDragStart={event => {
                      if (!canGroup) return
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', String(row.id))
                      setDraggingId(row.id)
                    }}
                    onDragEnd={() => { setDraggingId(null); setDropGroup(null) }}
                  >
                    {canGroup ? <span className="schedule-handle" title="拖动到分组">⠿</span> : <span />}
                    <div className="schedule-cell" title={row.function_name ?? undefined}>
                      {row.function_name ?? '（命令已删除）'}
                    </div>
                    <div className="schedule-cell" title={eventText(row, commands.find(item => item.id === row.function_id))}>
                      {eventText(row, commands.find(item => item.id === row.function_id))}
                    </div>
                    <div className="schedule-cell">{frequencyText(row)}</div>
                    <div className="schedule-cell" title={nextRunText(row)}>{nextRunText(row)}</div>
                    <div className="schedule-cell">
                      {row.last_run_at ? (
                        <Space size={4}>
                          <span>{formatTimezone(row.last_run_at, 'MM-DD HH:mm')}</span>
                          <Tooltip title={row.last_msg ?? undefined}>
                            <Tag color={row.last_ok === null ? 'default' : row.last_ok ? 'success' : 'error'}>
                              {row.last_ok === null ? '错过' : row.last_ok ? '已触发' : '失败'}
                            </Tag>
                          </Tooltip>
                        </Space>
                      ) : '尚未执行'}
                    </div>
                    <div className="schedule-cell">
                      <Switch
                        size="small"
                        aria-label={`${row.function_name ?? '定时任务'} 启用状态`}
                        checked={row.enabled}
                        disabled={!canToggle || toggle.isPending}
                        loading={toggle.isPending && toggle.variables?.id === row.id}
                        onChange={enabled => toggle.mutate({ id: row.id, enabled })}
                      />
                    </div>
                    <div className="schedule-cell schedule-group-cell">
                      <Select
                        size="small"
                        style={{ width: 130 }}
                        value={row.group_name ?? AUTO_GROUP}
                        disabled={!canGroup}
                        options={manualOptions}
                        onChange={value => assign.mutate({ id: row.id, group: value === AUTO_GROUP ? null : value })}
                      />
                      <Tag color={row.group_name ? 'blue' : 'default'}>{row.group_name ? '手动' : '自动'}</Tag>
                    </div>
                    <div className="schedule-actions">
                      {canEdit && (
                        <Button type="link" size="small" icon={<EditOutlined />}
                          aria-label={`修改定时任务 ${row.function_name ?? row.id}`}
                          disabled={(!canToggle && row.enabled) || !commandsQuery.isSuccess}
                          onClick={() => startEdit(row)}>修改</Button>
                      )}
                      {canTrigger && (
                        <Button type="link" size="small" icon={<PlayCircleOutlined />} disabled={trigger.isPending}
                          onClick={() => confirmTrigger(row)}>立即执行</Button>
                      )}
                      {canDelete && (
                        <Button type="link" size="small" danger icon={<DeleteOutlined />}
                          onClick={() => confirmDelete(row)}>删除</Button>
                      )}
                    </div>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      </div>
    </DailyCasePage>
  )
}
