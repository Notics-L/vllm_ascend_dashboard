import { responseErrorText } from '../utils/requestError'
import React from 'react'
import { Alert, App, Modal, Form, Input } from 'antd'
import { changePassword } from '../services/auth'
import './Modal.css'

interface ChangePasswordModalProps {
  open: boolean
  hasPassword?: boolean
  onClose: () => void
  onSuccess: () => void
}

const ChangePasswordModal: React.FC<ChangePasswordModalProps> = ({
  open,
  hasPassword = true,
  onClose,
  onSuccess,
}) => {
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const [loading, setLoading] = React.useState(false)

  const handleSubmit = async (values: { old_password?: string; new_password: string; confirm_password: string }) => {
    if (values.new_password !== values.confirm_password) {
      message.error('两次输入的新密码不一致')
      return
    }

    setLoading(true)
    try {
      await changePassword({
        ...(hasPassword ? { old_password: values.old_password } : {}),
        new_password: values.new_password,
      })
      message.success(hasPassword ? '密码已成功修改' : '本地密码已设置')
      form.resetFields()
      onSuccess()
      onClose()
    } catch (error) {
      message.error(responseErrorText(error) || (hasPassword ? '修改密码失败' : '设置密码失败'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={hasPassword ? '修改密码' : '设置本地密码'}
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
      okText={hasPassword ? '确认修改' : '确认设置'}
      cancelText="取消"
      width={480}
      className="stripe-modal"
    >
      {!hasPassword && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="当前账号通过 GitHub 快捷创建，尚未设置本地密码"
          description="设置本地密码后，可使用用户名和密码登录，也可随时解绑 GitHub。"
        />
      )}
      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        autoComplete="off"
      >
        {hasPassword && (
          <Form.Item
            label="当前密码"
            name="old_password"
            rules={[{ required: true, message: '请输入当前密码' }]}
          >
            <Input.Password placeholder="请输入当前密码" autoComplete="current-password" />
          </Form.Item>
        )}

        <Form.Item
          label="新密码"
          name="new_password"
          rules={[
            { required: true, message: '请输入新密码' },
            { min: 6, message: '密码长度至少为 6 位' },
          ]}
        >
          <Input.Password placeholder="请输入新密码" autoComplete="new-password" />
        </Form.Item>

        <Form.Item
          label="确认新密码"
          name="confirm_password"
          dependencies={['new_password']}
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
          <Input.Password placeholder="请再次输入新密码" autoComplete="new-password" />
        </Form.Item>
      </Form>
    </Modal>
  )
}

export default ChangePasswordModal
