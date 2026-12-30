import { errorText, responseErrorText } from '../utils/requestError'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import GitCacheActions, { type CacheAction, type CacheRepo } from '../components/GitCacheActions'
import {
  Descriptions,
  Tag,
  Button,
  Space,
  Form,
  Input,
  InputNumber,
  Switch,
  Select,
  message,
  Alert,
  Modal,
  Typography,
  Tabs,
  Table,
  Collapse,
  Divider,
  Row,
  Col,
  Popconfirm,
  Progress,
} from 'antd'
import { LoadingState } from '../components/LoadingFeedback'
import {
  SettingOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  DatabaseOutlined,
  GithubOutlined,
  SyncOutlined,
  EditOutlined,
  InfoCircleOutlined,
  ClockCircleOutlined,
  RobotOutlined,
  KeyOutlined,
  MessageOutlined,
  ReloadOutlined,
  ExperimentOutlined,
  PlusOutlined,
  RocketOutlined,
  CodeOutlined,
} from '@ant-design/icons'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { usePermissions } from '../hooks/usePermissions'
import {
  useSystemConfig,
  useSystemStatus,
  useUpdateAppConfig,
  useUpdateGitHubConfig,
  useUpdateGitHubOAuthConfig,
  useAddGitHubToken,
  useDeleteGitHubToken,
} from '../hooks/useSystemConfig'
import {
  useDailySummaryConfig,
  useUpdateDailySummaryConfig,
  useLLMProviders,
  useUpdateLLMProvider,
  useCreateLLMProvider,
  useDeleteLLMProvider,
  useSystemPromptConfig,
  useUpdateSystemPromptConfig,
} from '../hooks/useDailySummary'
import api from '../services/api'
import { queryKey as bugfixQueryKey } from '../services/main2mainBugfix'
import { formatTimezone } from '../utils/timezone'
import { useSyncProgress } from '../hooks/useCI'
import { getGitCacheStatus, syncGitCache } from '../services/systemConfig'
import type { LLMProvider } from '../services/dailySummary'
import { listSkills, getSkillDetail, refreshSkills, type SkillInfo, type SkillDetail } from '../services/skills'
import { rebuildLocalCache, fixLocalCache } from '../services/projectDashboard'
import {
  getSyncConfigs as getModelSyncConfigs,
  deleteSyncConfig as deleteModelSyncConfig,
  createSyncConfig as createModelSyncConfig,
  updateSyncConfig as updateModelSyncConfig,
  triggerSync as triggerModelSync,
} from '../services/models'
import type { ModelSyncConfig, ModelSyncConfigCreate } from '../types/models'
import dayjs from 'dayjs'
import type { ColumnsType } from 'antd/es/table'
import './SystemConfig.css'

const { Text, Title } = Typography

const MutedEmpty = () => <span className="sysconf-muted-empty">—</span>

// 格式化倒计时
const formatCountdown = (ms: number): string => {
  if (ms <= 0) return '即将执行'
  
  const totalSeconds = Math.floor(ms / 1000)
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  
  const parts: string[] = []
  if (days > 0) parts.push(`${days}天`)
  if (hours > 0) parts.push(`${hours}小时`)
  if (minutes > 0) parts.push(`${minutes}分钟`)
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}秒`)
  
  return parts.join('')
}

// 计算倒计时的 Hook
const useCountdown = (targetTime: string | null | undefined, intervalMinutes: number | undefined) => {
  const [countdown, setCountdown] = useState<string>('')
  
  useEffect(() => {
    if (!targetTime || !intervalMinutes) {
      setCountdown('')
      return
    }
    
    const updateCountdown = () => {
      const target = new Date(targetTime).getTime()
      const now = Date.now()
      const diff = target - now
      
      if (diff <= 0) {
        // 如果已过时间，使用间隔时间计算下一次
        const nextTarget = target + intervalMinutes * 60 * 1000
        const newDiff = nextTarget - now
        setCountdown(formatCountdown(newDiff))
      } else {
        setCountdown(formatCountdown(diff))
      }
    }
    
    updateCountdown()
    const timer = setInterval(updateCountdown, 1000)
    
    return () => clearInterval(timer)
  }, [targetTime, intervalMinutes])
  
  return countdown
}

const CountdownTag = memo(function CountdownTag({
  targetTime,
  intervalMinutes,
}: {
  targetTime: string | null | undefined
  intervalMinutes: number | undefined
}) {
  const countdown = useCountdown(targetTime, intervalMinutes)
  return countdown ? (
    <Tag color="orange">
      <ClockCircleOutlined style={{ marginRight: 4 }} />
      {countdown}
    </Tag>
  ) : (
    <MutedEmpty />
  )
})

const DailySummarySyncTab = memo(function DailySummarySyncTab({
  canSchedule,
}: {
  canSchedule: boolean
}) {
  const [dailySummaryConfigForm] = Form.useForm()
  const [isDailySummaryConfigModalOpen, setIsDailySummaryConfigModalOpen] = useState(false)
  const { data: dailySummaryConfig, isLoading: dailySummaryConfigLoading } = useDailySummaryConfig()
  const { data: llmProviders } = useLLMProviders()
  const updateDailySummaryMutation = useUpdateDailySummaryConfig()

  const handleOpenDailySummaryConfig = useCallback(() => {
    dailySummaryConfigForm.setFieldsValue({
      enabled: dailySummaryConfig?.enabled ?? true,
      cron_hour: dailySummaryConfig?.cron_hour ?? 8,
      cron_minute: dailySummaryConfig?.cron_minute ?? 0,
      timezone: dailySummaryConfig?.timezone ?? 'Asia/Shanghai',
      projects: dailySummaryConfig?.projects ?? [],
    })
    setIsDailySummaryConfigModalOpen(true)
  }, [dailySummaryConfig, dailySummaryConfigForm])

  return (
    <>
      <section className="ws-section-card" aria-label="项目动态配置">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">项目动态配置</h3>
          </div>
          {canSchedule && (
            <div className="ws-section-actions">
              <Button size="small" icon={<EditOutlined />} onClick={handleOpenDailySummaryConfig}>
                编辑
              </Button>
            </div>
          )}
        </div>
        <div className="ws-section-body">
          {dailySummaryConfigLoading ? (
            <LoadingState layout="section" label="正在加载项目动态配置…" />
          ) : (
            <Descriptions
              className="sysconf-descriptions"
              column={{ xxl: 2, xl: 2, lg: 2, md: 2, sm: 2, xs: 1 }}
              bordered={false}
              size="small"
              styles={{ label: { width: 160 } }}
            >
              <Descriptions.Item label="定时任务状态">
                {dailySummaryConfig?.enabled ? (
                  <Tag color="green" icon={<CheckCircleOutlined />}>已启用</Tag>
                ) : (
                  <Tag color="default" icon={<CloseCircleOutlined />}>已禁用</Tag>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="执行时间">
                <Tag color="blue">
                  每天 {dailySummaryConfig?.cron_hour || 8}:{(dailySummaryConfig?.cron_minute || 0).toString().padStart(2, '0')}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="时区">
                <Tag>{dailySummaryConfig?.timezone || 'Asia/Shanghai'}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="已配置 LLM 数量">
                <Tag color="cyan">{llmProviders?.filter((p) => p.api_key_configured).length || 0} / {llmProviders?.length || 0}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="已配置项目" span={2}>
                {dailySummaryConfig?.projects?.length ? (
                  <Space wrap>
                    {dailySummaryConfig.projects.map((p) => (
                      <Tag key={p.id} color={p.enabled ? 'green' : 'default'}>
                        {p.name} {p.enabled ? '已启用' : '已禁用'}
                      </Tag>
                    ))}
                  </Space>
                ) : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="说明" span={2}>
                <Text type="secondary">
                  定时任务每天自动执行，生成项目动态总结；支持手动触发数据采集和总结生成
                </Text>
              </Descriptions.Item>
            </Descriptions>
          )}
        </div>
      </section>

      <Modal
        title="编辑项目动态配置"
        open={isDailySummaryConfigModalOpen}
        onCancel={() => {
          setIsDailySummaryConfigModalOpen(false)
          dailySummaryConfigForm.resetFields()
        }}
        onOk={() => {
          dailySummaryConfigForm.submit()
        }}
        confirmLoading={updateDailySummaryMutation.isPending}
        destroyOnHidden
        width={700}
      >
        <Form
          form={dailySummaryConfigForm}
          layout="vertical"
          onFinish={(values) => {
            updateDailySummaryMutation.mutate({
              enabled: values.enabled,
              cron_hour: values.cron_hour,
              cron_minute: values.cron_minute,
              timezone: values.timezone,
              projects: values.projects ?? dailySummaryConfig?.projects ?? [],
            }, {
              onSuccess: () => {
                message.success('配置已更新')
                setIsDailySummaryConfigModalOpen(false)
              },
              onError: (error) => {
                message.error(responseErrorText(error) || '更新失败')
              },
            })
          }}
        >
          <Form.Item
            name="enabled"
            label="启用定时任务"
            valuePropName="checked"
          >
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>

          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="cron_hour"
                label="执行时间（时）"
                rules={[{ required: true, message: '请输入执行时间' }]}
              >
                <InputNumber min={0} max={23} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="cron_minute"
                label="执行时间（分）"
                rules={[{ required: true, message: '请输入执行时间' }]}
              >
                <InputNumber min={0} max={59} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="timezone"
            label="时区"
            rules={[{ required: true, message: '请选择时区' }]}
          >
            <Select>
              <Select.Option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</Select.Option>
              <Select.Option value="UTC">UTC</Select.Option>
              <Select.Option value="America/New_York">America/New_York</Select.Option>
            </Select>
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
})

const LLMConfigTab = memo(function LLMConfigTab({
  canManageProviders,
  canManageAgent,
}: {
  canManageProviders: boolean
  canManageAgent: boolean
}) {
  const [llmProviderForm] = Form.useForm()
  const [systemPromptForm] = Form.useForm()
  const [commitAnalysisPromptForm] = Form.useForm()
  const [ciFailureAnalysisPromptForm] = Form.useForm()

  const { data: llmProviders } = useLLMProviders()
  const updateLLMProviderMutation = useUpdateLLMProvider()
  const createLLMProviderMutation = useCreateLLMProvider()
  const deleteLLMProviderMutation = useDeleteLLMProvider()

  const { data: systemPromptConfig } = useSystemPromptConfig()
  const { data: commitAnalysisPromptConfig } = useSystemPromptConfig('commit_analysis')
  const { data: ciFailureAnalysisPromptConfig } = useSystemPromptConfig('ci_failure_analysis')
  const updateSystemPromptMutation = useUpdateSystemPromptConfig()

  const [isLLMProviderModalOpen, setIsLLMProviderModalOpen] = useState(false)
  const [selectedLLMProvider, setSelectedLLMProvider] = useState<string | null>(null)
  const [isCreatingLLMProvider, setIsCreatingLLMProvider] = useState(false)
  const [isSystemPromptModalOpen, setIsSystemPromptModalOpen] = useState(false)
  const [isCommitAnalysisPromptModalOpen, setIsCommitAnalysisPromptModalOpen] = useState(false)
  const [isCIFailureAnalysisPromptModalOpen, setIsCIFailureAnalysisPromptModalOpen] = useState(false)

  const handleOpenSystemPromptModal = useCallback(() => {
    systemPromptForm.setFieldsValue({
      ascend: systemPromptConfig?.prompts?.ascend || '',
      vllm: systemPromptConfig?.prompts?.vllm || '',
    })
    setIsSystemPromptModalOpen(true)
  }, [systemPromptConfig?.prompts?.ascend, systemPromptConfig?.prompts?.vllm, systemPromptForm])

  const handleOpenCommitAnalysisPromptModal = useCallback(() => {
    commitAnalysisPromptForm.setFieldsValue({
      ascend: commitAnalysisPromptConfig?.prompts?.ascend || '',
      vllm: commitAnalysisPromptConfig?.prompts?.vllm || '',
    })
    setIsCommitAnalysisPromptModalOpen(true)
  }, [commitAnalysisPromptConfig?.prompts?.ascend, commitAnalysisPromptConfig?.prompts?.vllm, commitAnalysisPromptForm])

  const handleOpenCIFailureAnalysisPromptModal = useCallback(() => {
    ciFailureAnalysisPromptForm.setFieldsValue({
      default: ciFailureAnalysisPromptConfig?.prompts?.default || '',
    })
    setIsCIFailureAnalysisPromptModalOpen(true)
  }, [ciFailureAnalysisPromptConfig?.prompts?.default, ciFailureAnalysisPromptForm])

  const { mutate: deleteLLMProviderMutate, isPending: isDeletingLLMProvider } = deleteLLMProviderMutation
  const llmProviderColumns: ColumnsType<LLMProvider> = useMemo(
    () => [
      {
        title: '提供商',
        dataIndex: 'display_name',
        key: 'display_name',
        render: (text: string) => <Tag color="blue">{text}</Tag>,
      },
      {
        title: 'API Key',
        dataIndex: 'api_key_configured',
        key: 'api_key_configured',
        render: (configured: boolean) =>
          configured ? (
            <Tag color="green" icon={<CheckCircleOutlined />}>已配置</Tag>
          ) : (
            <Tag color="red" icon={<CloseCircleOutlined />}>未配置</Tag>
          ),
      },
      {
        title: '激活状态',
        dataIndex: 'is_active',
        key: 'is_active',
        render: (is_active: boolean) =>
          is_active ? (
            <Tag color="gold" icon={<CheckCircleOutlined />}>AI 总结使用</Tag>
          ) : (
            <Tag color="default">未激活</Tag>
          ),
      },
      {
        title: '默认模型',
        dataIndex: 'default_model',
        key: 'default_model',
        render: (text: string) => text ? <Tag>{text}</Tag> : <MutedEmpty />,
      },
      {
        title: '操作',
        key: 'action',
        render: (_, record) => (
          canManageProviders && (
            <Space size="small">
              <Button
                size="small"
                type="link"
                onClick={() => {
                  setIsCreatingLLMProvider(false)
                  setSelectedLLMProvider(record.provider)
                  llmProviderForm.setFieldsValue({
                    is_active: record.is_active,
                    default_model: record.default_model,
                    display_name: record.display_name,
                    api_base_url: record.api_base_url || '',
                  })
                  setIsLLMProviderModalOpen(true)
                }}
              >
                编辑
              </Button>
              <Popconfirm
                title={`确定删除提供商 "${record.provider}"？`}
                description="此操作不可撤销"
                onConfirm={() => deleteLLMProviderMutate(record.provider)}
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
              >
                <Button
                  size="small"
                  type="link"
                  danger
                  disabled={record.is_active}
                  loading={isDeletingLLMProvider}
                >
                  删除
                </Button>
              </Popconfirm>
            </Space>
          )
        ),
      },
    ],
    [deleteLLMProviderMutate, isDeletingLLMProvider, canManageProviders, llmProviderForm],
  )

  return (
    <>
      <section className="ws-section-card" aria-label="LLM 配置">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">
              <KeyOutlined className="sysconf-accent-icon" />
              提供商
            </h3>
          </div>
          <div className="ws-section-actions">
            {canManageProviders && (<Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => { setIsCreatingLLMProvider(true); llmProviderForm.resetFields(); setIsLLMProviderModalOpen(true) }}
            >
              新增提供商
            </Button>)}
          </div>
        </div>
        <div className="ws-section-body">
          {!llmProviders ? (
            <LoadingState layout="section" label="正在加载 LLM 提供商配置…" />
          ) : (
            <Space direction="vertical" size="middle" className="sysconf-stack">
              {/* 提供商配置 */}
              <div>
                <Alert
                  message="提示"
                  description="LLM API Key 可在此页面配置。设置“激活状态”为 true 的提供商将用于 AI 分析。支持新增自定义提供商和删除不需要的提供商。CI 失败分析 Agent 使用 Docker LiteLLM / formatproxy，不走本地 Claude CLI。"
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                />

                <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="LLM 提供商列表">
                  <Table
                    className="workspace-table sysconf-table"
                    dataSource={llmProviders}
                    rowKey="provider"
                    size="small"
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    columns={llmProviderColumns}
                  />
                </div>
              </div>

              {/* 系统提示词配置 */}
              <Divider className="sysconf-divider" />
              <div>
                <div className="sysconf-section-header">
                  <Title level={5} className="sysconf-section-title">
                    <MessageOutlined style={{ marginRight: 8 }} />
                    系统提示词
                  </Title>
                  {canManageAgent && (
                    <Button size="small" icon={<MessageOutlined />} onClick={handleOpenSystemPromptModal}>
                      编辑
                    </Button>
                  )}
                </div>
                <Alert
                  message="说明"
                  description="系统提示词用于指导 AI 生成项目动态总结的风格和内容重点。不同项目可使用不同的提示词模板。"
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                />
                <Collapse
                  className="sysconf-prompt-collapse"
                  items={[
                    {
                      key: 'ascend',
                      label: <Tag color="purple">vLLM Ascend 项目动态提示词</Tag>,
                      children: (
                        <div className="sysconf-prompt-preview">
                          <Text>{systemPromptConfig?.prompts?.ascend || '未配置'}</Text>
                        </div>
                      ),
                    },
                    {
                      key: 'vllm',
                      label: <Tag color="cyan">vLLM 项目动态提示词</Tag>,
                      children: (
                        <div className="sysconf-prompt-preview">
                          <Text>{systemPromptConfig?.prompts?.vllm || '未配置'}</Text>
                        </div>
                      ),
                    },
                  ]}
                />
              </div>

              <Divider className="sysconf-divider" />
              <div>
                <div className="sysconf-section-header">
                  <Title level={5} className="sysconf-section-title">
                    <MessageOutlined style={{ marginRight: 8 }} />
                    Commit 分析系统提示词
                  </Title>
                  {canManageAgent && (
                    <Button size="small" icon={<MessageOutlined />} onClick={handleOpenCommitAnalysisPromptModal}>
                      编辑
                    </Button>
                  )}
                </div>
                <Alert
                  message="说明"
                  description="系统提示词用于指导 AI 生成单个 Commit 分析总结的风格和内容重点。不同项目可使用不同的提示词模板。"
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                />
                <Collapse
                  className="sysconf-prompt-collapse"
                  items={[
                    {
                      key: 'commit-ascend',
                      label: <Tag color="purple">vLLM Ascend Commit 分析提示词</Tag>,
                      children: (
                        <div className="sysconf-prompt-preview">
                          <Text>{commitAnalysisPromptConfig?.prompts?.ascend || '未配置'}</Text>
                        </div>
                      ),
                    },
                    {
                      key: 'commit-vllm',
                      label: <Tag color="cyan">vLLM Commit 分析提示词</Tag>,
                      children: (
                        <div className="sysconf-prompt-preview">
                          <Text>{commitAnalysisPromptConfig?.prompts?.vllm || '未配置'}</Text>
                        </div>
                      ),
                    },
                  ]}
                />
              </div>

              <Divider className="sysconf-divider" />
              <div>
                <div className="sysconf-section-header">
                  <Title level={5} className="sysconf-section-title">
                    <MessageOutlined style={{ marginRight: 8 }} />
                    CI 失败分析系统提示词
                  </Title>
                  {canManageAgent && (
                    <Button size="small" icon={<MessageOutlined />} onClick={handleOpenCIFailureAnalysisPromptModal}>
                      编辑
                    </Button>
                  )}
                </div>
                <Alert
                  message="说明"
                  description="系统提示词用于指导 AI 分析 CI 失败 Job 的根因分类和改进建议。基于 auto-bug-fixer 技能模板，并追加 CI 专属分类附录。"
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                />
                <Collapse
                  className="sysconf-prompt-collapse"
                  items={[
                    {
                      key: 'ci-failure-ascend',
                      label: <Tag color="orange">CI 失败分析提示词（当前配置）</Tag>,
                      children: (
                        <div className="sysconf-prompt-preview">
                          <Text>{ciFailureAnalysisPromptConfig?.prompts?.default || ciFailureAnalysisPromptConfig?.prompts?.ascend || '未配置（使用默认提示词）'}</Text>
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            </Space>
          )}
        </div>
      </section>

      {/* LLM 提供商编辑弹窗 */}
      <Modal
        title={isCreatingLLMProvider ? '新增 LLM 提供商' : `编辑 LLM 提供商 - ${selectedLLMProvider}`}
        open={isLLMProviderModalOpen}
        onCancel={() => {
          setIsLLMProviderModalOpen(false)
          setSelectedLLMProvider(null)
          setIsCreatingLLMProvider(false)
          llmProviderForm.resetFields()
        }}
        footer={null}
        width={600}
      >
        <Alert
          message="提示"
          description='设置“激活状态”为 true 的提供商将用于 AI 每日总结生成。同一时间只能有一个提供商被激活。CI 失败分析 Agent 使用 Docker LiteLLM / formatproxy 配置。'
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />
        {(selectedLLMProvider || isCreatingLLMProvider) && (
          <Form
            form={llmProviderForm}
            layout="vertical"
            onFinish={(values) => {
              if (isCreatingLLMProvider) {
                createLLMProviderMutation.mutate(values, {
                  onSuccess: (data) => {
                    message.success(data?.message || '创建成功')
                    setIsLLMProviderModalOpen(false)
                    setIsCreatingLLMProvider(false)
                    setSelectedLLMProvider(null)
                    llmProviderForm.resetFields()
                  },
                  onError: (error) => {
                    message.error(responseErrorText(error) || '创建失败')
                  },
                })
                return
              }

              const providerConfig = {
                is_active: values.is_active,
                default_model: values.default_model,
                display_name: values.display_name,
                api_base_url: values.api_base_url,
                ...(values.api_key?.trim() ? { api_key: values.api_key } : {}),
              }
              updateLLMProviderMutation.mutate({
                provider: selectedLLMProvider!,
                config: providerConfig,
              }, {
                onSuccess: () => {
                  message.success('配置已更新')
                  setIsLLMProviderModalOpen(false)
                  setSelectedLLMProvider(null)
                },
                onError: (error) => {
                  message.error(responseErrorText(error) || '更新失败')
                },
              })
            }}
          >
            <Form.Item
              name="is_active"
              label="激活状态（用于 AI 总结）"
              valuePropName="checked"
              extra="设置为激活后，该提供商将用于 AI 每日总结生成。同一时间只能有一个提供商被激活。"
            >
              <Switch checkedChildren="激活" unCheckedChildren="未激活" />
            </Form.Item>

            {isCreatingLLMProvider && (
              <Form.Item
                name="provider"
                label="提供商标识"
                rules={[{ required: true, message: '请输入提供商标识' }, { pattern: /^[a-zA-Z0-9_-]+$/, message: '只能包含字母、数字、下划线和连字符' }]}
                extra="唯一标识，创建后不可修改。如 openai、deepseek、zhipu、litellm"
              >
                <Input placeholder="例如：deepseek、zhipu、litellm" />
              </Form.Item>
            )}
            {!isCreatingLLMProvider && (
              <Form.Item label="提供商标识">
                <Tag>{selectedLLMProvider}</Tag>
              </Form.Item>
            )}

            <Form.Item
              name="display_name"
              label="显示名称"
              rules={[{ required: true, message: '请输入显示名称' }]}
            >
              <Input placeholder="例如：Docker LiteLLM、OpenAI GPT-4、通义千问" />
            </Form.Item>

            <Form.Item
              name="api_key"
              label="API Key"
              extra={
                <Space direction="vertical" size={0}>
                  <span>留空表示不修改，输入新的 API Key 将覆盖原有配置。</span>
                  {llmProviders?.find((p) => p.provider === selectedLLMProvider)?.api_key_configured && (
                    <span style={{ color: 'var(--status-success)', fontWeight: 500 }}>
                      已配置
                    </span>
                  )}
                </Space>
              }
            >
              <Input.Password
                placeholder="输入新的 API Key 以覆盖原有配置"
                autoComplete="new-password"
              />
            </Form.Item>

            <Form.Item
              name="default_model"
              label="默认模型"
              rules={[{ required: true, message: '请输入默认模型名称' }]}
            >
              <Input placeholder="例如：gpt-4o、qwen-plus、glm-4.5、litellm/qwen" />
            </Form.Item>

            <Form.Item
              name="api_base_url"
              label="API Base URL"
            >
              <Input placeholder="例如：http://localhost:4000/v1 或 https://api.openai.com/v1" />
            </Form.Item>

            <Form.Item className="sysconf-modal-footer">
              <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
                <Button onClick={() => {
                  setIsLLMProviderModalOpen(false)
                  setSelectedLLMProvider(null)
                  llmProviderForm.resetFields()
                }}>
                  取消
                </Button>
                <Button type="primary" htmlType="submit" loading={updateLLMProviderMutation.isPending}>
                  保存
                </Button>
              </Space>
            </Form.Item>
          </Form>
        )}
      </Modal>

      {/* 系统提示词编辑弹窗 */}
      <Modal
        title="编辑系统提示词"
        open={isSystemPromptModalOpen}
        onCancel={() => {
          setIsSystemPromptModalOpen(false)
          systemPromptForm.resetFields()
        }}
        confirmLoading={updateSystemPromptMutation.isPending}
        destroyOnHidden
        footer={null}
        width={800}
      >
        <Alert
          message="说明"
          description="系统提示词用于指导 AI 生成项目动态总结的风格和内容重点。修改后会对新生成的总结生效。"
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />
        <Form
          form={systemPromptForm}
          layout="vertical"
          onFinish={(values) => {
            updateSystemPromptMutation.mutate({
              prompts: {
                ascend: values.ascend,
                vllm: values.vllm,
              },
              scope: 'daily_summary',
            }, {
              onSuccess: () => {
                message.success('系统提示词已更新')
                setIsSystemPromptModalOpen(false)
              },
              onError: (error) => {
                message.error(responseErrorText(error) || '更新失败')
              },
            })
          }}
        >
          <Form.Item
            name="ascend"
            label={<Tag color="purple">vLLM Ascend 项目提示词</Tag>}
          >
            <Input.TextArea
              rows={6}
              placeholder="用于 vLLM Ascend 项目动态总结的系统提示词..."
            />
          </Form.Item>

          <Form.Item
            name="vllm"
            label={<Tag color="cyan">vLLM 项目提示词</Tag>}
          >
            <Input.TextArea
              rows={6}
              placeholder="用于 vLLM 项目动态总结的系统提示词..."
            />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsSystemPromptModalOpen(false)
                systemPromptForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateSystemPromptMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* Commit 分析系统提示词编辑弹窗 */}
      <Modal
        title="编辑 Commit 分析系统提示词"
        open={isCommitAnalysisPromptModalOpen}
        onCancel={() => {
          setIsCommitAnalysisPromptModalOpen(false)
          commitAnalysisPromptForm.resetFields()
        }}
        confirmLoading={updateSystemPromptMutation.isPending}
        destroyOnHidden
        footer={null}
        width={800}
      >
        <Alert
          message="说明"
          description="系统提示词用于指导 AI 生成单个 Commit 分析总结。修改后会对新生成的 Commit AI 总结生效。"
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />
        <Form
          form={commitAnalysisPromptForm}
          layout="vertical"
          onFinish={(values) => {
            updateSystemPromptMutation.mutate({
              prompts: {
                ascend: values.ascend,
                vllm: values.vllm,
              },
              scope: 'commit_analysis',
            }, {
              onSuccess: () => {
                message.success('Commit 分析系统提示词已更新')
                setIsCommitAnalysisPromptModalOpen(false)
              },
              onError: (error) => {
                message.error(responseErrorText(error) || '更新失败')
              },
            })
          }}
        >
          <Form.Item
            name="ascend"
            label={<Tag color="purple">vLLM Ascend Commit 分析提示词</Tag>}
          >
            <Input.TextArea
              rows={6}
              placeholder="用于 vLLM Ascend Commit 分析总结的系统提示词..."
            />
          </Form.Item>

          <Form.Item
            name="vllm"
            label={<Tag color="cyan">vLLM Commit 分析提示词</Tag>}
          >
            <Input.TextArea
              rows={6}
              placeholder="用于 vLLM Commit 分析总结的系统提示词..."
            />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsCommitAnalysisPromptModalOpen(false)
                commitAnalysisPromptForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateSystemPromptMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* CI 失败分析系统提示词编辑弹窗 */}
      <Modal
        title="编辑 CI 失败分析系统提示词"
        open={isCIFailureAnalysisPromptModalOpen}
        onCancel={() => {
          setIsCIFailureAnalysisPromptModalOpen(false)
          ciFailureAnalysisPromptForm.resetFields()
        }}
        confirmLoading={updateSystemPromptMutation.isPending}
        destroyOnHidden
        footer={null}
        width={800}
      >
        <Alert
          message="说明"
          description="系统提示词用于指导 AI 分析 CI 失败 Job 的根因分类和改进建议。留空将使用基于 auto-bug-fixer 技能的默认提示词。"
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />
        <Form
          form={ciFailureAnalysisPromptForm}
          layout="vertical"
          onFinish={(values) => {
            updateSystemPromptMutation.mutate({
              prompts: {
                default: values.default,
              },
              scope: 'ci_failure_analysis',
            }, {
              onSuccess: () => {
                message.success('CI 失败分析系统提示词已更新')
                setIsCIFailureAnalysisPromptModalOpen(false)
              },
              onError: (error) => {
                message.error(responseErrorText(error) || '更新失败')
              },
            })
          }}
        >
          <Form.Item
            name="default"
            label={<Tag color="orange">CI 失败分析提示词</Tag>}
          >
            <Input.TextArea
              rows={10}
              placeholder="用于 CI 失败 Job 诊断的系统提示词...（留空使用默认 auto-bug-fixer 模板 + CI 分类附录）"
            />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsCIFailureAnalysisPromptModalOpen(false)
                ciFailureAnalysisPromptForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateSystemPromptMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
})

const bugfixTokenUrl = '/system/config/github/bugfix-token'
const tokenStates = {
  unset: ['default', '未配置'],
  pending: ['processing', '已保存，等待拉取验证'],
  verified: ['green', '拉取验证通过'],
  failed: ['red', '首次拉取失败，请检查凭据和数据源'],
  retained: ['orange', '更新验证失败，已保留原 Token'],
}

function BugfixTokenSettings() {
  const client = useQueryClient()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const { data, isError, refetch } = useQuery({
    queryKey: ['bugfix-token-status'],
    queryFn: async () => (await api.get<{ status: keyof typeof tokenStates | 'disabled' }>(bugfixTokenUrl)).data.status,
    refetchInterval: ({ state }) => {
      if (state.data === 'pending') return 5_000
      return state.data === 'failed' ? 30_000 : false
    },
  })
  if (isError) return <Button type="link" onClick={() => refetch()}>Bugfix 配置读取失败，点击重试</Button>
  if (!data || data === 'disabled' || !tokenStates[data]) return null
  const [color, label] = tokenStates[data]
  const configured = data !== 'unset'

  const update = async (token: string | null) => {
    setSaving(true)
    form.resetFields()
    try {
      if (token === null) await api.delete(bugfixTokenUrl)
      else await api.put(bugfixTokenUrl, { token: token.trim() })
      void client.invalidateQueries({ queryKey: bugfixQueryKey })
      await refetch()
    } catch (error) {
      message.error(responseErrorText(error) || 'Bugfix Token 更新失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="sysconf-subsection">
      <div className="sysconf-section-header">
        <Title level={5} className="sysconf-section-title">Bugfix 数据同步 <Tag color={color}>{label}</Tag></Title>
        {configured && (
          <Popconfirm title="移除专用 Token 并停止后续同步？" onConfirm={() => update(null)} okText="移除">
            <Button danger size="small" disabled={saving}>移除 Token</Button>
          </Popconfirm>
        )}
      </div>
      <Form form={form} onFinish={({ token }) => update(token)} style={{ maxWidth: 600 }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <Form.Item name="token" style={{ flex: 1, minWidth: 0, marginBottom: 0 }}
            rules={[{ required: true, whitespace: true, message: '请输入专用 Token' }]}>
            <Input.Password aria-label="Bugfix 专用 Token" autoComplete="new-password" disabled={saving}
              placeholder="输入 Bugfix 专用 Fine-grained PAT" />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={saving}>{configured ? '更新' : '保存'}</Button>
        </div>
        <Text type="secondary">专用 Token 独立加密保存。每天北京时间 10:30 自动同步，入库结果见「Bugfix 适配」。</Text>
      </Form>
    </div>
  )
}

function SystemConfig() {
  const can = usePermissions()
  const queryClient = useQueryClient()

  const [appConfigForm] = Form.useForm()
  const [gitHubConfigForm] = Form.useForm()
  const [gitHubOAuthForm] = Form.useForm()

  const [activeTabKey, setActiveTabKey] = useState('system')

  // 同步配置相关 state
  const [syncActiveTab, setSyncActiveTab] = useState('project_cache')
  const [cacheDirForm] = Form.useForm()
  const [isCacheDirModalOpen, setIsCacheDirModalOpen] = useState(false)
  const [cacheAction, setCacheAction] = useState<CacheAction | null>(null)

  // CI 同步配置
  const [syncConfigForm] = Form.useForm()
  const [isSyncConfigModalOpen, setIsSyncConfigModalOpen] = useState(false)
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false)
  const [isSyncing, setIsSyncing] = useState(false)
  const [elapsedTime, setElapsedTime] = useState(0)
  const { data: progress, error: progressError } = useSyncProgress(isSyncing)

  // 模型同步配置
  const [isModelSyncModalVisible, setIsModelSyncModalVisible] = useState(false)
  const [editingModelSyncConfig, setEditingModelSyncConfig] = useState<ModelSyncConfig | null>(null)
  const [modelSyncForm] = Form.useForm()
  const [isGlobalModelSyncConfigModalOpen, setIsGlobalModelSyncConfigModalOpen] = useState(false)
  const [globalModelSyncConfigForm] = Form.useForm()

  // 统一复用 /system/config 与 /system/config/status，避免页面挂载时重复请求
  const { data: config, isLoading: configLoading } = useSystemConfig()
  const { data: status } = useSystemStatus(can('system.status'))

  const {
    data: gitCacheStatus = null,
    isLoading: gitCacheStatusLoading,
    refetch: refetchGitCacheStatus,
  } = useQuery({
    queryKey: ['git-cache-status'],
    queryFn: getGitCacheStatus,
    enabled: activeTabKey === 'sync_config' && syncActiveTab === 'project_cache',
  })

  const { data: modelSyncConfigs = [], isLoading: modelSyncConfigsLoading } = useQuery({
    queryKey: ['model-sync-configs'],
    queryFn: () => getModelSyncConfigs(),
    enabled: can('config.model.read') && activeTabKey === 'sync_config' && syncActiveTab === 'model_sync',
  })

  const githubCacheDir = config?.sync_config?.github_cache_dir || ''
  const projectDashboardCacheInterval = config?.sync_config?.project_dashboard_cache_interval_minutes || 1440
  const globalModelSyncConfig = useMemo(
    () =>
      config?.sync_config?.model_sync_config
        ? {
            sync_interval_minutes: config.sync_config.model_sync_config.sync_interval_minutes,
            days_back: config.sync_config.model_sync_config.days_back,
          }
        : null,
    [config?.sync_config?.model_sync_config],
  )

  const updateAppMutation = useUpdateAppConfig()
  const updateGitHubMutation = useUpdateGitHubConfig()
  const addGitHubTokenMutation = useAddGitHubToken()
  const deleteGitHubTokenMutation = useDeleteGitHubToken()
  const updateGitHubOAuthMutation = useUpdateGitHubOAuthConfig()

  const [isAppConfigModalOpen, setIsAppConfigModalOpen] = useState(false)
  const [isGitHubConfigModalOpen, setIsGitHubConfigModalOpen] = useState(false)
  const [isGitHubOAuthModalOpen, setIsGitHubOAuthModalOpen] = useState(false)

  // ============ 同步配置 Handler 函数（需要在 render 函数之前定义）============
  
  // CI 同步配置 Handler
  const handleUpdateCISyncConfig = (values: Record<string, number | boolean | null | undefined>) => {
    const updateData: Record<string, number | boolean> = {}
    if (values.ci_sync_interval_minutes !== undefined && values.ci_sync_interval_minutes !== null) {
      updateData.ci_sync_interval_minutes = values.ci_sync_interval_minutes
    }
    if (values.ci_sync_days_back !== undefined && values.ci_sync_days_back !== null) {
      updateData.ci_sync_days_back = values.ci_sync_days_back
    }
    if (values.ci_sync_max_runs_per_workflow !== undefined && values.ci_sync_max_runs_per_workflow !== null) {
      updateData.ci_sync_max_runs_per_workflow = values.ci_sync_max_runs_per_workflow
    }
    if (values.ci_sync_force_full_refresh !== undefined && values.ci_sync_force_full_refresh !== null) {
      updateData.ci_sync_force_full_refresh = values.ci_sync_force_full_refresh
    }
    if (values.ci_auto_failure_analysis_enabled !== undefined && values.ci_auto_failure_analysis_enabled !== null) {
      updateData.ci_auto_failure_analysis_enabled = values.ci_auto_failure_analysis_enabled
    }
    if (values.data_retention_days !== undefined && values.data_retention_days !== null) {
      updateData.data_retention_days = values.data_retention_days
    }
    updateCISyncMutation.mutate(updateData)
  }

  const handleTriggerCISync = (values: {days_back?: number; max_runs_per_workflow?: number; force_full_refresh?: boolean}) => {
    Modal.confirm({
      title: '确认同步',
      content: `确定要执行数据同步吗？\n\n采集范围：最近 ${values.days_back || 7} 天\n每个 Workflow 最多：${values.max_runs_per_workflow || 100} 条记录\n模式：${values.force_full_refresh ? '强制全量覆盖' : '增量刷新'}`,
      okText: '确认',
      cancelText: '取消',
      onOk: () => {
        triggerCISyncMutation.mutate(values)
      },
    })
  }

  // 缓存目录 Handler
  const handleUpdateCacheDir = async (values: Record<string, string | null | undefined>) => {
    try {
      const { updateSyncConfig } = await import('../services/systemConfig')
      await updateSyncConfig({
        github_cache_dir: values.github_cache_dir || '',
      })
      message.success('缓存目录已更新')
      setIsCacheDirModalOpen(false)
      queryClient.invalidateQueries({ queryKey: ['system-config'] })
    } catch (error) {
      message.error('更新失败：' + (responseErrorText(error) || errorText(error)))
    }
  }

  const handleUpdateCacheInterval = async (values: Record<string, number | null | undefined>) => {
    try {
      const { updateSyncConfig } = await import('../services/systemConfig')
      const updateData: Record<string, number> = {}
      if (values.project_dashboard_cache_interval_minutes !== undefined && values.project_dashboard_cache_interval_minutes !== null) {
        updateData.project_dashboard_cache_interval_minutes = values.project_dashboard_cache_interval_minutes
      }
      await updateSyncConfig(updateData)
      message.success('缓存更新间隔已更新')
      queryClient.invalidateQueries({ queryKey: ['system-config'] })
      queryClient.invalidateQueries({ queryKey: ['system-status'] })
    } catch (error) {
      message.error('更新失败：' + (responseErrorText(error) || errorText(error)))
    }
  }

  // 模型同步 Handler
  const handleModelSyncFinish = (values: Omit<ModelSyncConfigCreate, 'file_patterns'> & {file_patterns?: string}) => {
    const data: ModelSyncConfigCreate = {
      workflow_name: values.workflow_name,
      workflow_file: values.workflow_file,
      artifacts_pattern: values.artifacts_pattern,
      file_patterns: values.file_patterns?.split('\n').filter((l: string) => l.trim()),
      enabled: values.enabled,
      branch: values.branch,
    }

    if (editingModelSyncConfig) {
      updateModelSyncMutation.mutate({ id: editingModelSyncConfig.id, data })
    } else {
      createModelSyncMutation.mutate(data)
    }
  }

  const handleUpdateGlobalModelSyncConfig = (values: {model_sync_interval_minutes: number; model_sync_days_back: number}) => {
    updateGlobalModelSyncMutation.mutate({
      model_sync_interval_minutes: values.model_sync_interval_minutes,
      model_sync_days_back: values.model_sync_days_back,
    })
  }

  const handleOpenCacheDir = () => {
    cacheDirForm.setFieldsValue({
      github_cache_dir: githubCacheDir,
      project_dashboard_cache_interval_minutes: projectDashboardCacheInterval,
    })
    setIsCacheDirModalOpen(true)
  }

  // ============ 同步配置 Mutations（需要在 handler 之前定义）============
  
  const updateCISyncMutation = useMutation({
    mutationFn: (data: Record<string, number | boolean>) =>
      api.put('/system/config/sync', null, { params: data }),
    onSuccess: () => {
      message.success('更新成功')
      setIsSyncConfigModalOpen(false)
      syncConfigForm.resetFields()
      queryClient.invalidateQueries({ queryKey: ['system-config'] })
      queryClient.invalidateQueries({ queryKey: ['system-status'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '更新失败')
    },
  })

  const triggerCISyncMutation = useMutation({
    mutationFn: (values: {days_back?: number; max_runs_per_workflow?: number; force_full_refresh?: boolean}) => {
      setIsSyncing(true)
      return api.post('/ci/sync', null, {
        params: {
          days_back: values.days_back || 7,
          max_runs_per_workflow: values.max_runs_per_workflow || 100,
          force_full_refresh: values.force_full_refresh || false,
        },
      })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '同步失败')
      setIsSyncing(false)
    },
  })

  const updateGlobalModelSyncMutation = useMutation({
    mutationFn: async (data: {
      model_sync_interval_minutes?: number
      model_sync_days_back?: number
    }) => {
      const params = new URLSearchParams()
      Object.entries(data).forEach(([key, value]) => {
        if (value !== undefined) {
          params.append(key, value.toString())
        }
      })
      const token = localStorage.getItem('access_token')
      const res = await fetch(`/api/v1/system/config/sync?${params}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      })
      if (!res.ok) {
        const error = await res.json()
        throw new Error(error.detail || '更新失败')
      }
      return res.json()
    },
    onSuccess: () => {
      message.success('同步配置已更新')
      setIsGlobalModelSyncConfigModalOpen(false)
      queryClient.invalidateQueries({ queryKey: ['system-config'] })
    },
    onError: (error) => {
      message.error(error.message || '更新失败')
    },
  })

  const deleteModelSyncMutation = useMutation({
    mutationFn: deleteModelSyncConfig,
    onSuccess: () => {
      message.success('配置已删除')
      queryClient.invalidateQueries({ queryKey: ['model-sync-configs'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '删除失败')
    },
  })

  const createModelSyncMutation = useMutation({
    mutationFn: createModelSyncConfig,
    onSuccess: () => {
      message.success('配置已创建')
      setIsModelSyncModalVisible(false)
      modelSyncForm.resetFields()
      queryClient.invalidateQueries({ queryKey: ['model-sync-configs'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '创建失败')
    },
  })

  const updateModelSyncMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: ModelSyncConfigCreate }) =>
      updateModelSyncConfig(id, data),
    onSuccess: () => {
      message.success('配置已更新')
      setIsModelSyncModalVisible(false)
      modelSyncForm.resetFields()
      setEditingModelSyncConfig(null)
      queryClient.invalidateQueries({ queryKey: ['model-sync-configs'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '更新失败')
    },
  })

  const triggerModelSyncMutation = useMutation({
    mutationFn: triggerModelSync,
    onSuccess: (data) => {
      message.success(data.message || '同步已触发')
      queryClient.invalidateQueries({ queryKey: ['model-sync-configs'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '同步失败')
    },
  })

  const loadGitCacheStatus = useCallback(async () => {
    await refetchGitCacheStatus()
  }, [refetchGitCacheStatus])

  const handleRebuildCache = async () => {
    Modal.confirm({
      title: '确认重建缓存？',
      content: '这将删除现有 git 仓库缓存，并重新克隆完整历史和 tags。首次克隆可能需要 5-10 分钟，请耐心等待。确定要继续吗？',
      okText: '确认',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        setCacheAction('rebuild')
        try {
          await rebuildLocalCache()
          message.success('本地缓存已重建，正在获取 git 历史和 tags，这可能需要几分钟...')
          await loadGitCacheStatus()
        } catch (error) {
          message.error('重建缓存失败：' + (responseErrorText(error) || errorText(error)))
        } finally {
          setCacheAction(null)
        }
      },
    })
  }

  const handleFixCache = async () => {
    Modal.confirm({
      title: '确认修复缓存？',
      content: '这将清理 git 锁文件、重置本地修改并获取最新状态。比重建缓存更快，推荐优先尝试此操作。',
      okText: '确认',
      cancelText: '取消',
      onOk: async () => {
        setCacheAction('fix')
        try {
          await fixLocalCache()
          message.success('本地缓存已修复')
          await loadGitCacheStatus()
        } catch (error) {
          message.error('修复缓存失败：' + (responseErrorText(error) || errorText(error)))
        } finally {
          setCacheAction(null)
        }
      },
    })
  }

  const handleSyncGitCache = async (repoType: CacheRepo) => {
    setCacheAction(repoType)
    try {
      const result = await syncGitCache(repoType)
      if (result.success) {
        const messages = result.results.map(r => `${r.repo}: ${r.message}`).join('; ')
        message.success(`同步成功：${messages}`)
      } else {
        const failed = result.results.filter(r => !r.success).map(r => `${r.repo}: ${r.message}`).join('; ')
        message.error(`部分同步失败：${failed}`)
      }
      await loadGitCacheStatus()
    } catch (error) {
      message.error('同步失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setCacheAction(null)
    }
  }

  useEffect(() => {
    if (progress?.status === 'completed' && isSyncing) {
      message.success(`同步完成！共采集 ${progress.total_collected} 条记录`)
      setIsSyncing(false)
      setIsSyncModalOpen(false)
      syncConfigForm.resetFields()
      setElapsedTime(0)
      queryClient.invalidateQueries({ queryKey: ['ci-workflows'] })
      queryClient.invalidateQueries({ queryKey: ['ci-runs'] })
      queryClient.invalidateQueries({ queryKey: ['ci-stats'] })
    } else if (progress && ['failed', 'dead'].includes(progress.status) && isSyncing) {
      message.error(`同步失败：${progress.error_message || '任务已终止'}`)
      setIsSyncing(false)
      setElapsedTime(0)
    }
  }, [progress, isSyncing, queryClient, syncConfigForm])

  useEffect(() => {
    if (progressError && isSyncing) {
      message.error('无法获取同步任务状态，请检查后端服务日志')
      setIsSyncing(false)
      setElapsedTime(0)
    }
  }, [progressError, isSyncing])

  // 更新应用配置
  const handleUpdateAppConfig = (values: Record<string, string | boolean | null | undefined>) => {
    const updateData: Record<string, string | boolean> = {}
    if (values.log_level !== undefined && values.log_level !== null) {
      updateData.log_level = values.log_level as string
    }
    if (values.debug !== undefined && values.debug !== null) {
      updateData.debug = values.debug as boolean
    }

    updateAppMutation.mutate(updateData, {
      onSuccess: (data: { message: string }) => {
        message.success(data.message)
        setIsAppConfigModalOpen(false)
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '更新失败')
      },
    })
  }

  // 新增 GitHub Token 到池中，Token 内容不可编辑
  const handleAddGitHubToken = (values: Record<string, string | null | undefined>) => {
    const token = values.github_token?.trim()
    if (!token) {
      message.warning('请输入 GitHub Token')
      return
    }
    addGitHubTokenMutation.mutate(token, {
      onSuccess: (data: { message?: string }) => {
        message.success(data.message || 'GitHub Token 已加入 Token 池')
        gitHubConfigForm.resetFields()
        queryClient.invalidateQueries({ queryKey: ['system-config'] })
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '添加 Token 失败')
      },
    })
  }

  const handleDeleteGitHubToken = (tokenId: string) => {
    deleteGitHubTokenMutation.mutate(tokenId, {
      onSuccess: (data: { message?: string }) => {
        message.success(data.message || 'GitHub Token 已删除')
        queryClient.invalidateQueries({ queryKey: ['system-config'] })
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '删除 Token 失败')
      },
    })
  }

  // 清除 GitHub Token（回退到 .env 启动值）
  const handleClearGitHubToken = () => {
    updateGitHubMutation.mutate({ clear_token: true }, {
      onSuccess: (data: { message: string }) => {
        message.success(data.message)
        setIsGitHubConfigModalOpen(false)
        queryClient.invalidateQueries({ queryKey: ['system-config'] })
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '清除失败')
      },
    })
  }

  // 打开应用配置编辑
  const handleOpenAppConfig = () => {
    appConfigForm.setFieldsValue({
      log_level: config?.app_config?.log_level,
      debug: config?.app_config?.debug,
    })
    setIsAppConfigModalOpen(true)
  }

  // 打开 GitHub 配置编辑
  const handleOpenGitHubConfig = () => {
    gitHubConfigForm.setFieldsValue({
      github_token: '',  // Token 不显示，只让用户输入新的
    })
    setIsGitHubConfigModalOpen(true)
  }

  // 打开 GitHub OAuth 登录配置编辑
  const handleOpenGitHubOAuthConfig = () => {
    const oauth = config?.github_oauth_config
    gitHubOAuthForm.setFieldsValue({
      enabled: oauth?.enabled ?? false,
      client_id: oauth?.client_id ?? '',
      client_secret: '',
      redirect_uri: oauth?.redirect_uri ?? '',
      allowed_orgs: oauth?.allowed_orgs ?? [],
    })
    setIsGitHubOAuthModalOpen(true)
  }

  const handleUpdateGitHubOAuthConfig = (values: {
    enabled?: boolean
    client_id?: string
    client_secret?: string
    redirect_uri?: string
    allowed_orgs?: string[]
  }) => {
    updateGitHubOAuthMutation.mutate(
      {
        enabled: Boolean(values.enabled),
        client_id: values.client_id?.trim() ?? '',
        ...(values.client_secret?.trim() ? { client_secret: values.client_secret.trim() } : {}),
        redirect_uri: values.redirect_uri?.trim() ?? '',
        allowed_orgs: values.allowed_orgs ?? [],
      },
      {
        onSuccess: () => {
          message.success('GitHub OAuth 登录配置已保存')
          setIsGitHubOAuthModalOpen(false)
          gitHubOAuthForm.resetFields()
        },
        onError: (error) => {
          message.error(responseErrorText(error) || '保存 GitHub OAuth 配置失败')
        },
      },
    )
  }

  const handleClearGitHubOAuthSecret = () => {
    updateGitHubOAuthMutation.mutate(
      { enabled: false, clear_client_secret: true },
      {
        onSuccess: () => {
          message.success('已清除 Client Secret 并关闭 GitHub 登录')
          setIsGitHubOAuthModalOpen(false)
          gitHubOAuthForm.resetFields()
        },
        onError: (error) => {
          message.error(responseErrorText(error) || '清除 Client Secret 失败')
        },
      },
    )
  }

  // 渲染环境标签
  const renderEnvironmentTag = (env: string) => {
    const envMap: Record<string, { color: string; text: string }> = {
      development: { color: 'blue', text: '开发环境' },
      production: { color: 'red', text: '生产环境' },
      test: { color: 'orange', text: '测试环境' },
    }
    const config = envMap[env] || { color: 'default', text: env }
    return <Tag color={config.color}>{config.text}</Tag>
  }

  // 渲染数据库类型标签
  const renderDatabaseTypeTag = (type: string) => {
    const typeMap: Record<string, { color: string; icon: React.ReactElement }> = {
      sqlite: { color: 'blue', icon: <DatabaseOutlined /> },
      mysql: { color: 'green', icon: <DatabaseOutlined /> },
    }
    const config = typeMap[type] || { color: 'default', icon: <DatabaseOutlined /> }
    return <Tag color={config.color} icon={config.icon}>{type.toUpperCase()}</Tag>
  }

  // 系统信息 Tab 内容
  const cacheInterval = status?.scheduler.tasks?.project_dashboard_cache?.interval_minutes
  const ciInterval = status?.scheduler.tasks?.ci_sync?.interval_minutes || status?.scheduler.sync_interval_minutes
  const modelInterval = status?.scheduler.tasks?.model_report_sync?.interval_minutes || status?.scheduler.sync_interval_minutes
  const githubRepoFull = config?.github_config?.owner && config?.github_config?.repo
    ? `${config.github_config.owner}/${config.github_config.repo}`
    : null

  const renderSystemInfoTab = () => (
    <section className="ws-section-card" aria-label="系统信息">
      <div className="ws-section-body">
        {configLoading ? (
          <LoadingState layout="section" label="正在加载系统信息…" />
        ) : (
          <Space direction="vertical" size="middle" className="sysconf-stack">
            {/* 应用环境信息 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="应用环境"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="环境">
                  {config?.app_config ? renderEnvironmentTag(config.app_config.environment) : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="调试模式">
                  {config?.app_config ? (
                    config.app_config.debug ? (
                      <Tag color="green" icon={<CheckCircleOutlined />}>开启</Tag>
                    ) : (
                      <Tag color="default" icon={<CloseCircleOutlined />}>关闭</Tag>
                    )
                  ) : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="日志级别">
                  {config?.app_config?.log_level ? <Tag>{config.app_config.log_level}</Tag> : <MutedEmpty />}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* 数据库状态 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="数据库状态"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="数据库类型">
                  {config?.database_config ? renderDatabaseTypeTag(config.database_config.type) : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="配置状态">
                  {config?.database_config?.configured ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>已配置</Tag>
                  ) : (
                    <Tag color="red" icon={<CloseCircleOutlined />}>未配置</Tag>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="连接状态">
                  {status?.database.connected ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>正常</Tag>
                  ) : (
                    <Tag color="red" icon={<CloseCircleOutlined />}>异常</Tag>
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* Git 仓库缓存更新任务 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="Git 仓库缓存更新任务"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="下次同步时间">
                  {status?.scheduler.tasks?.project_dashboard_cache?.next_sync ? (
                    <Tag color="cyan"><ClockCircleOutlined style={{ marginRight: 4 }} />{new Date(status.scheduler.tasks.project_dashboard_cache.next_sync).toLocaleString()}</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="倒计时">
                  <CountdownTag
                    targetTime={status?.scheduler.tasks?.project_dashboard_cache?.next_sync}
                    intervalMinutes={status?.scheduler.tasks?.project_dashboard_cache?.interval_minutes}
                  />
                </Descriptions.Item>
                <Descriptions.Item label="同步间隔">
                  {cacheInterval ? <Tag color="blue">{cacheInterval} 分钟</Tag> : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="任务状态">
                  {status?.scheduler.running && status?.scheduler.tasks?.project_dashboard_cache?.next_sync ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>正常</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* CI 数据同步任务 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="CI 数据同步任务"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="下次同步时间">
                  {status?.scheduler.tasks?.ci_sync?.next_sync ? (
                    <Tag color="cyan"><ClockCircleOutlined style={{ marginRight: 4 }} />{new Date(status.scheduler.tasks.ci_sync.next_sync).toLocaleString()}</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="倒计时">
                  <CountdownTag
                    targetTime={status?.scheduler.tasks?.ci_sync?.next_sync}
                    intervalMinutes={status?.scheduler.tasks?.ci_sync?.interval_minutes}
                  />
                </Descriptions.Item>
                <Descriptions.Item label="同步间隔">
                  {ciInterval ? <Tag color="blue">{ciInterval} 分钟</Tag> : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="任务状态">
                  {status?.scheduler.running && status?.scheduler.tasks?.ci_sync?.next_sync ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>正常</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* 模型报告同步任务 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="模型报告同步任务"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="下次同步时间">
                  {status?.scheduler.tasks?.model_report_sync?.next_sync ? (
                    <Tag color="cyan"><ClockCircleOutlined style={{ marginRight: 4 }} />{new Date(status.scheduler.tasks.model_report_sync.next_sync).toLocaleString()}</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="倒计时">
                  <CountdownTag
                    targetTime={status?.scheduler.tasks?.model_report_sync?.next_sync}
                    intervalMinutes={status?.scheduler.tasks?.model_report_sync?.interval_minutes}
                  />
                </Descriptions.Item>
                <Descriptions.Item label="同步间隔">
                  {modelInterval ? <Tag color="blue">{modelInterval} 分钟</Tag> : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="任务状态">
                  {status?.scheduler.running && status?.scheduler.tasks?.model_report_sync?.next_sync ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>正常</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* 项目动态同步任务 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="项目动态同步任务"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="下次同步时间">
                  {status?.scheduler.tasks?.daily_summary?.next_sync ? (
                    <Tag color="cyan"><ClockCircleOutlined style={{ marginRight: 4 }} />{new Date(status.scheduler.tasks.daily_summary.next_sync).toLocaleString()}</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="倒计时">
                  <CountdownTag
                    targetTime={status?.scheduler.tasks?.daily_summary?.next_sync}
                    intervalMinutes={1440}
                  />
                </Descriptions.Item>
                <Descriptions.Item label="执行时间">
                  <Tag color="green">
                    每天 {status?.scheduler.tasks?.daily_summary?.cron_hour || 8}:{(status?.scheduler.tasks?.daily_summary?.cron_minute || 0).toString().padStart(2, '0')}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="启用状态">
                  {status?.scheduler.tasks?.daily_summary?.enabled ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>已启用</Tag>
                  ) : (
                    <Tag color="default" icon={<CloseCircleOutlined />}>已禁用</Tag>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="任务状态" span={2}>
                  {status?.scheduler.running && status?.scheduler.tasks?.daily_summary?.next_sync ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>正常</Tag>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* GitHub 仓库信息 */}
            <div className="sysconf-desc-section">
              <Descriptions
                className="sysconf-descriptions"
                title="GitHub 仓库"
                column={{ xxl: 3, xl: 3, lg: 3, md: 3, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="仓库">
                  {githubRepoFull ? <Tag color="blue">{githubRepoFull}</Tag> : <MutedEmpty />}
                </Descriptions.Item>
                <Descriptions.Item label="Token 状态" span={2}>
                  {config?.github_config?.token_configured ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>
                      已配置
                    </Tag>
                  ) : (
                    <Tag color="red" icon={<CloseCircleOutlined />}>未配置</Tag>
                  )}
                </Descriptions.Item>
              </Descriptions>
            </div>
          </Space>
        )}
      </div>
    </section>
  )

  // 应用配置 Tab 内容（已合并 GitHub 配置与 GitHub OAuth 配置）
  const renderAppConfigTab = () => (
    <section className="ws-section-card" aria-label="应用配置">
      <div className="ws-section-body">
        {configLoading ? (
          <LoadingState layout="section" label="正在加载应用配置…" />
        ) : (
          <Space direction="vertical" size="middle" className="sysconf-stack">
            {/* 应用配置 */}
            <div>
              <div className="sysconf-section-header">
                <Title level={5} className="sysconf-section-title">
                  <SettingOutlined style={{ marginRight: 8 }} />
                  运行参数
                </Title>
                {can('system.edit') && (
                  <Button size="small" icon={<EditOutlined />} onClick={handleOpenAppConfig}>
                    编辑
                  </Button>
                )}
              </div>
              <Descriptions
                className="sysconf-descriptions"
                column={{ xxl: 2, xl: 2, lg: 2, md: 2, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="调试模式">
                  {config?.app_config?.debug ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>开启</Tag>
                  ) : (
                    <Tag color="default" icon={<CloseCircleOutlined />}>关闭</Tag>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="日志级别">
                  {config?.app_config?.log_level ? <Tag>{config.app_config.log_level}</Tag> : <MutedEmpty />}
                </Descriptions.Item>
              </Descriptions>
            </div>

            {/* GitHub 配置 */}
            <Divider className="sysconf-divider" />
            <div>
              <div className="sysconf-section-header">
                <Title level={5} className="sysconf-section-title">
                  <GithubOutlined style={{ marginRight: 8 }} />
                  GitHub 配置
                </Title>
                {can('system.github') && (
                  <Button size="small" icon={<GithubOutlined />} onClick={handleOpenGitHubConfig}>
                    编辑
                  </Button>
                )}
              </div>
              <Descriptions
                className="sysconf-descriptions"
                column={{ xxl: 2, xl: 2, lg: 2, md: 2, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 120 } }}
              >
                <Descriptions.Item label="项目">
                  <Tag color="blue">vllm-project/vllm-ascend</Tag>
                </Descriptions.Item>
                <Descriptions.Item label="Token 状态">
                  {config?.github_config?.token_configured ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>
                      已配置
                    </Tag>
                  ) : (
                    <Tag color="red" icon={<CloseCircleOutlined />}>未配置</Tag>
                  )}
                </Descriptions.Item>
              </Descriptions>
              {!config?.github_config?.token_configured && (
                <Alert
                  message="GitHub Token 未配置"
                  description="请点击右上角“编辑”按钮配置 GitHub Token，否则无法同步 CI 数据"
                  type="warning"
                  showIcon
                  style={{ marginTop: 16 }}
                />
              )}
              {can('system.github') && <BugfixTokenSettings />}
            </div>

            {/* GitHub OAuth 登录配置 */}
            <Divider className="sysconf-divider" />
            <div>
              <div className="sysconf-section-header">
                <Title level={5} className="sysconf-section-title">
                  <GithubOutlined style={{ marginRight: 8 }} />
                  GitHub OAuth 登录配置
                </Title>
                {can('system.oauth') && (
                  <Button size="small" icon={<EditOutlined />} onClick={handleOpenGitHubOAuthConfig}>
                    编辑
                  </Button>
                )}
              </div>
              <Descriptions
                className="sysconf-descriptions"
                column={{ xxl: 2, xl: 2, lg: 2, md: 2, sm: 2, xs: 1 }}
                bordered={false}
                size="small"
                styles={{ label: { width: 132 } }}
              >
                <Descriptions.Item label="登录开关">
                  {config?.github_oauth_config?.enabled ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>已启用</Tag>
                  ) : (
                    <Tag color="default" icon={<CloseCircleOutlined />}>未启用</Tag>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Client Secret">
                  {config?.github_oauth_config?.client_secret_configured ? (
                    <Tag color="green" icon={<CheckCircleOutlined />}>已加密配置</Tag>
                  ) : (
                    <Tag color="default" icon={<CloseCircleOutlined />}>未配置</Tag>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Client ID">
                  {config?.github_oauth_config?.client_id ? (
                    <Text code copyable>{config.github_oauth_config.client_id}</Text>
                  ) : (
                    <MutedEmpty />
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="组织白名单">
                  {config?.github_oauth_config?.allowed_orgs?.length ? (
                    <Space wrap size={[4, 4]}>
                      {config.github_oauth_config.allowed_orgs.map((org) => (
                        <Tag key={org} color="blue">{org}</Tag>
                      ))}
                    </Space>
                  ) : (
                    <Text type="secondary">不限制（允许全部 GitHub 用户）</Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="回调地址" span={2}>
                  <Text code copyable>
                    {config?.github_oauth_config?.redirect_uri || `${window.location.origin}/auth/github/callback`}
                  </Text>
                </Descriptions.Item>
              </Descriptions>
            </div>
          </Space>
        )}
      </div>
    </section>
  )

  const [skillsList, setSkillsList] = useState<SkillInfo[]>([])
  const [skillsLoading, setSkillsLoading] = useState(false)
  const [selectedSkillName, setSelectedSkillName] = useState<string | null>(null)
  const [skillDetail, setSkillDetail] = useState<SkillDetail | null>(null)
  const [skillDetailLoading, setSkillDetailLoading] = useState(false)
  const [skillRefreshing, setSkillRefreshing] = useState(false)

  const loadSkills = useCallback(async () => {
    setSkillsLoading(true)
    try {
      const data = await listSkills()
      setSkillsList(data)
    } catch {
      message.error('加载 Skills 失败')
    } finally {
      setSkillsLoading(false)
    }
  }, [])

  const loadSkillDetail = useCallback(async (name: string) => {
    setSelectedSkillName(name)
    setSkillDetailLoading(true)
    try {
      const data = await getSkillDetail(name)
      setSkillDetail(data)
    } catch {
      message.error('加载 Skill 详情失败')
    } finally {
      setSkillDetailLoading(false)
    }
  }, [])

  const handleRefreshSkills = useCallback(async () => {
    setSkillRefreshing(true)
    try {
      const result = await refreshSkills()
      message.success(result.message)
      await loadSkills()
    } catch {
      message.error('刷新 Skills 失败')
    } finally {
      setSkillRefreshing(false)
    }
  }, [loadSkills])

  useEffect(() => {
    if (activeTabKey === 'skills') {
      loadSkills()
    }
  }, [activeTabKey, loadSkills])

  const skillsColumns: ColumnsType<SkillInfo> = useMemo(
    () => [
      {
        title: 'Skill 名称',
        dataIndex: 'name',
        key: 'name',
        render: (name: string) => (
          <Button type="link" onClick={() => loadSkillDetail(name)} style={{ padding: 0 }}>
            <CodeOutlined style={{ marginRight: 4 }} />
            {name}
          </Button>
        ),
      },
      {
        title: '描述',
        dataIndex: 'description',
        key: 'description',
        ellipsis: true,
      },
      {
        title: '关联 Scope',
        dataIndex: 'scope',
        key: 'scope',
        render: (scope: string | null) => scope ? <Tag color="blue">{scope}</Tag> : <MutedEmpty />,
      },
      {
        title: '内容长度',
        dataIndex: 'content_length',
        key: 'content_length',
        align: 'right',
        render: (len: number) => len > 0 ? `${len} 字符` : <MutedEmpty />,
      },
      {
        title: '加载时间',
        dataIndex: 'loaded_at',
        key: 'loaded_at',
        render: (at: string) => at ? dayjs(at).format('YYYY-MM-DD HH:mm:ss') : <MutedEmpty />,
      },
    ],
    [loadSkillDetail],
  )

  const renderSkillsTab = () => (
    <div className="ws-stack">
      <section className="ws-section-card ws-section-card--flush" aria-label="已安装的 Skills">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">已安装的 Skills</h3>
          </div>
          <div className="ws-section-actions">
            {can('system.agent') && (<Button
              icon={<ReloadOutlined />}
              loading={skillRefreshing}
              onClick={handleRefreshSkills}
            >
              刷新
            </Button>)}
          </div>
        </div>
        <div className="ws-section-body">
          {skillsLoading && skillsList.length === 0 ? (
            <LoadingState layout="section" label="正在加载 Skills…" />
          ) : (
            <>
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="已安装的 Skills 列表">
                <Table
                  className="workspace-table sysconf-table"
                  dataSource={skillsList}
                  rowKey="name"
                  size="small"
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                  columns={skillsColumns}
                />
              </div>
              {skillsList.length === 0 && (
                <div style={{ padding: 16 }}>
                  <Alert
                    message="未安装任何 Skill"
                    description="请将 Skill 文件（SKILL.md）放到 data/skills/<skill_name>/ 目录下，然后点击刷新按钮加载"
                    type="info"
                    showIcon
                  />
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {selectedSkillName && (
        <section className="ws-section-card" aria-label={`Skill 详情 ${selectedSkillName}`}>
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">
                <CodeOutlined className="sysconf-accent-icon" />
                Skill 详情: {selectedSkillName}
              </h3>
            </div>
          </div>
          <div className="ws-section-body">
            {skillDetailLoading ? (
              <LoadingState layout="section" label="正在加载 Skill 详情…" />
            ) : (
              <>
                {skillDetail && (
                  <Descriptions
                    className="sysconf-descriptions"
                    column={1}
                    bordered={false}
                    size="small"
                    styles={{ label: { width: 120 } }}
                    style={{ marginBottom: 16 }}
                  >
                    <Descriptions.Item label="名称">{skillDetail.name}</Descriptions.Item>
                    <Descriptions.Item label="描述">{skillDetail.description || <MutedEmpty />}</Descriptions.Item>
                    <Descriptions.Item label="关联 Scope">
                      {skillDetail.scope ? <Tag color="blue">{skillDetail.scope}</Tag> : <MutedEmpty />}
                    </Descriptions.Item>
                    <Descriptions.Item label="文件路径">
                      <Text copyable style={{ fontFamily: 'monospace', fontSize: 12 }}>{skillDetail.file_path}</Text>
                    </Descriptions.Item>
                    <Descriptions.Item label="加载时间">{skillDetail.loaded_at || <MutedEmpty />}</Descriptions.Item>
                  </Descriptions>
                )}
                {skillDetail?.content && (
                  <div className="sysconf-subsection">
                    <Text strong style={{ marginBottom: 8, display: 'block' }}>Skill 内容（SKILL.md）</Text>
                    <div className="sysconf-skill-content">
                      {skillDetail.content}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  )

  const openModelSyncModal = useCallback(
    (item?: ModelSyncConfig) => {
      if (item) {
        setEditingModelSyncConfig(item)
        modelSyncForm.setFieldsValue({
          workflow_name: item.workflow_name,
          workflow_file: item.workflow_file,
          artifacts_pattern: item.artifacts_pattern,
          file_patterns: item.file_patterns?.join('\n'),
          enabled: item.enabled,
          branch: item.branch || 'main',
        })
      } else {
        setEditingModelSyncConfig(null)
        modelSyncForm.resetFields()
      }
      setIsModelSyncModalVisible(true)
    },
    [modelSyncForm],
  )

  const {
    mutate: triggerModelSyncMutate,
    isPending: isTriggeringModelSync,
    variables: triggeringModelSyncId,
  } = triggerModelSyncMutation
  const {
    mutate: deleteModelSyncMutate,
    isPending: isDeletingModelSync,
    variables: deletingModelSyncId,
  } = deleteModelSyncMutation

  const modelSyncColumns: ColumnsType<ModelSyncConfig> = useMemo(
    () => [
      {
        title: 'Workflow 名称',
        dataIndex: 'workflow_name',
        key: 'workflow_name',
        width: 200,
        render: (text: string) => <Text strong>{text}</Text>,
      },
      {
        title: 'Workflow 文件',
        dataIndex: 'workflow_file',
        key: 'workflow_file',
        width: 250,
        render: (text: string) => <Text code>{text}</Text>,
      },
      {
        title: 'Artifacts 规则',
        dataIndex: 'artifacts_pattern',
        key: 'artifacts_pattern',
        width: 150,
        render: (pattern?: string) => pattern || <MutedEmpty />,
      },
      {
        title: '上次同步',
        dataIndex: 'last_sync_at',
        key: 'last_sync_at',
        width: 180,
        render: (date?: string) =>
          date ? dayjs(date).format('YYYY-MM-DD HH:mm') : '未同步',
      },
      {
        title: '状态',
        key: 'enabled',
        width: 80,
        render: (_: unknown, record: ModelSyncConfig) => (
          <Tag color={record.enabled ? 'green' : 'default'}>
            {record.enabled ? '启用' : '禁用'}
          </Tag>
        ),
      },
      {
        title: '操作',
        key: 'action',
        width: 200,
        fixed: 'right',
        render: (_: unknown, record: ModelSyncConfig) => (
          <Space>
            {can('config.model.sync') && (<Button
              type="link"
              size="small"
              icon={<SyncOutlined />}
              onClick={() => triggerModelSyncMutate(record.id)}
              loading={isTriggeringModelSync && triggeringModelSyncId === record.id}
            >
              同步
            </Button>)}
            {can('config.model.edit') && (<Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={() => openModelSyncModal(record)}
            >
              编辑
            </Button>)}
            {can('config.model.delete') && (<Popconfirm
              title="确定删除该模型同步配置？"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => deleteModelSyncMutate(record.id)}
            >
              <Button
                type="link"
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                loading={isDeletingModelSync && deletingModelSyncId === record.id}
              >
                删除
              </Button>
            </Popconfirm>)}
          </Space>
        ),
      },
    ],
    [
      can,
      deleteModelSyncMutate,
      deletingModelSyncId,
      isDeletingModelSync,
      isTriggeringModelSync,
      openModelSyncModal,
      triggerModelSyncMutate,
      triggeringModelSyncId,
    ],
  )

  // ============ 同步配置 Tab 渲染函数 ============

  // 1. 项目看板 Git 缓存管理
  const renderProjectCacheTab = () => {
    return (
      <section className="ws-section-card" aria-label="Git 缓存管理">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">Git 缓存状态</h3>
          </div>
          <div className="ws-section-actions">
            {can('system.schedule') && (<Button size="small" onClick={handleOpenCacheDir}>
              编辑
            </Button>)}
          </div>
        </div>
        <div className="ws-section-body">
          {gitCacheStatusLoading ? (
            <LoadingState layout="section" label="正在加载 Git 缓存状态…" />
          ) : (
            <>
              <div className="sysconf-repo-grid">
                <div className="sysconf-repo-item">
                  <div className="sysconf-repo-item__head">
                    <Space size={6}>
                      <Tag color="blue">vLLM Ascend</Tag>
                      {gitCacheStatus?.repositories?.ascend?.is_cloned ? (
                        <Tag color="green">已克隆</Tag>
                      ) : (
                        <Tag color="default">未克隆</Tag>
                      )}
                    </Space>
                  </div>
                  {gitCacheStatus?.repositories?.ascend?.latest_commit ? (
                    <Space direction="vertical" size={6} style={{ width: '100%' }}>
                      <div className="sysconf-commit-row">
                        <Text strong className="sysconf-commit-label">最新 Commit:</Text>
                        <Tag color="blue" style={{ fontFamily: 'monospace', fontSize: '12px', marginInlineEnd: 0 }}>
                          {gitCacheStatus.repositories.ascend.latest_commit.sha.substring(0, 7)}
                        </Tag>
                        <Text ellipsis className="sysconf-commit-subject">{gitCacheStatus.repositories.ascend.latest_commit.subject}</Text>
                      </div>
                      <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                        <ClockCircleOutlined /> {dayjs(gitCacheStatus.repositories.ascend.latest_commit.date).format('YYYY-MM-DD HH:mm')}
                      </Text>
                    </Space>
                  ) : (
                    <Text type="warning">缓存未就绪</Text>
                  )}
                </div>

                <div className="sysconf-repo-item">
                  <div className="sysconf-repo-item__head">
                    <Space size={6}>
                      <Tag color="purple">vLLM</Tag>
                      {gitCacheStatus?.repositories?.vllm?.is_cloned ? (
                        <Tag color="green">已克隆</Tag>
                      ) : (
                        <Tag color="default">未克隆</Tag>
                      )}
                    </Space>
                  </div>
                  {gitCacheStatus?.repositories?.vllm?.latest_commit ? (
                    <Space direction="vertical" size={6} style={{ width: '100%' }}>
                      <div className="sysconf-commit-row">
                        <Text strong className="sysconf-commit-label">最新 Commit:</Text>
                        <Tag color="purple" style={{ fontFamily: 'monospace', fontSize: '12px', marginInlineEnd: 0 }}>
                          {gitCacheStatus.repositories.vllm.latest_commit.sha.substring(0, 7)}
                        </Tag>
                        <Text ellipsis className="sysconf-commit-subject">{gitCacheStatus.repositories.vllm.latest_commit.subject}</Text>
                      </div>
                      <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                        <ClockCircleOutlined /> {dayjs(gitCacheStatus.repositories.vllm.latest_commit.date).format('YYYY-MM-DD HH:mm')}
                      </Text>
                    </Space>
                  ) : (
                    <Text type="warning">缓存未就绪</Text>
                  )}
                </div>
              </div>

              {(can('system.sync') || can('config.project.repair')) && (<div className="sysconf-subsection">
                <div className="sysconf-section-header">
                  <Title level={5} className="sysconf-section-title">缓存操作</Title>
                </div>
                <GitCacheActions
                  pending={cacheAction}
                  onSync={can('system.sync') ? handleSyncGitCache : undefined}
                  onFix={can('config.project.repair') ? handleFixCache : undefined}
                  onRebuild={can('config.project.repair') ? handleRebuildCache : undefined}
                />
              </div>)}
            </>
          )}
        </div>
      </section>
    )
  }

  // 2. CI 看板同步配置
  const renderCISyncTab = () => {
    const handleOpenCISyncConfig = () => {
      syncConfigForm.setFieldsValue({
        ci_sync_interval_minutes: config?.sync_config.ci_sync_config.sync_interval_minutes,
        ci_sync_days_back: config?.sync_config.ci_sync_config.days_back,
        ci_sync_max_runs_per_workflow: config?.sync_config.ci_sync_config.max_runs_per_workflow,
        ci_sync_force_full_refresh: config?.sync_config.ci_sync_config.force_full_refresh,
        ci_auto_failure_analysis_enabled: config?.sync_config.ci_sync_config.auto_failure_analysis_enabled,
        data_retention_days: config?.sync_config.data_retention_days,
      })
      setIsSyncConfigModalOpen(true)
    }

    const handleOpenCISyncModal = () => {
      syncConfigForm.setFieldsValue({
        days_back: 7,
        max_runs_per_workflow: 100,
        force_full_refresh: false,
      })
      setIsSyncModalOpen(true)
    }

    const ciCfg = config?.sync_config.ci_sync_config

    return (
      <section className="ws-section-card" aria-label="CI 同步配置">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">CI 同步配置</h3>
          </div>
          {(can('system.sync') || can('system.schedule')) && (
            <div className="ws-section-actions">
              {can('system.sync') && (<Button size="small" icon={<ReloadOutlined />} onClick={handleOpenCISyncModal}>
                手动同步
              </Button>)}
              {can('system.schedule') && (<Button size="small" onClick={handleOpenCISyncConfig}>
                编辑
              </Button>)}
            </div>
          )}
        </div>
        <div className="ws-section-body">
          {configLoading ? (
            <LoadingState layout="section" label="正在加载 CI 同步配置…" />
          ) : (
            <Descriptions
              className="sysconf-descriptions"
              column={{ xs: 1, sm: 2 }}
              bordered={false}
              size="small"
              styles={{ label: { width: 170 } }}
            >
              <Descriptions.Item label="同步间隔">
                {ciCfg?.sync_interval_minutes != null ? `${ciCfg.sync_interval_minutes} 分钟` : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="同步天数范围">
                {ciCfg?.days_back != null ? `${ciCfg.days_back} 天` : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="每个 Workflow 最多采集">
                {ciCfg?.max_runs_per_workflow != null ? `${ciCfg.max_runs_per_workflow} 条` : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="刷新模式">
                {ciCfg ? (ciCfg.force_full_refresh ? '全量覆盖' : '增量刷新') : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="同步后自动失败分析">
                {ciCfg ? (ciCfg.auto_failure_analysis_enabled ? '开启' : '关闭') : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="数据保留策略">
                {config?.sync_config.data_retention_days != null ? `${config.sync_config.data_retention_days} 天` : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="下次同步时间">
                {status?.scheduler?.tasks?.ci_sync?.next_sync
                  ? formatTimezone(status.scheduler.tasks.ci_sync.next_sync, 'YYYY-MM-DD HH:mm:ss')
                  : <MutedEmpty />}
              </Descriptions.Item>
              <Descriptions.Item label="调度器状态">
                {status?.scheduler?.running ? (
                  <Tag color="green">运行中</Tag>
                ) : (
                  <Tag color="red">已停止</Tag>
                )}
              </Descriptions.Item>
            </Descriptions>
          )}
        </div>
      </section>
    )
  }

  // 3. 模型看板模型同步配置
  const renderModelSyncTab = () => {
    const handleOpenGlobalModelSyncConfig = () => {
      globalModelSyncConfigForm.setFieldsValue({
        model_sync_interval_minutes: globalModelSyncConfig?.sync_interval_minutes || 60,
        model_sync_days_back: globalModelSyncConfig?.days_back || 3,
      })
      setIsGlobalModelSyncConfigModalOpen(true)
    }

    return (
      <div className="ws-stack">
        {/* 全局同步配置 */}
        <section className="ws-section-card" aria-label="全局同步配置">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">全局同步配置</h3>
            </div>
            {can('system.schedule') && (
              <div className="ws-section-actions">
                <Button size="small" onClick={handleOpenGlobalModelSyncConfig}>
                  编辑
                </Button>
              </div>
            )}
          </div>
          <div className="ws-section-body">
            <Descriptions
              className="sysconf-descriptions"
              column={{ xs: 1, sm: 2 }}
              bordered={false}
              size="small"
              styles={{ label: { width: 140 } }}
            >
              <Descriptions.Item label="同步间隔">
                {globalModelSyncConfig?.sync_interval_minutes || 60} 分钟
              </Descriptions.Item>
              <Descriptions.Item label="同步天数范围">
                {globalModelSyncConfig?.days_back || 3} 天
              </Descriptions.Item>
            </Descriptions>
          </div>
        </section>

        {/* 模型同步配置列表 */}
        <section className="ws-section-card ws-section-card--flush" aria-label="模型同步配置列表">
          <div className="ws-section-header">
            <div className="ws-section-header__copy">
              <h3 className="ws-section-title">模型同步配置列表</h3>
            </div>
            {can('config.model.edit') && (
              <div className="ws-section-actions">
                <Button type="primary" icon={<PlusOutlined />} onClick={() => openModelSyncModal()}>
                  创建同步配置
                </Button>
              </div>
            )}
          </div>
          <div className="ws-section-body">
            {modelSyncConfigsLoading && modelSyncConfigs.length === 0 ? (
              <LoadingState layout="section" label="正在加载模型同步配置…" />
            ) : (
              <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="模型同步配置列表">
                <Table
                  className="workspace-table sysconf-table"
                  columns={modelSyncColumns}
                  dataSource={modelSyncConfigs}
                  rowKey="id"
                  size="small"
                  pagination={{ pageSize: 10, showSizeChanger: false }}
                  scroll={{ x: 1000 }}
                />
              </div>
            )}
          </div>
        </section>
      </div>
    )
  }

  const renderSyncConfigTab = () => (
    <Tabs
      className="sysconf-sub-tabs"
      activeKey={syncActiveTab}
      onChange={setSyncActiveTab}
      items={[
        {
          key: 'project_cache',
          label: (
            <Space>
              <SyncOutlined />
              Git 缓存
            </Space>
          ),
          children: syncActiveTab === 'project_cache' ? renderProjectCacheTab() : null,
        },
        {
          key: 'ci_sync',
          label: (
            <Space>
              <ExperimentOutlined />
              CI 结果
            </Space>
          ),
          children: syncActiveTab === 'ci_sync' ? renderCISyncTab() : null,
        },
        {
          key: 'model_sync',
          label: (
            <Space>
              <DatabaseOutlined />
              模型测试
            </Space>
          ),
          children: syncActiveTab === 'model_sync' ? renderModelSyncTab() : null,
        },
        {
          key: 'daily_summary',
          label: (
            <Space>
              <RobotOutlined />
              项目动态
            </Space>
          ),
          children: syncActiveTab === 'daily_summary' ? <DailySummarySyncTab canSchedule={can('system.schedule')} /> : null,
        },
      ].filter(item => item.key !== 'model_sync' || can('config.model.read'))}
    />
  )

  const tabItems = [
    {
      key: 'system',
      label: (
        <Space>
          <InfoCircleOutlined />
          系统信息
        </Space>
      ),
      children: activeTabKey === 'system' ? renderSystemInfoTab() : null,
    },
    {
      key: 'app',
      label: (
        <Space>
          <SettingOutlined />
          应用配置
        </Space>
      ),
      children: activeTabKey === 'app' ? renderAppConfigTab() : null,
    },
    {
      key: 'llm_providers',
      label: (
        <Space>
          <KeyOutlined />
          LLM 配置
        </Space>
      ),
      children: activeTabKey === 'llm_providers' ? <LLMConfigTab canManageProviders={can('system.provider')} canManageAgent={can('system.agent')} /> : null,
    },
    {
      key: 'sync_config',
      label: (
        <Space>
          <SyncOutlined />
          同步配置
        </Space>
      ),
      children: activeTabKey === 'sync_config' ? renderSyncConfigTab() : null,
    },
    {
      key: 'skills',
      label: (
        <Space>
          <RocketOutlined />
          Skills 管理
        </Space>
      ),
      children: activeTabKey === 'skills' ? renderSkillsTab() : null,
    },
  ]

  return (
    <div className="stripe-page-container ws-container-scope ws-stack sysconf-page">
      {/* 系统状态警告 */}
      {status && !status.scheduler.running && (
        <Alert
          message="警告：数据同步调度器未运行"
          description="请检查后端服务状态，数据同步将不会自动执行"
          type="warning"
          showIcon
          className="sysconf-status-alert"
        />
      )}

      {/* Tab 页 */}
      <Tabs
        className="workspace-tabs"
        activeKey={activeTabKey}
        onChange={setActiveTabKey}
        items={tabItems}
      />

      {/* 应用配置编辑弹窗 */}
      <Modal
        title="编辑应用配置"
        open={isAppConfigModalOpen}
        onCancel={() => {
          setIsAppConfigModalOpen(false)
          appConfigForm.resetFields()
        }}
        footer={null}
        width={500}
      >
        <Form
          form={appConfigForm}
          layout="vertical"
          onFinish={handleUpdateAppConfig}
        >
          <Form.Item
            name="log_level"
            label="日志级别"
            rules={[{ required: true, message: '请选择日志级别' }]}
          >
            <Select>
              <Select.Option value="DEBUG">DEBUG</Select.Option>
              <Select.Option value="INFO">INFO</Select.Option>
              <Select.Option value="WARNING">WARNING</Select.Option>
              <Select.Option value="ERROR">ERROR</Select.Option>
              <Select.Option value="CRITICAL">CRITICAL</Select.Option>
            </Select>
          </Form.Item>

          <Form.Item
            name="debug"
            label="调试模式"
            valuePropName="checked"
          >
            <Switch checkedChildren="开启" unCheckedChildren="关闭" />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsAppConfigModalOpen(false)
                appConfigForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateAppMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* GitHub OAuth 登录配置编辑弹窗 */}
      <Modal
        title="编辑 GitHub OAuth 登录配置"
        open={isGitHubOAuthModalOpen}
        onCancel={() => {
          setIsGitHubOAuthModalOpen(false)
          gitHubOAuthForm.resetFields()
        }}
        footer={null}
        destroyOnHidden
        width={560}
      >
        <Form
          form={gitHubOAuthForm}
          clearOnDestroy
          layout="vertical"
          onFinish={handleUpdateGitHubOAuthConfig}
        >
          <Form.Item
            name="enabled"
            label="启用 GitHub 账号登录"
            valuePropName="checked"
          >
            <Switch checkedChildren="启用" unCheckedChildren="关闭" />
          </Form.Item>

          <Form.Item
            name="client_id"
            label="Client ID"
            extra="在 GitHub Settings → Developer settings → OAuth Apps 中创建应用后获取"
          >
            <Input placeholder="例如 Ov23liXXXXXXXXXXXXXX" autoCapitalize="none" spellCheck={false} />
          </Form.Item>

          <Form.Item
            name="client_secret"
            label="Client Secret"
            extra={
              config?.github_oauth_config?.client_secret_configured
                ? '已加密保存在数据库中；留空则保持现有密钥不变'
                : '将使用应用密钥加密后保存在数据库中，不会明文返回'
            }
          >
            <Input.Password
              placeholder={
                config?.github_oauth_config?.client_secret_configured
                  ? '留空保持当前 Client Secret 不变'
                  : '请输入 GitHub OAuth App Client Secret'
              }
              autoComplete="new-password"
            />
          </Form.Item>

          <Form.Item
            name="redirect_uri"
            label="自定义回调地址（可选）"
            extra={`留空默认使用 ${window.location.origin}/auth/github/callback，请确保与 GitHub OAuth App 的 Authorization callback URL 一致`}
          >
            <Input
              placeholder={`${window.location.origin}/auth/github/callback`}
              autoCapitalize="none"
              spellCheck={false}
            />
          </Form.Item>

          <Form.Item
            name="allowed_orgs"
            label="允许登录的 GitHub 组织（可选）"
            extra="留空表示不限制组织，所有 GitHub 用户均可登录；填写后仅允许对应组织成员登录"
          >
            <Select
              mode="tags"
              tokenSeparators={[',', ' ', ';']}
              placeholder="留空不限制，输入组织名（如 vllm-ascend）回车添加"
            />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'space-between' }}>
              <Space>
                {config?.github_oauth_config?.client_secret_configured && (
                  <Popconfirm
                    title="清除 Client Secret"
                    description="清除密钥将同时关闭 GitHub 登录，确认清除？"
                    onConfirm={handleClearGitHubOAuthSecret}
                    okText="确认清除"
                    cancelText="取消"
                  >
                    <Button danger size="small" loading={updateGitHubOAuthMutation.isPending}>
                      清除 Secret
                    </Button>
                  </Popconfirm>
                )}
              </Space>
              <Space>
                <Button
                  onClick={() => {
                    setIsGitHubOAuthModalOpen(false)
                    gitHubOAuthForm.resetFields()
                  }}
                >
                  取消
                </Button>
                <Button
                  type="primary"
                  htmlType="submit"
                  loading={updateGitHubOAuthMutation.isPending}
                >
                  保存配置
                </Button>
              </Space>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* GitHub 配置编辑弹窗 */}
      <Modal
        title="编辑 GitHub 配置"
        open={isGitHubConfigModalOpen}
        onCancel={() => {
          setIsGitHubConfigModalOpen(false)
          gitHubConfigForm.resetFields()
        }}
        footer={null}
        width={500}
      >
          <Form
            form={gitHubConfigForm}
            layout="vertical"
            onFinish={handleAddGitHubToken}
          >
            <Alert
              type={config?.github_config?.token_configured ? 'success' : 'warning'}
              showIcon
              message={config?.github_config?.token_configured
                ? `当前 Token 池已配置 ${config?.github_config?.token_pool?.length ?? 0} 个 Token`
                : '当前未配置 GitHub Token'}
              description="Token 加密存储，页面只展示脱敏片段；已有 Token 无法编辑，只能删除后重新添加。"
              style={{ marginBottom: 16 }}
            />
            <Form.Item label="Token 池">
              <Space direction="vertical" style={{ width: '100%' }}>
                {(config?.github_config?.token_pool ?? []).length === 0 ? (
                  <Text type="secondary">暂无 Token</Text>
                ) : (
                  (config?.github_config?.token_pool ?? []).map(item => (
                    <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 10px' }}>
                      <Space direction="vertical" size={0}>
                        <Text strong>{item.masked}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {item.source === 'existing' ? '系统已有配置' : '手动添加'}
                          {item.created_at ? ` · ${formatTimezone(item.created_at, 'YYYY-MM-DD HH:mm')}` : ''}
                        </Text>
                      </Space>
                      <Popconfirm
                        title="删除 Token"
                        description="删除后不可恢复，确认删除？"
                        onConfirm={() => handleDeleteGitHubToken(item.id)}
                        okText="删除"
                        cancelText="取消"
                      >
                        <Button danger size="small" loading={deleteGitHubTokenMutation.isPending}>
                          删除
                        </Button>
                      </Popconfirm>
                    </div>
                  ))
                )}
              </Space>
            </Form.Item>
            <Form.Item
              name="github_token"
              label="新增 GitHub Token"
              rules={[
                { required: false },
                {
                  validator: (_, value) => {
                    if (value && value.trim() && value.trim().length < 10) {
                      return Promise.reject(new Error('GitHub Token 长度至少 10 个字符'))
                    }
                    return Promise.resolve()
                  },
                },
              ]}
              extra="新增 Token 只加入池中，不会覆盖已有 Token；重复 Token 会被拒绝。"
            >
              <Input.Password placeholder="请输入要加入 Token 池的 GitHub Token" />
            </Form.Item>

            <Form.Item className="sysconf-modal-footer">
              <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
                <Button onClick={() => {
                  setIsGitHubConfigModalOpen(false)
                  gitHubConfigForm.resetFields()
                }}>
                  关闭
                </Button>
                <Button type="primary" htmlType="submit" loading={addGitHubTokenMutation.isPending}>
                  添加 Token
                </Button>
              </Space>
            </Form.Item>
          </Form>
      </Modal>

      {/* ========== 同步配置相关弹窗 ========== */}

      {/* 缓存目录配置弹窗 */}
      <Modal
        title="编辑缓存目录配置"
        open={isCacheDirModalOpen}
        onCancel={() => {
          setIsCacheDirModalOpen(false)
          cacheDirForm.resetFields()
        }}
        footer={null}
        width={500}
      >
        <Form
          form={cacheDirForm}
          layout="vertical"
          onFinish={(values) => {
            if (values.github_cache_dir !== undefined) {
              handleUpdateCacheDir(values)
            }
            if (values.project_dashboard_cache_interval_minutes !== undefined) {
              handleUpdateCacheInterval(values)
            }
          }}
        >
          <Form.Item
            name="github_cache_dir"
            label="GitHub 缓存目录"
            extra="GitHub 本地缓存目录路径，留空使用默认值（data/repos/），例如：/mnt/data/github-cache"
          >
            <Input placeholder="留空使用默认值，例如：/mnt/data/github-cache" />
          </Form.Item>

          <Form.Item
            name="project_dashboard_cache_interval_minutes"
            label="缓存更新间隔（分钟）"
            rules={[{ required: true, message: '请输入缓存更新间隔' }]}
            extra="Git 仓库缓存固定每天更新一次；失败分析直接使用本地快照"
          >
            <InputNumber min={1440} max={1440} disabled style={{ width: '100%' }} />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsCacheDirModalOpen(false)
                cacheDirForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit">
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* CI 同步配置编辑弹窗 */}
      <Modal
        title="编辑同步配置"
        open={isSyncConfigModalOpen}
        onCancel={() => {
          setIsSyncConfigModalOpen(false)
          syncConfigForm.resetFields()
        }}
        footer={null}
        width={500}
      >
        <Form
          form={syncConfigForm}
          layout="vertical"
          onFinish={handleUpdateCISyncConfig}
        >
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="ci_sync_interval_minutes"
                label="同步间隔（分钟）"
                rules={[{ required: true, message: '请输入同步间隔' }]}
              >
                <InputNumber min={1} max={1440} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="ci_sync_days_back"
                label="同步天数范围"
                rules={[{ required: true, message: '请输入同步天数' }]}
              >
                <InputNumber min={1} max={30} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="ci_sync_max_runs_per_workflow"
                label="每个 Workflow 最多采集记录数"
                rules={[{ required: true, message: '请输入最大记录数' }]}
              >
                <InputNumber min={10} max={1000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="data_retention_days"
                label="数据保留天数"
                rules={[{ required: true, message: '请输入保留天数' }]}
              >
                <InputNumber min={7} max={365} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="ci_sync_force_full_refresh"
            label="刷新模式"
            valuePropName="checked"
          >
            <Switch checkedChildren="全量覆盖" unCheckedChildren="增量刷新" />
          </Form.Item>

          <Form.Item
            name="ci_auto_failure_analysis_enabled"
            label="同步后自动失败分析"
            valuePropName="checked"
            extra="关闭后，同步仍会采集和展示失败任务，但不会自动排队 AI 分析；手动分析不受影响。"
          >
            <Switch checkedChildren="开启" unCheckedChildren="关闭" />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsSyncConfigModalOpen(false)
                syncConfigForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateCISyncMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* CI 手动同步弹窗 */}
      <Modal
        title="手动同步 CI 数据"
        open={isSyncModalOpen}
        onCancel={() => {
          setIsSyncModalOpen(false)
          syncConfigForm.resetFields()
          setElapsedTime(0)
        }}
        footer={null}
        width={500}
      >
        <Form
          form={syncConfigForm}
          layout="vertical"
          onFinish={handleTriggerCISync}
        >
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="days_back"
                label="采集天数范围"
                rules={[{ required: true, message: '请输入天数' }]}
              >
                <InputNumber min={1} max={30} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="max_runs_per_workflow"
                label="每个 Workflow 最多采集记录数"
                rules={[{ required: true, message: '请输入最大记录数' }]}
              >
                <InputNumber min={10} max={1000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="force_full_refresh"
            label="同步模式"
            valuePropName="checked"
          >
            <Switch checkedChildren="强制全量覆盖" unCheckedChildren="增量刷新" />
          </Form.Item>

          {isSyncing && (
            <Alert
              message="同步进行中..."
              description={
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  <Progress percent={progress?.progress_percentage || 0} />
                  <Text>已用时间：{elapsedTime} 秒</Text>
                  <Text>已采集：{progress?.total_collected || 0} 条记录</Text>
                </Space>
              }
              type="info"
              showIcon
              style={{ marginTop: 16 }}
            />
          )}

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsSyncModalOpen(false)
                syncConfigForm.resetFields()
                setElapsedTime(0)
              }} disabled={isSyncing}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={isSyncing}>
                开始同步
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* 模型同步配置编辑弹窗 */}
      <Modal
        title={editingModelSyncConfig ? '编辑模型同步配置' : '创建模型同步配置'}
        open={isModelSyncModalVisible}
        onCancel={() => {
          setIsModelSyncModalVisible(false)
          modelSyncForm.resetFields()
          setEditingModelSyncConfig(null)
        }}
        footer={null}
        width={700}
      >
        <Form
          form={modelSyncForm}
          layout="vertical"
          onFinish={handleModelSyncFinish}
        >
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="workflow_name"
                label="Workflow 名称"
                rules={[{ required: true, message: '请输入 Workflow 名称' }]}
              >
                <Input placeholder="例如：Model-Report-Sync" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="branch"
                label="分支"
                rules={[{ required: true, message: '请输入分支名称' }]}
              >
                <Input placeholder="main" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="workflow_file"
                label="Workflow 文件"
                rules={[{ required: true, message: '请输入 Workflow 文件' }]}
                tooltip="GitHub workflow 文件路径"
              >
                <Input placeholder="例如：sync_model_report.yaml" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="artifacts_pattern"
                label="Artifacts 匹配模式"
                rules={[{ required: true, message: '请输入 Artifacts 模式' }]}
              >
                <Input placeholder="例如：model-report-*" />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="file_patterns"
            label="文件匹配模式（每行一个）"
            tooltip="匹配报告文件的 glob 模式"
          >
            <Input.TextArea
              rows={4}
              placeholder="*.json&#10;reports/*.json"
            />
          </Form.Item>

          <Form.Item
            name="enabled"
            label="启用状态"
            initialValue={true}
            valuePropName="checked"
          >
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsModelSyncModalVisible(false)
                modelSyncForm.resetFields()
                setEditingModelSyncConfig(null)
              }}>
                取消
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={createModelSyncMutation.isPending || updateModelSyncMutation.isPending}
              >
                {editingModelSyncConfig ? '更新' : '创建'}
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* 模型全局同步配置弹窗 */}
      <Modal
        title="编辑模型同步全局配置"
        open={isGlobalModelSyncConfigModalOpen}
        onCancel={() => {
          setIsGlobalModelSyncConfigModalOpen(false)
          globalModelSyncConfigForm.resetFields()
        }}
        footer={null}
        width={500}
      >
        <Form
          form={globalModelSyncConfigForm}
          layout="vertical"
          onFinish={handleUpdateGlobalModelSyncConfig}
        >
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="model_sync_interval_minutes"
                label="同步间隔（分钟）"
                rules={[{ required: true, message: '请输入同步间隔' }]}
              >
                <InputNumber min={1} max={1440} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="model_sync_days_back"
                label="同步天数范围"
                rules={[{ required: true, message: '请输入同步天数' }]}
              >
                <InputNumber min={1} max={30} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item className="sysconf-modal-footer">
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button onClick={() => {
                setIsGlobalModelSyncConfigModalOpen(false)
                globalModelSyncConfigForm.resetFields()
              }}>
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={updateGlobalModelSyncMutation.isPending}>
                保存
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default SystemConfig
