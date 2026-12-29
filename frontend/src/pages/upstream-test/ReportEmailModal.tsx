import dayjs, { type Dayjs } from 'dayjs'
import { useMutation } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Col,
  DatePicker,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Typography,
  message,
} from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'

import { usePermissions } from '../../hooks/usePermissions'
import { sendUpstreamReportEmail } from '../../services/upstreamTest'

const { Text } = Typography

interface RiskFormValue {
  risk: string
  owner: string
  due_date: Dayjs
}

interface FormValues {
  recipients: string[]
  risks?: RiskFormValue[]
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/**
 * 发送上游测试周报邮件：填写收件人，可选地补充风险（风险 / 责任人 / 计划完成时间），
 * 邮件正文由后端根据最新快照生成。
 */
export default function ReportEmailModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [form] = Form.useForm<FormValues>()
  const can = usePermissions()
  const navigate = useNavigate()

  const mutation = useMutation({
    mutationFn: sendUpstreamReportEmail,
    onSuccess: (res) => {
      if (res.success) {
        message.success(`邮件已发送至 ${res.recipients.join(', ')}`)
        form.resetFields()
        onClose()
      } else {
        message.error(`邮件发送失败：${res.error || '请检查 SMTP 配置'}`)
      }
    },
    onError: (error: unknown) => {
      message.error(`邮件发送失败：${error instanceof Error ? error.message : String(error)}`)
    },
  })

  const handleFinish = (values: FormValues) => {
    const recipients = (values.recipients || []).map((item) => item.trim()).filter(Boolean)
    const risks = (values.risks || []).map((item) => ({
      risk: (item.risk || '').trim(),
      owner: (item.owner || '').trim(),
      due_date: dayjs(item.due_date).format('YYYY-MM-DD'),
    }))
    mutation.mutate({ recipients, risks })
  }

  return (
    <Modal
      title="发送上游测试周报邮件"
      open={open}
      onCancel={onClose}
      onOk={() => form.submit()}
      confirmLoading={mutation.isPending}
      okText="发送"
      width={820}
      destroyOnClose
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="邮件会使用当前最新的上游测试快照生成周报，并通过系统配置的 SMTP 服务真实发送。"
        description={
          <span>
            若发送失败提示「SMTP 未配置」，请先在「管理 → 通知服务」完成配置。
            {can('notify.read') && (
              <Typography.Link onClick={() => navigate('/admin/notifications')}>
                前往通知服务配置
              </Typography.Link>
            )}
          </span>
        }
      />
      <Form form={form} layout="vertical" onFinish={handleFinish}>
        <Form.Item
          name="recipients"
          label="收件人"
          rules={[
            { required: true, message: '请填写至少一个邮箱' },
            {
              validator: async (_rule, value: string[] | undefined) => {
                if (!value || value.length === 0) return
                const invalid = value
                  .map((item) => item.trim())
                  .filter((item) => item && !EMAIL_RE.test(item))
                if (invalid.length > 0) {
                  throw new Error(`邮箱格式不正确：${invalid.join(', ')}`)
                }
              },
            },
          ]}
        >
          <Select
            mode="tags"
            tokenSeparators={[',', ';', ' ']}
            placeholder="输入邮箱后回车，可填写多个"
          />
        </Form.Item>

        <Form.Item label="风险（可选）" style={{ marginBottom: 8 }}>
          <Form.List name="risks">
            {(fields, { add, remove }) => (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {fields.map((field, index) => (
                  <Row key={field.key} gutter={8} align="top">
                    <Col xs={24} md={10}>
                      <Form.Item
                        {...field}
                        name={[field.name, 'risk']}
                        rules={[{ required: true, message: '请填写风险' }]}
                        style={{ marginBottom: 0 }}
                      >
                        <Input.TextArea
                          autoSize={{ minRows: 1, maxRows: 4 }}
                          placeholder={`风险 ${index + 1}`}
                        />
                      </Form.Item>
                    </Col>
                    <Col xs={12} md={5}>
                      <Form.Item
                        {...field}
                        name={[field.name, 'owner']}
                        rules={[{ required: true, message: '请填写责任人' }]}
                        style={{ marginBottom: 0 }}
                      >
                        <Input placeholder="责任人" />
                      </Form.Item>
                    </Col>
                    <Col xs={12} md={7}>
                      <Form.Item
                        {...field}
                        name={[field.name, 'due_date']}
                        rules={[{ required: true, message: '请选择计划完成时间' }]}
                        style={{ marginBottom: 0 }}
                      >
                        <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={2} style={{ textAlign: 'right' }}>
                      <Button
                        danger
                        type="text"
                        icon={<DeleteOutlined />}
                        onClick={() => remove(field.name)}
                        aria-label={`删除风险 ${index + 1}`}
                      />
                    </Col>
                  </Row>
                ))}
                <Button type="dashed" icon={<PlusOutlined />} onClick={() => add()} block>
                  增加风险
                </Button>
                {fields.length === 0 && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    未填写风险时，邮件只包含数据部分，不展示风险列表。
                  </Text>
                )}
              </Space>
            )}
          </Form.List>
        </Form.Item>
      </Form>
    </Modal>
  )
}
