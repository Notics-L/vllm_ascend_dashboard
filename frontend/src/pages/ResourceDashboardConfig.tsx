import { useEffect, useState } from 'react'
import {
  Button,
  Col,
  Collapse,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd'
import { DeleteOutlined, EditOutlined, ExperimentOutlined, PlusOutlined } from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ColumnsType } from 'antd/es/table'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import {
  KubernetesCluster,
  KubernetesClusterCreate,
  KubernetesClusterUpdate,
  createResourceCluster,
  deleteResourceCluster,
  listResourceClusters,
  testResourceCluster,
  updateResourceCluster,
} from '../services/resourceDashboard'
import { useResourceMetricsConfig, useUpdateResourceMetricsConfig } from '../hooks/useResourceMetrics'
import './ResourceDashboardConfig.css'

const { TextArea } = Input
const { Text } = Typography

const HARDWARE_CLUSTER_NAME_HINT = 'A2 资源池、A3 资源池、A5 资源池、A3-560T 资源池'
const MutedDash = () => <Text type="secondary">—</Text>

function ResourceDashboardConfig() {
  const queryClient = useQueryClient()
  const [form] = Form.useForm()
  const [modalOpen, setModalOpen] = useState(false)
  const [editingCluster, setEditingCluster] = useState<KubernetesCluster | null>(null)
  const [metricsForm] = Form.useForm()

  const { data = [], isLoading, isFetching } = useQuery({
    queryKey: ['resource-clusters-admin'],
    queryFn: listResourceClusters,
  })

  const { data: metricsConfig } = useResourceMetricsConfig()
  const updateMetricsMutation = useUpdateResourceMetricsConfig()

  useEffect(() => {
    if (metricsConfig) {
      metricsForm.setFieldsValue({
        interval_minutes: metricsConfig.interval_minutes,
        retention_days: metricsConfig.retention_days,
      })
    }
  }, [metricsConfig, metricsForm])

  const createMutation = useMutation({
    mutationFn: createResourceCluster,
    onSuccess: () => {
      message.success('集群配置已创建')
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-admin'] })
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-enabled'] })
      queryClient.invalidateQueries({ queryKey: ['resource-dashboard'] })
      setModalOpen(false)
      form.resetFields()
    },
    onError: () => message.error('创建失败'),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: KubernetesClusterUpdate }) => updateResourceCluster(id, data),
    onSuccess: () => {
      message.success('集群配置已更新')
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-admin'] })
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-enabled'] })
      queryClient.invalidateQueries({ queryKey: ['resource-dashboard'] })
      setModalOpen(false)
      setEditingCluster(null)
      form.resetFields()
    },
    onError: () => message.error('更新失败'),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteResourceCluster,
    onSuccess: () => {
      message.success('集群配置已删除')
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-admin'] })
      queryClient.invalidateQueries({ queryKey: ['resource-clusters-enabled'] })
      queryClient.invalidateQueries({ queryKey: ['resource-dashboard'] })
    },
    onError: () => message.error('删除失败'),
  })

  const testMutation = useMutation({
    mutationFn: testResourceCluster,
    onSuccess: (result) => {
      if (result.success) {
        message.success(`${result.message}，节点 ${result.node_count} 个，Pod ${result.pod_count} 个`)
      } else {
        message.error(result.message)
      }
    },
    onError: () => message.error('连接测试失败'),
  })

  const openCreateModal = () => {
    setEditingCluster(null)
    form.resetFields()
    form.setFieldsValue({
      namespaces: 'vllm-project',
      npu_resource_name: 'huawei.com/Ascend910',
      enabled: true,
      display_order: 0,
    })
    setModalOpen(true)
  }

  const openEditModal = (cluster: KubernetesCluster) => {
    setEditingCluster(cluster)
    form.setFieldsValue({
      name: cluster.name,
      description: cluster.description,
      context: cluster.context,
      default_label_selector: cluster.default_label_selector,
      inventory_cluster_names: cluster.inventory_cluster_names,
      namespaces: cluster.namespaces || 'vllm-project',
      npu_resource_name: cluster.npu_resource_name,
      enabled: cluster.enabled,
      display_order: cluster.display_order,
      kubeconfig: undefined,
    })
    setModalOpen(true)
  }

  const submitForm = async () => {
    const values = await form.validateFields()
    const payload = { ...values }

    if (editingCluster) {
      if (!payload.kubeconfig) {
        delete payload.kubeconfig
      }
      updateMutation.mutate({ id: editingCluster.id, data: payload })
    } else {
      createMutation.mutate(payload as KubernetesClusterCreate)
    }
  }

  const saveMetricsConfig = async () => {
    const values = await metricsForm.validateFields()
    updateMetricsMutation.mutate({
      interval_minutes: values.interval_minutes,
      retention_days: values.retention_days,
    }, {
      onSuccess: () => message.success('数据采集配置已更新'),
      onError: () => message.error('配置更新失败'),
    })
  }

  const columns: ColumnsType<KubernetesCluster> = [
    { title: '名称', dataIndex: 'name', width: 160 },
    { title: '描述', dataIndex: 'description', render: value => value || <MutedDash /> },
    {
      title: '台账集群',
      dataIndex: 'inventory_cluster_names',
      render: value => value
        ? (
          <Space size={[4, 4]} wrap className="rc-tag-group">
            {value.split(',').map((item: string) => item.trim()).filter(Boolean).map((item: string) => <Tag key={item}>{item}</Tag>)}
          </Space>
        )
        : <MutedDash />,
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      render: enabled => <Tag color={enabled ? 'green' : 'default'}>{enabled ? '启用' : '停用'}</Tag>,
    },
    {
      title: '命名空间',
      dataIndex: 'namespaces',
      render: value => value
        ? (
          <Space size={[4, 4]} wrap className="rc-tag-group">
            {value.split(',').map((namespace: string) => namespace.trim()).filter(Boolean).map((namespace: string) => <Tag key={namespace}>{namespace}</Tag>)}
          </Space>
        )
        : <MutedDash />,
    },
    { title: 'Label Selector', dataIndex: 'default_label_selector', render: value => value || <MutedDash /> },
    { title: 'NPU 资源名', dataIndex: 'npu_resource_name', width: 180 },
    { title: '排序', dataIndex: 'display_order', width: 80, align: 'right', className: 'rc-num-cell' },
    {
      title: 'Kubeconfig',
      dataIndex: 'kubeconfig_configured',
      width: 120,
      render: configured => <Tag color={configured ? 'green' : 'red'}>{configured ? '已配置' : '未配置'}</Tag>,
    },
    {
      title: '操作',
      width: 240,
      fixed: 'right',
      render: (_, record) => (
        <Space size="small">
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditModal(record)}>编辑</Button>
          <Button size="small" icon={<ExperimentOutlined />} loading={testMutation.isPending} onClick={() => testMutation.mutate(record.id)}>测试</Button>
          <Popconfirm title="确认删除该集群配置？" onConfirm={() => deleteMutation.mutate(record.id)}>
            <Button size="small" danger icon={<DeleteOutlined />}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <div className="stripe-page-container ws-container-scope resource-config-page">
      <header className="ws-page-header">
        <div>
          <h1 className="ws-page-title">资源看板配置</h1>
          <div className="ws-page-meta">配置 Kubernetes 集群、命名空间、Label 过滤和 NPU 资源名</div>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>新增集群</Button>
      </header>

      <section
        className="ws-section-card ws-section-card--flush"
        aria-label="集群配置列表"
        aria-busy={isFetching || undefined}
        style={{ position: 'relative' }}
      >
        {isFetching && !isLoading && <RefreshProgress label="正在刷新集群配置" />}
        <div className="ws-section-body">
          {isLoading && data.length === 0 ? (
            <LoadingState layout="section" label="正在加载集群配置" />
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="集群配置列表">
              <Table<KubernetesCluster>
                className="workspace-table rc-table"
                rowKey="id"
                dataSource={data}
                columns={columns}
                scroll={{ x: 1200 }}
              />
            </div>
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--compact" aria-label="数据采集配置">
        <div className="ws-section-body">
          <Collapse
            ghost
            className="rc-collapse"
            items={[
              {
                key: 'metrics',
                label: '数据采集配置',
                children: (
                  <Form
                    form={metricsForm}
                    layout="vertical"
                    className="rc-metrics-form"
                    initialValues={{
                      interval_minutes: metricsConfig?.interval_minutes ?? 1,
                      retention_days: metricsConfig?.retention_days ?? 30,
                    }}
                  >
                    <Row gutter={[20, 0]}>
                      <Col xs={24} sm={12}>
                        <Form.Item name="interval_minutes" label="采集间隔（分钟）" rules={[{ required: true }]} extra="NPU 指标采集频率，1-60 分钟">
                          <InputNumber min={1} max={60} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col xs={24} sm={12}>
                        <Form.Item name="retention_days" label="数据保留天数" rules={[{ required: true }]} extra="超过保留期的历史数据将自动清理，1-365 天">
                          <InputNumber min={1} max={365} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Divider className="rc-divider" />
                    <Form.Item className="rc-form-submit">
                      <Button type="primary" onClick={saveMetricsConfig} loading={updateMetricsMutation.isPending}>保存配置</Button>
                    </Form.Item>
                  </Form>
                ),
              },
            ]}
          />
        </div>
      </section>

      <Modal
        className="rc-cluster-modal"
        title={editingCluster ? '编辑 Kubernetes 集群' : '新增 Kubernetes 集群'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={submitForm}
        confirmLoading={createMutation.isPending || updateMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <div className="rc-modal-hint">
            <Text type="secondary">
              硬件资源池名称建议包含型号：{HARDWARE_CLUSTER_NAME_HINT}。看板会自动按型号排序并显示硬件标签，A3-560T 会汇总到 A3 卡片中。
            </Text>
          </div>
          <Divider orientation="left" plain className="rc-form-divider">基础信息</Divider>
          <Row gutter={[16, 0]}>
            <Col xs={24} md={12}>
              <Form.Item name="name" label="集群名称" rules={[{ required: true, message: '请输入集群名称' }]}>
                <Input placeholder="例如：A2 资源池、A3 资源池、A5 资源池、A3-560T 资源池" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="description" label="描述">
                <Input placeholder="集群用途或备注" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item
            name="inventory_cluster_names"
            label="台账集群名/别名"
            extra="用于把该资源池实时指标叠加到资源拓扑；多个用英文逗号分隔，例如 cn12-001,gy-001"
          >
            <Input placeholder="cn12-001,gy-001" />
          </Form.Item>

          <Divider orientation="left" plain className="rc-form-divider">集群连接</Divider>
          <Form.Item
            name="kubeconfig"
            label="Kubeconfig"
            rules={editingCluster ? [] : [{ required: true, message: '请输入 kubeconfig' }]}
            extra={editingCluster ? '编辑时留空表示不更新 kubeconfig' : undefined}
          >
            <TextArea rows={8} placeholder="粘贴 kubeconfig YAML 内容" />
          </Form.Item>
          <Row gutter={[16, 0]}>
            <Col xs={24} md={12}>
              <Form.Item name="context" label="Context">
                <Input placeholder="留空使用 kubeconfig 当前 context" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="default_label_selector" label="默认 Label Selector">
                <Input placeholder="app=vllm,team=infra" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" plain className="rc-form-divider">采集与展示</Divider>
          <Row gutter={[16, 0]}>
            <Col xs={24} md={12}>
              <Form.Item
                name="namespaces"
                label="命名空间"
                rules={[{ required: true, message: '请输入命名空间' }]}
                extra="多个命名空间请用英文逗号分隔"
              >
                <Input placeholder="vllm-project, another-namespace" />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="npu_resource_name" label="NPU 资源名" rules={[{ required: true, message: '请输入 NPU 资源名' }]}>
                <Input placeholder="huawei.com/Ascend910" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="display_order" label="排序">
                <InputNumber style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="enabled" label="启用" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>
    </div>
  )
}

export default ResourceDashboardConfig
