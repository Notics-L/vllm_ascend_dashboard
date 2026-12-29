import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import { EditOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons'
import api from '../services/api'
import { getQuickActionLoadError } from '../services/workflowActions'

export type ParamOption = { value: string | number | boolean; label: string }

export type FunctionParam = {
  name: string
  label: string
  type: 'string' | 'text' | 'integer' | 'number' | 'boolean' | 'select'
  required: boolean
  default?: string | number | boolean
  placeholder?: string
  help?: string
  options?: ParamOption[]
}

export type QuickFunctionItem = {
  id: number
  name: string
  enabled: boolean
  cron: string | null
  updated_by: string
  updated_at: string
  description: string | null
  params: FunctionParam[]
  params_error?: string
}

export function buildParamInitialValues(params: FunctionParam[]): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const param of params) {
    if (param.default !== undefined) {
      values[param.name] = param.default
    } else if (param.type === 'boolean') {
      values[param.name] = false
    }
  }
  return values
}

export function ParamFormFields({ params, namePrefix }: { params: FunctionParam[]; namePrefix?: string }) {
  return (
    <>
      {params.map((param) => {
        const rules = param.required
          ? param.type === 'string' || param.type === 'text'
            ? [{ required: true, whitespace: true, message: `请填写${param.label}` }]
            : param.type === 'integer' || param.type === 'number'
              ? [{ required: true, type: 'number' as const, message: `请填写${param.label}` }]
              : [{ required: true, message: `请选择${param.label}` }]
          : undefined

        if (param.type === 'boolean') {
          return (
            <Form.Item
              key={param.name}
              name={param.name}
              label={param.label}
              valuePropName="checked"
              extra={param.help}
            >
              <Switch size="small" />
            </Form.Item>
          )
        }

        if (param.type === 'select') {
          return (
            <Form.Item
              key={param.name}
              name={param.name}
              label={param.label}
              rules={rules}
              extra={param.help}
            >
              <Select
                allowClear={!param.required}
                placeholder={param.placeholder ?? `请选择${param.label}`}
                options={(param.options ?? []).map((opt) => ({
                  value: opt.value as string | number,
                  label: opt.label,
                }))}
              />
            </Form.Item>
          )
        }

        if (param.type === 'integer' || param.type === 'number') {
          return (
            <Form.Item
              key={param.name}
              name={param.name}
              label={param.label}
              rules={rules}
              extra={param.help}
            >
              <InputNumber
                style={{ width: '100%' }}
                precision={param.type === 'integer' ? 0 : undefined}
                placeholder={param.placeholder ?? `请输入${param.label}`}
              />
            </Form.Item>
          )
        }

        if (param.type === 'text') {
          return (
            <Form.Item
              key={param.name}
              name={param.name}
              label={param.label}
              rules={rules}
              extra={param.help}
            >
              <Input.TextArea
                rows={3}
                placeholder={param.placeholder ?? `请输入${param.label}`}
              />
            </Form.Item>
          )
        }

        return (
          <Form.Item
            key={param.name}
            name={namePrefix ? [namePrefix, param.name] : param.name}
            label={param.label}
            rules={rules}
            extra={param.help}
          >
            <Input placeholder={param.placeholder ?? `请输入${param.label}`} />
          </Form.Item>
        )
      })}
    </>
  )
}

function QuickCommandCard({
  item,
  allowed,
  submitting,
  onRun,
  onEdit,
}: {
  item: QuickFunctionItem
  allowed: boolean
  submitting: boolean
  onRun: (item: QuickFunctionItem, event: Record<string, unknown>) => void
  onEdit: (id: number) => void
}) {
  const [form] = Form.useForm<Record<string, unknown>>()
  const initialValues = useMemo(() => buildParamInitialValues(item.params), [item.params])
  const hasParams = item.params.length > 0

  return (
    <Card
      size="small"
      className="quick-action-card"
      title={
        <div className="quick-action-card-title">
          <span title={item.name}>{item.name}</span>
          {item.cron && (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              Cron
            </Tag>
          )}
        </div>
      }
      extra={
        allowed && (
          <Tooltip title="编辑函数">
            <Button
              type="text"
              size="small"
              icon={<EditOutlined />}
              aria-label={`编辑 ${item.name}`}
              onClick={() => onEdit(item.id)}
            />
          </Tooltip>
        )
      }
    >
      <div className="quick-action-card-body">
        {item.description && (
          <Typography.Paragraph
            type="secondary"
            className="quick-action-card-desc"
            ellipsis={{ rows: 2, tooltip: item.description }}
          >
            {item.description}
          </Typography.Paragraph>
        )}
        {item.params_error && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="PARAMS 定义有误"
            description={item.params_error}
          />
        )}
        <Form
          name={`quick-action-${item.id}`}
          form={form}
          layout="vertical"
          size="small"
          className="quick-action-card-form"
          initialValues={initialValues}
          onFinish={(values) => onRun(item, values)}
        >
          {hasParams ? (
            <ParamFormFields params={item.params} />
          ) : (
            <Typography.Text type="secondary" className="quick-action-no-params">
              无需填写参数，点击下方按钮即可执行。
            </Typography.Text>
          )}
          <div className="quick-action-card-footer">
            <Space size="small">
              <Button
                type="primary"
                size="small"
                htmlType="submit"
                icon={<PlayCircleOutlined />}
                disabled={!allowed || Boolean(item.params_error)}
                loading={submitting}
              >
                执行
              </Button>
              {hasParams && (
                <Button
                  size="small"
                  htmlType="button"
                  disabled={submitting}
                  onClick={() => form.resetFields()}
                >
                  重置
                </Button>
              )}
            </Space>
            <Typography.Text type="secondary" className="quick-action-meta">
              更新人：{item.updated_by}
            </Typography.Text>
          </div>
        </Form>
      </div>
    </Card>
  )
}

export default function ActionFunctionQuickRun({
  allowed,
  runningId,
  onRun,
  onSwitchToManage,
}: {
  allowed: boolean
  runningId: number | null
  onRun: (item: { id: number; name: string }, event: Record<string, unknown>) => void
  onSwitchToManage: () => void
}) {
  const navigate = useNavigate()
  const [keyword, setKeyword] = useState('')
  const quickQuery = useQuery({
    queryKey: ['action-functions-quick'],
    queryFn: async () => (await api.get<{ items: QuickFunctionItem[] }>('/action-functions/quick')).data.items,
  })

  const filtered = useMemo(() => {
    const items = quickQuery.data ?? []
    const q = keyword.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.description ?? '').toLowerCase().includes(q),
    )
  }, [quickQuery.data, keyword])

  if (quickQuery.isLoading) {
    return (
      <div className="quick-action-state">
        <Spin />
      </div>
    )
  }

  if (quickQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message={getQuickActionLoadError(quickQuery.error)}
        action={
          <Button size="small" loading={quickQuery.isFetching} onClick={() => quickQuery.refetch()}>
            重试
          </Button>
        }
      />
    )
  }

  const total = (quickQuery.data ?? []).length

  return (
    <div className="quick-action-panel">
      <div className="quick-action-toolbar">
        <Input.Search
          allowClear
          size="small"
          placeholder="搜索快捷命令名称或说明"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 260 }}
        />
        <Space size="small">
          {!allowed && (
            <Typography.Text type="secondary">
              无法执行。请联系超级管理员检查函数执行权限和 Actions 专项授权。
            </Typography.Text>
          )}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={quickQuery.isFetching}
            onClick={() => quickQuery.refetch()}
          >
            刷新
          </Button>
        </Space>
      </div>

      {total === 0 ? (
        <div className="quick-action-state">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无快捷执行命令，可在「函数管理」中编辑函数并开启「在快捷执行中显示」"
          >
            <Button type="primary" size="small" onClick={onSwitchToManage}>
              前往函数管理
            </Button>
          </Empty>
        </div>
      ) : filtered.length === 0 ? (
        <div className="quick-action-state">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的快捷命令" />
        </div>
      ) : (
        <div className="quick-action-grid">
          {filtered.map((item) => (
            <QuickCommandCard
              key={item.id}
              item={item}
              allowed={allowed}
              submitting={runningId === item.id}
              onRun={(target, event) => onRun(target, event)}
              onEdit={(id) => navigate(`/workflow-actions/commands/${id}/edit`)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
