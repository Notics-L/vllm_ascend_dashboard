import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Button, Card, Checkbox, Input, Popconfirm, Space, Tag, message } from 'antd'
import {
  getActionsGitHubPolicy,
  getWorkflowActionError,
  saveActionsGitHubPolicy,
} from '../services/workflowActions'
import { formatTimezone } from '../utils/timezone'

const HTTP_METHODS = ['DELETE', 'PUT', 'PATCH', 'POST', 'GET', 'HEAD']

const parseLines = (text: string) => [
  ...new Set(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  ),
]

function WorkflowActionGitHubPolicy() {
  const queryClient = useQueryClient()
  const [blockedMethods, setBlockedMethods] = useState<string[]>(['DELETE'])
  const [blockedPathsText, setBlockedPathsText] = useState('')
  const [errorText, setErrorText] = useState('')

  const policyQuery = useQuery({
    queryKey: ['workflow-action-github-policy'],
    queryFn: getActionsGitHubPolicy,
  })

  useEffect(() => {
    if (!policyQuery.data) return
    setBlockedMethods(policyQuery.data.blocked_methods)
    setBlockedPathsText(policyQuery.data.blocked_paths.join('\n'))
  }, [policyQuery.data])

  const saveMutation = useMutation({
    mutationFn: saveActionsGitHubPolicy,
    onSuccess: (updated) => {
      setErrorText('')
      setBlockedMethods(updated.blocked_methods)
      setBlockedPathsText(updated.blocked_paths.join('\n'))
      message.success('Actions GitHub API 禁用策略已保存并立即生效')
      void queryClient.invalidateQueries({
        queryKey: ['workflow-action-github-policy'],
      })
    },
    onError: (error) => {
      setErrorText(getWorkflowActionError(error))
    },
  })

  const handleSave = () => {
    saveMutation.mutate({
      blocked_methods: blockedMethods,
      blocked_paths: parseLines(blockedPathsText),
    })
  }

  const handleResetDefault = () => {
    saveMutation.mutate({
      blocked_methods: ['DELETE'],
      blocked_paths: [],
    })
  }

  return (
    <Card title="Actions GitHub API 禁用策略" style={{ marginBottom: 24 }}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {policyQuery.isError && (
          <Alert
            type="error"
            showIcon
            message="GitHub API 策略加载失败"
            action={
              <Button size="small" onClick={() => policyQuery.refetch()}>
                重试
              </Button>
            }
          />
        )}
        <Space wrap>
          {blockedMethods.length > 0 ? (
            blockedMethods.map((method) => (
              <Tag color="red" key={method}>
                禁用 {method}
              </Tag>
            ))
          ) : (
            <Tag color="warning">未禁用任何 HTTP 方法</Tag>
          )}
          {policyQuery.data?.updated_at && (
            <span style={{ color: 'var(--text-tertiary)' }}>
              更新时间：{formatTimezone(policyQuery.data.updated_at)}
              {policyQuery.data.updated_by
                ? `（${policyQuery.data.updated_by}）`
                : ''}
            </span>
          )}
        </Space>
        <div>
          <div style={{ marginBottom: 8, fontWeight: 500 }}>
            禁用的 HTTP 方法
          </div>
          <Checkbox.Group
            options={HTTP_METHODS}
            value={blockedMethods}
            onChange={(values) => setBlockedMethods(values as string[])}
          />
        </div>
        <div>
          <div style={{ marginBottom: 8, fontWeight: 500 }}>
            禁用的接口路径规则（可选，每行一条，支持 * 通配符）
          </div>
          <Input.TextArea
            rows={3}
            value={blockedPathsText}
            onChange={(event) => setBlockedPathsText(event.target.value)}
            placeholder={
              '例如：\n/repos/*/*/hooks*\n/repos/*/*/actions/runs/*/force-cancel'
            }
            style={{ maxWidth: 640 }}
          />
        </div>
        <Space wrap>
          <Button
            type="primary"
            loading={saveMutation.isPending}
            onClick={handleSave}
          >
            保存策略
          </Button>
          <Popconfirm
            title="确定恢复默认策略（仅禁用 DELETE）？将立即覆盖线上配置"
            okText="确认恢复"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={handleResetDefault}
            disabled={saveMutation.isPending}
          >
            <Button loading={saveMutation.isPending}>
              恢复默认（仅禁用 DELETE）
            </Button>
          </Popconfirm>
        </Space>
        <span style={{ color: 'var(--text-tertiary)' }}>
          Action Python 函数仅允许通过本次运行的 GITHUB_TOKEN 调用 GitHub
          API；命中上方禁用方法或路径规则的请求会被自动拦截，保存后即时生效。
        </span>
        {errorText && <Alert type="error" showIcon message={errorText} />}
      </Space>
    </Card>
  )
}

export default WorkflowActionGitHubPolicy
