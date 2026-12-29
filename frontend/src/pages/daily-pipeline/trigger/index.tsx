import { usePermissions } from '../../../hooks/usePermissions'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, ConfigProvider, Form, Input, Modal, Space, Spin, Typography, message } from 'antd'
import { isAxiosError } from 'axios'
import { ApiOutlined, PlayCircleOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import { useDailyCases, useDailyRecommendedCases, useDailySchedulePreview, useDailyTriggerConfig, useSaveDailyTriggerConfig, useSyncDailyTriggerWorkflow, useTestDailyTriggerConnection, useTriggerDailyPipeline } from '../../../hooks/useDailyPipeline'
import type { ManualTriggerDailyInput } from '../../../services/dailyPipeline'
import type { DailyTriggerConfigInput } from '../../../types/dailyPipeline'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import CronExpressionInput from './CronExpressionInput'
import DailyTriggerPreview from './DailyTriggerPreview'
import DailyTriggerHistory from './DailyTriggerHistory'
import DailyWorkflowFields from './DailyWorkflowFields'
import './Trigger.css'

function DailyTriggerSettings({ active, canEdit }: { active: boolean; canEdit: boolean }) {
  const can = usePermissions()
  const canSeeCases = can('daily.case.read')
  const canSetToken = can('daily.config.credential')
  const canTrigger = can('daily.config.trigger')
  const { data, isFetching, isError, error, refetch } = useDailyTriggerConfig(active)
  const casesQuery = useDailyCases(true, { enabled: active && canSeeCases, staleTime: 0 })
  useDailyQueryError(casesQuery, 'Daily 用例加载失败', active && canSeeCases)
  const recommendationPreview = useDailyRecommendedCases(active && canSeeCases && canTrigger)
  const saveConfig = useSaveDailyTriggerConfig()
  const testConnection = useTestDailyTriggerConnection()
  const syncWorkflow = useSyncDailyTriggerWorkflow()
  const triggerPipeline = useTriggerDailyPipeline()
  const [form] = Form.useForm<DailyTriggerConfigInput>()
  const dirtyRef = useRef(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [triggerConfirmOpen, setTriggerConfirmOpen] = useState(false)
  const [includeInRecommendation, setIncludeInRecommendation] = useState(true)
  const [consumeRecommendedCases, setConsumeRecommendedCases] = useState(false)
  const [consumeTouched, setConsumeTouched] = useState(false)
  const draftCron = Form.useWatch('cron', form) as string | undefined
  const preview = useDailySchedulePreview(draftCron, active)
  const hasCron = Boolean(draftCron?.trim())
  const previewError = hasCron && preview.isError
    ? isAxiosError<{ detail?: string }>(preview.error)
      ? preview.error.response?.data?.detail || '执行时间预览失败，请重试'
      : '执行时间预览失败，请重试'
    : undefined
  useEffect(() => {
    if (!dirtyRef.current) {
      form.setFieldsValue({ cron: data?.cron ?? '' })
    }
  }, [data?.cron, form])
  useEffect(() => {
    if (!dirtyRef.current) {
      form.setFieldValue('workflowInputs', data?.workflow?.values ?? {})
    }
  }, [data?.workflow, form])
  const handleSyncWorkflow = async () => {
    try {
      const synced = await syncWorkflow.mutateAsync()
      if (dirtyRef.current) {
        const currentInputs = form.getFieldValue('workflowInputs') ?? {}
        form.setFieldValue('workflowInputs', {
          ...(synced?.workflow?.values ?? {}),
          ...currentInputs,
        })
      } else {
        form.setFieldValue('workflowInputs', synced?.workflow?.values ?? {})
      }
      void message.success('Workflow 参数已同步')
    } catch (error) {
      const detail = isAxiosError(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : 'Workflow 同步失败，请重试')
    }
  }
  const handleTestConnection = async () => {
    try {
      await form.validateFields(['githubToken'])
    } catch {
      return
    }
    try {
      const token = canSetToken ? form.getFieldValue('githubToken')?.trim() || undefined : undefined
      if (!token && !data?.githubTokenConfigured) {
        form.setFields([{ name: 'githubToken', errors: ['请输入 GitHub Token'] }])
        return
      }
      const result = await testConnection.mutateAsync(token)
      if (result.verified) message.success(result.detail)
      else message.warning(result.detail)
    } catch (error) {
      message.error(isAxiosError<{ detail?: string }>(error)
        ? error.response?.data?.detail || '连通性测试失败，请重试' : '连通性测试失败，请重试')
    }
  }
  const refresh = useDailyRefreshFeedback(async () => {
    const [refreshed] = await Promise.all([
      refetch(),
      canSeeCases ? casesQuery.refetch() : undefined,
      canSeeCases && canTrigger ? recommendationPreview.refetch() : undefined,
    ])
    if (refreshed.isError) {
      void message.error('刷新失败，请稍后重试')
      return
    }
    dirtyRef.current = false
    form.setFieldsValue({ cron: refreshed.data?.cron ?? '', githubToken: '' })
    form.setFieldValue('workflowInputs', refreshed.data?.workflow?.values ?? {})
    if (refreshed.data?.cron && refreshed.data.cron === draftCron?.trim().replace(/\s+/g, ' ')) {
      await preview.refetch()
    }
  })
  const loading = active && (isFetching || casesQuery.isFetching || refresh.pending || saveConfig.isPending || syncWorkflow.isPending)
  const triggerDisabled = !canTrigger || !active || loading || (isError && !data) || saveConfig.isPending || testConnection.isPending || triggerPipeline.isPending
  const saveDisabled = !canEdit || (isError && !data) || triggerPipeline.isPending || testConnection.isPending || (hasCron && (preview.isPending || preview.isError))
  const controls = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (controls.current) controls.current.inert = !active || loading
  }, [active, loading])
  const handleSave = async ({ cron, githubToken, workflowInputs }: DailyTriggerConfigInput) => {
    if (saveDisabled) return
    try {
      const saved = await saveConfig.mutateAsync({
        cron: cron?.trim() ?? '',
        ...(data?.workflow ? { workflowInputs } : {}),
        ...(canSetToken && githubToken?.trim() ? { githubToken: githubToken.trim() } : {}),
      })
      dirtyRef.current = false
      form.setFieldsValue({ cron: saved.cron ?? '', githubToken: '' })
      form.setFieldValue('workflowInputs', saved.workflow?.values ?? {})
      message.success('配置已保存')
    } catch (error) {
      message.error(isAxiosError<{ detail?: string }>(error)
        ? error.response?.data?.detail || '保存失败，请重试' : '保存失败，请重试')
    }
  }
  const recData = recommendationPreview.data
  const recLocked = Boolean(recData?.analysisLocked)
  const recAnalyzing = recData?.status === 'queued' || recData?.status === 'running'
  const readyRecommendedCount = recData?.status === 'completed' ? (recData.cases?.length ?? 0) : 0
  const consumeDisabled = recLocked || recAnalyzing || (canSeeCases && !recommendationPreview.isError && readyRecommendedCount === 0)
  const effectiveConsumeRecommended = consumeDisabled ? false : consumeRecommendedCases

  useEffect(() => {
    if (!triggerConfirmOpen || consumeTouched) return
    setConsumeRecommendedCases(!recLocked && !recAnalyzing && readyRecommendedCount > 0)
  }, [triggerConfirmOpen, consumeTouched, recLocked, recAnalyzing, readyRecommendedCount])

  const openTriggerConfirm = () => {
    setIncludeInRecommendation(true)
    setConsumeTouched(false)
    setConsumeRecommendedCases(!recLocked && !recAnalyzing && readyRecommendedCount > 0)
    setTriggerConfirmOpen(true)
    if (canSeeCases && canTrigger) {
      void recommendationPreview.refetch()
    }
  }

  const handleTrigger = async (input: ManualTriggerDailyInput) => {
    if (triggerDisabled) return
    setTriggerConfirmOpen(false)
    try {
      const result = await triggerPipeline.mutateAsync(input)
      if (result.result === '触发成功') message.success('触发成功')
      else message.error(result.logs[result.logs.length - 1]?.message || '触发失败')
    } catch (error) {
      message.error(isAxiosError<{ detail?: string }>(error)
        ? error.response?.data?.detail || '触发失败，请重试' : '触发失败，请重试')
    }
  }
  const configErrorMessage = isAxiosError<{ detail?: string }>(error)
    ? error.response?.data?.detail || '请重试加载流水线触发配置'
    : '请重试加载流水线触发配置'
  return (
    <>
      <div className="daily-trigger-settings" aria-busy={loading}>
        <div ref={controls}>
          {isError && (
            <Alert
              type="error"
              showIcon
              message="流水线触发配置加载失败"
              description={configErrorMessage}
              action={
                <Button size="small" onClick={() => void refetch()}>
                  重试
                </Button>
              }
              style={{ marginBottom: 16 }}
            />
          )}
          <Form<DailyTriggerConfigInput>
            id="daily-trigger-config"
            form={form}
            className="daily-case-config-form daily-trigger-form"
            layout="horizontal"
            labelCol={{ flex: '112px' }}
            wrapperCol={{ flex: 'auto' }}
            labelAlign="left"
            labelWrap
            requiredMark={false}
            colon
            disabled={!canEdit || (isError && !data) || saveConfig.isPending || testConnection.isPending || triggerPipeline.isPending}
            onValuesChange={() => { dirtyRef.current = true }}
            onFinish={handleSave}
          >
            {canSetToken ? <Form.Item
              name="githubToken"
              label="GitHub Token"
              rules={[{ required: hasCron && !data?.githubTokenConfigured, whitespace: true, message: '请输入 GitHub Token' }]}
            >
              <Input.Password
                autoComplete="new-password"
                placeholder={data?.githubTokenConfigured ? '••••••••••••••••' : '请输入 GitHub Token'}
                maxLength={4096}
              />
            </Form.Item> : <Form.Item label="GitHub Token">
              {data?.githubTokenConfigured ? '已配置' : '未配置，请联系超级管理员'}
            </Form.Item>}
            <Form.Item
              name="cron"
              label="Cron 表达式"
              validateStatus={previewError ? 'error' : undefined}
              help={previewError ? <span role="alert">{previewError}</span> : undefined}
              extra={hasCron && !preview.isError && preview.data ? (
                <div className="daily-trigger-cron-time" aria-live="polite">
                  {preview.data.executionTimes.map((time) => <span key={time}>{time}</span>)}
                  <span>（北京时间）</span>
                </div>
              ) : undefined}
            >
              <CronExpressionInput allowClear placeholder="留空并保存可取消定时触发" maxLength={120} />
            </Form.Item>
            <DailyWorkflowFields workflow={data?.workflow} canEdit={can('daily.config.sync')} syncing={syncWorkflow.isPending} onSync={() => void handleSyncWorkflow()} />
          </Form>
          {canTrigger && <div className="daily-cases-actions daily-trigger-manual-action">
            <Button
              color="orange"
              variant="solid"
              icon={<PlayCircleOutlined />}
              loading={triggerPipeline.isPending}
              disabled={triggerDisabled}
              onClick={openTriggerConfirm}
            >手动触发</Button>
          </div>}
          <div className="daily-trigger-history-entry">
            <Button type="link" className="daily-trigger-history-link" onClick={() => setHistoryOpen(true)}>查看历史记录</Button>
          </div>
          {canSeeCases && <DailyTriggerPreview cases={casesQuery.data ?? []} />}
          <Space className="daily-cases-actions daily-trigger-actions">
            {canEdit && <Button
              type="primary"
              htmlType="submit"
              form="daily-trigger-config"
              icon={<SaveOutlined />}
              loading={saveConfig.isPending}
              disabled={saveDisabled}
            >保存</Button>}
            <Button
              className="daily-trigger-refresh"
              icon={<ReloadOutlined />}
              disabled={saveConfig.isPending || testConnection.isPending || triggerPipeline.isPending}
              loading={refresh.pending}
              onClick={() => void refresh.run()}
            >刷新</Button>
            {can('daily.config.test') && <Button
              className="daily-trigger-test"
              icon={<ApiOutlined />}
              loading={testConnection.isPending}
              disabled={saveConfig.isPending || triggerPipeline.isPending}
              onClick={() => void handleTestConnection()}
            >连通性测试</Button>}
          </Space>
        </div>
        {active && ((isFetching && !data) || casesQuery.isLoading) && <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载流水线配置">
          <Spin />
        </div>}
      </div>
      <ConfigProvider wave={{ disabled: true }}>
        <Modal
          title="手动触发 Daily"
          open={triggerConfirmOpen}
          onCancel={() => setTriggerConfirmOpen(false)}
          transitionName=""
          maskTransitionName=""
          footer={
            <Space className="daily-cases-actions" size={8}>
              <Button size="small" onClick={() => setTriggerConfirmOpen(false)}>取消</Button>
              <Button
                size="small"
                type="primary"
                disabled={triggerDisabled}
                onClick={() => void handleTrigger({
                  includeInRecommendation,
                  consumeRecommendedCases: effectiveConsumeRecommended,
                })}
              >
                确认触发
              </Button>
            </Space>
          }
        >
          <div className="daily-trigger-confirm-options">
            <div className="daily-trigger-confirm-option">
              <Checkbox
                checked={includeInRecommendation}
                onChange={(event) => setIncludeInRecommendation(event.target.checked)}
              >
                加入推荐系统
              </Checkbox>
              <Typography.Text type="secondary" className="daily-trigger-confirm-hint">
                本次触发结果将参与源码推荐 SHA 计算
              </Typography.Text>
            </div>
            <div className="daily-trigger-confirm-option">
              <Checkbox
                checked={effectiveConsumeRecommended}
                disabled={consumeDisabled}
                onChange={(event) => {
                  setConsumeTouched(true)
                  setConsumeRecommendedCases(event.target.checked)
                }}
              >
                消费 Agent 推荐用例
              </Checkbox>
              <Typography.Text
                type={recLocked || recAnalyzing ? 'warning' : 'secondary'}
                className="daily-trigger-confirm-hint"
              >
                {recLocked
                  ? '定时 Daily 已锁定本轮推荐批次，当前不可消费'
                  : recAnalyzing
                    ? 'Agent 推荐用例正在分析中，请等待分析完成后再消费'
                    : canSeeCases && recommendationPreview.isLoading && !recData
                      ? '正在检查当前推荐用例状态…'
                      : canSeeCases && !recommendationPreview.isError && readyRecommendedCount > 0
                        ? `当前有 ${readyRecommendedCount} 条待消费的推荐用例，触发成功后将一并下发并清空本轮推荐`
                        : canSeeCases && !recommendationPreview.isError
                          ? '当前暂无待消费的推荐用例'
                          : '如存在已完成的 Agent 推荐批次，触发成功后将一并下发并消费'}
              </Typography.Text>
            </div>
          </div>
        </Modal>
      </ConfigProvider>
      <DailyTriggerHistory open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  )
}

export default DailyTriggerSettings
