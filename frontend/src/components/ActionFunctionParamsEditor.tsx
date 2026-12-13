import { Button, Form, Input, Select, Switch, Typography } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import type { FunctionParam } from './ActionFunctionQuickRun'

export type EditableParamRow = {
  name?: string
  label?: string
  type?: FunctionParam['type']
  required?: boolean
  default?: string
  placeholder?: string
  help?: string
  optionsText?: string
}

const TYPE_OPTIONS: { value: FunctionParam['type']; label: string }[] = [
  { value: 'string', label: '单行文本' },
  { value: 'integer', label: '整数' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '布尔开关' },
  { value: 'select', label: '下拉选择' },
  { value: 'text', label: '多行文本' },
]

export function toEditableParamRows(params?: FunctionParam[]): EditableParamRow[] {
  return (params ?? []).map((param) => ({
    name: param.name,
    label: param.label,
    type: param.type,
    required: param.required,
    default: param.default === undefined ? '' : String(param.default),
    placeholder: param.placeholder ?? '',
    help: param.help ?? '',
    optionsText: (param.options ?? []).map((opt) => String(opt.value)).join(', '),
  }))
}

export function fromEditableParamRows(rows?: EditableParamRow[]): Record<string, unknown>[] {
  return (rows ?? [])
    .filter((row) => row && row.name && row.name.trim())
    .map((row) => {
      const type = row.type ?? 'string'
      const item: Record<string, unknown> = {
        name: row.name!.trim(),
        label: row.label?.trim() || row.name!.trim(),
        type,
        required: Boolean(row.required),
      }
      if (row.placeholder?.trim()) item.placeholder = row.placeholder.trim()
      if (row.help?.trim()) item.help = row.help.trim()
      const rawDefault = row.default?.trim() ?? ''
      if (rawDefault !== '') {
        item.default = rawDefault
      }
      if (type === 'select') {
        item.options = (row.optionsText ?? '')
          .split(/[\r\n,，]+/)
          .map((value) => value.trim())
          .filter(Boolean)
      }
      return item
    })
}

export default function ActionFunctionParamsEditor() {
  return (
    <div className="function-params-section">
      <div className="function-params-header">
        <div>
          <h2>运行参数配置（可选）</h2>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            在此配置的参数会自动生成「快捷执行」卡片表单；执行时既传入 <code>event</code>，也会自动覆盖函数代码中同名的顶层变量（如 <code>RUN_ID</code>、<code>PR_NUMBER</code>）。
          </Typography.Text>
        </div>
      </div>

      <Form.Item
        name="description"
        label="卡片说明"
        style={{ maxWidth: 640, marginBottom: 14 }}
        extra="选填，展示在快捷执行卡片标题下方；留空时自动读取代码顶部的文档字符串。"
      >
        <Input maxLength={500} placeholder="例如：重跑指定 workflow run 中失败的 job" />
      </Form.Item>

      <Form.List name="paramRows">
        {(fields, { add, remove }) => (
          <div className="function-params-list">
            {fields.map(({ key, name }) => (
              <div key={key} className="function-param-row">
                <div className="function-param-row-grid">
                  <Form.Item
                    name={[name, 'name']}
                    label="参数/变量名"
                    rules={[
                      { required: true, whitespace: true, message: '请输入参数名' },
                      {
                        pattern: /^[A-Za-z_][A-Za-z0-9_]*$/,
                        message: '仅支持字母、数字和下划线，且不能以数字开头',
                      },
                    ]}
                  >
                    <Input size="small" placeholder="例如 RUN_ID" />
                  </Form.Item>
                  <Form.Item name={[name, 'label']} label="显示名称">
                    <Input size="small" placeholder="例如 Run ID" />
                  </Form.Item>
                  <Form.Item name={[name, 'type']} label="类型">
                    <Select size="small" options={TYPE_OPTIONS} />
                  </Form.Item>
                  <Form.Item name={[name, 'default']} label="默认值">
                    <Input size="small" placeholder="选填" />
                  </Form.Item>
                  <Form.Item name={[name, 'placeholder']} label="输入提示">
                    <Input size="small" placeholder="选填，例如 48505163662" />
                  </Form.Item>
                  <Form.Item name={[name, 'required']} label="必填" valuePropName="checked">
                    <Switch size="small" />
                  </Form.Item>
                </div>

                <Form.Item
                  noStyle
                  shouldUpdate={(prev, cur) =>
                    prev?.paramRows?.[name]?.type !== cur?.paramRows?.[name]?.type
                  }
                >
                  {({ getFieldValue }) =>
                    getFieldValue(['paramRows', name, 'type']) === 'select' ? (
                      <Form.Item
                        name={[name, 'optionsText']}
                        label="下拉选项（逗号或换行分隔）"
                        rules={[{ required: true, whitespace: true, message: '请填写至少一个选项' }]}
                        style={{ marginTop: 8, marginBottom: 0 }}
                      >
                        <Input size="small" placeholder="例如 ready-precise, ready, ci/skip-e2e" />
                      </Form.Item>
                    ) : null
                  }
                </Form.Item>

                <Button
                  type="text"
                  danger
                  size="small"
                  className="function-param-remove"
                  icon={<DeleteOutlined />}
                  aria-label="删除参数"
                  onClick={() => remove(name)}
                />
              </div>
            ))}
            <div>
              <Button
                type="dashed"
                size="small"
                icon={<PlusOutlined />}
                onClick={() => add({ type: 'string', required: true })}
              >
                添加参数
              </Button>
            </div>
          </div>
        )}
      </Form.List>
    </div>
  )
}
