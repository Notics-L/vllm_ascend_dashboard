import React, { useState } from 'react'
import { Alert, App, Button, Form, Input, Modal } from 'antd'
import { CopyOutlined, KeyOutlined } from '@ant-design/icons'
import { resetUserPassword } from '../services/users'
import { responseErrorText } from '../utils/requestError'
import { evaluatePasswordStrength, generateStrongPassword } from '../pages/userManagementUtils'
import './Modal.css'
import '../pages/UserManagement.css'

interface ResetPasswordModalProps {
  open: boolean
  userId: number | null
  username: string
  onClose: () => void
  onSuccess?: () => void
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fallback below
    }
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

const ResetPasswordModal: React.FC<ResetPasswordModalProps> = ({
  open,
  userId,
  username,
  onClose,
  onSuccess,
}) => {
  const { message } = App.useApp()
  const [form] = Form.useForm<{ new_password: string; confirm_password: string }>()
  const [loading, setLoading] = useState(false)
  const watchedPassword = Form.useWatch('new_password', form) ?? ''
  const strength = evaluatePasswordStrength(watchedPassword)

  const handleGenerate = () => {
    const pwd = generateStrongPassword(14)
    form.setFieldsValue({
      new_password: pwd,
      confirm_password: pwd,
    })
    void form.validateFields(['new_password', 'confirm_password']).catch(() => undefined)
    message.success('已生成 14 位强密码并自动填入')
  }

  const handleCopy = async () => {
    if (!watchedPassword) return
    const ok = await copyText(watchedPassword)
    if (ok) {
      message.success('密码已复制到剪贴板')
    } else {
      message.warning('剪贴板不可用，请手动复制密码')
    }
  }

  const handleSubmit = async (values: { new_password: string; confirm_password: string }) => {
    if (!userId) return

    setLoading(true)
    try {
      await resetUserPassword(userId, values.new_password)
      message.success(`成员 ${username} 的密码已重置`)
      form.resetFields()
      onSuccess?.()
      onClose()
    } catch (error) {
      message.error(responseErrorText(error) || '重置密码失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={`重置密码 — ${username}`}
      open={open}
      onCancel={() => {
        if (!loading) onClose()
      }}
      onOk={() => form.submit()}
      afterClose={() => form.resetFields()}
      confirmLoading={loading}
      maskClosable={!loading}
      closable={!loading}
      keyboard={!loading}
      destroyOnHidden
      okText="确认重置"
      cancelText="取消"
      width={480}
      className="stripe-modal"
    >
      <Alert
        type="info"
        showIcon
        className="um-modal-notice"
        message="重置后请通过安全渠道告知成员，并建议其登录后立即修改密码。"
      />

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        autoComplete="off"
        requiredMark="optional"
      >
        <Form.Item
          label={
            <div className="um-field-label-row">
              <span>新密码</span>
              <span className="um-field-label-actions">
                <Button
                  type="link"
                  size="small"
                  icon={<KeyOutlined />}
                  onClick={handleGenerate}
                  disabled={loading}
                >
                  生成强密码
                </Button>
                <Button
                  type="link"
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => void handleCopy()}
                  disabled={!watchedPassword}
                >
                  复制密码
                </Button>
              </span>
            </div>
          }
          name="new_password"
          rules={[
            { required: true, message: '请输入新密码' },
            { min: 6, message: '密码长度至少为 6 位' },
            { max: 128, message: '密码长度不能超过 128 位' },
          ]}
        >
          <Input.Password
            placeholder="请输入至少 6 位新密码"
            autoComplete="new-password"
          />
        </Form.Item>

        {watchedPassword.length > 0 && (
          <div className="um-strength" aria-live="polite">
            <div className="um-strength__bars" aria-hidden="true">
              {[1, 2, 3, 4].map((step) => (
                <span
                  key={step}
                  className={`um-strength__segment${
                    step <= strength.score ? ` is-active is-${strength.tone}` : ''
                  }`}
                />
              ))}
            </div>
            <div className="um-strength__meta">
              <span className={`um-strength__label um-strength__label--${strength.tone}`}>
                密码强度：{strength.label}
              </span>
              <span className="um-strength__hint">{strength.hint}</span>
            </div>
          </div>
        )}

        <Form.Item
          label="确认新密码"
          name="confirm_password"
          dependencies={['new_password']}
          style={{ marginTop: watchedPassword.length > 0 ? 16 : 0, marginBottom: 0 }}
          rules={[
            { required: true, message: '请再次输入新密码' },
            ({ getFieldValue }) => ({
              validator(_, value) {
                if (!value || getFieldValue('new_password') === value) {
                  return Promise.resolve()
                }
                return Promise.reject(new Error('两次输入的新密码不一致'))
              },
            }),
          ]}
        >
          <Input.Password
            placeholder="请再次输入新密码"
            autoComplete="new-password"
          />
        </Form.Item>
      </Form>
    </Modal>
  )
}

export default ResetPasswordModal
