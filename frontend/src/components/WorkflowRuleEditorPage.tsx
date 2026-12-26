import { useEffect, useMemo } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  AutoComplete,
  Button,
  Form,
  Input,
  Result,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd'
import { DeleteOutlined, PlusOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import DailyCasePage from '../pages/daily-pipeline/cases/DailyCasePage'
import { useDailyRefreshFeedback } from '../pages/daily-pipeline/shared/useDailyRefreshFeedback'
import '../pages/daily-pipeline/trigger/Trigger.css'
import { responseErrorText } from '../utils/requestError'
import {
  COMMON_INPUT_KEYS,
  RULE_FIELD_OPTIONS,
  RULE_OPERATOR_OPTIONS,
  RULE_VALUE_PRESETS,
  WORKFLOW_WATCH_CONFIG_QUERY_KEY,
  fetchWorkflowWatchConfig,
  formatRuleGroupsExpression,
  getEffectiveBranchAlias,
  getEffectiveRuleGroups,
  updateWorkflowWatchConfig,
  type RuleFieldType,
  type RuleLogic,
  type WorkflowRuleGroup,
  type WorkflowRuleItem,
  type WorkflowWatchRule,
} from '../utils/workflowStatusConfig'

interface RuleFormValues {
  workflowFile: string
  workflowBranch: string
  displayName?: string
  groupLogic: RuleLogic
  ruleGroups: WorkflowRuleGroup[]
  branchAlias?: string
  trackFailures: boolean
  participateStats: boolean
  participateAggregation: boolean
  enabled: boolean
}

function createEmptyGroup(index: number, logic: RuleLogic = 'AND'): WorkflowRuleGroup {
  return {
    id: `group-${Date.now()}-${index}`,
    logic,
    conditions: [{ field: 'event', operator: 'equals', value: 'schedule' }],
  }
}

const INPUT_KEY_OPTIONS = COMMON_INPUT_KEYS.map(k => ({ value: k, label: k }))
const REGEX_META_PATTERN = /[\^$()[\]{}|+\\]|\.\*|\.\+/

function validateOptionalRegex(label: string) {
  return async (_: unknown, value?: string) => {
    const cleaned = (value || '').trim()
    if (!cleaned || !REGEX_META_PATTERN.test(cleaned)) return
    try {
      new RegExp(cleaned)
    } catch {
      throw new Error(`${label}正则表达式格式不正确`)
    }
  }
}

export default function WorkflowRuleEditorPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { ruleId } = useParams<{ ruleId?: string }>()
  const [form] = Form.useForm<RuleFormValues>()

  const configQuery = useQuery({
    queryKey: WORKFLOW_WATCH_CONFIG_QUERY_KEY,
    queryFn: fetchWorkflowWatchConfig,
  })

  const config = configQuery.data
  const editingRule = useMemo(
    () => (ruleId && config ? config.rules.find(r => r.id === ruleId) ?? null : null),
    [config, ruleId],
  )
  const isEdit = Boolean(ruleId && editingRule)
  const isRuleNotFound = Boolean(ruleId && configQuery.isSuccess && !editingRule)

  useEffect(() => {
    if (!config) return
    if (editingRule) {
      const existingGroups = getEffectiveRuleGroups(editingRule)
      form.setFieldsValue({
        workflowFile: editingRule.workflowFile,
        workflowBranch: editingRule.workflowBranch || 'main',
        displayName: editingRule.displayName || '',
        groupLogic: editingRule.groupLogic === 'AND' ? 'AND' : 'OR',
        ruleGroups: existingGroups.length > 0
          ? existingGroups.map((g, idx) => ({
              id: g.id || `group-${idx + 1}`,
              logic: g.logic === 'OR' ? 'OR' : 'AND',
              conditions: g.conditions.map(c => ({ ...c })),
            }))
          : [{ id: 'group-1', logic: 'AND', conditions: [] }],
        branchAlias: getEffectiveBranchAlias(editingRule),
        trackFailures: editingRule.trackFailures,
        participateStats: editingRule.trackFailures ? (editingRule.participateStats ?? true) : false,
        participateAggregation: Boolean(editingRule.participateAggregation),
        enabled: editingRule.enabled,
      })
    } else if (!ruleId) {
      form.setFieldsValue({
        workflowFile: '',
        workflowBranch: 'main',
        displayName: '',
        groupLogic: 'OR',
        ruleGroups: [createEmptyGroup(1, 'AND')],
        branchAlias: '',
        trackFailures: true,
        participateStats: true,
        participateAggregation: false,
        enabled: true,
      })
    }
  }, [config, editingRule, form, ruleId])

  const saveMutation = useMutation({
    mutationFn: updateWorkflowWatchConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData([...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'general'], saved)
      queryClient.setQueryData([...WORKFLOW_WATCH_CONFIG_QUERY_KEY, 'rules'], saved)
      queryClient.setQueryData(WORKFLOW_WATCH_CONFIG_QUERY_KEY, saved)
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status-branch-cards'] })
      void queryClient.invalidateQueries({ queryKey: ['ci-comprehensive-report'] })
      void message.success(isEdit ? '规则已更新' : '已新增 Workflow 规则')
      navigate('/ci/config?tab=rules')
    },
    onError: (error) => {
      void message.error(responseErrorText(error) || '保存失败')
    },
  })

  const watchedGroups = Form.useWatch('ruleGroups', form)
  const watchedGroupLogic = Form.useWatch('groupLogic', form) ?? 'OR'
  const watchedTrackFailures = Form.useWatch('trackFailures', form) ?? false

  const expressionPreview = useMemo(
    () => formatRuleGroupsExpression(watchedGroups || [], watchedGroupLogic),
    [watchedGroups, watchedGroupLogic],
  )

  const handleFinish = (values: RuleFormValues) => {
    if (!config || configQuery.isError || (ruleId && !editingRule)) return
    const cleanedGroups: WorkflowRuleGroup[] = (values.ruleGroups || [])
      .map((group, idx) => {
        const cleanedConds: WorkflowRuleItem[] = (group?.conditions || [])
          .map(item => ({
            field: item.field,
            inputKey: item.field === 'input' ? (item.inputKey || '').trim() : null,
            operator: item.operator,
            value: (item.value || '').trim(),
          }))
          .filter(item => item.value.length > 0 && (item.field !== 'input' || Boolean(item.inputKey)))
        return {
          id: group?.id?.trim() || `group-${idx + 1}`,
          logic: (group?.logic === 'OR' ? 'OR' : 'AND') as RuleLogic,
          conditions: cleanedConds,
        }
      })
      .filter(group => group.conditions.length > 0)

    const flattenedRules = cleanedGroups.flatMap(g => g.conditions)
    const nextRule: WorkflowWatchRule = {
      id: isEdit && editingRule ? editingRule.id : `rule-${Date.now()}`,
      repository: config.defaultRepository || '',
      workflowFile: values.workflowFile.trim(),
      workflowBranch: values.workflowBranch.trim() || 'main',
      displayName: values.displayName?.trim() || null,
      groupLogic: values.groupLogic === 'AND' ? 'AND' : 'OR',
      ruleGroups: cleanedGroups,
      rules: flattenedRules,
      branchAlias: values.branchAlias?.trim() || null,
      trackFailures: Boolean(values.trackFailures),
      participateStats: Boolean(values.trackFailures && (values.participateStats ?? true)),
      trackingRules: [],
      participateAggregation: Boolean(values.participateAggregation),
      enabled: Boolean(values.enabled),
    }
    const nextRules = isEdit && editingRule
      ? config.rules.map(item => (item.id === editingRule.id ? nextRule : item))
      : [...config.rules, nextRule]
    saveMutation.mutate({ ...config, rules: nextRules })
  }

  const refreshFeedback = useDailyRefreshFeedback(async () => {
    const res = await configQuery.refetch()
    const freshConfig = res.data
    if (!freshConfig) return
    const freshRule = ruleId ? freshConfig.rules.find(r => r.id === ruleId) ?? null : null
    if (freshRule) {
      const existingGroups = getEffectiveRuleGroups(freshRule)
      form.setFieldsValue({
        workflowFile: freshRule.workflowFile,
        workflowBranch: freshRule.workflowBranch || 'main',
        displayName: freshRule.displayName || '',
        groupLogic: freshRule.groupLogic === 'AND' ? 'AND' : 'OR',
        ruleGroups: existingGroups.length > 0
          ? existingGroups.map((g, idx) => ({
              id: g.id || `group-${idx + 1}`,
              logic: g.logic === 'OR' ? 'OR' : 'AND',
              conditions: g.conditions.map(c => ({ ...c })),
            }))
          : [{ id: 'group-1', logic: 'AND', conditions: [] }],
        branchAlias: getEffectiveBranchAlias(freshRule),
        trackFailures: freshRule.trackFailures,
        participateStats: freshRule.trackFailures ? (freshRule.participateStats ?? true) : false,
        participateAggregation: Boolean(freshRule.participateAggregation),
        enabled: freshRule.enabled,
      })
    } else if (!ruleId) {
      form.setFieldsValue({
        workflowFile: '',
        workflowBranch: 'main',
        displayName: '',
        groupLogic: 'OR',
        ruleGroups: [createEmptyGroup(1, 'AND')],
        branchAlias: '',
        trackFailures: true,
        participateStats: true,
        participateAggregation: false,
        enabled: true,
      })
    }
  })

  const editorBusy = configQuery.isFetching || refreshFeedback.pending || saveMutation.isPending
  const saveDisabled = configQuery.isError || !config || (Boolean(ruleId) && !editingRule)

  return (
    <div className="ci-board-page">
      <DailyCasePage
        title={ruleId ? '编辑 Workflow 规则' : '新增 Workflow 规则'}
        saving={saveMutation.isPending}
        onBack={() => navigate('/ci/config?tab=rules')}
      >
        {isRuleNotFound ? (
          <Result
            status="404"
            title="规则不存在或已被删除"
            subTitle={`未找到 ID 为 "${ruleId}" 的 Workflow 规则，可能已被删除或链接有误。`}
            extra={
              <Button type="primary" onClick={() => navigate('/ci/config?tab=rules')}>
                返回规则列表
              </Button>
            }
          />
        ) : (
        <div className="daily-trigger-settings" aria-busy={editorBusy}>
          {configQuery.isError && (
            <Alert
              type="error"
              showIcon
              message="加载 Workflow 规则配置失败"
              description={responseErrorText(configQuery.error) || '请检查网络连接或稍后重试'}
              style={{ marginBottom: 16 }}
              action={
                <Button
                  size="small"
                  loading={configQuery.isFetching}
                  onClick={() => void configQuery.refetch()}
                >
                  重试
                </Button>
              }
            />
          )}
          <Form
            form={form}
            layout="horizontal"
            labelCol={{ flex: '124px' }}
            wrapperCol={{ flex: '0 1 780px' }}
            labelAlign="left"
            requiredMark={false}
            colon
            size="small"
            disabled={saveDisabled || editorBusy}
            onFinish={handleFinish}
            className="daily-case-config-form"
          >
            <Form.Item name="displayName" label="展示名称">
              <Input style={{ maxWidth: 440 }} />
            </Form.Item>
            <Form.Item
              name="workflowFile"
              label="Workflow 文件"
              rules={[
                { required: true, whitespace: true, message: '请输入 Workflow 文件' },
                { validator: validateOptionalRegex('Workflow 文件') },
              ]}
            >
              <Input placeholder="支持正则" style={{ maxWidth: 440 }} />
            </Form.Item>
            <Form.Item
              name="workflowBranch"
              label="Workflow 分支"
              rules={[
                { required: true, whitespace: true, message: '请输入分支' },
                { validator: validateOptionalRegex('Workflow 分支') },
              ]}
            >
              <AutoComplete
                style={{ maxWidth: 440 }}
                placeholder="支持正则"
                options={['main', 'releases/*', '*'].map(v => ({ value: v }))}
              />
            </Form.Item>

            <Form.Item label="匹配规则">
              <Form.List name="ruleGroups">
                {(groupFields, { add: addGroup, remove: removeGroup }) => (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {groupFields.length > 1 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          组间
                        </Typography.Text>
                        <Form.Item name="groupLogic" noStyle>
                          <Segmented
                            size="small"
                            options={[
                              { label: 'OR', value: 'OR' },
                              { label: 'AND', value: 'AND' },
                            ]}
                          />
                        </Form.Item>
                      </div>
                    )}

                    {groupFields.map((groupField, groupIndex) => (
                      <div key={groupField.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {groupIndex > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
                            <Tag
                              color={watchedGroupLogic === 'OR' ? 'cyan' : 'blue'}
                              style={{ marginInlineEnd: 0, fontWeight: 600 }}
                            >
                              {watchedGroupLogic}
                            </Tag>
                            <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
                          </div>
                        )}

                        <div
                          style={{
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 8,
                            padding: '10px 12px',
                            background: 'var(--surface-subtle)',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              marginBottom: 8,
                            }}
                          >
                            <Space size={8}>
                              <Typography.Text strong style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                组 {groupIndex + 1}
                              </Typography.Text>
                              <Form.Item name={[groupField.name, 'logic']} noStyle>
                                <Segmented
                                  size="small"
                                  options={[
                                    { label: 'AND', value: 'AND' },
                                    { label: 'OR', value: 'OR' },
                                  ]}
                                />
                              </Form.Item>
                            </Space>
                            {groupFields.length > 1 && (
                              <Button
                                type="text"
                                size="small"
                                danger
                                title="删除组"
                                icon={<DeleteOutlined />}
                                onClick={() => removeGroup(groupField.name)}
                              />
                            )}
                          </div>

                          <Form.List name={[groupField.name, 'conditions']}>
                            {(condFields, { add: addCond, remove: removeCond }) => (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {condFields.map(({ key: condKey, name: condName, ...restCondField }, condIndex) => (
                                  <Form.Item
                                    key={condKey}
                                    shouldUpdate
                                    noStyle
                                  >
                                    {({ getFieldValue }) => {
                                      const groupLogicVal = (
                                        getFieldValue(['ruleGroups', groupField.name, 'logic']) as RuleLogic | undefined
                                      ) || 'AND'
                                      const fieldType = getFieldValue([
                                        'ruleGroups', groupField.name, 'conditions', condName, 'field',
                                      ]) as RuleFieldType | undefined
                                      const isInputRule = fieldType === 'input'
                                      const valueOptions = isInputRule
                                        ? []
                                        : ((fieldType && RULE_VALUE_PRESETS[fieldType]) || [])

                                      return (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                          {condFields.length > 1 && (
                                            <div style={{ width: 38, textAlign: 'center', flexShrink: 0 }}>
                                              {condIndex > 0 && (
                                                <Tag
                                                  color={groupLogicVal === 'OR' ? 'purple' : 'blue'}
                                                  style={{
                                                    marginInlineEnd: 0,
                                                    fontSize: 11,
                                                    paddingInline: 5,
                                                    lineHeight: '18px',
                                                  }}
                                                >
                                                  {groupLogicVal}
                                                </Tag>
                                              )}
                                            </div>
                                          )}
                                          <Form.Item
                                            {...restCondField}
                                            name={[condName, 'field']}
                                            style={{ marginBottom: 0, width: 128 }}
                                            rules={[{ required: true, message: '选维度' }]}
                                          >
                                            <Select options={RULE_FIELD_OPTIONS} />
                                          </Form.Item>
                                          {isInputRule && (
                                            <Form.Item
                                              {...restCondField}
                                              name={[condName, 'inputKey']}
                                              style={{ marginBottom: 0, width: 186 }}
                                              rules={[{ required: true, whitespace: true, message: '填参数名' }]}
                                            >
                                              <AutoComplete
                                                options={INPUT_KEY_OPTIONS}
                                                placeholder="参数名"
                                                filterOption={(input, option) =>
                                                  String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())
                                                }
                                              />
                                            </Form.Item>
                                          )}
                                          <Form.Item
                                            {...restCondField}
                                            name={[condName, 'operator']}
                                            style={{ marginBottom: 0, width: 88 }}
                                            rules={[{ required: true, message: '选条件' }]}
                                          >
                                            <Select options={RULE_OPERATOR_OPTIONS.map(o => ({ label: o.label, value: o.value }))} />
                                          </Form.Item>
                                          <Form.Item
                                            {...restCondField}
                                            name={[condName, 'value']}
                                            style={{ marginBottom: 0, flex: 1, minWidth: 140 }}
                                            rules={[{ required: true, whitespace: true, message: '请输入值' }]}
                                          >
                                            {valueOptions.length > 0 ? (
                                              <AutoComplete
                                                options={valueOptions.map(v => ({ value: v }))}
                                                placeholder={
                                                  fieldType === 'run_name'
                                                    ? '如 Nightly-*(scheduled) 或正则'
                                                    : '值'
                                                }
                                                filterOption={(input, option) =>
                                                  String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())
                                                }
                                              />
                                            ) : (
                                              <Input placeholder="值" />
                                            )}
                                          </Form.Item>
                                          <Button
                                            type="text"
                                            size="small"
                                            danger
                                            icon={<DeleteOutlined />}
                                            onClick={() => removeCond(condName)}
                                          />
                                        </div>
                                      )
                                    }}
                                  </Form.Item>
                                ))}
                                <div style={{ display: 'flex', gap: 8, paddingLeft: condFields.length > 1 ? 46 : 0 }}>
                                  <Button
                                    size="small"
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    onClick={() => addCond({ field: 'run_name', operator: 'contains', value: '(scheduled)' })}
                                  >
                                    流水线名称
                                  </Button>
                                  <Button
                                    size="small"
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    onClick={() => addCond({ field: 'input', inputKey: '', operator: 'equals', value: '' })}
                                  >
                                    Input
                                  </Button>
                                  <Button
                                    size="small"
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    onClick={() => addCond({ field: 'event', operator: 'equals', value: 'schedule' })}
                                  >
                                    事件
                                  </Button>
                                </div>
                              </div>
                            )}
                          </Form.List>
                        </div>
                      </div>
                    ))}

                    <div>
                      <Button
                        size="small"
                        type="dashed"
                        icon={<PlusOutlined />}
                        onClick={() => addGroup(createEmptyGroup(groupFields.length + 1, 'AND'))}
                      >
                        新增条件组
                      </Button>
                    </div>

                    {expressionPreview && (
                      <Typography.Text code style={{ fontSize: 12, padding: '4px 8px' }}>
                        {expressionPreview}
                      </Typography.Text>
                    )}
                  </div>
                )}
              </Form.List>
            </Form.Item>

            <Form.Item name="branchAlias" label="分支重命名">
              <Input
                allowClear
                maxLength={100}
                placeholder="留空保持默认分支，支持 {branch}、{input.变量名}"
                style={{ maxWidth: 440 }}
              />
            </Form.Item>

            <Form.Item name="participateAggregation" label="参与聚合" valuePropName="checked">
              <Switch size="small" />
            </Form.Item>

            <Form.Item name="trackFailures" label="纳入失败追踪" valuePropName="checked">
              <Switch
                size="small"
                onChange={(checked) => {
                  form.setFieldValue('participateStats', checked)
                }}
              />
            </Form.Item>

            {watchedTrackFailures && (
              <Form.Item
                name="participateStats"
                label="参与统计"
                valuePropName="checked"
                extra="关闭后仍会纳入「每日失败追踪」并支持 AI 分析，但不计入「综合报告」的用例通过率与失败统计"
              >
                <Switch size="small" />
              </Form.Item>
            )}

            <Form.Item name="enabled" label="启用规则" valuePropName="checked">
              <Switch size="small" />
            </Form.Item>
            <Form.Item wrapperCol={{ offset: 0 }} style={{ marginTop: 16 }}>
              <Space className="daily-cases-actions" size={8}>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  htmlType="submit"
                  loading={saveMutation.isPending}
                  disabled={saveDisabled || editorBusy}
                >
                  保存
                </Button>
                <Button
                  className="daily-trigger-refresh"
                  icon={<ReloadOutlined />}
                  disabled={editorBusy}
                  loading={refreshFeedback.pending}
                  onClick={() => void refreshFeedback.run()}
                >
                  刷新
                </Button>
              </Space>
            </Form.Item>
          </Form>
          {configQuery.isLoading && (
            <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载规则">
              <Spin />
            </div>
          )}
        </div>
        )}
      </DailyCasePage>
    </div>
  )
}
