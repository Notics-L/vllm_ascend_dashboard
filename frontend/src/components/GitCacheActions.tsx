import { ExperimentOutlined, SyncOutlined } from '@ant-design/icons'
import { Button, Space } from 'antd'

const repositories = [
  ['all', '同步所有仓库'],
  ['ascend', '同步 ascend 仓库'],
  ['vllm', '同步 vllm 仓库'],
] as const

export type CacheRepo = typeof repositories[number][0]
export type CacheAction = CacheRepo | 'fix' | 'rebuild'

interface Props {
  pending: CacheAction | null
  onSync: (repo: CacheRepo) => void
  onFix: () => void
  onRebuild: () => void
}

export default function GitCacheActions({ pending, onSync, onFix, onRebuild }: Props) {
  return (
    <div className="sysconf-action-bar" aria-busy={pending !== null}>
      <Space wrap>
        {repositories.map(([repo, label]) => (
          <Button
            key={repo}
            icon={<SyncOutlined />}
            onClick={() => onSync(repo)}
            loading={pending === repo}
            disabled={pending !== null && pending !== repo}
          >
            {label}
          </Button>
        ))}
        {/* The confirmation dialog owns progress for these two actions. */}
        <Button icon={<ExperimentOutlined />} onClick={onFix} disabled={pending !== null}>修复缓存</Button>
      </Space>
      <Button danger icon={<SyncOutlined />} onClick={onRebuild} disabled={pending !== null}>重建缓存</Button>
    </div>
  )
}
