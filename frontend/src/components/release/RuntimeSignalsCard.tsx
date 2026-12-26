import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  message,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons'
import {
  getRuntimeSignals,
  recomputeRuntimeSignals,
  type RuntimeSignal,
} from '@/services/releaseManagement.ts'
import { formatTimezone } from '@/utils/timezone'

const { Text } = Typography

export default function RuntimeSignalsCard({ runId }: { runId?: number }) {
  const [rows, setRows] = useState<RuntimeSignal[]>([])
  const [loading, setLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [logText, setLogText] = useState('')
  const [running, setRunning] = useState(false)

  const load = useCallback(async () => {
    if (!runId) {
      setRows([])
      return
    }
    setLoading(true)
    try {
      setRows(await getRuntimeSignals(runId))
    } catch {
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [runId])

  useEffect(() => {
    void load()
  }, [load])

  const handleRecompute = async () => {
    if (!runId) return
    if (!logText.trim()) {
      message.warning('请粘贴日志片段')
      return
    }
    setRunning(true)
    try {
      setRows(await recomputeRuntimeSignals(runId, { log_text: logText }))
      setModalOpen(false)
      message.success('运行期信号已更新')
    } catch {
      message.error('信号检测失败')
    } finally {
      setRunning(false)
    }
  }

  const predictedCount = rows.filter((row) => row.predicted).length
  const typeCounts = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.signal_type] = (acc[row.signal_type] || 0) + 1
    return acc
  }, {})

  const columns: TableColumnsType<RuntimeSignal> = [
    {
      title: '类型',
      dataIndex: 'signal_type',
      key: 'signal_type',
      width: 200,
      render: (value: string) => <Tag color="volcano">{value}</Tag>,
    },
    {
      title: '组件',
      dataIndex: 'component_name',
      key: 'component_name',
      width: 130,
      render: (value: string | null) => (value ? <Tag>{value}</Tag> : '—'),
    },
    {
      title: '命中日志',
      dataIndex: 'matched_line',
      key: 'matched_line',
      ellipsis: true,
      render: (value: string | null) =>
        value ? (
          <Tooltip title={value}>
            <Text code style={{ fontSize: 12 }}>{value}</Text>
          </Tooltip>
        ) : (
          '—'
        ),
    },
    {
      title: '预检预警',
      dataIndex: 'predicted',
      key: 'predicted',
      width: 110,
      render: (value: boolean) => (value ? <Tag color="red">已预警</Tag> : <Tag>未预警</Tag>),
    },
    {
      title: '时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 170,
      render: (value: string | null) => (value ? formatTimezone(value) : '—'),
    },
  ]

  return (
    <Card
      bordered={false}
      size="small"
      style={{ marginBottom: 16 }}
      title="运行期信号"
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={load} disabled={!runId}>
            刷新
          </Button>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            onClick={() => setModalOpen(true)}
            disabled={!runId}
          >
            从日志检测
          </Button>
        </Space>
      }
    >
      <Spin spinning={loading}>
        {!runId ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择构建执行" style={{ padding: '48px 0' }} />
        ) : rows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无运行期信号（采集日志后自动检测）"
            style={{ padding: '48px 0' }}
          />
        ) : (
          <>
            <Alert
              type={predictedCount > 0 ? 'warning' : 'info'}
              showIcon
              style={{ marginBottom: 12 }}
              message={
                <Space wrap>
                  <Text strong>共 {rows.length} 条信号</Text>
                  {Object.entries(typeCounts).map(([type, count]) => (
                    <Tag key={type} color="volcano">{type} {count}</Tag>
                  ))}
                  {predictedCount > 0 && (
                    <Tag color="red">预检已预警 {predictedCount}</Tag>
                  )}
                </Space>
              }
            />
            <Table
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={rows}
              pagination={{
                pageSize: 10,
                showSizeChanger: true,
                pageSizeOptions: [10, 20, 50],
                showTotal: (total) => `共 ${total} 条信号`,
              }}
              scroll={{ x: 900 }}
            />
          </>
        )}
      </Spin>

      <Modal
        title="从日志检测运行期信号"
        open={modalOpen}
        onOk={handleRecompute}
        confirmLoading={running}
        onCancel={() => setModalOpen(false)}
        okText="检测"
        cancelText="取消"
      >
        <Input.TextArea
          rows={8}
          value={logText}
          onChange={(event) => setLogText(event.target.value)}
          placeholder="粘贴构建日志片段，例如 No matching distribution / undefined symbol 等"
        />
      </Modal>
    </Card>
  )
}
