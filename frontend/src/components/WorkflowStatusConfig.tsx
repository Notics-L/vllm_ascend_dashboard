import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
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
import '../pages/daily-pipeline/shared/DailyStableTabs.css'
import '../pages/daily-pipeline/trigger/Trigger.css'
import { useDailyRefreshFeedback } from '../pages/daily-pipeline/shared/useDailyRefreshFeedback'
import { responseErrorText } from '../utils/requestError'
import {
  CI_AGENT_CONFIG_QUERY_KEY,
  WORKFLOW_WATCH_CONFIG_QUERY_KEY,
  fetchCIAgentConfig,
  fetchWorkflowWatchConfigSection,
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

const DEFAULT_AGENT_CONFIG: CIAgentConfig = {
  provider: 'ci-model',
  api: 'openai-completions',
  baseURL: '',
  model: '',
  maxTokens: 16384,
  automatic: false,
  keyConfigured: false,
}

export default function WorkflowStatusConfig() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const tabParam = new URLSearchParams(location.search).get('tab')
  const initialTab = tabParam === 'rules' || tabParam === 'agent' ? tabParam : 'general'
  const [activeTab, setActiveTab] = useState(initialTab)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [generalForm] = Form.useForm<GeneralConfigFormValues>()
  const [agentForm] = Form.useForm<AgentConfigFormValues>()
  const [modal, holder] = Modal.useModal()

  const generalConfigQuery = useQuery({
    queryKey: [...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'general'],
    queryFn: () => fetchWorkflowWatchConfigSection('general'),
    enabled: activeTab === 'general',
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const rulesConfigQuery = useQuery({
    queryKey: [...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'rules'],
    queryFn: () => fetchWorkflowWatchConfigSection('rules'),
    enabled: activeTab === 'rules',
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const agentConfigQuery = useQuery({
    queryKey: CI_AGENT_CONFIG_QUERY_KEY,
    queryFn: fetchCIAgentConfig,
    enabled: activeTab === 'agent',
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const agentConfig: CIAgentConfig = agentConfigQuery.data ?? DEFAULT_AGENT_CONFIG

  const fallbackConfig: WorkflowStatusWatchConfig = {
    defaultRepository: null,
    syncIntervalMinutes: 0,
    nightlySyncIntervalMinutes: 0,
    nightlySyncBranchPatterns: null,
    syncDaysBack: 0,
    retentionDays: 1,
    failureTrackingRetentionDays: 1,
    filterEnabled: false,
    rules: [],
  }
  const generalConfig: WorkflowStatusWatchConfig = generalConfigQuery.data ?? fallbackConfig
  const rulesConfig: WorkflowStatusWatchConfig = rulesConfigQuery.data ?? fallbackConfig

  useEffect(() => {
    if (activeTab === 'general' && generalConfigQuery.data) {
      generalForm.setFieldsValue({
        defaultRepository: generalConfigQuery.data.defaultRepository ?? '',
        syncIntervalMinutes: generalConfigQuery.data.syncIntervalMinutes ?? 0,
        nightlySyncIntervalMinutes: generalConfigQuery.data.nightlySyncIntervalMinutes ?? 0,
        nightlySyncBranchPatterns: generalConfigQuery.data.nightlySyncBranchPatterns ?? '',
        syncDaysBack: generalConfigQuery.data.syncDaysBack ?? 0,
        retentionDays: generalConfigQuery.data.retentionDays ?? 1,
        failureTrackingRetentionDays: generalConfigQuery.data.failureTrackingRetentionDays ?? 1,
      })
    }
  }, [activeTab, generalConfigQuery.data, generalForm])

  const saveMutation = useMutation({
    mutationFn: updateWorkflowWatchConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData([...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'general'], saved)
      queryClient.setQueryData([...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'rules'], saved)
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

  const persist = async (next: WorkflowStatusWatchConfig, toast?: string) => {
    await saveMutation.mutateAsync(next)
    if (toast) void message.success(toast)
  }

  const saveGeneral = (values: GeneralConfigFormValues) => {
    const repo = (values.defaultRepository || '').trim()
    const patterns = (values.nightlySyncBranchPatterns || '').trim()
    const clampInt = (v: number | null | undefined, min: number, max: number, fallback: number): number => {
      if (v === null || v === undefined || Number.isNaN(Number(v))) return fallback
      return Math.min(max, Math.max(min, Math.trunc(Number(v))))
    }
    void persist(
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
      '已保存配置',
    )
  }

  const refreshFeedback = useDailyRefreshFeedback(async () => {
    const res = await generalConfigQuery.refetch()
    if (res.data) {
      generalForm.setFieldsValue({
        defaultRepository: res.data.defaultRepository ?? '',
        syncIntervalMinutes: res.data.syncIntervalMinutes ?? 0,
        nightlySyncIntervalMinutes: res.data.nightlySyncIntervalMinutes ?? 0,
        nightlySyncBranchPatterns: res.data.nightlySyncBranchPatterns ?? '',
        syncDaysBack: res.data.syncDaysBack ?? 0,
        retentionDays: res.data.retentionDays ?? 1,
        failureTrackingRetentionDays: res.data.failureTrackingRetentionDays ?? 1,
      })
    }
  })

  useEffect(() => {
    if (activeTab === 'agent' && agentConfigQuery.data) {
      agentForm.setFieldsValue({
        provider: agentConfigQuery.data.provider || 'ci-model',
        api: agentConfigQuery.data.api || 'openai-completions',
        baseURL: agentConfigQuery.data.baseURL || '',
        model: agentConfigQuery.data.model || '',
        apiKey: '',
        maxTokens: agentConfigQuery.data.maxTokens ?? 16384,
        automatic: Boolean(agentConfigQuery.data.automatic),
      })
    }
  }, [activeTab, agentConfigQuery.data, agentForm])

  const saveAgentMutation = useMutation({
    mutationFn: updateCIAgentConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData(CI_AGENT_CONFIG_QUERY_KEY, saved)
      agentForm.setFieldValue('apiKey', '')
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
    const res = await agentConfigQuery.refetch()
    if (res.data) {
      agentForm.setFieldsValue({
        provider: res.data.provider || 'ci-model',
        api: res.data.api || 'openai-completions',
        baseURL: res.data.baseURL || '',
        model: res.data.model || '',
        apiKey: '',
        maxTokens: res.data.maxTokens ?? 16384,
        automatic: Boolean(res.data.automatic),
      })
    }
  })

  const agentBusy = agentConfigQuery.isFetching || agentRefreshFeedback.pending || saveAgentMutation.isPending

  const generalBusy = generalConfigQuery.isFetching || refreshFeedback.pending || saveMutation.isPending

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
        await persist(
          { ...rulesConfig, rules: rulesConfig.rules.filter(item => !idSet.has(item.id)) },
          '已删除',
        )
        setSelectedIds(prev => prev.filter(id => !idSet.has(id)))
      },
    })
  }

  const toggleRuleEnabled = (id: string, enabled: boolean) => {
    void persist({
      ...rulesConfig,
      rules: rulesConfig.rules.map(item => (item.id === id ? { ...item, enabled } : item)),
    })
  }

  const toggleRuleAggregation = (id: string, participateAggregation: boolean) => {
    void persist({
      ...rulesConfig,
      rules: rulesConfig.rules.map(item => (item.id === id ? { ...item, participateAggregation } : item)),
    })
  }

  const toggleRuleTrackFailures = (id: string, trackFailures: boolean) => {
    void persist({
      ...rulesConfig,
      rules: rulesConfig.rules.map(item => (
        item.id === id
          ? { ...item, trackFailures, participateStats: trackFailures }
          : item
      )),
    })
  }

  const toggleRuleParticipateStats = (id: string, participateStats: boolean) => {
    void persist({
      ...rulesConfig,
      rules: rulesConfig.rules.map(item => (
        item.id === id
          ? { ...item, participateStats: item.trackFailures ? participateStats : false }
          : item
      )),
    })
  }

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
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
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
                            color: group.logic === 'OR' ? '#7c3aed' : '#475569',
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
          loading={saveMutation.isPending}
          onChange={(checked) => toggleRuleTrackFailures(row.id, checked)}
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
            loading={saveMutation.isPending}
            onChange={(checked) => toggleRuleParticipateStats(row.id, checked)}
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
          loading={saveMutation.isPending}
          onChange={(checked) => toggleRuleAggregation(row.id, checked)}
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
          loading={saveMutation.isPending}
          onChange={(checked) => toggleRuleEnabled(row.id, checked)}
        />
      ),
    },
    {
      title: '操作',
      valueType: 'option',
      width: 80,
      render: (_, row) => (
        <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
          编辑
        </Button>
      ),
    },
  ]

  return (
    <div className={activeTab === 'rules' ? 'ci-board-section ci-viewport-section' : 'ci-board-section'}>
      <DailyCasePage>
      {holder}
      <Tabs
        className="daily-configuration-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        animated={false}
        items={[
          {
            key: 'general',
            label: '配置',
            children: (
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
                  initialValues={{
                    defaultRepository: generalConfig.defaultRepository ?? '',
                    syncIntervalMinutes: generalConfig.syncIntervalMinutes ?? 0,
                    nightlySyncIntervalMinutes: generalConfig.nightlySyncIntervalMinutes ?? 0,
                    nightlySyncBranchPatterns: generalConfig.nightlySyncBranchPatterns ?? '',
                    syncDaysBack: generalConfig.syncDaysBack ?? 0,
                    retentionDays: generalConfig.retentionDays ?? 1,
                    failureTrackingRetentionDays: generalConfig.failureTrackingRetentionDays ?? 1,
                  }}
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
                      borderTop: '1px solid #f0f0f0',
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
                      borderTop: '1px solid #f0f0f0',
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
                        onClick={() => void refreshFeedback.run()}
                      >
                        刷新
                      </Button>
                    </Space>
                  </Form.Item>
                </Form>
                {generalBusy && (
                  <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载配置">
                    <Spin />
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'rules',
            label: 'Workflow 规则',
            children: (
              <ProTable<WorkflowWatchRule>
                className="daily-cases-pro-table"
                tableClassName="daily-cases-table"
                size="small"
                rowKey="id"
                columns={columns}
                dataSource={rulesConfig.rules}
                loading={rulesConfigQuery.isFetching || saveMutation.isPending}
                search={false}
                options={false}
                cardProps={false}
                tableAlertRender={false}
                headerTitle={(
                  <Space className="daily-cases-actions" size={8}>
                    <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreate}>
                      新增
                    </Button>
                    <Button
                      danger
                      size="small"
                      icon={<DeleteOutlined />}
                      disabled={selectedIds.length === 0 || saveMutation.isPending}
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
            ),
          },
          {
            key: 'agent',
            label: '分析模型',
            children: (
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
                  initialValues={{
                    provider: agentConfig.provider,
                    api: agentConfig.api,
                    baseURL: agentConfig.baseURL,
                    model: agentConfig.model,
                    apiKey: '',
                    maxTokens: agentConfig.maxTokens,
                    automatic: agentConfig.automatic,
                  }}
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
                        onClick={() => void agentRefreshFeedback.run()}
                      >
                        刷新
                      </Button>
                    </Space>
                  </Form.Item>
                </Form>
                {agentBusy && (
                  <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载分析模型配置">
                    <Spin />
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
      </DailyCasePage>
    </div>
  )
}
