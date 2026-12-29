import { errorText, responseErrorText } from '../utils/requestError'
import { usePermissions } from '../hooks/usePermissions'
import { useQuery } from '@tanstack/react-query'
import { useState, useEffect, useMemo, useRef, useCallback, type ReactNode } from 'react'
import {
  App,
  Card,
  Tabs,
  Space,
  Button,
  Descriptions,
  Tag,
  Form,
  Input,
  InputNumber,
  Modal,
  Alert,
  Typography,
  Timeline,
  Empty,
  Table,
  Select,
  Row,
  Col,
  Popconfirm,
  Spin,
} from 'antd'
import {
  SettingOutlined,
  SaveOutlined,
  SyncOutlined,
  MergeOutlined,
  UserOutlined,
  ClockCircleOutlined,
  PlusOutlined
} from '@ant-design/icons'
import { GeometricStatusGlyph, type GeometricStatus } from '../components/charts/primitives'
import { getDashboardConfig, updateModelSupportMatrix, getForceMergeRecords, type ModelSupportEntry, type ProjectDashboardConfig } from '../services/projectDashboard'
import dayjs from 'dayjs'
import type { ColumnsType } from 'antd/es/table'
import './ProjectBoardConfig.css'

const { Text } = Typography

interface ModelSupportEntryWithKey extends ModelSupportEntry {
  key: string
}

// 特性列类型定义
interface FeatureColumn {
  key: string
  title: string
  width: number
  type: 'toggle' | 'multiSelect' | 'input'
  options?: string[]
  placeholder?: string
}

// 默认特性列定义（支持自定义扩展）
const DEFAULT_FEATURE_COLUMNS: FeatureColumn[] = [
  { key: 'chunked_prefill', title: 'Chunked Prefill', width: 100, type: 'toggle' },
  { key: 'automatic_prefix_cache', title: 'APC', width: 80, type: 'toggle' },
  { key: 'lora', title: 'LoRA', width: 80, type: 'toggle' },
  { key: 'speculative_decoding', title: 'Spec Dec', width: 90, type: 'toggle' },
  { key: 'async_scheduling', title: 'Async Sched', width: 90, type: 'toggle' },
  { key: 'tensor_parallel', title: 'TP', width: 70, type: 'toggle' },
  { key: 'pipeline_parallel', title: 'PP', width: 70, type: 'toggle' },
  { key: 'expert_parallel', title: 'EP', width: 70, type: 'toggle' },
  { key: 'data_parallel', title: 'DP', width: 70, type: 'toggle' },
  { key: 'prefilled_decode_disaggregation', title: 'PD 分离', width: 80, type: 'toggle' },
  { key: 'piecewise_aclgraph', title: 'Piecewise Graph', width: 100, type: 'toggle' },
  { key: 'fullgraph_aclgraph', title: 'Full Graph', width: 90, type: 'toggle' },
  { key: 'mlp_weight_prefetch', title: 'MLP Prefetch', width: 100, type: 'toggle' },
]

// 预定义的特性选项

// 支持状态选项（几何双编码，禁止 OS 原生状态 Emoji）
const SUPPORT_OPTIONS: Array<{
  value: string
  glyphStatus: GeometricStatus
  label: ReactNode
}> = [
  {
    value: 'supported',
    glyphStatus: 'supported',
    label: <GeometricStatusGlyph status="supported" label="支持" size={14} />,
  },
  {
    value: 'experimental',
    glyphStatus: 'experimental',
    label: <GeometricStatusGlyph status="experimental" label="实验" size={14} />,
  },
  {
    value: 'not_supported',
    glyphStatus: 'unsupported',
    label: <GeometricStatusGlyph status="unsupported" label="不支持" size={14} />,
  },
  {
    value: 'untested',
    glyphStatus: 'untested',
    label: <GeometricStatusGlyph status="untested" label="未测试" size={14} />,
  },
]

function readOnlyCell(value: ModelSupportEntry[string]) {
  if (typeof value === 'boolean') {
    return (
      <GeometricStatusGlyph
        status={value ? 'supported' : 'unsupported'}
        label={value ? '支持' : '不支持'}
        size={14}
      />
    )
  }
  return value === '' || value == null ? '—' : value
}

function ProjectBoardConfig() {
  const { message, modal } = App.useApp()
  const can = usePermissions()
  const canEditMatrix = can('project.matrix')
  const canViewHistory = can('project.merge_history')
  const [configs, setConfigs] = useState<ProjectDashboardConfig[]>([])
  const [configsLoading, setConfigsLoading] = useState(false)


  const [modelEntries, setModelEntries] = useState<ModelSupportEntryWithKey[]>([])
  const [featureColumns, setFeatureColumns] = useState<FeatureColumn[]>(DEFAULT_FEATURE_COLUMNS)
  const [isFeatureModalOpen, setIsFeatureModalOpen] = useState(false)
  const [isFeatureEditModalOpen, setIsFeatureEditModalOpen] = useState(false)
  const [editingFeature, setEditingFeature] = useState<FeatureColumn | null>(null)
  const [featureFormType, setFeatureFormType] = useState<string>('toggle')
  const [featureForm] = Form.useForm()
  const [originalModelEntries, setOriginalModelEntries] = useState<ModelSupportEntryWithKey[]>([])
  const [originalFeatureColumns, setOriginalFeatureColumns] = useState<FeatureColumn[]>(DEFAULT_FEATURE_COLUMNS)

  const [selectedTab, setSelectedTab] = useState('model')
  const activeTabKey = canViewHistory ? selectedTab : 'model'
  const history = useQuery({
    queryKey: ['project-force-merge-records'],
    queryFn: getForceMergeRecords,
    enabled: canViewHistory && activeTabKey === 'forcemerge',
  })
  const forceMergeRecords = canViewHistory ? history.data?.records ?? [] : []

  // 检测数据变化
  const hasChanges = useMemo(() => {
    const modelChanged = JSON.stringify(modelEntries) !== JSON.stringify(originalModelEntries)
    const featuresChanged = JSON.stringify(featureColumns) !== JSON.stringify(originalFeatureColumns)
    return modelChanged || featuresChanged
  }, [modelEntries, featureColumns, originalModelEntries, originalFeatureColumns])

  const hasChangesRef = useRef(false)
  hasChangesRef.current = hasChanges

  const existingSeries = useMemo(
    () => Array.from(new Set(modelEntries.map((e) => e.series))).filter(Boolean),
    [modelEntries],
  )

  const loadConfigs = useCallback(async () => {
    setConfigsLoading(true)
    try {
      const data = await getDashboardConfig()
      setConfigs(data.configs)
    } catch (error) {
      message.error('加载配置失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setConfigsLoading(false)
    }
  }, [message])

  // 加载配置
  useEffect(() => {
    void loadConfigs()
  }, [loadConfigs])

  // 当切换到模型 tab 或配置更新时加载模型矩阵（存在未保存修改时不覆盖）
  useEffect(() => {
    if (activeTabKey !== 'model' || !configs.length) return
    if (hasChangesRef.current) return
    const matrixConfig = configs.find(c => c.config_key === 'model_support_matrix')
    if (matrixConfig && matrixConfig.config_value) {
      // 从数据库配置加载特性列
      if (matrixConfig.config_value.featureColumns) {
        setFeatureColumns(matrixConfig.config_value.featureColumns)
        setOriginalFeatureColumns(matrixConfig.config_value.featureColumns)
      }
      // 从数据库配置加载模型数据
      if (matrixConfig.config_value.entries) {
        const entries = matrixConfig.config_value.entries.map((e, idx: number) => ({
          ...e,
          key: `${idx}-${e.model_name}`,
        }))
        setModelEntries(entries)
        setOriginalModelEntries(entries)
      }
    } else {
      // 数据库没有配置时，使用空列表
      setModelEntries([])
      setOriginalModelEntries([])
    }
  }, [activeTabKey, configs])

  // 保存模型矩阵
  const handleSaveModelMatrix = async () => {
    if (!canEditMatrix) return
    try {
      // 移除 key 字段，只保存数据字段
      const entries = modelEntries.map(({ key: _key, ...rest }) => rest)
      // 保存模型数据和特性列配置
      await updateModelSupportMatrix({ entries, featureColumns })
      message.success('模型支持矩阵已保存')
      // 更新原始数据状态
      setOriginalModelEntries(modelEntries)
      setOriginalFeatureColumns(featureColumns)
      hasChangesRef.current = false
      // 重新加载配置
      await loadConfigs()
    } catch (error) {
      message.error('保存失败：' + (responseErrorText(error) || errorText(error)))
    }
  }

  // 添加模型条目
  const handleAddModelEntry = () => {
    const newEntry: ModelSupportEntryWithKey = {
      key: `new-${Date.now()}`,
      model_name: '',
      series: 'Other',
      support: 'untested',
      note: null,
      doc_link: null,
      weight_format: null,
      kv_cache_type: null,
      supported_hardware: null,
      chunked_prefill: null,
      automatic_prefix_cache: null,
      lora: null,
      speculative_decoding: null,
      async_scheduling: null,
      tensor_parallel: null,
      pipeline_parallel: null,
      expert_parallel: null,
      data_parallel: null,
      prefilled_decode_disaggregation: null,
      piecewise_aclgraph: null,
      fullgraph_aclgraph: null,
      max_model_len: null,
      mlp_weight_prefetch: null,
    }
    setModelEntries([...modelEntries, newEntry])
  }

  // 编辑模型条目（用于打开详情弹窗，如果需要）

  // 删除模型条目
  const handleDeleteModelEntry = (key: string) => {
    setModelEntries(modelEntries.filter(e => e.key !== key))
  }

  // ============ 特性列管理 ============

  // 打开特性管理弹窗
  const handleOpenFeatureManage = () => {
    setIsFeatureModalOpen(true)
  }

  // 打开添加特性弹窗
  const handleAddFeature = () => {
    setEditingFeature(null)
    featureForm.resetFields()
    featureForm.setFieldsValue({
      type: 'toggle',
      width: 80,
    })
    setFeatureFormType('toggle')
    setIsFeatureEditModalOpen(true)
  }

  // 编辑特性列
  const handleEditFeature = (feature: FeatureColumn) => {
    setEditingFeature(feature)
    featureForm.setFieldsValue({
      ...feature,
      options: Array.isArray(feature.options)
        ? feature.options.join(', ')
        : feature.options ?? '',
    })
    setFeatureFormType(feature.type)
    setIsFeatureEditModalOpen(true)
  }

  // 删除特性列
  const handleDeleteFeature = (key: string) => {
    const feature = featureColumns.find(f => f.key === key)
    modal.confirm({
      title: '确认删除',
      content: `确定要删除特性列"${feature?.title}"吗？该操作会从所有模型数据中删除此字段。`,
      okText: '确定',
      cancelText: '取消',
      okType: 'danger',
      onOk: () => {
        setFeatureColumns(featureColumns.filter(f => f.key !== key))
        // 同时从所有条目中删除该字段
        setModelEntries(modelEntries.map(entry => {
          const newEntry = { ...entry }
          delete newEntry[key]
          return newEntry
        }))
        message.success('特性列已删除')
      },
    })
  }

  // 保存特性列
  const handleSaveFeature = (values: Omit<FeatureColumn, 'options'> & { options?: string | string[] }) => {
    // 处理选项字段：兼容逗号分隔的字符串和字符串数组
    let options: string[] | undefined
    if (Array.isArray(values.options)) {
      options = values.options.map((s) => String(s).trim()).filter(Boolean)
    } else if (typeof values.options === 'string') {
      options = values.options.split(',').map((s) => s.trim()).filter(Boolean)
    }
    if (options && options.length === 0) {
      options = undefined
    }

    const featureData: FeatureColumn = {
      key: values.key,
      title: values.title,
      width: values.width,
      type: values.type,
      options: values.type === 'multiSelect' ? options : undefined,
    }

    if (editingFeature) {
      // 编辑模式：更新现有列
      if (editingFeature.key !== values.key) {
        // key 改变了，需要迁移数据
        setModelEntries(modelEntries.map(entry => {
          const newEntry = { ...entry }
          newEntry[values.key] = newEntry[editingFeature.key]
          delete newEntry[editingFeature.key]
          return newEntry
        }))
      }
      setFeatureColumns(featureColumns.map(f => 
        f.key === editingFeature.key ? featureData : f
      ))
      message.success('特性列已更新')
    } else {
      // 新增模式
      if (featureColumns.some(f => f.key === values.key)) {
        message.error('特性列已存在')
        return
      }
      setFeatureColumns([...featureColumns, featureData])
      message.success('特性列已添加')
    }
    setIsFeatureEditModalOpen(false)
    featureForm.resetFields()
  }

  // 重置为默认特性列
  const handleResetFeatures = () => {
    modal.confirm({
      title: '确认重置',
      content: '确定要重置为默认特性列吗？自定义的特性列将丢失。',
      okText: '确定',
      cancelText: '取消',
      onOk: () => {
        setFeatureColumns(DEFAULT_FEATURE_COLUMNS)
        message.success('已重置为默认特性列')
      },
    })
  }

  // 模型表格列定义（支持内联编辑）
  const modelColumns: ColumnsType<ModelSupportEntryWithKey> = [
    {
      title: '模型名称',
      dataIndex: 'model_name',
      key: 'model_name',
      width: 180,
      fixed: 'left',
      sorter: (a, b) => a.model_name.localeCompare(b.model_name),
      render: (model_name: string, record: ModelSupportEntryWithKey) => (
        <Input
          value={model_name}
          onChange={(e) => handleUpdateEntryField(record.key, 'model_name', e.target.value)}
          placeholder="模型名称"
          size="small"
          style={{ width: '100%' }}
        />
      ),
    },
    {
      title: '系列',
      dataIndex: 'series',
      key: 'series',
      width: 130,
      render: (series: string, record: ModelSupportEntryWithKey) => (
        <SeriesSelect
          value={series}
          options={existingSeries}
          onChange={(value) => handleUpdateEntryField(record.key, 'series', value)}
        />
      ),
    },
    {
      title: '支持状态',
      dataIndex: 'support',
      key: 'support',
      width: 110,
      render: (support: string, record: ModelSupportEntryWithKey) => {
        return (
          <Select
            value={support}
            onChange={(value) => handleUpdateEntryField(record.key, 'support', value)}
            options={SUPPORT_OPTIONS}
            style={{ width: '100%' }}
            size="small"
            styles={{ popup: { root: { minWidth: '120px' } } }}
          />
        )
      },
    },
    {
      title: '支持硬件',
      dataIndex: 'supported_hardware',
      key: 'supported_hardware',
      width: 150,
      render: (hardware: string | null, record: ModelSupportEntryWithKey) => {
        // 将存储的字符串转换为数组
        const hardwareArray = hardware ? hardware.split('/').filter(Boolean) : []
        return (
          <Select
            mode="multiple"
            value={hardwareArray}
            onChange={(values) => handleUpdateEntryField(record.key, 'supported_hardware', values.join('/'))}
            options={['A2', 'A3', '310P'].map(h => ({ label: h, value: h }))}
            placeholder="选择硬件"
            style={{ width: '100%' }}
            size="small"
            maxTagCount="responsive"
          />
        )
      },
    },
    {
      title: 'Max Len',
      dataIndex: 'max_model_len',
      key: 'max_model_len',
      width: 100,
      render: (value: string | number | null, record: ModelSupportEntryWithKey) => (
        <Input
          value={value || ''}
          onChange={(e) => handleUpdateEntryField(record.key, 'max_model_len', e.target.value)}
          placeholder="如：128k"
          size="small"
          style={{ width: '100%' }}
        />
      ),
    },
    {
      title: '权重格式',
      dataIndex: 'weight_format',
      key: 'weight_format',
      width: 180,
      render: (value: string | null, record: ModelSupportEntryWithKey) => {
        // 将存储的字符串转换为数组
        const valueArray = value ? value.split('/').filter(Boolean) : []
        return (
          <Select
            mode="multiple"
            value={valueArray}
            onChange={(values) => handleUpdateEntryField(record.key, 'weight_format', values.join('/'))}
            options={[
              { label: 'BFloat16', value: 'BFloat16' },
              { label: 'Float16', value: 'Float16' },
              { label: 'W8A8', value: 'W8A8' },
              { label: 'W4A8', value: 'W4A8' },
              { label: 'W4A16', value: 'W4A16' },
              { label: 'W8A16', value: 'W8A16' },
              { label: 'HiFloat8', value: 'HiFloat8' },
              { label: 'FP8', value: 'FP8' },
              { label: 'MXFP8', value: 'MXFP8' },
            ]}
            placeholder="选择权重格式"
            style={{ width: '100%' }}
            size="small"
            maxTagCount="responsive"
          />
        )
      },
    },
    {
      title: 'KV Cache',
      dataIndex: 'kv_cache_type',
      key: 'kv_cache_type',
      width: 150,
      render: (value: string | null, record: ModelSupportEntryWithKey) => {
        // 将存储的字符串转换为数组
        const valueArray = value ? value.split('/').filter(Boolean) : []
        return (
          <Select
            mode="multiple"
            value={valueArray}
            onChange={(values) => handleUpdateEntryField(record.key, 'kv_cache_type', values.join('/'))}
            options={[
              { label: 'BFloat16', value: 'BFloat16' },
              { label: 'Float16', value: 'Float16' },
              { label: 'FP8', value: 'FP8' },
              { label: 'Int8', value: 'Int8' },
            ]}
            placeholder="选择 KV Cache"
            style={{ width: '100%' }}
            size="small"
            maxTagCount="responsive"
          />
        )
      },
    },
    // 动态生成特性列
    ...featureColumns.map(col => ({
      title: col.title,
      dataIndex: col.key,
      key: col.key,
      width: col.width,
      render: (_: unknown, record: ModelSupportEntryWithKey) => {
        const value = record[col.key]
        
        if (col.type === 'multiSelect') {
          // 将存储的字符串转换为数组
          const valueArray = typeof value === 'string' ? value.split('/').filter(Boolean) : []
          return (
            <Select
              mode="multiple"
              value={valueArray}
              onChange={(values) => handleUpdateEntryField(record.key, col.key, values.join('/'))}
              options={col.options?.map(opt => ({ label: opt, value: opt }))}
              placeholder="选择"
              style={{ width: '100%' }}
              size="small"
              maxTagCount="responsive"
            />
          )
        } else if (col.type === 'toggle') {
          return (
            <FeatureToggle
              value={value as boolean | null | undefined}
              onChange={(val) => handleUpdateEntryField(record.key, col.key, val)}
            />
          )
        } else if (col.type === 'input') {
          return (
            <Input
              value={typeof value === 'boolean' ? String(value) : value || ''}
              onChange={(e) => handleUpdateEntryField(record.key, col.key, e.target.value)}
              placeholder={col.placeholder || ''}
              size="small"
              style={{ width: '100%' }}
            />
          )
        }
        return null
      },
    })),
    {
      title: '文档',
      key: 'doc_link',
      dataIndex: 'doc_link',
      width: 150,
      render: (link: string | null, record: ModelSupportEntryWithKey) => (
        <Input
          value={link || ''}
          onChange={(e) => handleUpdateEntryField(record.key, 'doc_link', e.target.value)}
          placeholder="如：https://docs.example.com"
          size="small"
          style={{ width: '100%' }}
        />
      ),
    },
    {
      title: '备注',
      dataIndex: 'note',
      key: 'note',
      width: 150,
      render: (note: string | null, record: ModelSupportEntryWithKey) => (
        <Input
          value={note || ''}
          onChange={(e) => handleUpdateEntryField(record.key, 'note', e.target.value)}
          placeholder="备注说明"
          size="small"
          style={{ width: '100%' }}
        />
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 80,
      fixed: 'right',
      render: (_: unknown, record: ModelSupportEntryWithKey) => (
        <Popconfirm
          title="确定要删除此模型吗？"
          onConfirm={() => handleDeleteModelEntry(record.key)}
          okText="确定"
          cancelText="取消"
        >
          <Button size="small" danger type="text">删除</Button>
        </Popconfirm>
      ),
    },
  ]

  // 更新条目字段
  const handleUpdateEntryField = (key: string, field: string, value: ModelSupportEntry[string]) => {
    setModelEntries(modelEntries.map(entry => {
      if (entry.key === key) {
        return { ...entry, [field]: value }
      }
      return entry
    }))
  }

  const visibleColumns = canEditMatrix ? modelColumns : modelColumns
    .filter(column => column.key !== 'actions')
    .map(column => ({
      ...column,
      render: column.key === 'support'
        ? (value: string) => SUPPORT_OPTIONS.find(option => option.value === value)?.label ?? readOnlyCell(value)
        : readOnlyCell,
    }))

  const modelTabContent = (
    <div>
      <Card
        className="pbc-card"
        title="模型支持矩阵"
        extra={canEditMatrix && (
          <Space wrap align="center">
            <Button
              icon={<SettingOutlined />}
              onClick={handleOpenFeatureManage}
            >
              管理特性列
            </Button>
            <Button
              icon={<PlusOutlined />}
              type="primary"
              onClick={handleAddModelEntry}
            >
              添加模型
            </Button>
            <Button
              icon={<SaveOutlined />}
              onClick={handleSaveModelMatrix}
              type={hasChanges ? 'primary' : 'default'}
            >
              保存所有更改 {hasChanges && <span className="pbc-unsaved-dot">●</span>}
            </Button>
          </Space>
        )}
      >
        <div className="pbc-hint-bar">
          <Text type="secondary">
            {canEditMatrix ? '提示：所有字段都支持直接编辑，点击特性列可快速切换状态。可点击"管理特性列"自定义特性' : '只读'}
          </Text>
          <div className="pbc-hint-meta">
            <Tag className="pbc-tag pbc-tag--neutral">{modelEntries.length} 个模型</Tag>
            <Tag className="pbc-tag pbc-tag--brand">{featureColumns.length} 个特性列</Tag>
          </div>
        </div>
        {configsLoading && modelEntries.length === 0 ? (
          <div className="pbc-loading-state">
            <Spin />
          </div>
        ) : modelEntries.length === 0 ? (
          <div className="pbc-empty-state">
            <Empty description={canEditMatrix ? "暂无模型配置，请点击右上角'添加模型'按钮开始配置" : '暂无模型配置'} />
          </div>
        ) : (
          <Table
            columns={visibleColumns}
            dataSource={modelEntries}
            loading={configsLoading}
            rowKey="key"
            pagination={{ pageSize: 15 }}
            scroll={{ x: 1600 }}
            size="small"
          />
        )}
      </Card>
    </div>
  )

  const forceMergeTabContent = (
    <Card className="pbc-card" title="强行合入 PR 记录">
      {history.isError ? (
        <Alert type="error" showIcon message="加载合入记录失败" description={responseErrorText(history.error) || errorText(history.error)} />
      ) : history.isLoading ? (
        <div className="pbc-loading-state">
          <Spin />
        </div>
      ) : forceMergeRecords.length === 0 ? (
        <div className="pbc-empty-state">
          <Empty description="暂无强行合入记录" />
        </div>
      ) : (
        <Timeline
          className="pbc-timeline"
          items={forceMergeRecords.map(record => ({
            key: `${record.pr_number}-${record.merged_at}`,
            color: 'var(--status-danger)',
            children: (
              <Card size="small" className="pbc-merge-card">
                <Descriptions column={2} bordered size="small">
                  <Descriptions.Item label="PR" span={2}>
                    <a
                      href={`https://github.com/vllm-project/vllm-ascend/pull/${record.pr_number}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="pbc-merge-link"
                    >
                      #{record.pr_number} - {record.pr_title}
                    </a>
                  </Descriptions.Item>
                  <Descriptions.Item label="合入时间">
                    <ClockCircleOutlined className="pbc-merge-meta-icon" />
                    <span className="pbc-tabular">
                      {dayjs(record.merged_at).format('YYYY-MM-DD HH:mm:ss')}
                    </span>
                  </Descriptions.Item>
                  <Descriptions.Item label="操作人">
                    <UserOutlined className="pbc-merge-meta-icon" />
                    <span className="pbc-tabular">
                      {record.merged_by_username} (ID: {record.merged_by_user_id})
                    </span>
                  </Descriptions.Item>
                  <Descriptions.Item label="Merge SHA" span={2}>
                    <Tag className="pbc-tag pbc-tag--brand pbc-tabular">{record.merge_sha?.slice(0, 7) || 'N/A'}</Tag>
                  </Descriptions.Item>
                </Descriptions>
              </Card>
            ),
          }))}
        />
      )}
    </Card>
  )

  const tabItems = [
    {
      key: 'model',
      label: (
        <Space>
          <SettingOutlined />
          模型支持矩阵
        </Space>
      ),
      children: modelTabContent,
    },
    ...(canViewHistory ? [{
      key: 'forcemerge',
      label: (
        <Space>
          <MergeOutlined />
          强行合入记录
        </Space>
      ),
      children: forceMergeTabContent,
    }] : []),
  ]

  return (
    <div className="stripe-page-container pbc-page">
      {/* Tab 页 */}
      <Tabs
        activeKey={activeTabKey}
        onChange={setSelectedTab}
        className="stripe-page-tabs"
        items={tabItems}
      />

      {/* 特性列管理弹窗 */}
      <Modal
        title="管理特性列"
        open={canEditMatrix && isFeatureModalOpen}
        onCancel={() => setIsFeatureModalOpen(false)}
        width={800}
        footer={
          <Space style={{ justifyContent: 'flex-end' }}>
            <Button onClick={() => setIsFeatureModalOpen(false)}>关闭</Button>
            <Button danger icon={<SyncOutlined />} onClick={handleResetFeatures}>
              重置为默认
            </Button>
          </Space>
        }
      >
        <Alert
          message="特性列管理"
          description="您可以添加、编辑或删除特性列。自定义的特性列会立即应用到表格中。点击'添加特性列'按钮开始添加。"
          type="info"
          showIcon
          className="pbc-modal-alert"
        />

        <div className="pbc-modal-toolbar">
          <Text type="secondary" className="pbc-tabular">
            当前共 {featureColumns.length} 个特性列
          </Text>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAddFeature}>
            添加特性列
          </Button>
        </div>

        <Table
          columns={[
            { title: '列名', dataIndex: 'title', key: 'title' },
            { title: '字段 Key', dataIndex: 'key', key: 'key', render: (k: string) => <Text code>{k}</Text> },
            {
              title: '类型',
              dataIndex: 'type',
              key: 'type',
              render: (type: string) => {
                const typeMap: Record<string, { label: string; cls: string }> = {
                  toggle: { label: '切换', cls: 'pbc-tag--success' },
                  multiSelect: { label: '多选', cls: 'pbc-tag--brand' },
                  input: { label: '输入', cls: 'pbc-tag--neutral' },
                }
                const item = typeMap[type]
                return (
                  <Tag className={`pbc-tag ${item?.cls || 'pbc-tag--neutral'}`}>
                    {item?.label || type}
                  </Tag>
                )
              },
            },
            { title: '宽度', dataIndex: 'width', key: 'width', render: (w: number) => <span className="pbc-tabular">{`${w}px`}</span> },
            {
              title: '操作',
              key: 'action',
              render: (_: unknown, record: FeatureColumn) => (
                <Space>
                  <Button size="small" onClick={() => handleEditFeature(record)}>编辑</Button>
                  <Button size="small" danger onClick={() => handleDeleteFeature(record.key)}>删除</Button>
                </Space>
              ),
            },
          ]}
          dataSource={featureColumns}
          rowKey="key"
          pagination={false}
          size="small"
        />
      </Modal>

      {/* 添加/编辑特性列弹窗 */}
      <Modal
        title={editingFeature ? '编辑特性列' : '添加特性列'}
        open={canEditMatrix && isFeatureEditModalOpen}
        onCancel={() => {
          setIsFeatureEditModalOpen(false)
          featureForm.resetFields()
          setEditingFeature(null)
        }}
        width={600}
        footer={null}
      >
        <Form
          form={featureForm}
          layout="vertical"
          onFinish={handleSaveFeature}
          initialValues={{
            type: 'toggle',
            width: 80,
          }}
        >
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="title"
                label="列标题"
                rules={[{ required: true, message: '请输入列标题' }]}
              >
                <Input placeholder="自定义特性" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="key"
                label="字段 Key"
                rules={[{ required: true, message: '请输入字段 Key' }]}
                extra="英文字母和下划线"
              >
                <Input placeholder="custom_feature" disabled={!!editingFeature} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="width"
                label="列宽度"
                rules={[{ required: true, message: '请输入列宽度' }]}
              >
                <InputNumber min={60} max={300} style={{ width: '100%' }} addonAfter="px" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="type"
                label="字段类型"
                rules={[{ required: true, message: '请选择字段类型' }]}
              >
                <Select
                  options={[
                    { label: '切换按钮（支持 / 不支持 / 未设置）', value: 'toggle' },
                    { label: '多选下拉', value: 'multiSelect' },
                    { label: '文本输入', value: 'input' },
                  ]}
                  onChange={(value) => setFeatureFormType(value)}
                />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item
            name="options"
            label="选项列表（仅多选类型需要）"
            extra="多个选项用逗号分隔，如：Option1,Option2,Option3"
          >
            <Input 
              placeholder="Option1,Option2,Option3" 
              disabled={featureFormType !== 'multiSelect'}
            />
          </Form.Item>
          <div className="pbc-modal-footer">
            <Button onClick={() => {
              setIsFeatureEditModalOpen(false)
              featureForm.resetFields()
              setEditingFeature(null)
            }}>
              取消
            </Button>
            <Button type="primary" htmlType="submit">
              保存
            </Button>
          </div>
        </Form>
      </Modal>
    </div>
  )
}

export default ProjectBoardConfig

// 系列选择组件：搜索输入仅更新局部选项，确认选择时才写入行数据
function SeriesSelect({
  value,
  options,
  onChange,
}: {
  value: string
  options: string[]
  onChange: (val: string) => void
}) {
  const [searchText, setSearchText] = useState('')
  const mergedOptions = useMemo(() => {
    const trimmed = searchText.trim()
    const set = new Set(options)
    if (value) set.add(value)
    if (trimmed) set.add(trimmed)
    return Array.from(set).map((s) => ({ label: s, value: s }))
  }, [options, value, searchText])

  return (
    <Select
      value={value || undefined}
      showSearch
      allowClear
      placeholder="输入或选择系列"
      style={{ width: '100%' }}
      size="small"
      options={mergedOptions}
      filterOption={(input, option) =>
        (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
      }
      onSearch={(val) => setSearchText(val)}
      onChange={(val) => {
        onChange(val ?? '')
        setSearchText('')
      }}
      onBlur={() => setSearchText('')}
    />
  )
}

// 特性切换按钮组件
function FeatureToggle({ value, onChange }: { value: boolean | null | undefined; onChange: (val: boolean | null) => void }) {
  const handleClick = () => {
    if (value === true) onChange(false)
    else if (value === false) onChange(null)
    else onChange(true)
  }

  const glyphStatus: GeometricStatus =
    value === true ? 'supported' : value === false ? 'unsupported' : 'untested'
  const statusHint =
    value === true
      ? '支持（点击切换为不支持）'
      : value === false
        ? '不支持（点击切换为未设置）'
        : '未设置（点击切换为支持）'

  return (
    <Button
      block
      size="small"
      onClick={handleClick}
      title={statusHint}
      aria-label={statusHint}
      className={`pbc-feature-toggle${value == null ? ' pbc-feature-toggle--unset' : ''}`}
    >
      <GeometricStatusGlyph status={glyphStatus} size={14} ariaLabel={statusHint} />
    </Button>
  )
}
