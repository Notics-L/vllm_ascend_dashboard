import { responseErrorText } from '../utils/requestError'
import { useState, useMemo } from 'react'
import {
  Card,
  Table,
  Button,
  Space,
  Tag,
  Switch,
  message,
  Modal,
  Form,
  Input,
  Select,
  Typography,
  Tabs,
  Row,
  Col,
  Divider,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  SyncOutlined,
  EyeOutlined,
} from '@ant-design/icons'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '../services/api'
import {
  useJobOwners,
  useCreateJobOwner,
  useUpdateJobOwner,
  useAvailableJobs,
  useToggleJobHidden,
  useHiddenJobsList,
} from '../hooks/useJobOwners'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import './CIBoardConfig.css'

const { Option } = Select
const { TextArea } = Input
const { Text, Title } = Typography

// ============ Workflow 管理相关类型和函数 ============

interface Workflow {
  id: number
  workflow_name: string
  workflow_file: string
  hardware: string
  event?: string | null
  actor?: string | null
  description?: string
  enabled: boolean
  display_order: number
  stats_start_hour?: number | null
  stats_end_hour?: number | null
  materialize_name_regex?: string | null
  auto_failure_analysis_enabled: boolean
  last_sync_at?: string | null
}

const useWorkflows = () => {
  return useQuery({
    queryKey: ['ci-workflows'],
    queryFn: async () => {
      const response = await api.get<Workflow[]>('/workflows')
      return response.data
    },
  })
}

const useCreateWorkflow = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: Partial<Workflow>) => api.post('/workflows', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ci-workflows'] })
      message.success('创建成功')
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '创建失败')
    },
  })
}

const useUpdateWorkflow = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<Workflow> }) =>
      api.put(`/workflows/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ci-workflows'] })
      message.success('更新成功')
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '更新失败')
    },
  })
}

const useDeleteWorkflow = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api.delete(`/workflows/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ci-workflows'] })
      message.success('删除成功')
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '删除失败')
    },
  })
}

const useToggleWorkflow = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      api.put(`/workflows/${id}`, { enabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ci-workflows'] })
      message.success('状态已更新')
    },
    onError: (err) => {
      message.error(responseErrorText(err) || '更新失败')
    },
  })
}

// ============ Job 配置相关类型 ============

interface JobConfigItem {
  workflow_name: string
  job_name: string
  display_name?: string | null
  owner?: string
  email?: string | null
  notes?: string | null
  is_hidden?: boolean
  owner_id?: number
  has_owner?: boolean
}

function CIBoardConfig() {
  const [activeTab, setActiveTab] = useState('workflows')

  // Workflow 管理状态
  const [isWorkflowModalVisible, setIsWorkflowModalVisible] = useState(false)
  const [editingWorkflow, setEditingWorkflow] = useState<Workflow | null>(null)
  const [workflowForm] = Form.useForm()
  const [togglingAnalysisIds, setTogglingAnalysisIds] = useState<Record<number, boolean>>({})
  const [togglingEnabledIds, setTogglingEnabledIds] = useState<Record<number, boolean>>({})

  // Job 配置状态
  const [jobForm] = Form.useForm()
  const [workflowFilter, setWorkflowFilter] = useState<string[]>([])
  const [showHidden, setShowHidden] = useState(false)
  const [isJobEditMode, setIsJobEditMode] = useState(false)
  const [isJobModalVisible, setIsJobModalVisible] = useState(false)
  const [selectedJob, setSelectedJob] = useState<JobConfigItem | null>(null)
  const [togglingJobKeys, setTogglingJobKeys] = useState<Record<string, boolean>>({})

  // ============ Workflow 管理 ============

  const { data: rawWorkflows = [], isLoading: workflowsLoading } = useWorkflows()
  const workflows = useMemo(() => {
    return [...rawWorkflows].sort((a, b) => a.workflow_name.localeCompare(b.workflow_name))
  }, [rawWorkflows])
  const createWorkflowMutation = useCreateWorkflow()
  const updateWorkflowMutation = useUpdateWorkflow()
  const deleteWorkflowMutation = useDeleteWorkflow()
  const toggleWorkflowMutation = useToggleWorkflow()

  const handleToggleAutoAnalysis = async (record: Workflow, checked: boolean) => {
    setTogglingAnalysisIds((prev) => ({ ...prev, [record.id]: true }))
    try {
      await updateWorkflowMutation.mutateAsync({
        id: record.id,
        data: { auto_failure_analysis_enabled: checked },
      })
    } catch {
      // Error surfaced by mutation onError
    } finally {
      setTogglingAnalysisIds((prev) => {
        const next = { ...prev }
        delete next[record.id]
        return next
      })
    }
  }

  const handleToggleWorkflowEnabled = async (record: Workflow, checked: boolean) => {
    setTogglingEnabledIds((prev) => ({ ...prev, [record.id]: true }))
    try {
      await toggleWorkflowMutation.mutateAsync({ id: record.id, enabled: checked })
    } catch {
      // Error surfaced by mutation onError
    } finally {
      setTogglingEnabledIds((prev) => {
        const next = { ...prev }
        delete next[record.id]
        return next
      })
    }
  }

  // Workflow 表格列
  const workflowColumns = [
    {
      title: 'Workflow 名称',
      dataIndex: 'workflow_name',
      key: 'workflow_name',
      width: 180,
    },
    {
      title: 'Workflow 文件',
      dataIndex: 'workflow_file',
      key: 'workflow_file',
      width: 220,
      render: (text: string) => <Text code>{text}</Text>,
    },
    {
      title: '硬件',
      dataIndex: 'hardware',
      key: 'hardware',
      width: 80,
      render: (hardware: string) => (
        <Tag className={`cibc-tag ${hardware === 'A2' ? 'cibc-tag--success' : 'cibc-tag--brand'}`}>{hardware}</Tag>
      ),
    },
    {
      title: '采集名称正则',
      dataIndex: 'materialize_name_regex',
      key: 'materialize_name_regex',
      width: 200,
      render: (value: string | null) => value || <Text type="secondary">不限制</Text>,
    },
    {
      title: '自动失败分析',
      dataIndex: 'auto_failure_analysis_enabled',
      key: 'auto_failure_analysis_enabled',
      width: 110,
      render: (enabled: boolean, record: Workflow) => (
        <Switch
          checked={enabled}
          loading={!!togglingAnalysisIds[record.id]}
          checkedChildren="开启"
          unCheckedChildren="关闭"
          onChange={(checked) => void handleToggleAutoAnalysis(record, checked)}
        />
      ),
    },
    {
      title: '事件',
      dataIndex: 'event',
      key: 'event',
      width: 120,
      render: (event: string | null) => (
        event
          ? <Tag className="cibc-tag cibc-tag--neutral">{event}</Tag>
          : <Tag className="cibc-tag cibc-tag--muted">全部</Tag>
      ),
    },
    {
      title: '最后同步时间',
      dataIndex: 'last_sync_at',
      key: 'last_sync_at',
      width: 180,
      render: (lastSyncAt: string | null) => {
        if (!lastSyncAt) return <Text type="secondary">从未同步</Text>
        return (
          <Space direction="vertical" size={0}>
            <Text strong className="cibc-tabular">{formatTimezone(lastSyncAt, 'YYYY-MM-DD HH:mm:ss')}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {fromTimezoneNow(lastSyncAt)}
            </Text>
          </Space>
        )
      },
    },
    {
      title: '描述',
      dataIndex: 'description',
      key: 'description',
      width: 180,
      ellipsis: true,
    },
    {
      title: '启用',
      key: 'enabled',
      width: 80,
      render: (_: unknown, record: Workflow) => (
        <Switch
          checked={record.enabled}
          loading={!!togglingEnabledIds[record.id]}
          onChange={(checked) => void handleToggleWorkflowEnabled(record, checked)}
        />
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_: unknown, record: Workflow) => (
        <Space>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingWorkflow(record)
              workflowForm.setFieldsValue(record)
              setIsWorkflowModalVisible(true)
            }}
          >
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            danger
            icon={<DeleteOutlined />}
            onClick={() => {
              Modal.confirm({
                title: '确定要删除此 Workflow 吗？',
                okText: '删除',
                cancelText: '取消',
                okButtonProps: { danger: true },
                onOk: () => deleteWorkflowMutation.mutateAsync(record.id),
              })
            }}
          >
            删除
          </Button>
        </Space>
      ),
    },
  ]

  // 打开 Workflow 弹窗
  const openWorkflowModal = (workflow?: Workflow) => {
    if (workflow) {
      setEditingWorkflow(workflow)
      workflowForm.setFieldsValue(workflow)
    } else {
      setEditingWorkflow(null)
      workflowForm.resetFields()
    }
    setIsWorkflowModalVisible(true)
  }

  // 处理 Workflow 创建/更新
  const handleWorkflowFinish = async (values: Parameters<typeof createWorkflowMutation.mutateAsync>[0]) => {
    try {
      if (editingWorkflow) {
        await updateWorkflowMutation.mutateAsync({ id: editingWorkflow.id, data: values })
      } else {
        await createWorkflowMutation.mutateAsync(values)
      }
      setIsWorkflowModalVisible(false)
      workflowForm.resetFields()
      setEditingWorkflow(null)
    } catch {
      // Error message is surfaced by mutation onError; keep modal open with user input
    }
  }

  // ============ Job 配置 ============

  const { data: jobOwners, isLoading: jobOwnersLoading } = useJobOwners()
  const { data: availableJobs } = useAvailableJobs()
  const { data: hiddenJobsList } = useHiddenJobsList()
  const createJobOwnerMutation = useCreateJobOwner()
  const updateJobOwnerMutation = useUpdateJobOwner()
  const toggleHiddenMutation = useToggleJobHidden()

  // 构建所有 Job 列表（包含已配置和未配置的）
  const allJobs = useMemo(() => {
    if (!availableJobs) return []

    const jobOwnerMap = new Map(
      jobOwners?.map((jo) => [
        `${jo.workflow_name}-${jo.job_name}`,
        jo,
      ]) || []
    )

    const hiddenMap = new Map(
      hiddenJobsList?.map((v) => [
        `${v.workflow_name}-${v.job_name}`,
        v.is_hidden,
      ]) || []
    )

    return availableJobs.map((job) => {
      const key = `${job.workflow_name}-${job.job_name}`
      const owner = jobOwnerMap.get(key)
      return {
        workflow_name: job.workflow_name,
        job_name: job.job_name,
        owner_id: owner?.id,
        owner: owner?.owner,
        email: owner?.email,
        display_name: owner?.display_name,
        notes: owner?.notes,
        is_hidden: hiddenMap.get(key) || false,
        has_owner: !!owner,
      } as JobConfigItem
    })
  }, [availableJobs, jobOwners, hiddenJobsList])

  // 构建去重后的 workflow 列表（用于筛选）
  const workflowOptions = useMemo(() => {
    return Array.from(new Set(allJobs.map((j) => j.workflow_name))).map((name) => ({
      text: name,
      value: name,
    }))
  }, [allJobs])

  // 构建去重后的责任人选项
  const ownerOptions = useMemo(() => {
    return Array.from(
      new Map(
        jobOwners?.map((o) => [
          o.owner,
          {
            value: o.owner,
            label: o.owner,
            title: o.email ? `${o.owner} (${o.email})` : o.owner,
          },
        ]) || []
      ).values()
    )
  }, [jobOwners])

  // 过滤后的 Job 列表（根据显示隐藏开关）
  const filteredJobs = useMemo(() => {
    if (showHidden) {
      return allJobs.filter((job) => job.is_hidden)
    }
    return allJobs.filter((job) => !job.is_hidden)
  }, [allJobs, showHidden])

  // Job 配置表格列
  const jobColumns = [
    {
      title: 'Workflow',
      dataIndex: 'workflow_name',
      key: 'workflow_name',
      width: 200,
      filters: workflowOptions,
      filteredValue: workflowFilter,
      onFilter: (value: boolean | React.Key, record: JobConfigItem) => record.workflow_name === value,
    },
    {
      title: 'Job 名称',
      dataIndex: 'job_name',
      key: 'job_name',
      width: 300,
      render: (text: string, record: JobConfigItem) => (
        <div className="cibc-job-name-cell">
          <Text>{text}</Text>
          {record.display_name && (
            <Text className="cibc-job-display-name">{record.display_name}</Text>
          )}
        </div>
      ),
    },
    {
      title: '责任人',
      dataIndex: 'owner',
      key: 'owner',
      width: 150,
      render: (owner?: string, record?: JobConfigItem) => {
        if (!owner) return <Text type="secondary">未配置</Text>
        return (
          <Space direction="vertical" size={2}>
            <Tag className="cibc-tag cibc-tag--success">{owner}</Tag>
            {record?.email && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {record.email}
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '显示/隐藏',
      key: 'visibility',
      width: 100,
      render: (_: unknown, record: JobConfigItem) => {
        const rowKey = `${record.workflow_name}-${record.job_name}`
        return (
          <Switch
            checkedChildren="显示"
            unCheckedChildren="隐藏"
            checked={!record.is_hidden}
            loading={!!togglingJobKeys[rowKey]}
            onChange={() => void handleJobToggleHidden(record)}
            size="small"
          />
        )
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 100,
      render: (_: unknown, record: JobConfigItem) => (
        <Button
          type="link"
          size="small"
          onClick={() => openJobModal(record)}
        >
          配置
        </Button>
      ),
    },
  ]

  // 统计信息
  const jobStats = {
    total: allJobs.length,
    visible: allJobs.filter(j => !j.is_hidden).length,
    hidden: allJobs.filter(j => j.is_hidden).length,
    configured: allJobs.filter(j => j.has_owner).length,
  }

  // 切换 Job 显示/隐藏状态
  const handleJobToggleHidden = async (record: JobConfigItem) => {
    const rowKey = `${record.workflow_name}-${record.job_name}`
    const newIsHidden = !record.is_hidden
    setTogglingJobKeys((prev) => ({ ...prev, [rowKey]: true }))
    try {
      await toggleHiddenMutation.mutateAsync({
        workflow_name: record.workflow_name,
        job_name: record.job_name,
        is_hidden: newIsHidden,
      })
      message.success('状态已更新')
    } catch {
      // Error surfaced by hook onError
    } finally {
      setTogglingJobKeys((prev) => {
        const next = { ...prev }
        delete next[rowKey]
        return next
      })
    }
  }

  // 处理 Job 配置创建/更新
  const handleJobFinish = async (values: Omit<import('../services/jobOwners').JobOwnerCreate, 'owner'> & { owner: string | string[] }) => {
    // owner 字段是数组（tags 模式），取第一个元素
    const ownerValue = Array.isArray(values.owner)
      ? values.owner[0] 
      : values.owner
    
    const data = {
      workflow_name: values.workflow_name,
      job_name: values.job_name,
      owner: ownerValue,
      email: values.email,
      display_name: values.display_name,
      notes: values.notes,
    }

    try {
      if (isJobEditMode && selectedJob?.owner_id) {
        await updateJobOwnerMutation.mutateAsync({ ownerId: selectedJob.owner_id, data })
        message.success('更新成功')
      } else {
        await createJobOwnerMutation.mutateAsync(data)
        message.success('创建成功')
      }
      setIsJobModalVisible(false)
      jobForm.resetFields()
      setSelectedJob(null)
    } catch {
      // Error message is surfaced by hook onError; keep modal open with user input
    }
  }

  // 打开 Job 配置弹窗
  const openJobModal = (record: JobConfigItem) => {
    setSelectedJob(record)
    if (record.owner_id) {
      // owner 字段需要转换为数组格式（因为 Select 使用了 mode="tags"）
      jobForm.setFieldsValue({
        ...record,
        owner: record.owner ? [record.owner] : [],
      })
      setIsJobEditMode(true)
    } else {
      jobForm.setFieldsValue({
        workflow_name: record.workflow_name,
        job_name: record.job_name,
      })
      setIsJobEditMode(false)
    }
    setIsJobModalVisible(true)
  }

  return (
    <div className="stripe-page-container cibc-page">
      {/* 页面标题 */}
      <div className="cibc-page-header">
        <Title level={3}>
          CI 看板配置
        </Title>
        <Text type="secondary">
          配置 CI 看板相关规则
        </Text>
      </div>

      {/* 配置选项卡 */}
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        className="stripe-page-tabs"
        items={[
          {
            key: 'workflows',
            label: (
              <Space>
                <SyncOutlined />
                <span>Workflow 管理</span>
              </Space>
            ),
            children: (
              <div>
                {/* 操作栏 */}
                <div className="cibc-toolbar">
                  <div className="cibc-toolbar-left">
                    <Text type="secondary" className="cibc-tabular">
                      共 {workflows.length} 个 Workflow
                    </Text>
                  </div>
                  <div className="cibc-toolbar-right">
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => openWorkflowModal()}
                    >
                      创建 Workflow
                    </Button>
                  </div>
                </div>

                {/* Workflow 列表 */}
                <Card className="cibc-card">
                  <Table
                    columns={workflowColumns}
                    dataSource={workflows}
                    loading={workflowsLoading}
                    rowKey="id"
                    pagination={{
                      pageSize: 20,
                      showSizeChanger: false,
                    }}
                    scroll={{ x: 1000 }}
                  />
                </Card>
              </div>
            ),
          },
          {
            key: 'jobs',
            label: (
              <Space>
                <EyeOutlined />
                <span>Job 配置</span>
              </Space>
            ),
            children: (
              <div>
                {/* 统计卡片 */}
                <div className="cibc-stats-grid">
                  <div className="cibc-stat-card">
                    <div className="cibc-stat-value">{jobStats.total}</div>
                    <div className="cibc-stat-label">总 Job 数</div>
                  </div>
                  <div className="cibc-stat-card cibc-stat-card--success">
                    <div className="cibc-stat-value cibc-stat-value--success">{jobStats.visible}</div>
                    <div className="cibc-stat-label">已显示</div>
                  </div>
                  <div className="cibc-stat-card cibc-stat-card--muted">
                    <div className="cibc-stat-value cibc-stat-value--muted">{jobStats.hidden}</div>
                    <div className="cibc-stat-label">已隐藏</div>
                  </div>
                  <div className="cibc-stat-card cibc-stat-card--brand">
                    <div className="cibc-stat-value cibc-stat-value--brand">{jobStats.configured}</div>
                    <div className="cibc-stat-label">已配置责任人</div>
                  </div>
                </div>

                {/* 操作栏 */}
                <div className="cibc-toolbar">
                  <div className="cibc-toolbar-left">
                    <Text strong>筛选：</Text>
                    <Select
                      mode="multiple"
                      maxTagCount="responsive"
                      placeholder="Workflow"
                      className="cibc-workflow-filter"
                      value={workflowFilter}
                      onChange={setWorkflowFilter}
                      options={workflowOptions}
                      allowClear
                    />
                  </div>
                  <div className="cibc-toolbar-right">
                    <div className="cibc-hidden-toggle">
                      <Text strong>显示隐藏：</Text>
                      <Switch
                        checked={showHidden}
                        onChange={setShowHidden}
                      />
                    </div>
                  </div>
                </div>

                {/* Job 配置列表 */}
                <Card className="cibc-card">
                  <Table
                    columns={jobColumns}
                    dataSource={filteredJobs}
                    loading={jobOwnersLoading}
                    rowKey={(record) => `${record.workflow_name}-${record.job_name}`}
                    pagination={{
                      pageSize: 20,
                      showSizeChanger: false,
                    }}
                    scroll={{ x: 1000 }}
                  />
                </Card>
              </div>
            ),
          },
        ]}
      />

      {/* Workflow 管理弹窗 */}
      <Modal
        title={editingWorkflow ? '编辑 Workflow' : '创建 Workflow'}
        open={isWorkflowModalVisible}
        onCancel={() => {
          if (createWorkflowMutation.isPending || updateWorkflowMutation.isPending) return
          setIsWorkflowModalVisible(false)
          workflowForm.resetFields()
          setEditingWorkflow(null)
        }}
        footer={null}
        width={700}
      >
        <Form
          form={workflowForm}
          layout="vertical"
          onFinish={handleWorkflowFinish}
        >
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="workflow_name"
                label="Workflow 名称"
                rules={[{ required: true, message: '请输入 Workflow 名称' }]}
              >
                <Input placeholder="例如：Nightly-A2" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="workflow_file"
                label="Workflow 文件名"
                rules={[{ required: true, message: '请输入 Workflow 文件名' }]}
                tooltip="GitHub workflow 文件路径"
              >
                <Input placeholder="schedule_nightly_test_a2.yaml" />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col xs={24} sm={8}>
              <Form.Item
                name="hardware"
                label="硬件类型"
                rules={[{ required: true, message: '请选择硬件类型' }]}
              >
                <Select>
                  <Option value="A2">A2</Option>
                  <Option value="A3">A3</Option>
                  <Option value="310P">310P</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="event" label="事件类型" initialValue="schedule">
                <Select>
                  <Option value="">全部（不过滤）</Option>
                  <Option value="schedule">schedule（定时）</Option>
                  <Option value="push">push</Option>
                  <Option value="pull_request">pull_request</Option>
                  <Option value="workflow_dispatch">workflow_dispatch（手动）</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="actor" label="触发人">
                <Input placeholder="留空=不过滤" />
              </Form.Item>
            </Col>
          </Row>

          <Divider className="cibc-section-divider" />

          <Form.Item
            name="materialize_name_regex"
            label="采集名称正则表达式"
            tooltip="CI 同步入库前，匹配 GitHub 返回的实际 Workflow 名称；留空则不按名称过滤。页面仍只展示逻辑名称。"
          >
            <Input allowClear placeholder="例如：^Nightly-A3\s+\(scheduled\)$，留空=不过滤" />
          </Form.Item>

          <Form.Item label="统计 / 物化时间窗口">
            <Space align="center">
              <Form.Item
                name="stats_start_hour"
                noStyle
                initialValue={21}
              >
                <Select
                  className="cibc-hour-select"
                  placeholder="开始"
                  options={Array.from({ length: 24 }, (_, i) => ({ label: `${String(i).padStart(2, '0')}:00`, value: i }))}
                  allowClear
                />
              </Form.Item>
              <Text type="secondary">至</Text>
              <Form.Item
                name="stats_end_hour"
                noStyle
                initialValue={3}
              >
                <Select
                  className="cibc-hour-select"
                  placeholder="结束"
                  options={Array.from({ length: 24 }, (_, i) => ({ label: `${String(i).padStart(2, '0')}:00`, value: i }))}
                  allowClear
                />
              </Form.Item>
            </Space>
            <div className="cibc-field-hint">
              时间窗口仅用于过滤 push / pull_request 等非定时运行；Nightly schedule 运行始终纳入统计，不受此时间窗口限制。人工 workflow_dispatch 触发也不受时间窗口和采集名称正则限制。任一端留空则不按时段过滤。
            </div>
          </Form.Item>

          <Form.Item name="description" label="描述">
            <TextArea rows={3} placeholder="Workflow 描述信息" />
          </Form.Item>

          <Divider className="cibc-section-divider" />

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="auto_failure_analysis_enabled"
                label="自动失败分析"
                initialValue={true}
                valuePropName="checked"
                tooltip="仅控制此 Workflow 的失败 Job 是否由同步任务自动排队分析；不影响 CI 同步、失败追踪和手动分析。"
              >
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="enabled"
                label="启用状态"
                initialValue={true}
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Col>
          </Row>

          <div className="cibc-modal-footer">
            <Button
              disabled={
                createWorkflowMutation.isPending ||
                updateWorkflowMutation.isPending
              }
              onClick={() => {
                setIsWorkflowModalVisible(false)
                workflowForm.resetFields()
                setEditingWorkflow(null)
              }}
            >
              取消
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              loading={
                createWorkflowMutation.isPending ||
                updateWorkflowMutation.isPending
              }
            >
              {editingWorkflow ? '更新' : '创建'}
            </Button>
          </div>
        </Form>
      </Modal>

      {/* Job 配置弹窗 */}
      <Modal
        title={isJobEditMode ? '编辑 Job 责任人' : '配置 Job 责任人'}
        open={isJobModalVisible}
        onCancel={() => {
          if (createJobOwnerMutation.isPending || updateJobOwnerMutation.isPending) return
          setIsJobModalVisible(false)
          jobForm.resetFields()
          setSelectedJob(null)
        }}
        footer={null}
        width={600}
      >
        <Form
          form={jobForm}
          layout="vertical"
          onFinish={handleJobFinish}
        >
          <Form.Item
            name="workflow_name"
            label="Workflow"
            rules={[
              { required: true, message: '请输入 Workflow' },
            ]}
          >
            <Input disabled />
          </Form.Item>

          <Form.Item
            name="job_name"
            label="Job 名称"
            rules={[
              { required: true, message: '请输入 Job 名称' },
            ]}
          >
            <Input disabled />
          </Form.Item>

          <Divider className="cibc-section-divider" />

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="owner"
                label="责任人"
                rules={[
                  { required: true, message: '请输入责任人' },
                ]}
                extra="可选择已有责任人，或直接输入新的责任人"
              >
                <Select
                  placeholder="选择或输入责任人"
                  options={ownerOptions}
                  showSearch
                  allowClear
                  mode="tags"
                  maxCount={1}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="email" label="邮箱">
                <Input placeholder="责任人邮箱" />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="display_name" label="显示名称">
            <Input placeholder="Job 显示名称" />
          </Form.Item>

          <Form.Item name="notes" label="备注">
            <TextArea rows={2} placeholder="备注信息" />
          </Form.Item>

          <div className="cibc-modal-footer">
            <Button
              disabled={createJobOwnerMutation.isPending || updateJobOwnerMutation.isPending}
              onClick={() => {
                setIsJobModalVisible(false)
                jobForm.resetFields()
                setSelectedJob(null)
              }}
            >
              取消
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              loading={
                createJobOwnerMutation.isPending ||
                updateJobOwnerMutation.isPending
              }
            >
              {isJobEditMode ? '更新' : '创建'}
            </Button>
          </div>
        </Form>
      </Modal>
    </div>
  )
}

export default CIBoardConfig
