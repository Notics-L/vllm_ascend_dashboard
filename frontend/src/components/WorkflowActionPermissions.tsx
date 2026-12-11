import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Switch,
  Table,
  Tag,
  message,
} from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import {
  createAdminPermission,
  getAdminPermissions,
  getWorkflowActionError,
  updateUserPermissions,
  type WorkflowActionPermission,
} from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'
import WorkflowActionCredential from './WorkflowActionCredential'
import WorkflowActionGitHubPolicy from './WorkflowActionGitHubPolicy'

interface PermissionForm {
  usernames?: string
  actionsPermission: boolean
}

const entries = (text = '', separator = /\r?\n/) => [
  ...new Set(
    text
      .split(separator)
      .map((entry) => entry.trim())
      .filter(Boolean),
  ),
]

function WorkflowActionPermissions() {
  const queryClient = useQueryClient()
  const [form] = Form.useForm<PermissionForm>()
  const [editing, setEditing] = useState<
    WorkflowActionPermission | 'batch' | null
  >(null)
  const permissions = useQuery({
    queryKey: ['workflow-action-admin-permissions'],
    queryFn: getAdminPermissions,
  })
  const save = useMutation({
    mutationFn: async ({
      usernames,
      actionsPermission,
    }: PermissionForm) => {
      if (editing === 'batch') {
        const result = await createAdminPermission({
          usernames: entries(usernames, /[\r\n,]+/),
          actions_permission: actionsPermission,
        })
        return `${result.created_count} 人获得 Actions 模块操作权限`
      }
      if (editing)
        await updateUserPermissions(
          editing.username,
          actionsPermission,
        )
      return '用户授权已更新'
    },
    onSuccess: (notice) => {
      message.success(notice)
      setEditing(null)
      for (const key of [
        'workflow-action-admin-permissions',
        'workflow-actions-permission',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })

  const open = (record: WorkflowActionPermission | 'batch') => {
    save.reset()
    form.setFieldsValue({
      usernames: '',
      actionsPermission: record === 'batch' || record.actions_permission,
    })
    setEditing(record)
  }

  return (
    <>
      <WorkflowActionCredential />
      <WorkflowActionGitHubPolicy />
      <Card
        title="Actions 权限"
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => open('batch')}
          >
            批量授权
          </Button>
        }
      >
        {permissions.isError && (
          <Alert
            type="error"
            showIcon
            message="授权列表加载失败"
            action={<Button onClick={() => permissions.refetch()}>重试</Button>}
          />
        )}
        <Table
          rowKey="username"
          loading={permissions.isLoading}
          dataSource={permissions.data ?? []}
          columns={[
            { title: '用户', dataIndex: 'username' },
            {
              title: 'Actions 模块操作权限',
              dataIndex: 'actions_permission',
              render: (allowed: boolean) => (
                <Tag color={allowed ? 'blue' : undefined}>
                  {allowed ? '已授权' : '未授权'}
                </Tag>
              ),
            },
            { title: '授权人', dataIndex: 'granted_by' },
            {
              title: '最近授权时间',
              dataIndex: 'created_at',
              render: (value: string) => formatTimezone(value),
            },
            {
              title: '操作',
              render: (_, record) => (
                <Button type="link" onClick={() => open(record)}>
                  编辑
                </Button>
              ),
            },
          ]}
        />
      </Card>
      <Modal
        title={
          editing === 'batch'
            ? '批量授权'
            : `编辑 ${editing?.username ?? ''} 的授权`
        }
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        okText={editing === 'batch' ? '添加授权' : '保存'}
        cancelText="取消"
        forceRender
      >
        {save.isError && (
          <Alert
            type="error"
            showIcon
            message={getWorkflowActionError(save.error)}
          />
        )}
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => save.mutate(values)}
        >
          {editing === 'batch' && (
            <Form.Item
              name="usernames"
              label="用户名"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input.TextArea
                rows={3}
                placeholder="每行一个用户名，也可用逗号分隔"
              />
            </Form.Item>
          )}
          <Form.Item
            name="actionsPermission"
            label="Actions 模块操作权限"
            valuePropName="checked"
            extra="按用户授予 Actions 模块的操作权限。仅查看函数和操作日志无需此授权。"
          >
            <Switch disabled={editing === 'batch'} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}

export default WorkflowActionPermissions
