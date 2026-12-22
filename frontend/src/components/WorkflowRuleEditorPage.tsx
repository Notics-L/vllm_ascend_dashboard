import { useEffect, useMemo } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AutoComplete,
  Button,
  Form,
  Input,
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
  formatTrackingRuleSummary,
  getEffectiveRuleGroups,
  updateWorkflowWatchConfig,
  type RuleFieldType,
  type RuleLogic,
  type WorkflowRuleGroup,
  type WorkflowRuleItem,
  type WorkflowTrackingRule,
  type WorkflowWatchRule,
} from '../utils/workflowStatusConfig'

interface RuleFormValues {
  workflowFile: string
  workflowBranch: string
  displayName?: string
  groupLogic: RuleLogic
  ruleGroups: WorkflowRuleGroup[]
  trackFailures: boolean
  trackingRules: WorkflowTrackingRule[]
  enabled: boolean
}

function createEmptyGroup(index: number, logic: RuleLogic = 'AND'): WorkflowRuleGroup {
  return {
    id: `group-${Date.now()}-${index}`,
    logic,
    conditions: [{ field: 'event', operator: 'equals', value: 'schedule' }],
  }
}

function createEmptyTrackingRule(index: number, withCondition = true): WorkflowTrackingRule {
  return {
    id: `track-${Date.now()}-${index}`,
    logic: 'AND',
    conditions: withCondition
      ? [{ field: 'input', inputKey: '', operator: 'equals', value: '' }]
      : [],
    branchName: '',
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
        trackFailures: editingRule.trackFailures,
        trackingRules: (editingRule.trackingRules || []).map((tr, idx) => ({
          id: tr.id || `track-${idx + 1}`,
          logic: tr.logic === 'OR' ? 'OR' : 'AND',
          conditions: (tr.conditions || []).map(c => ({ ...c })),
          branchName: tr.branchName || '',
        })),
        enabled: editingRule.enabled,
      })
    } else {
      form.setFieldsValue({
        workflowFile: '',
        workflowBranch: 'main',
        displayName: '',
        groupLogic: 'OR',
        ruleGroups: [createEmptyGroup(1, 'AND')],
        trackFailures: true,
        trackingRules: [],
        enabled: true,
      })
    }
  }, [config, editingRule, form])

  const saveMutation = useMutation({
    mutationFn: updateWorkflowWatchConfig,
    onSuccess: (saved) => {
      queryClient.setQueryData(WORKFLOW_WATCH_CONFIG_QUERY_KEY, saved)
      void queryClient.invalidateQueries({ queryKey: ['ci-workflow-status'] })
      void message.success(isEdit ? '规则已更新' : '已新增 Workflow 规则')
      navigate('/ci/config?tab=rules')
    },
    onError: (error) => {
      void message.error(responseErrorText(error) || '保存失败')
    },
  })

  const watchedGroups = Form.useWatch('ruleGroups', form)
  const watchedGroupLogic = Form.useWatch('groupLogic', form) ?? 'OR'
  const watchedTrackFailures = Form.useWatch('trackFailures', form)
  const watchedTrackingRules = Form.useWatch('trackingRules', form)

  const expressionPreview = useMemo(
    () => formatRuleGroupsExpression(watchedGroups || [], watchedGroupLogic),
    [watchedGroups, watchedGroupLogic],
  )

  const trackingPreview = useMemo(
    () => (watchedTrackingRules || []).map(formatTrackingRuleSummary),
    [watchedTrackingRules],
  )

  const handleFinish = (values: RuleFormValues) => {
    if (!config) return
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

    const cleanedTrackingRules: WorkflowTrackingRule[] = (values.trackingRules || []).map((tr, idx) => {
      const cleanedConds: WorkflowRuleItem[] = (tr?.conditions || [])
        .map(item => ({
          field: item.field,
          inputKey: item.field === 'input' ? (item.inputKey || '').trim() : null,
          operator: item.operator,
          value: (item.value || '').trim(),
        }))
        .filter(item => item.value.length > 0 && (item.field !== 'input' || Boolean(item.inputKey)))
      return {
        id: tr?.id?.trim() || `track-${idx + 1}`,
        logic: (tr?.logic === 'OR' ? 'OR' : 'AND') as RuleLogic,
        conditions: cleanedConds,
        branchName: tr?.branchName?.trim() || null,
      }
    })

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
      trackFailures: Boolean(values.trackFailures),
      trackingRules: cleanedTrackingRules,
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
        trackFailures: freshRule.trackFailures,
        trackingRules: (freshRule.trackingRules || []).map((tr, idx) => ({
          id: tr.id || `track-${idx + 1}`,
          logic: tr.logic === 'OR' ? 'OR' : 'AND',
          conditions: (tr.conditions || []).map(c => ({ ...c })),
          branchName: tr.branchName || '',
        })),
        enabled: freshRule.enabled,
      })
    } else if (!ruleId) {
      form.setFieldsValue({
        workflowFile: '',
        workflowBranch: 'main',
        displayName: '',
        groupLogic: 'OR',
        ruleGroups: [createEmptyGroup(1, 'AND')],
        trackFailures: true,
        trackingRules: [],
        enabled: true,
      })
    }
  })

  const editorBusy = configQuery.isFetching || refreshFeedback.pending || saveMutation.isPending

  return (
    <div className="ci-board-page">
      <DailyCasePage
        title={isEdit ? '编辑 Workflow 规则' : '新增 Workflow 规则'}
        saving={saveMutation.isPending}
        onBack={() => navigate('/ci/config?tab=rules')}
      >
        <div className="daily-trigger-settings" aria-busy={editorBusy}>
          <Form
            form={form}
            layout="horizontal"
            labelCol={{ flex: '124px' }}
            wrapperCol={{ flex: '0 1 780px' }}
            labelAlign="left"
            requiredMark={false}
            colon
            size="small"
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
                            <div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
                            <Tag
                              color={watchedGroupLogic === 'OR' ? 'purple' : 'geekblue'}
                              style={{ marginInlineEnd: 0, fontWeight: 600 }}
                            >
                              {watchedGroupLogic}
                            </Tag>
                            <div style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
                          </div>
                        )}

                        <div
                          style={{
                            border: '1px solid #e2e8f0',
                            borderRadius: 8,
                            padding: '10px 12px',
                            background: '#f8fafc',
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
                              <Typography.Text strong style={{ fontSize: 12, color: '#334155' }}>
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
                                                placeholder="值"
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

            <Form.Item name="enabled" label="启用规则" valuePropName="checked">
              <Switch size="small" />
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
              失败追踪
            </Typography.Title>
            <Form.Item name="trackFailures" label="纳入失败追踪" valuePropName="checked">
              <Switch size="small" />
            </Form.Item>
            {watchedTrackFailures && (
              <Form.Item label="追踪规则">
                <Form.List name="trackingRules">
                  {(trackFields, { add: addTrackRule, remove: removeTrackRule }) => (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {trackFields.map((trackField, trackIndex) => (
                        <div
                          key={trackField.key}
                          style={{
                            border: '1px solid #e2e8f0',
                            borderRadius: 8,
                            padding: '10px 12px',
                            background: '#f8fafc',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: 8,
                              marginBottom: 8,
                            }}
                          >
                            <Space size={8} wrap>
                              <Typography.Text strong style={{ fontSize: 12, color: '#334155' }}>
                                追踪 {trackIndex + 1}
                              </Typography.Text>
                              <Form.Item name={[trackField.name, 'logic']} noStyle>
                                <Segmented
                                  size="small"
                                  options={[
                                    { label: 'AND', value: 'AND' },
                                    { label: 'OR', value: 'OR' },
                                  ]}
                                />
                              </Form.Item>
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                分支名
                              </Typography.Text>
                              <Form.Item name={[trackField.name, 'branchName']} noStyle>
                                <Input
                                  size="small"
                                  allowClear
                                  placeholder="留空默认分支（支持 {branch}）"
                                  style={{ width: 210 }}
                                />
                              </Form.Item>
                            </Space>
                            <Button
                              type="text"
                              size="small"
                              danger
                              title="删除追踪规则"
                              icon={<DeleteOutlined />}
                              onClick={() => removeTrackRule(trackField.name)}
                            />
                          </div>

                          <Form.List name={[trackField.name, 'conditions']}>
                            {(condFields, { add: addCond, remove: removeCond }) => (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {condFields.length === 0 && (
                                  <div>
                                    <Tag style={{ marginInlineEnd: 0 }}>匹配全部（默认）</Tag>
                                  </div>
                                )}
                                {condFields.map(({ key: condKey, name: condName, ...restCondField }, condIndex) => (
                                  <Form.Item key={condKey} shouldUpdate noStyle>
                                    {({ getFieldValue }) => {
                                      const ruleLogicVal = (
                                        getFieldValue(['trackingRules', trackField.name, 'logic']) as RuleLogic | undefined
                                      ) || 'AND'
                                      const fieldType = getFieldValue([
                                        'trackingRules', trackField.name, 'conditions', condName, 'field',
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
                                                  color={ruleLogicVal === 'OR' ? 'purple' : 'blue'}
                                                  style={{
                                                    marginInlineEnd: 0,
                                                    fontSize: 11,
                                                    paddingInline: 5,
                                                    lineHeight: '18px',
                                                  }}
                                                >
                                                  {ruleLogicVal}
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
                                                placeholder="值"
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
                                    onClick={() => addCond({ field: 'input', inputKey: '', operator: 'equals', value: '' })}
                                  >
                                    Input
                                  </Button>
                                  <Button
                                    size="small"
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    onClick={() => addCond({ field: 'event', operator: 'equals', value: 'workflow_dispatch' })}
                                  >
                                    事件
                                  </Button>
                                  <Button
                                    size="small"
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    onClick={() => addCond({ field: 'workflow_branch', operator: 'equals', value: 'main' })}
                                  >
                                    分支
                                  </Button>
                                </div>
                              </div>
                            )}
                          </Form.List>
                        </div>
                      ))}

                      <Space size={8}>
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          onClick={() => addTrackRule(createEmptyTrackingRule(trackFields.length + 1, true))}
                        >
                          新增追踪规则
                        </Button>
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          onClick={() => addTrackRule(createEmptyTrackingRule(trackFields.length + 1, false))}
                        >
                          其余默认分支
                        </Button>
                      </Space>

                      {trackingPreview.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {trackingPreview.map((text, idx) => (
                            <Typography.Text key={`${text}-${idx}`} code style={{ fontSize: 12, padding: '2px 6px' }}>
                              {text}
                            </Typography.Text>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </Form.List>
              </Form.Item>
            )}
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
          {editorBusy && (
            <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载规则">
              <Spin />
            </div>
          )}
        </div>
      </DailyCasePage>
    </div>
  )
}
