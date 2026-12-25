import { responseErrorText } from '../utils/requestError'
import { useState } from 'react'
import { Form, Input, message } from 'antd'
import { LockOutlined, MailOutlined, UserOutlined } from '@ant-design/icons'
import AuthSubmit from './AuthSubmit'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { register } from '../services/auth'
import AuthShell from './AuthShell'

function Register() {
  const { state } = useLocation()
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)

  const onFinish = async (values: { username: string; email: string; password: string }) => {
    setLoading(true)
    try {
      await register(values)
      message.success('注册成功，请登录')
      navigate('/login', { state, replace: true })
    } catch (error) {
      message.error(responseErrorText(error) || '注册失败，请重试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell title="创建社区账号">
      <Form name="register" onFinish={onFinish} autoComplete="off" size="large" layout="vertical" requiredMark={false}>
        <Form.Item name="username" label="用户名" validateFirst rules={[{ required: true, message: '请输入用户名' }, { min: 3, message: '用户名至少 3 个字符' }, { pattern: /^[a-zA-Z0-9_-]+$/, message: '仅支持字母、数字、下划线和连字符' }]}>
          <Input prefix={<UserOutlined />} placeholder="请输入用户名" autoComplete="username" />
        </Form.Item>
        <Form.Item name="email" label="邮箱" rules={[{ required: true, message: '请输入邮箱' }, { type: 'email', message: '请输入有效的邮箱地址' }]}>
          <Input prefix={<MailOutlined />} placeholder="name@example.com" autoComplete="email" />
        </Form.Item>
        <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }, { min: 6, message: '密码至少 6 个字符' }]}>
          <Input.Password prefix={<LockOutlined />} placeholder="至少 6 个字符" autoComplete="new-password" />
        </Form.Item>
        <Form.Item className="login-submit-item">
          <AuthSubmit loading={loading}>{loading ? '正在创建…' : '创建账号'}</AuthSubmit>
        </Form.Item>
      </Form>
      <div className="login-register-row">
        已有账号？<Link to="/login" state={state}>直接登录</Link>
      </div>
    </AuthShell>
  )
}

export default Register
