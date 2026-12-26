import { useEffect, useLayoutEffect, useRef } from 'react'
import { Button, Form, Input, InputNumber, Select, Space, Spin, Switch, message } from 'antd'
import { ApiOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useDailyRefreshFeedback } from '../shared/useDailyRefreshFeedback'
import {
  ANALYSIS_MODEL_QUERY_KEY,
  getAnalysisConfig,
  saveAnalysisConfig,
  testAnalysisConfig,
  type AnalysisConfig,
} from '../../../services/dailyAnalysis'

const defaults = { provider: 'daily-model', api: 'openai-completions', maxTokens: 16384, automatic: false }

export default function AnalysisModel({ active, canEdit }: { active: boolean; canEdit: boolean }) {
  const [form] = Form.useForm<AnalysisConfig>()
  const client = useQueryClient()
  const dirtyRef = useRef(false)
  const query = useQuery({ queryKey: ANALYSIS_MODEL_QUERY_KEY, queryFn: getAnalysisConfig, enabled: active, staleTime: 0, retry: false })
  const refresh = useDailyRefreshFeedback(async () => {
    const res = await query.refetch()
    if (res.data) {
      dirtyRef.current = false
      form.setFieldsValue({ ...defaults, ...res.data, apiKey: '' } as AnalysisConfig)
    }
  })
  useEffect(() => {
    if (query.data && !dirtyRef.current) {
      form.setFieldsValue({ ...defaults, ...query.data, apiKey: '' } as AnalysisConfig)
    }
  }, [form, query.data, query.dataUpdatedAt])
  const mutation = useMutation({ mutationFn: saveAnalysisConfig, onSuccess: data => {
    dirtyRef.current = false
    client.setQueryData(ANALYSIS_MODEL_QUERY_KEY, data)
    form.setFieldsValue({ ...defaults, ...data, apiKey: '' } as AnalysisConfig)
    message.success('分析模型已保存')
  }, onError: error => {
    const detail = isAxiosError(error) && error.response?.data?.detail
    message.error(typeof detail === 'string' ? detail : '分析模型保存失败，请检查配置')
  } })
  const testMutation = useMutation({
    mutationFn: testAnalysisConfig,
    onSuccess: res => {
      if (res.ok) message.success(res.message)
      else message.error(res.message)
    },
    onError: error => {
      const detail = isAxiosError(error) && error.response?.data?.detail
      message.error(typeof detail === 'string' ? detail : '连通测试失败，请检查配置')
    },
  })
  const handleTest = async () => {
    try {
      const values = await form.validateFields()
      testMutation.mutate(values)
    } catch {
      // form validation messages are shown inline
    }
  }
  const busy = active && (query.isFetching || refresh.pending || mutation.isPending)
  const formElement = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (formElement.current) formElement.current.inert = !active || busy
  }, [active, busy])
  return <div className="daily-trigger-settings" aria-busy={busy}>
    <div ref={formElement}>
      <Form form={form} className="daily-case-config-form" layout="horizontal" style={{ maxWidth: 500 }}
        labelCol={{ flex: '180px' }} wrapperCol={{ flex: 'auto' }} labelAlign="left" labelWrap colon
        requiredMark={false} initialValues={defaults}
        disabled={!canEdit || !query.isSuccess}
        onValuesChange={() => { dirtyRef.current = true }}
        onFinish={v => mutation.mutate(v)}>
        <Form.Item name="provider" label="提供方名称" valuePropName="children"><span /></Form.Item>
        <Form.Item name="api" label="接口协议"><Select options={[
          { value: 'openai-completions', label: 'OpenAI Chat Completions' },
          { value: 'anthropic-messages', label: 'Anthropic Messages' },
        ]} /></Form.Item>
        <Form.Item name="baseURL" label="API 地址" rules={[{ required: true, pattern: /^https:\/\//, message: '请输入 HTTPS 接口地址' }]}><Input placeholder="https://…/v1" /></Form.Item>
        <Form.Item name="model" label="模型 ID" rules={[{ required: true }]}><Input /></Form.Item>
        <Form.Item name="apiKey" label="API Key" rules={[{ required: !query.data?.keyConfigured }]}><Input.Password autoComplete="new-password" placeholder={query.data?.keyConfigured ? '已配置，留空保留' : '请输入 API Key'} /></Form.Item>
        <Form.Item name="maxTokens" label="单次最大输出 Token" rules={[{ required: true }]}><InputNumber min={1} max={1048576} precision={0} /></Form.Item>
        <Form.Item name="automatic" valuePropName="checked" label="自动分析"><Switch /></Form.Item>
        <Space className="daily-cases-actions daily-trigger-actions">
          <Button type="primary" icon={<SaveOutlined />} htmlType="submit" loading={mutation.isPending}>保存</Button>
          <Button icon={<ApiOutlined />} loading={testMutation.isPending} onClick={() => void handleTest()}>连通测试</Button>
          <Button className="daily-trigger-refresh" disabled={false} loading={refresh.pending} icon={<ReloadOutlined />} onClick={() => void refresh.run()}>刷新</Button>
        </Space>
        {query.isError && <p role="alert">模型配置读取失败，请刷新重试。</p>}
      </Form>
    </div>
    {active && query.isLoading && <div className="daily-trigger-settings-mask" role="status" aria-label="正在加载分析模型配置">
      <Spin />
    </div>}
  </div>
}
