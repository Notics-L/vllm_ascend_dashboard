import { useState } from 'react'
import { Alert, Button, Form, InputNumber, Select, Space, Spin, Table, message } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'
import { useNavigate } from 'react-router-dom'
import { useDailyCaseSelectionConfig, useDailyCaseMutations, useDailyCases } from '../../../hooks/useDailyPipeline'
import type { DailyCaseRecommendationSchedule, NightlyCase } from '../../../types/dailyPipeline'
import NightlyCaseTreeTransfer from './NightlyCaseTreeTransfer'
import DailyCasePage from './DailyCasePage'
import DailyCaseRecommendation from './DailyCaseRecommendation'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import DailyExecutionTimeField from '../shared/DailyExecutionTimeField'
import './DailyCases.css'

interface DailyCaseConfigValues {
  nightlyCaseIds?: string[]
  agentRecommendationEnabled?: boolean
}

interface RecommendationScheduleDraft {
  strategy?: DailyCaseRecommendationSchedule['strategy']
  intervalMinutes?: number | null
  leadMinutes?: number | null
}

function isPositiveMinutes(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function DailyCaseConfig() {
  const navigate = useNavigate()
  const daily = useDailyCases(true)
  const nightly = useDailyCases(false)
  const config = useDailyCaseSelectionConfig()
  const [scheduleDraft, setScheduleDraft] = useState<RecommendationScheduleDraft>({})
  const [limitChanges, setLimitChanges] = useState<Record<string, number | null>>({})
  const isLoading = daily.isLoading || nightly.isLoading || config.isLoading
  const isFetching = daily.isFetching || nightly.isFetching || config.isFetching
  const isError = daily.isError || nightly.isError || config.isError
  const byId = new Map<string, NightlyCase>((nightly.data ?? []).map((item) => [item.id, item]))
  for (const item of daily.data ?? []) {
    byId.set(item.id, item)
  }
  const cases = [...byId.values()]
  const { saveSelection } = useDailyCaseMutations()
  const [form] = Form.useForm<DailyCaseConfigValues>()
  const draftIds: string[] | undefined = Form.useWatch('nightlyCaseIds', form)
  const recommendationEnabled = Form.useWatch('agentRecommendationEnabled', form) ?? config.data?.agentRecommendationEnabled
  const savedSchedule = config.data?.agentRecommendationSchedule
  const strategy = scheduleDraft.strategy ?? savedSchedule?.strategy
  const minutesField = strategy === 'before_daily' ? 'leadMinutes' : 'intervalMinutes'
  const minutes = minutesField in scheduleDraft ? scheduleDraft[minutesField] : savedSchedule?.[minutesField]
  const invalidMinutes = recommendationEnabled && savedSchedule && !isPositiveMinutes(minutes)
  const originalIds = cases.filter((item) => item.dailyCaseId).map((item) => item.id)
  const selectedIds = draftIds ?? originalIds
  const selected = new Set(selectedIds)
  const quotaRows = (config.data?.limits ?? []).map((group) => {
    const fixed = cases.filter((item) => item.hardware === group.hardware && selected.has(item.id)).length
    const maximum = group.key in limitChanges ? limitChanges[group.key] : group.limit
    const invalid = maximum !== null && (!Number.isSafeInteger(maximum) || maximum < fixed)
    return { ...group, fixed, maximum, invalid }
  })
  const addedCount = selectedIds.filter((id) => !originalIds.includes(id)).length
  const removedCount = originalIds.filter((id) => !selectedIds.includes(id)).length
  const returnToCases = () => navigate('/daily-pipeline/cases', { replace: true })

  const { pending: refreshPending, run: handleRefresh } = useDailyRefreshFeedback(async () => {
    const [left, right, settings] = await Promise.all([daily.refetch(), nightly.refetch(), config.refetch()])
    if (left.isSuccess && right.isSuccess && settings.isSuccess) {
      setLimitChanges({})
      setScheduleDraft({})
      form.resetFields()
    } else {
      message.error('刷新失败，请重试')
    }
  })
  const loading = isFetching || refreshPending

  const handleSave = async ({ nightlyCaseIds = originalIds, agentRecommendationEnabled }: DailyCaseConfigValues) => {
    if (loading || isLoading || isError || invalidMinutes) return
    const agentRecommendationSchedule = recommendationEnabled && savedSchedule && Object.keys(scheduleDraft).length
      ? {
          strategy: scheduleDraft.strategy ?? savedSchedule.strategy,
          intervalMinutes: isPositiveMinutes(scheduleDraft.intervalMinutes) ? scheduleDraft.intervalMinutes : savedSchedule.intervalMinutes,
          leadMinutes: isPositiveMinutes(scheduleDraft.leadMinutes) ? scheduleDraft.leadMinutes : savedSchedule.leadMinutes,
        }
      : undefined
    try {
      const result = await saveSelection.mutateAsync({
        nightlyCaseIds, limitChanges, agentRecommendationEnabled, agentRecommendationSchedule,
      })
      setLimitChanges({})
      setScheduleDraft({})
      message.success(result.added || result.removed ? `配置已保存：新增 ${result.added} 条，移出 ${result.removed} 条` : '配置已保存')
      form.resetFields()
    } catch (error) {
      message.error(isAxiosError<{ detail?: string }>(error)
        ? error.response?.data?.detail || '保存失败，请重试'
        : '保存失败，请重试')
      const [left, right] = await Promise.all([daily.refetch(), nightly.refetch()])
      if (left.isSuccess && right.isSuccess) {
        const validIds = new Set([...left.data, ...right.data].map((item) => item.id))
        form.setFieldValue('nightlyCaseIds', nightlyCaseIds.filter((id) => validIds.has(id)))
      }
    }
  }

  return (
    <Spin spinning={isLoading} wrapperClassName="daily-case-config-loading">
      <DailyCasePage title="Daily 用例配置" saving={loading || saveSelection.isPending} onBack={returnToCases}>
        <Form<DailyCaseConfigValues>
          form={form}
          className="daily-case-config-form"
          layout="horizontal"
          labelCol={{ flex: '128px' }}
          wrapperCol={{ flex: 'auto' }}
          labelAlign="left"
          colon
          onFinish={handleSave}
          disabled={loading || saveSelection.isPending}
        >
          <Form.Item
            name="nightlyCaseIds"
            label="Daily 用例"
            extra={`已选 ${selectedIds.length} 条，本次新增 ${addedCount} 条、移出 ${removedCount} 条，保存后生效。`}
          >
            <NightlyCaseTreeTransfer
              cases={cases}
              disabled={isError || loading || saveSelection.isPending}
            />
          </Form.Item>
          <Form.Item name="agentRecommendationEnabled" label="Agent 推荐">
            <DailyCaseRecommendation savedValue={config.data?.agentRecommendationEnabled} disabled={isError || loading || saveSelection.isPending} />
          </Form.Item>
          {recommendationEnabled && savedSchedule && <>
            <Form.Item label="检查策略" htmlFor="daily-case-recommendation-strategy">
              <Select
                id="daily-case-recommendation-strategy"
                style={{ width: 220, maxWidth: '100%' }}
                value={strategy}
                options={[
                  { label: '定时间隔', value: 'interval' },
                  { label: 'Daily 触发前检查', value: 'before_daily' },
                ]}
                onChange={(value: DailyCaseRecommendationSchedule['strategy']) => {
                  setScheduleDraft((draft) => ({ ...draft, strategy: value }))
                }}
              />
            </Form.Item>
            <Form.Item
              label={strategy === 'before_daily' ? '提前时间' : '检查间隔'}
              htmlFor="daily-case-recommendation-minutes"
              validateStatus={invalidMinutes ? 'error' : undefined}
              help={invalidMinutes ? '请输入大于 0 的整数' : undefined}
            >
              <InputNumber
                id="daily-case-recommendation-minutes"
                min={1}
                max={Number.MAX_SAFE_INTEGER}
                addonAfter="分钟"
                style={{ width: 148 }}
                value={minutes}
                onChange={(value) => setScheduleDraft((draft) => ({ ...draft, [minutesField]: value }))}
              />
            </Form.Item>
          </>}
          <Form.Item label="硬件名额上限" extra="同一硬件的所有用例共用上限。留空表示不限，剩余动态名额可按需使用。">
            {config.isError ? <Alert type="error" message="用例配置加载失败，请刷新重试" /> : (
              <Table
                size="small"
                pagination={false}
                rowKey="key"
                dataSource={quotaRows}
                columns={[
                  { title: '硬件类型', dataIndex: 'hardware' },
                  { title: '已选固定用例', dataIndex: 'fixed' },
                  { title: '每轮总上限', render: (_, row) => (
                    <div>
                      <InputNumber
                        aria-label={row.hardware + ' 每轮总上限'}
                        min={0}
                        placeholder="不限"
                        value={row.maximum}
                        status={row.invalid ? 'error' : undefined}
                        onChange={(value) => setLimitChanges((previous) => ({ ...previous, [row.key]: value }))}
                      />
                      {row.invalid && <div className="ant-form-item-explain-error">请输入 ≥ {row.fixed} 的整数</div>}
                    </div>
                  ) },
                  { title: '可用动态名额', render: (_, row) => (
                    row.maximum === null || row.invalid ? '—' : row.maximum - row.fixed
                  ) },
                ]}
              />
            )}
          </Form.Item>
          <DailyExecutionTimeField />
          <Form.Item>
            <Space className="daily-cases-actions" size={8}>
              <Button type="primary" htmlType="submit" loading={saveSelection.isPending} disabled={loading || isLoading || isError || invalidMinutes || quotaRows.some((row) => row.invalid)}>保存</Button>
              <Button icon={<ReloadOutlined />} onClick={handleRefresh} loading={refreshPending} disabled={loading || saveSelection.isPending}>刷新</Button>
            </Space>
          </Form.Item>
        </Form>
      </DailyCasePage>
    </Spin>
  )
}

export default DailyCaseConfig
