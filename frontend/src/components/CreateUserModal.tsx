import React from 'react'
import { Alert, App, Button, Form, Input, Modal, Radio } from 'antd'
import { CopyOutlined, KeyOutlined } from '@ant-design/icons'
import { useCreateUser } from '../hooks/useUsers'
import type { User, UserCreate } from '../services/users'
import { responseErrorText } from '../utils/requestError'
import {
  evaluatePasswordStrength,
  generateStrongPassword,
  ROLE_OPTIONS,
  USERNAME_REGEX,
} from '../pages/userManagementUtils'
import './Modal.css'
import '../pages/UserManagement.css'

interface CreateUserModalProps {
  open: boolean
  canAssignSuperAdmin: boolean
  onClose: () => void
  onCreated?: (user: User) => void
}

interface CreateUserFormValues {
  username: string
  email?: string
  password: string
  role: string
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

const CreateUserModal: React.FC<CreateUserModalProps> = ({
  open,
  canAssignSuperAdmin,
  onClose,
  onCreated,
}) => {
  const { message } = App.useApp()
  const [form] = Form.useForm<CreateUserFormValues>()
  const createMutation = useCreateUser()

  const watchedUsername = Form.useWatch('username', form) ?? ''
  const watchedPassword = Form.useWatch('password', form) ?? ''
  const watchedRole = Form.useWatch('role', form) ?? 'user'
  const strength = evaluatePasswordStrength(watchedPassword)

  const handleGeneratePassword = () => {
    const pwd = generateStrongPassword(14)
    form.setFieldValue('password', pwd)
    void form.validateFields(['password']).catch(() => undefined)
    message.success('已生成 14 位强密码')
  }

  const handleCopyCredentials = async () => {
    if (!watchedPassword) return
    const trimmedUser = watchedUsername.trim()
    const payload = trimmedUser
      ? `用户名：${trimmedUser}\n初始密码：${watchedPassword}`
      : watchedPassword
    const ok = await copyText(payload)
    if (ok) {
      message.success(trimmedUser ? '用户名与初始密码已复制' : '初始密码已复制')
    } else {
      message.warning('剪贴板不可用，请手动复制凭据')
    }
  }

  const handleFinish = (values: CreateUserFormValues) => {
    const trimmedEmail = values.email?.trim()
    const payload: UserCreate = {
      username: values.username.trim(),
      password: values.password,
      role: values.role,
      ...(trimmedEmail ? { email: trimmedEmail } : {}),
    }

    createMutation.mutate(payload, {
      onSuccess: (createdUser) => {
        message.success(`成员 ${createdUser.username} 已创建`)
        form.resetFields()
        onCreated?.(createdUser)
        onClose()
      },
      onError: (error) => {
        message.error(responseErrorText(error) || '创建成员失败')
      },
    })
  }

  const pending = createMutation.isPending

  return (
    <Modal
      title="新建成员"
      open={open}
      onCancel={() => {
        if (!pending) onClose()
      }}
      onOk={() => form.submit()}
      afterClose={() => form.resetFields()}
      confirmLoading={pending}
      maskClosable={!pending}
      closable={!pending}
      keyboard={!pending}
      destroyOnHidden
      okText="创建成员"
      cancelText="取消"
      width={540}
      className="stripe-modal"
    >
      <Form<CreateUserFormValues>
        form={form}
        layout="vertical"
        onFinish={handleFinish}
        initialValues={{ role: 'user' }}
        autoComplete="off"
        requiredMark="optional"
      >
        <Form.Item<CreateUserFormValues>
          label="用户名"
          name="username"
          rules={[
            { required: true, message: '请输入用户名' },
            { min: 3, message: '用户名至少 3 个字符' },
            { max: 50, message: '用户名最多 50 个字符' },
            { pattern: USERNAME_REGEX, message: '仅支持字母、数字、下划线和短横线' },
          ]}
        >
          <Input
            placeholder="例如：zhangsan_dev"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Form.Item>

        <Form.Item<CreateUserFormValues>
          label="邮箱"
          name="email"
          rules={[
            { type: 'email', message: '请输入有效的邮箱地址' },
            { max: 100, message: '邮箱长度不能超过 100 个字符' },
          ]}
        >
          <Input
            type="email"
            placeholder="member@example.com"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Form.Item>

        <Form.Item<CreateUserFormValues>
          label={
            <div className="um-field-label-row">
              <span>初始密码</span>
              <span className="um-field-label-actions">
                <Button
                  type="link"
                  size="small"
                  icon={<KeyOutlined />}
                  onClick={handleGeneratePassword}
                  disabled={pending}
                >
                  生成强密码
                </Button>
                <Button
                  type="link"
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => void handleCopyCredentials()}
                  disabled={!watchedPassword}
                >
                  复制凭据
                </Button>
              </span>
            </div>
          }
          name="password"
          rules={[
            { required: true, message: '请输入初始密码' },
            { min: 6, message: '密码长度至少为 6 位' },
            { max: 128, message: '密码长度不能超过 128 位' },
          ]}
        >
          <Input.Password
            placeholder="请输入至少 6 位初始密码"
            autoComplete="new-password"
          />
        </Form.Item>

        {watchedPassword.length > 0 && (
          <div className="um-strength" style={{ marginBottom: 16 }} aria-live="polite">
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

        <Form.Item<CreateUserFormValues>
          label="角色"
          name="role"
          rules={[{ required: true, message: '请选择角色' }]}
          style={{ marginBottom: watchedRole === 'super_admin' ? 12 : 0 }}
        >
          <Radio.Group className="um-role-cards" disabled={pending}>
            {ROLE_OPTIONS.map((option) => {
              const disabled = option.value === 'super_admin' && !canAssignSuperAdmin
              const selected = watchedRole === option.value
              return (
                <label
                  key={option.value}
                  className={`um-role-card${selected ? ' is-selected' : ''}${
                    disabled ? ' is-disabled' : ''
                  }`}
                >
                  <Radio
                    value={option.value}
                    disabled={disabled}
                    className="um-role-card__radio"
                  />
                  <span className="um-role-card__body">
                    <span className="um-role-card__head">
                      <span className="um-role-card__title">{option.label}</span>
                      <span className={`um-pill um-pill--${option.tone}`}>{option.shortLabel}</span>
                    </span>
                    <span className="um-role-card__summary">{option.summary}</span>
                  </span>
                </label>
              )
            })}
          </Radio.Group>
        </Form.Item>

        {watchedRole === 'super_admin' && (
          <Alert
            type="warning"
            showIcon
            message="超级管理员拥有全站系统配置与成员管理权限，请仅授予核心管理员。"
          />
        )}
      </Form>
    </Modal>
  )
}

export default CreateUserModal
