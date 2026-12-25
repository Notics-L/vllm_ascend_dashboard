import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import { ApiOutlined, DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import { ProTable, type ProColumns } from '@ant-design/pro-components'
import DailyCasePage from '../pages/daily-pipeline/cases/DailyCasePage'
import '../pages/daily-pipeline/trigger/Trigger.css'
import { LoadingState } from './LoadingFeedback'
import { useDailyRefreshFeedback } from '../pages/daily-pipeline/shared/useDailyRefreshFeedback'
import { responseErrorText } from '../utils/requestError'
import {
  CI_AGENT_CONFIG_QUERY_KEY,
  WORKFLOW_WATCH_CONFIG_QUERY_KEY,
  fetchCIAgentConfig,
  fetchWorkflowWatchConfig,
  formatRuleItem,
  formatTrackingRuleSummary,
  getEffectiveRuleGroups,
  isNegativeRule,
  testCIAgentConfig,
  updateCIAgentConfig,
  updateWorkflowWatchConfig,
  type CIAgentApiProtocol,
  type CIAgentConfig,
  type WorkflowStatusWatchConfig,
  type WorkflowWatchRule,
} from '../utils/workflowStatusConfig'

interface GeneralConfigFormValues {
  defaultRepository?: string
  syncIntervalMinutes: number
  nightlySyncIntervalMinutes: number
  nightlySyncBranchPatterns?: string
  syncDaysBack: number
  retentionDays: number
  failureTrackingRetentionDays: number
}

interface AgentConfigFormValues {
  provider: string
  api: CIAgentApiProtocol
  baseURL?: string
  model?: string
  apiKey?: string
  maxTokens: number
  automatic: boolean
}

export default function WorkflowStatusConfig() {
  const { search } = useLocation()
  const tab = new URLSearchParams(search).get('tab')

  // Tabs owns the selection. Lazy panels stay mounted, so switching doesn't
  // rebuild the rules table, refetch settings or re-initialize a draft.
  return (
    <div className="ci-board-section ci-viewport-section ci-config-section">
      <DailyCasePage>
        <Tabs
          className="workspace-tabs ci-config-tabs"
          defaultActiveKey={tab === 'rules' || tab === 'agent' ? tab : 'general'}
          items={[
            { key: 'general', label: '配置', children: <GeneralPanel /> },
            { key: 'rules', label: 'Workflow 规则', children: <RulesPanel /> },
            { key: 'agent', label: '分析模型', children: <AgentPanel /> },
          ]}
        />
      </DailyCasePage>
    </div>
  )
}

function ConfigPending({ error, retry }: { error: unknown; retry: () => void }) {
  const status = isAxiosError(error) ? error.response?.status : undefined
  return (
    <div className="ci-config-pending">
      {error ? (
        <Alert
          type="error"
          showIcon
          message={status === 404 ? '未找到配置接口（404），请检查后端版本' : '配置加载失败'}
          action={<Button size="small" onClick={retry}>重试</Button>}
        />
      ) : <LoadingState layout="inline" label="正在加载配置…" />}
    </div>
  )
}

// Both panels and the rule editor read and write the same complete document.
function useWatchConfig() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: WORKFLOW_WATCH_CONFIG_QUERY_KEY,
    queryFn: fetchWorkflowWatchConfig,
    retry: (count, error) => count < 1 && !(isAxiosError(error) && error.response?.status === 404),
    retryOnMount: false,
  })
  const saving = useIsMutating({ mutationKey: WORKFLOW_WATCH_CONFIG_QUERY_KEY }) > 0
  const saveMutation = useMutation({
    mutationKey: WORKFLOW_WATCH_CONFIG_QUERY_KEY,
    mutationFn: updateWorkflowWatchConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData(WORKFLOW_WATCH_CONFIG_QUERY_KEY, saved)
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-nightly-config-cases'] })
    },
    onError: (error) => {
      void message.error(responseErrorText(error) || '保存失败')
    },
  })
  return { query, saving, saveMutation }
}

function generalValues(data: WorkflowStatusWatchConfig): GeneralConfigFormValues {
  return {
    defaultRepository: data.defaultRepository ?? '',
    syncIntervalMinutes: data.syncIntervalMinutes ?? 0,
    nightlySyncIntervalMinutes: data.nightlySyncIntervalMinutes ?? 0,
    nightlySyncBranchPatterns: data.nightlySyncBranchPatterns ?? '',
    syncDaysBack: data.syncDaysBack ?? 0,
    retentionDays: data.retentionDays ?? 1,
    failureTrackingRetentionDays: data.failureTrackingRetentionDays ?? 1,
  }
}

function GeneralPanel() {
  const { query, saving, saveMutation } = useWatchConfig()
  const [generalForm] = Form.useForm<GeneralConfigFormValues>()
  const dirty = useRef(false)
  const generalConfig = query.data

  useEffect(() => {
    if (generalConfig && !dirty.current) generalForm.setFieldsValue(generalValues(generalConfig))
  }, [generalConfig, generalForm])

  const refreshFeedback = useDailyRefreshFeedback(async () => {
    const res = await query.refetch()
    if (res.isSuccess) {
      dirty.current = false
      generalForm.setFieldsValue(generalValues(res.data))
    }
  })

  if (!generalConfig) return <ConfigPending error={query.error} retry={() => void query.refetch()} />
  const generalBusy = refreshFeedback.pending || saving

  const saveGeneral = (values: GeneralConfigFormValues) => {
    const repo = (values.defaultRepository || '').trim()
    const patterns = (values.nightlySyncBranchPatterns || '').trim()
    const clampInt = (v: number | null | undefined, min: number, max: number, fallback: number): number => {
      if (v === null || v === undefined || Number.isNaN(Number(v))) return fallback
      return Math.min(max, Math.max(min, Math.trunc(Number(v))))
    }
    saveMutation.mutate(
      {
        ...generalConfig,
        defaultRepository: repo || null,
        syncIntervalMinutes: clampInt(values.syncIntervalMinutes, 0, 1440, 0),
        nightlySyncIntervalMinutes: clampInt(values.nightlySyncIntervalMinutes, 0, 1440, 0),
        nightlySyncBranchPatterns: patterns || null,
        syncDaysBack: clampInt(values.syncDaysBack, 0, 90, 0),
        retentionDays: clampInt(values.retentionDays, 1, 3650, 1),
        failureTrackingRetentionDays: clampInt(values.failureTrackingRetentionDays, 1, 3650, 1),
      },
      {
        onSuccess: (saved) => {
          dirty.current = false
          generalForm.setFieldsValue(generalValues(saved))
          void message.success('已保存配置')
        },
      },
    )
  }

  return (
    <div className="daily-trigger-settings" aria-busy={generalBusy}>
      <Form
        form={generalForm}
        layout="horizontal"
        labelCol={{ flex: '148px' }}
        wrapperCol={{ flex: '0 1 360px' }}
        labelAlign="left"
        requiredMark={false}
        colon
        size="small"
        initialValues={generalValues(generalConfig)}
        onValuesChange={() => { dirty.current = true }}
        disabled={generalBusy}
        onFinish={saveGeneral}
        style={{ maxWidth: 560, paddingTop: 4 }}
      >
        <Form.Item
          name="defaultRepository"
          label="代码仓"
          rules={[
            {
              validator: async (_, value?: string) => {
                const v = (value || '').trim()
                if (!v) return
                if (!/^[^/\s]+\/[^/\s]+$/.test(v)) {
                  throw new Error('格式需为 owner/repo')
                }
              },
            },
          ]}
        >
          <Input allowClear />
        </Form.Item>

        <Typography.Title
          level={5}
          style={{
            marginTop: 20,
            marginBottom: 14,
            paddingTop: 16,
            borderTop: '1px solid var(--border-subtle)',
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          Workflow 配置
        </Typography.Title>
        <Form.Item
          name="syncIntervalMinutes"
          label="采集频率"
          rules={[{ required: true, message: '请输入采集频率（0 表示不采集）' }]}
        >
          <InputNumber
            min={0}
            max={1440}
            step={1}
            precision={0}
            addonAfter="分钟"
            style={{ width: 160 }}
          />
        </Form.Item>
        <Form.Item
          name="syncDaysBack"
          label="历史同步"
          rules={[{ required: true, message: '请输入历史同步天数' }]}
        >
          <InputNumber
            min={0}
            max={90}
            step={1}
            precision={0}
            addonAfter="天"
            style={{ width: 160 }}
          />
        </Form.Item>
        <Form.Item
          name="retentionDays"
          label="workflow 数据保留"
          rules={[
            { required: true, message: '请输入保留天数' },
            { type: 'number', min: 1, message: '不能为 0，最少 1 天' },
          ]}
        >
          <InputNumber
            min={1}
            max={3650}
            step={1}
            precision={0}
            addonAfter="天"
            style={{ width: 160 }}
          />
        </Form.Item>
        <Form.Item
          name="failureTrackingRetentionDays"
          label="失败跟踪数据保留"
          rules={[
            { required: true, message: '请输入保留天数' },
            { type: 'number', min: 1, message: '不能为 0，最少 1 天' },
          ]}
        >
          <InputNumber
            min={1}
            max={3650}
            step={1}
            precision={0}
            addonAfter="天"
            style={{ width: 160 }}
          />
        </Form.Item>

        <Typography.Title
          level={5}
          style={{
            marginTop: 20,
            marginBottom: 14,
            paddingTop: 16,
            borderTop: '1px solid var(--border-subtle)',
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          Nightly 用例配置
        </Typography.Title>
        <Form.Item
          name="nightlySyncIntervalMinutes"
          label="同步频率"
          rules={[{ required: true, message: '请输入同步频率（0 表示不同步）' }]}
        >
          <InputNumber
            min={0}
            max={1440}
            step={1}
            precision={0}
            addonAfter="分钟"
            style={{ width: 160 }}
          />
        </Form.Item>
        <Form.Item
          name="nightlySyncBranchPatterns"
          label="同步分支"
          rules={[
            {
              validator: async (_, value?: string) => {
                const lines = (value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
                for (const line of lines) {
                  try {
                    new RegExp(line)
                  } catch {
                    throw new Error('正则表达式格式不正确')
                  }
                }
              },
            },
          ]}
        >
          <Input allowClear />
        </Form.Item>
        <Form.Item wrapperCol={{ offset: 0 }} style={{ marginTop: 16 }}>
          <Space className="daily-cases-actions" size={8}>
            <Button type="primary" icon={<SaveOutlined />} htmlType="submit" loading={saveMutation.isPending}>
              保存
            </Button>
            <Button
              className="daily-trigger-refresh"
              icon={<ReloadOutlined />}
              loading={refreshFeedback.pending}
              onClick={() => void refreshFeedback.run()}
            >
              刷新
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </div>
  )
}

type RuleToggle = 'enabled' | 'participateAggregation' | 'trackFailures' | 'participateStats'

function RulesPanel() {
  const navigate = useNavigate()
  const { query, saving, saveMutation } = useWatchConfig()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [pendingSwitch, setPendingSwitch] = useState<{ id: string; field: RuleToggle } | null>(null)
  const [modal, holder] = Modal.useModal()
  const ready = useDeferredValue(true, false)
  const rulesConfig = query.data
  if (!rulesConfig || !ready) return <ConfigPending error={query.error} retry={() => void query.refetch()} />

  const openCreate = () => navigate('/ci/config/rules/new')

  const openEdit = (rule: WorkflowWatchRule) => navigate(`/ci/config/rules/${encodeURIComponent(rule.id)}/edit`)

  const removeRules = (ids: string[]) => {
    if (ids.length === 0) return
    modal.confirm({
      title: `确定删除选中的 ${ids.length} 条规则？`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        const idSet = new Set(ids)
        await saveMutation.mutateAsync({
          ...rulesConfig,
          rules: rulesConfig.rules.filter(item => !idSet.has(item.id)),
        })
        void message.success('已删除')
        setSelectedIds(prev => prev.filter(id => !idSet.has(id)))
      },
    })
  }

  const toggleProps = (row: WorkflowWatchRule, field: RuleToggle, label: string) => ({
    'aria-label': `${row.displayName || row.workflowFile} · ${label}`,
    disabled: saving,
    loading: saveMutation.isPending && pendingSwitch?.id === row.id && pendingSwitch.field === field,
    onChange: (checked: boolean) => {
      if (saving || (field === 'participateStats' && !row.trackFailures)) return
      setPendingSwitch({ id: row.id, field })
      const changes = field === 'trackFailures'
        ? { trackFailures: checked, participateStats: checked }
        : { [field]: checked }
      saveMutation.mutate({
        ...rulesConfig,
        rules: rulesConfig.rules.map(item => (item.id === row.id ? { ...item, ...changes } : item)),
      }, { onSettled: () => setPendingSwitch(null) })
    },
  })
  const columns: ProColumns<WorkflowWatchRule>[] = [
    {
      title: '展示名称',
      dataIndex: 'displayName',
      width: 150,
      ellipsis: true,
      render: (_, row) => row.displayName || '—',
    },
    {
      title: 'Workflow 文件',
      dataIndex: 'workflowFile',
      width: 260,
      ellipsis: { showTitle: false },
      render: (_, row) => (
        <Typography.Text ellipsis={{ tooltip: row.workflowFile }} style={{ maxWidth: '100%' }}>
          {row.workflowFile}
        </Typography.Text>
      ),
    },
    {
      title: 'Workflow 分支',
      dataIndex: 'workflowBranch',
      width: 220,
      ellipsis: { showTitle: false },
      render: (_, row) => {
        const branchText = row.workflowBranch || 'main'
        return (
          <Tooltip title={branchText}>
            <Tag
              color="geekblue"
              style={{
                display: 'inline-block',
                marginInlineEnd: 0,
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                verticalAlign: 'bottom',
              }}
            >
              {branchText}
            </Tag>
          </Tooltip>
        )
      },
    },
    {
      title: '规则',
      dataIndex: 'rules',
      width: 320,
      render: (_, row) => {
        const groups = getEffectiveRuleGroups(row)
        if (groups.length === 0) return <Tag style={{ marginInlineEnd: 0 }}>全部</Tag>
        const groupLogic = row.groupLogic === 'AND' ? 'AND' : 'OR'
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {groups.map((group, gIdx) => (
              <div
                key={group.id || `g-${gIdx}`}
                style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}
              >
                {gIdx > 0 && (
                  <Tag
                    color={groupLogic === 'OR' ? 'purple' : 'geekblue'}
                    style={{ marginInlineEnd: 2, fontWeight: 600, fontSize: 11, lineHeight: '18px' }}
                  >
                    {groupLogic}
                  </Tag>
                )}
                <div
                  style={{
                    display: 'inline-flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 4,
                    ...(groups.length > 1
                      ? {
                          padding: '2px 6px',
                          borderRadius: 6,
                          background: 'var(--surface-subtle)',
                          border: '1px solid var(--border-subtle)',
                        }
                      : {}),
                  }}
                >
                  {group.conditions.map((cond, cIdx) => (
                    <span
                      key={`${cond.field}-${cond.inputKey || ''}-${cond.operator}-${cond.value}-${cIdx}`}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      {cIdx > 0 && (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: group.logic === 'OR' ? 'var(--brand-600)' : 'var(--text-secondary)',
                          }}
                        >
                          {group.logic}
                        </span>
                      )}
                      <Tag
                        color={isNegativeRule(cond) ? 'orange' : 'blue'}
                        style={{ marginInlineEnd: 0, maxWidth: '100%', whiteSpace: 'normal', wordBreak: 'break-word' }}
                      >
                        {formatRuleItem(cond)}
                      </Tag>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )
      },
    },
    {
      title: '分支重命名',
      dataIndex: 'branchAlias',
      width: 180,
      ellipsis: { showTitle: false },
      render: (_, row) => {
        const direct = row.branchAlias?.trim()
        if (direct) {
          return (
            <Tooltip title={direct}>
              <Tag
                color="cyan"
                style={{
                  display: 'inline-block',
                  marginInlineEnd: 0,
                  maxWidth: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  verticalAlign: 'bottom',
                }}
              >
                {direct}
              </Tag>
            </Tooltip>
          )
        }
        const summaries = (row.trackingRules || [])
          .map((tr, idx) => ({ key: tr.id || `tr-${idx}`, text: formatTrackingRuleSummary(tr) }))
          .filter(item => Boolean(item.text))
        if (summaries.length === 0) return '—'
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
            {summaries.map(item => (
              <Tag
                key={item.key}
                color="cyan"
                style={{ marginInlineEnd: 0, maxWidth: '100%', whiteSpace: 'normal', wordBreak: 'break-word' }}
              >
                {item.text}
              </Tag>
            ))}
          </div>
        )
      },
    },
    {
      title: '失败追踪',
      dataIndex: 'trackFailures',
      width: 92,
      render: (_, row) => (
        <Switch
          size="small"
          checked={Boolean(row.trackFailures)}
          {...toggleProps(row, 'trackFailures', '失败追踪')}
        />
      ),
    },
    {
      title: '参与统计',
      dataIndex: 'participateStats',
      width: 92,
      render: (_, row) => (
        row.trackFailures ? (
          <Switch
            size="small"
            checked={row.participateStats ?? true}
            {...toggleProps(row, 'participateStats', '参与统计')}
          />
        ) : (
          <Tooltip title="需先开启「失败追踪」">
            <span>
              <Switch size="small" checked={false} disabled />
            </span>
          </Tooltip>
        )
      ),
    },
    {
      title: '参与聚合',
      dataIndex: 'participateAggregation',
      width: 92,
      render: (_, row) => (
        <Switch
          size="small"
          checked={Boolean(row.participateAggregation)}
          {...toggleProps(row, 'participateAggregation', '参与聚合')}
        />
      ),
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      width: 76,
      render: (_, row) => (
        <Switch
          size="small"
          checked={row.enabled}
          {...toggleProps(row, 'enabled', '启用')}
        />
      ),
    },
    {
      title: '操作',
      valueType: 'option',
      width: 80,
      render: (_, row) => (
        <Button type="link" size="small" icon={<EditOutlined />} disabled={saving} onClick={() => openEdit(row)}>
          编辑
        </Button>
      ),
    },
  ]

  return (
    <>
      {holder}
      <ProTable<WorkflowWatchRule>
        className="daily-cases-pro-table"
        tableClassName="daily-cases-table"
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={rulesConfig.rules}
        search={false}
        options={false}
        cardProps={false}
        tableAlertRender={false}
        headerTitle={(
          <Space className="daily-cases-actions" size={8}>
            <Button type="primary" size="small" icon={<PlusOutlined />} disabled={saving} onClick={openCreate}>
              新增
            </Button>
            <Button
              danger
              size="small"
              icon={<DeleteOutlined />}
              disabled={selectedIds.length === 0 || saving}
              onClick={() => removeRules(selectedIds)}
            >
              删除
            </Button>
          </Space>
        )}
        rowSelection={{
          columnWidth: 44,
          selectedRowKeys: selectedIds,
          preserveSelectedRowKeys: true,
          onChange: (keys) => setSelectedIds(keys.map(String)),
        }}
        pagination={{
          defaultPageSize: 10,
          showSizeChanger: true,
          pageSizeOptions: ['10', '20', '50'],
          showTotal: (total) => `共 ${total} 条`,
        }}
        scroll={{ x: 1360 }}
      />
    </>
  )
}

function agentValues(data: CIAgentConfig): AgentConfigFormValues {
  return {
    provider: data.provider || 'ci-model',
    api: data.api || 'openai-completions',
    baseURL: data.baseURL || '',
    model: data.model || '',
    apiKey: '',
    maxTokens: data.maxTokens ?? 16384,
    automatic: Boolean(data.automatic),
  }
}

function AgentPanel() {
  const queryClient = useQueryClient()
  const [agentForm] = Form.useForm<AgentConfigFormValues>()
  const dirty = useRef(false)
  const query = useQuery({ queryKey: CI_AGENT_CONFIG_QUERY_KEY, queryFn: fetchCIAgentConfig })
  const agentConfig = query.data

  useEffect(() => {
    if (agentConfig && !dirty.current) agentForm.setFieldsValue(agentValues(agentConfig))
  }, [agentConfig, agentForm])

  const saveAgentMutation = useMutation({
    mutationFn: updateCIAgentConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData(CI_AGENT_CONFIG_QUERY_KEY, saved)
      dirty.current = false
      agentForm.setFieldsValue(agentValues(saved))
      void message.success('已保存分析模型配置')
    },
    onError: (error) => {
      void message.error(responseErrorText(error) || '保存分析模型配置失败')
    },
  })

  const testAgentMutation = useMutation({
    mutationFn: testCIAgentConfig,
    onSuccess: (res) => {
      if (res.ok) {
        void message.success(res.message)
      } else {
        void message.error(res.message)
      }
    },
    onError: (error) => {
      void message.error(responseErrorText(error) || '连通测试请求失败')
    },
  })

  const buildAgentPayload = (values: AgentConfigFormValues) => {
    const rawKey = (values.apiKey || '').trim()
    return {
      provider: (values.provider || 'ci-model').trim() || 'ci-model',
      api: values.api || 'openai-completions',
      baseURL: (values.baseURL || '').trim(),
      model: (values.model || '').trim(),
      ...(rawKey ? { apiKey: rawKey } : {}),
      maxTokens: Math.min(1048576, Math.max(1, Math.trunc(Number(values.maxTokens || 16384)))),
      automatic: Boolean(values.automatic),
    }
  }

  const saveAgent = (values: AgentConfigFormValues) => {
    saveAgentMutation.mutate(buildAgentPayload(values))
  }

  const handleTestAgent = async () => {
    try {
      const values = await agentForm.validateFields()
      const payload = buildAgentPayload(values)
      if (!payload.baseURL || !payload.model) {
        void message.warning('请先填写 API 地址和模型 ID')
        return
      }
      testAgentMutation.mutate(payload)
    } catch {
      // form validation messages are shown inline
    }
  }

  const agentRefreshFeedback = useDailyRefreshFeedback(async () => {
    const res = await query.refetch()
    if (res.isSuccess) {
      dirty.current = false
      agentForm.setFieldsValue(agentValues(res.data))
    }
  })

  if (!agentConfig) return <ConfigPending error={query.error} retry={() => void query.refetch()} />
  const agentBusy = agentRefreshFeedback.pending || saveAgentMutation.isPending

  return (
    <div className="daily-trigger-settings" aria-busy={agentBusy}>
      <Form
        form={agentForm}
        layout="horizontal"
        labelCol={{ flex: '164px' }}
        wrapperCol={{ flex: '0 1 360px' }}
        labelAlign="left"
        requiredMark={false}
        colon
        size="small"
        initialValues={agentValues(agentConfig)}
        onValuesChange={() => { dirty.current = true }}
        disabled={agentBusy}
        onFinish={saveAgent}
        style={{ maxWidth: 560, paddingTop: 4 }}
      >
        <Form.Item name="provider" label="提供方名称" valuePropName="children">
          <span />
        </Form.Item>
        <Form.Item name="api" label="接口协议">
          <Select
            options={[
              { value: 'openai-completions', label: 'OpenAI Chat Completions' },
              { value: 'anthropic-messages', label: 'Anthropic Messages' },
            ]}
          />
        </Form.Item>
        <Form.Item
          name="baseURL"
          label="API 地址"
          rules={[
            {
              validator: async (_, value?: string) => {
                const v = (value || '').trim()
                if (!v) return
                if (!/^https:\/\//.test(v)) {
                  throw new Error('请输入 HTTPS 接口地址')
                }
              },
            },
          ]}
        >
          <Input allowClear />
        </Form.Item>
        <Form.Item name="model" label="模型 ID">
          <Input allowClear />
        </Form.Item>
        <Form.Item name="apiKey" label="API Key">
          <Input.Password
            autoComplete="new-password"
            placeholder={agentConfig.keyConfigured ? '已配置，留空保留' : undefined}
          />
        </Form.Item>
        <Form.Item
          name="maxTokens"
          label="单次最大输出 Token"
          rules={[{ required: true, message: '请输入单次最大输出 Token' }]}
        >
          <InputNumber min={1} max={1048576} precision={0} style={{ width: 180 }} />
        </Form.Item>
        <Form.Item name="automatic" label="自动分析" valuePropName="checked">
          <Switch size="small" />
        </Form.Item>
        <Form.Item wrapperCol={{ offset: 0 }} style={{ marginTop: 16 }}>
          <Space className="daily-cases-actions" size={8}>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              htmlType="submit"
              loading={saveAgentMutation.isPending}
            >
              保存
            </Button>
            <Button
              icon={<ApiOutlined />}
              loading={testAgentMutation.isPending}
              onClick={() => void handleTestAgent()}
            >
              连通测试
            </Button>
            <Button
              className="daily-trigger-refresh"
              icon={<ReloadOutlined />}
              loading={agentRefreshFeedback.pending}
              onClick={() => void agentRefreshFeedback.run()}
            >
              刷新
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </div>
  )
}
