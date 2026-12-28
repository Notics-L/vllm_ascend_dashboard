import { useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Card,
  Modal,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd'
import { LinkOutlined, ReloadOutlined } from '@ant-design/icons'

import {
  getLineage,
  listArchives,
  type ArchiveRecord,
  type LineageBatch,
  type LineageGroup,
  type LineageSmokeRun,
  type MonitorPublicationImage,
  type RunPublication,
} from '../services/imageBuildMonitor'

const { Text } = Typography

function fmtTime(value: string | null | undefined) {
  return value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '-'
}

function statusColor(status: string | null | undefined) {
  const value = (status || '').toLowerCase()
  if (value === 'success' || value === 'completed') return 'success'
  if (value === 'failure' || value === 'timed_out' || value === 'startup_failure') return 'error'
  if (['in_progress', 'queued', 'waiting', 'requested', 'pending'].includes(value)) return 'processing'
  if (value === 'cancelled' || value === 'skipped') return 'default'
  return 'default'
}

function statusLabel(status: string | null | undefined) {
  const value = (status || '').toLowerCase()
  const labels: Record<string, string> = {
    success: '成功',
    completed: '完成',
    failure: '失败',
    timed_out: '超时',
    startup_failure: '启动失败',
    cancelled: '已取消',
    skipped: '已跳过',
    in_progress: '运行中',
    queued: '排队中',
    waiting: '等待中',
    requested: '请求中',
    pending: '待处理',
  }
  return labels[value] || status || '未执行'
}

export function ImageReferences({ images }: { images: MonitorPublicationImage[] }) {
  if (!images.length) {
    return <Text type="secondary">未获取到镜像发布信息</Text>
  }
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      {images.map((image) => {
        const key = `${image.layer}-${image.chip}-${image.os}-${image.tag}`
        const commits = Object.entries(image.commits || {}).filter(([, sha]) => !!sha)
        return (
          <Card key={key} size="small" bodyStyle={{ padding: 12 }}>
            <Space wrap size={6} style={{ marginBottom: 8 }}>
              <Tag color="blue">{image.layer}</Tag>
              <Tag>{image.chip}</Tag>
              <Tag>{image.os}</Tag>
            </Space>
            <div style={{ display: 'grid', gap: 6 }}>
              <div>
                <Text type="secondary" style={{ marginRight: 8 }}>标签</Text>
                <Text code copyable>{image.tag}</Text>
              </div>
              {image.repositories.map((repository) => (
                <div key={repository}>
                  <Text type="secondary" style={{ marginRight: 8 }}>SWR 地址</Text>
                  <Text code copyable>{`${repository}:${image.tag}`}</Text>
                </div>
              ))}
              {image.stable_tag && (
                <div>
                  <Text type="secondary" style={{ marginRight: 8 }}>Nightly 稳定标签</Text>
                  <Text code copyable>{image.stable_tag}</Text>
                </div>
              )}
              {(image.stable_refs || []).map((ref) => (
                <div key={ref}>
                  <Text type="secondary" style={{ marginRight: 8 }}>Nightly 稳定地址</Text>
                  <Text code copyable>{ref}</Text>
                </div>
              ))}
              <div>
                <Text type="secondary" style={{ marginRight: 8 }}>Digest</Text>
                <Text code copyable>{image.digest}</Text>
              </div>
              {commits.length > 0 && (
                <div>
                  <Text type="secondary" style={{ marginRight: 8 }}>源码提交</Text>
                  <Space wrap size={6}>
                    {commits.map(([arch, sha]) => (
                      <Tag key={arch} style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {arch}: {(sha || '').slice(0, 12)}
                      </Tag>
                    ))}
                  </Space>
                </div>
              )}
            </div>
          </Card>
        )
      })}
    </Space>
  )
}

function smokeRunTooltip(run: LineageSmokeRun) {
  return (
    <div style={{ fontSize: 12, lineHeight: 1.7 }}>
      <div>{run.workflow_name} · {fmtTime(run.created_at)}</div>
      <div>镜像标签：{run.image_tag || '未绑定'}</div>
      <div>镜像 Digest：{run.image_digest || '-'}</div>
      <div>镜像地址：{run.image_ref || '-'}</div>
    </div>
  )
}

function SmokeRunTag({ run }: { run: LineageSmokeRun }) {
  const missingBinding = run.success && run.image_bound === false
  const tag = (
    <Tag
      color={
        run.matched
          ? 'success'
          : missingBinding
            ? 'warning'
            : run.status
              ? statusColor(run.status)
              : 'default'
      }
      style={{ marginInlineEnd: 0 }}
    >
      {run.workflow_name.replace(/^Nightly-/i, '')}
      {run.image_target ? ` · ${run.image_target}` : ''}：
      {missingBinding ? '未绑定镜像' : statusLabel(run.status)}
    </Tag>
  )
  const wrapped = run.url ? (
    <a href={run.url} target="_blank" rel="noopener noreferrer">
      {tag}
    </a>
  ) : (
    tag
  )
  return (
    <Tooltip title={smokeRunTooltip(run)}>
      {wrapped}
    </Tooltip>
  )
}

function SmokeTags({ batch }: { batch: LineageBatch }) {
  if (!batch.smoke_runs.length) {
    return <Text type="secondary">未配置冒烟子目标</Text>
  }
  return (
    <Space wrap size={4}>
      {batch.smoke_runs.map((run) => (
        <SmokeRunTag key={run.target_id} run={run} />
      ))}
    </Space>
  )
}

function ArchiveBadge({ batch }: { batch: LineageBatch }) {
  if (batch.archived) return <Tag color="success">已归档</Tag>
  if (batch.all_green) return <Tag color="processing">全绿待归档</Tag>
  const buildStatus = (batch.build_run.status || '').toLowerCase()
  if (buildStatus && !['success', 'completed', 'in_progress', 'queued'].includes(buildStatus)) {
    return <Tag color="error">构建未通过</Tag>
  }
  return <Tag>配套未完成</Tag>
}

export default function ImageBuildArchivePanel({ days }: { days: number }) {
  const [imageModal, setImageModal] = useState<{
    title: string
    publication: RunPublication | null
    images: MonitorPublicationImage[]
  } | null>(null)

  const lineageQuery = useQuery({
    queryKey: ['image-build-monitor-lineage', days],
    queryFn: () => getLineage(days),
  })
  const archivesQuery = useQuery({
    queryKey: ['image-build-monitor-archives'],
    queryFn: () => listArchives({ page: 1, page_size: 30 }),
  })

  const lineageItems = lineageQuery.data?.items ?? []
  const archiveItems = archivesQuery.data?.items ?? []

  const archiveColumns: TableColumnsType<ArchiveRecord> = useMemo(
    () => [
      {
        title: '归档日期',
        dataIndex: 'archive_date',
        width: 110,
        render: (value: string | null) => value || '-',
      },
      {
        title: '分支',
        dataIndex: 'branch',
        width: 140,
        ellipsis: { showTitle: true },
        render: (value: string) => <Tag>{value || '-'}</Tag>,
      },
      {
        title: '镜像构建',
        key: 'build',
        width: 260,
        render: (_, row) => (
          <div>
            <div style={{ fontWeight: 600 }}>{row.build_workflow_name}</div>
            <Space size={6} style={{ marginTop: 2 }}>
              <Text type="secondary">#{row.build_run_id}</Text>
              {row.build_run_url && (
                <Button size="small" type="link" icon={<LinkOutlined />} href={row.build_run_url} target="_blank">
                  GitHub
                </Button>
              )}
            </Space>
          </div>
        ),
      },
      {
        title: '镜像版本',
        key: 'images',
        width: 260,
        render: (_, row) => (
          <div>
            <div style={{ marginBottom: 4 }}>
              <Tag color="blue">{row.images.length} 个镜像</Tag>
              {row.image_tag && <Text code>{row.image_tag}</Text>}
            </div>
            <Space size={6}>
              <Button
                size="small"
                type="link"
                onClick={() =>
                  setImageModal({
                    title: `${row.archive_date || ''} · 镜像版本`,
                    publication: {
                      status: 'published',
                      source_branch: row.branch,
                      report_url: row.report_url,
                      images: row.images,
                      error: null,
                      run_attempt: row.build_run_attempt,
                      fetched_at: row.archived_at,
                    },
                    images: row.images,
                  })
                }
              >
                查看镜像
              </Button>
              {row.report_url && (
                <Button size="small" type="link" icon={<LinkOutlined />} href={row.report_url} target="_blank">
                  发布汇总
                </Button>
              )}
            </Space>
          </div>
        ),
      },
      {
        title: '冒烟配套',
        key: 'smoke',
        width: 320,
        render: (_, row) => (
          <Space wrap size={4}>
            {row.smoke_summary.map((run) => (
              <SmokeRunTag key={run.target_id} run={run} />
            ))}
          </Space>
        ),
      },
      {
        title: '归档时间',
        dataIndex: 'archived_at',
        width: 150,
        render: (value: string | null) => fmtTime(value),
      },
    ],
    [],
  )

  const renderGroup = (group: LineageGroup) => {
    const columns: TableColumnsType<LineageBatch> = [
      {
        title: '构建日期 / 分支',
        key: 'date',
        width: 150,
        render: (_, batch) => (
          <div>
            <div style={{ fontWeight: 600 }}>{batch.archive_date}</div>
            <Tag style={{ marginTop: 4 }}>{batch.branch}</Tag>
          </div>
        ),
      },
      {
        title: '镜像构建',
        key: 'build',
        width: 250,
        render: (_, batch) => (
          <div>
            <Space size={6}>
              <Text strong>#{batch.build_run.github_run_id}</Text>
              <Tag color={statusColor(batch.build_run.status)}>{statusLabel(batch.build_run.status)}</Tag>
            </Space>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>
              {fmtTime(batch.build_run.created_at)}
              {batch.build_run.completed_at ? ` → ${fmtTime(batch.build_run.completed_at)}` : ''}
            </div>
            {batch.build_run.url && (
              <Button size="small" type="link" icon={<LinkOutlined />} href={batch.build_run.url} target="_blank">
                GitHub Run
              </Button>
            )}
          </div>
        ),
      },
      {
        title: '日构建镜像版本',
        key: 'publication',
        width: 310,
        render: (_, batch) => {
          const publication = batch.publication
          if (!publication || publication.status !== 'published') {
            return (
              <Text type="secondary">
                {publication?.error || '暂未获取到镜像发布汇总'}
              </Text>
            )
          }
          return (
            <div>
              <Space wrap size={4} style={{ marginBottom: 4 }}>
                <Tag color="blue">{publication.images.length} 个镜像</Tag>
                {publication.images[0]?.stable_tag && (
                  <Text code>{publication.images[0].stable_tag}</Text>
                )}
                {publication.images[0]?.tag && <Text code>{publication.images[0].tag}</Text>}
              </Space>
              <Space size={6}>
                <Button
                  size="small"
                  type="link"
                  onClick={() =>
                    setImageModal({
                      title: `${batch.archive_date} · 镜像版本`,
                      publication,
                      images: publication.images,
                    })
                  }
                >
                  查看镜像与 SWR 地址
                </Button>
                {publication.report_url && (
                  <Button size="small" type="link" icon={<LinkOutlined />} href={publication.report_url} target="_blank">
                    发布汇总
                  </Button>
                )}
              </Space>
            </div>
          )
        },
      },
      {
        title: 'Nightly 冒烟配套',
        key: 'smoke',
        render: (_, batch) => <SmokeTags batch={batch} />,
      },
      {
        title: '归档状态',
        key: 'archive',
        width: 110,
        render: (_, batch) => <ArchiveBadge batch={batch} />,
      },
    ]
    return (
      <Card
        key={group.build_target_id}
        size="small"
        style={{ marginBottom: 16 }}
        title={
          <Space wrap>
            <span>{group.workflow_name}</span>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {group.repo_owner}/{group.repo_name}
            </Text>
            <Tag color="blue">上级镜像构建</Tag>
            <Tag>{group.children.length} 个冒烟子流程</Tag>
          </Space>
        }
      >
        <Table
          rowKey={(batch) => `${batch.build_run.github_run_id}-${batch.build_run.run_attempt}`}
          size="small"
          columns={columns}
          dataSource={group.batches}
          pagination={false}
          scroll={{ x: 1180 }}
          locale={{ emptyText: '所选时间范围内暂无镜像构建记录' }}
        />
      </Card>
    )
  }

  return (
    <div>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="配套归档规则"
        description="镜像构建成功并取得 build-info 发布汇总后，按构建时间匹配后续定时触发的 Nightly 冒烟运行，并为每个冒烟目标绑定对应芯片的 Nightly 稳定标签、SWR 地址与 Digest。所有必选冒烟流程成功且镜像版本绑定完整后，自动记录当日镜像归档版本；PR 触发和 presmoke 运行不参与归档。"
      />
      <Card
        size="small"
        title="镜像构建与 Nightly 冒烟配套"
        style={{ marginBottom: 20 }}
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={lineageQuery.isRefetching}
            onClick={() => lineageQuery.refetch()}
          >
            刷新
          </Button>
        }
      >
        {lineageQuery.isError && (
          <Alert type="error" showIcon message="配套关系加载失败" style={{ marginBottom: 12 }} />
        )}
        {lineageQuery.isLoading ? (
          <Text type="secondary">加载中...</Text>
        ) : lineageItems.length ? (
          lineageItems.map(renderGroup)
        ) : (
          <Alert
            type="info"
            showIcon
            message="暂无可展示的镜像构建配套"
            description="请先在监控目标中将 Nightly 冒烟工作流关联到镜像构建目标。"
          />
        )}
      </Card>

      <Card
        size="small"
        title="归档版本记录"
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={archivesQuery.isRefetching}
            onClick={() => archivesQuery.refetch()}
          >
            刷新
          </Button>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={archivesQuery.isLoading}
          columns={archiveColumns}
          dataSource={archiveItems}
          pagination={false}
          scroll={{ x: 1280 }}
          locale={{ emptyText: '暂无归档版本，等待镜像构建与全部 Nightly 冒烟通过' }}
        />
      </Card>

      <Modal
        title={imageModal?.title || '镜像版本'}
        open={!!imageModal}
        onCancel={() => setImageModal(null)}
        footer={null}
        width={900}
        destroyOnClose
      >
        {imageModal?.publication?.report_url && (
          <div style={{ marginBottom: 12 }}>
            <Button icon={<LinkOutlined />} href={imageModal.publication.report_url} target="_blank">
              打开 GitHub 发布汇总产物
            </Button>
          </div>
        )}
        <ImageReferences images={imageModal?.images || []} />
      </Modal>
    </div>
  )
}
