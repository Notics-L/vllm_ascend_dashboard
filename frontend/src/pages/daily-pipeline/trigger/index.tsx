import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Alert, Button, ConfigProvider, Form, Input, Modal, Space, Spin, Tooltip, message } from 'antd'
import { isAxiosError } from 'axios'
import { ApiOutlined, PlayCircleOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import { useDailyCases, useDailySchedulePreview, useDailyTriggerConfig, useSaveDailyTriggerConfig, useSyncDailyTriggerWorkflow, useTestDailyTriggerConnection, useTriggerDailyPipeline } from '../../../hooks/useDailyPipeline'
import type { DailyTriggerConfigInput } from '../../../types/dailyPipeline'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import CronExpressionInput from './CronExpressionInput'
import DailyTriggerPreview from './DailyTriggerPreview'
import DailyTriggerHistory from './DailyTriggerHistory'
import DailyWorkflowFields from './DailyWorkflowFields'
import './Trigger.css'

function DailyTriggerSettings({ active, canEdit }: { active: boolean; canEdit: boolean }) {
  const { data, isFetching, isError, error, refetch } = useDailyTriggerConfig(active)
  const casesQuery = useDailyCases(true, { enabled: active, staleTime: 0 })
  useDailyQueryError(casesQuery, 'Daily 用例加载失败', active)
  const saveConfig = useSaveDailyTriggerConfig()
  const testConnection = useTestDailyTriggerConnection()
  const syncWorkflow = useSyncDailyTriggerWorkflow()
  const triggerPipeline = useTriggerDailyPipeline()
  const [form] = Form.useForm<DailyTriggerConfigInput>()
  const dirtyRef = useRef(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [triggerConfirmOpen, setTriggerConfirmOpen] = useState(false)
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
      const token = form.getFieldValue('githubToken')?.trim() || undefined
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
    const [refreshed] = await Promise.all([refetch(), casesQuery.refetch()])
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
  const triggerDisabled = !canEdit || !active || loading || (isError && !data) || saveConfig.isPending || testConnection.isPending || triggerPipeline.isPending
  const saveDisabled = !canEdit || (isError && !data) || triggerPipeline.isPending || testConnection.isPending || (hasCron && (preview.isPending || preview.isError))
  const readOnlyTooltip = !canEdit ? '仅管理员可修改或手动触发' : undefined
  const controls = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (controls.current) controls.current.inert = !active || loading
  }, [active, loading])
  const handleSave = async ({ cron, githubToken, workflowInputs }: DailyTriggerConfigInput) => {
    try {
      const saved = await saveConfig.mutateAsync({
        cron: cron?.trim() ?? '',
        ...(data?.workflow ? { workflowInputs } : {}),
        ...(githubToken?.trim() ? { githubToken: githubToken.trim() } : {}),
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
  const handleTrigger = async (includeInRecommendation: boolean) => {
    if (triggerDisabled) return
    setTriggerConfirmOpen(false)
    try {
      const result = await triggerPipeline.mutateAsync(includeInRecommendation)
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
            <Form.Item
              name="githubToken"
              label="GitHub Token"
              rules={[{ required: hasCron && !data?.githubTokenConfigured, whitespace: true, message: '请输入 GitHub Token' }]}
            >
              <Input.Password
                autoComplete="new-password"
                placeholder={data?.githubTokenConfigured ? '••••••••••••••••' : '请输入 GitHub Token'}
                maxLength={4096}
              />
            </Form.Item>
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
            <DailyWorkflowFields workflow={data?.workflow} canEdit={canEdit} syncing={syncWorkflow.isPending} onSync={() => void handleSyncWorkflow()} />
          </Form>
          <div className="daily-cases-actions daily-trigger-manual-action">
            <Tooltip title={readOnlyTooltip}>
              <span style={{ display: 'inline-block' }}>
                <Button
                  color="orange"
                  variant="solid"
                  icon={<PlayCircleOutlined />}
                  loading={triggerPipeline.isPending}
                  disabled={triggerDisabled}
                  onClick={() => setTriggerConfirmOpen(true)}
                >手动触发</Button>
              </span>
            </Tooltip>
          </div>
          <div className="daily-trigger-history-entry">
            <Button type="link" className="daily-trigger-history-link" onClick={() => setHistoryOpen(true)}>查看历史记录</Button>
          </div>
          <DailyTriggerPreview cases={casesQuery.data ?? []} />
          <Space className="daily-cases-actions daily-trigger-actions">
            <Tooltip title={readOnlyTooltip}>
              <span style={{ display: 'inline-block' }}>
                <Button
                  type="primary"
                  htmlType="submit"
                  form="daily-trigger-config"
                  icon={<SaveOutlined />}
                  loading={saveConfig.isPending}
                  disabled={saveDisabled}
                >保存</Button>
              </span>
            </Tooltip>
            <Button
              className="daily-trigger-refresh"
              icon={<ReloadOutlined />}
              disabled={saveConfig.isPending || testConnection.isPending || triggerPipeline.isPending}
              loading={refresh.pending}
              onClick={() => void refresh.run()}
            >刷新</Button>
            <Button
              className="daily-trigger-test"
              icon={<ApiOutlined />}
              loading={testConnection.isPending}
              disabled={saveConfig.isPending || triggerPipeline.isPending}
              onClick={() => void handleTestConnection()}
            >连通性测试</Button>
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
              <Button size="small" disabled={triggerDisabled} onClick={() => void handleTrigger(false)}>否，仅触发</Button>
              <Button size="small" type="primary" disabled={triggerDisabled} onClick={() => void handleTrigger(true)}>是，加入推荐</Button>
            </Space>
          }
        >
          此次触发是否加入到推荐系统？
        </Modal>
      </ConfigProvider>
      <DailyTriggerHistory open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  )
}

export default DailyTriggerSettings
