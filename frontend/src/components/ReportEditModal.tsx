import { responseErrorText } from '../utils/requestError'
import { useState, useEffect } from 'react'
import {
  Modal, Input, Select, Button, Space, message, Typography,
  Card, Descriptions, Tag, Table, InputNumber, Collapse,
  Radio, Popconfirm
} from 'antd'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ModelReport, TaskReport } from '../types/models'
import { updateReport } from '../services/models'
import {
  EditOutlined, SaveOutlined, CodeOutlined,
  EnvironmentOutlined, SettingOutlined, PlusOutlined,
  DeleteOutlined
} from '@ant-design/icons'
import './Modal.css'

const { TextArea } = Input
const { Text, Title } = Typography

let nextRowId = 1
const createRowId = () => `row-${nextRowId++}`

interface KeyValueItem<T = unknown> {
  id: string
  key: string
  value: T
}

interface EditableTask {
  id: string
  raw: TaskReport
  name: string
  pass_fail?: string | null
  test_input: Array<KeyValueItem<unknown>>
  target: Array<KeyValueItem<unknown>>
  metrics: Array<KeyValueItem<unknown>>
}

const recordToEntries = <T,>(record?: Record<string, T> | null): Array<KeyValueItem<T>> =>
  Object.entries(record || {}).map(([key, value]) => ({
    id: createRowId(),
    key,
    value,
  }))

interface ReportEditModalProps {
  visible: boolean
  report: ModelReport | null
  modelId: number
  onClose: () => void
  onSuccess: () => void
}

/**
 * 报告编辑弹窗组件 - 按报告详情页结构呈现
 */
export function ReportEditModal({
  visible,
  report,
  modelId,
  onClose,
  onSuccess,
}: ReportEditModalProps) {
  const queryClient = useQueryClient()
  
  // 状态
  const [passFail, setPassFail] = useState<string>('pass')
  const [autoPassFail, setAutoPassFail] = useState<string | null>(null)
  const [manualOverride, setManualOverride] = useState(false)
  const [vllmVersion, setVllmVersion] = useState('')
  const [vllmAscendVersion, setVllmAscendVersion] = useState('')
  const [hardware, setHardware] = useState('')
  const [dtype, setDtype] = useState('')
  const [features, setFeatures] = useState<string[]>([])

  // 部署配置
  const [serveCmdType, setServeCmdType] = useState<'mix' | 'pd'>('mix')
  const [serveCmdMix, setServeCmdMix] = useState('')
  const [serveCmdPdList, setServeCmdPdList] = useState<Array<KeyValueItem<string>>>([])

  // 环境变量
  const [envList, setEnvList] = useState<Array<KeyValueItem<string>>>([])

  // Tasks
  const [tasks, setTasks] = useState<EditableTask[]>([])

  // 更新报告
  const updateMutation = useMutation({
    mutationFn: (data: Parameters<typeof updateReport>[2]) => updateReport(modelId, report!.id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-reports', modelId] })
      message.success('报告已更新')
      onSuccess()
      onClose()
    },
    onError: (error) => {
      message.error('更新失败：' + (responseErrorText(error) || '未知错误'))
    },
  })

  // 初始化数据
  useEffect(() => {
    if (report && visible) {
      setPassFail(report.pass_fail || 'pass')
      setAutoPassFail(report.auto_pass_fail || null)
      setManualOverride(report.manual_override || false)
      setVllmVersion(report.vllm_version || '')
      setVllmAscendVersion(report.report_json?.['vllm_ascend_version'] || '')
      setHardware(report.hardware || '')
      setDtype(report.dtype || report.report_json?.['dtype'] || '')
      setFeatures(report.features || report.report_json?.['feature'] || [])
      
      // 初始化部署配置
      const serveCmd = report.serve_cmd || report.report_json?.['serve_cmd'] || {}
      if (serveCmd.mix) {
        setServeCmdType('mix')
        setServeCmdMix(serveCmd.mix)
        setServeCmdPdList([])
      } else if (serveCmd.pd) {
        setServeCmdType('pd')
        setServeCmdMix('')
        setServeCmdPdList(
          Object.entries(serveCmd.pd).map(([key, value]) => ({
            id: createRowId(),
            key,
            value: typeof value === 'string' ? value : String(value ?? ''),
          })),
        )
      } else {
        setServeCmdType('mix')
        setServeCmdMix('')
        setServeCmdPdList([])
      }
      
      // 初始化环境变量
      const env = report.environment || report.report_json?.['environment'] || {}
      setEnvList(
        Object.entries(env).map(([key, value]) => ({
          id: createRowId(),
          key,
          value: typeof value === 'string' ? value : String(value ?? ''),
        })),
      )
      
      // 初始化 tasks
      const rawTasks = report.tasks || report.report_json?.['tasks'] || []
      setTasks(
        rawTasks.map((task) => ({
          id: createRowId(),
          raw: task,
          name: task.name || '',
          pass_fail: task.pass_fail,
          test_input: recordToEntries(task.test_input),
          target: recordToEntries(task.target),
          metrics: recordToEntries(task.metrics),
        })),
      )
    }
  }, [report, visible])

  // 添加特性
  const addFeature = (value: string) => {
    if (value && !features.includes(value)) {
      setFeatures([...features, value])
    }
  }

  // 删除特性
  const removeFeature = (index: number) => {
    setFeatures(features.filter((_, i) => i !== index))
  }

  // 添加环境变量
  const addEnv = () => {
    setEnvList((prev) => [...prev, { id: createRowId(), key: '', value: '' }])
  }

  // 更新环境变量
  const updateEnv = (id: string, field: 'key' | 'value', value: string) => {
    setEnvList((prev) => prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)))
  }

  // 删除环境变量
  const removeEnv = (id: string) => {
    setEnvList((prev) => prev.filter((item) => item.id !== id))
  }

  // 添加 PD 节点
  const addPdNode = () => {
    setServeCmdPdList((prev) => {
      const existingKeys = new Set(prev.map((item) => item.key))
      let idx = prev.length + 1
      let candidate = `node-${idx}`
      while (existingKeys.has(candidate)) {
        idx += 1
        candidate = `node-${idx}`
      }
      return [...prev, { id: createRowId(), key: candidate, value: '' }]
    })
  }

  // 更新 PD 节点
  const updatePdNode = (id: string, field: 'key' | 'value', value: string) => {
    setServeCmdPdList((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    )
  }

  // 删除 PD 节点
  const removePdNode = (id: string) => {
    setServeCmdPdList((prev) => prev.filter((item) => item.id !== id))
  }

  // 更新 Task 顶层字段
  const updateTaskField = <K extends 'name' | 'pass_fail'>(
    taskId: string,
    field: K,
    value: EditableTask[K],
  ) => {
    setTasks((prev) => prev.map((task) => (task.id === taskId ? { ...task, [field]: value } : task)))
  }

  // 更新 Task KV 项
  const updateTaskKv = (
    taskId: string,
    section: 'test_input' | 'target' | 'metrics',
    rowId: string,
    field: 'key' | 'value',
    value: unknown,
  ) => {
    setTasks((prev) =>
      prev.map((task) =>
        task.id === taskId
          ? {
              ...task,
              [section]: task[section].map((row) =>
                row.id === rowId ? { ...row, [field]: value } : row,
              ),
            }
          : task,
      ),
    )
  }

  // 删除 Task KV 项
  const removeTaskKv = (
    taskId: string,
    section: 'test_input' | 'target' | 'metrics',
    rowId: string,
  ) => {
    setTasks((prev) =>
      prev.map((task) =>
        task.id === taskId
          ? {
              ...task,
              [section]: task[section].filter((row) => row.id !== rowId),
            }
          : task,
      ),
    )
  }

  // 添加 Task KV 项
  const addTaskKv = (
    taskId: string,
    section: 'test_input' | 'target' | 'metrics',
    baseKey: string,
  ) => {
    setTasks((prev) =>
      prev.map((task) => {
        if (task.id !== taskId) return task
        const existingKeys = new Set(task[section].map((row) => row.key))
        let candidate = baseKey
        let idx = 1
        while (existingKeys.has(candidate)) {
          candidate = `${baseKey}_${idx}`
          idx += 1
        }
        return {
          ...task,
          [section]: [...task[section], { id: createRowId(), key: candidate, value: 0 }],
        }
      }),
    )
  }

  // 保存
  const handleSave = () => {
    // 构建 serve_cmd 并校验 PD 节点键
    let serveCmd: { mix?: string; pd?: Record<string, string> }
    if (serveCmdType === 'mix') {
      serveCmd = { mix: serveCmdMix }
    } else {
      const pdRecord: Record<string, string> = {}
      const seenPdKeys = new Set<string>()
      for (const item of serveCmdPdList) {
        const trimmedKey = item.key.trim()
        if (!trimmedKey) {
          message.error('PD 节点名称不能为空，请填写或删除空节点')
          return
        }
        if (seenPdKeys.has(trimmedKey)) {
          message.error(`PD 节点名称重复：${trimmedKey}`)
          return
        }
        seenPdKeys.add(trimmedKey)
        pdRecord[trimmedKey] = item.value
      }
      serveCmd = { pd: pdRecord }
    }
    
    // 构建 environment 并校验重复键
    const environment: Record<string, string> = {}
    const seenEnvKeys = new Set<string>()
    for (const item of envList) {
      const trimmedKey = item.key.trim()
      if (!trimmedKey && !item.value) continue
      if (!trimmedKey) {
        message.error('环境变量名不能为空，请填写或删除该行')
        return
      }
      if (seenEnvKeys.has(trimmedKey)) {
        message.error(`环境变量名重复：${trimmedKey}`)
        return
      }
      seenEnvKeys.add(trimmedKey)
      if (item.value) {
        environment[trimmedKey] = item.value
      }
    }

    // 转换 tasks 并校验每个 KV 区域无空键或重复键
    const convertTaskKv = (
      entries: Array<KeyValueItem<unknown>>,
      taskName: string,
      sectionLabel: string,
    ): Record<string, unknown> | null => {
      const result: Record<string, unknown> = {}
      const seen = new Set<string>()
      for (const entry of entries) {
        const trimmedKey = entry.key.trim()
        if (!trimmedKey) {
          message.error(`任务「${taskName || '未命名'}」的${sectionLabel}存在空键名，请填写或删除该行`)
          return null
        }
        if (seen.has(trimmedKey)) {
          message.error(`任务「${taskName || '未命名'}」的${sectionLabel}存在重复键名：${trimmedKey}`)
          return null
        }
        seen.add(trimmedKey)
        result[trimmedKey] = entry.value
      }
      return result
    }

    const serializedTasks: TaskReport[] = []
    for (const task of tasks) {
      const testInput = convertTaskKv(task.test_input, task.name, '测试输入参数')
      if (!testInput) return
      const target = convertTaskKv(task.target, task.name, '目标阈值')
      if (!target) return
      const metrics = convertTaskKv(task.metrics, task.name, '性能指标')
      if (!metrics) return
      serializedTasks.push({
        ...task.raw,
        name: task.name,
        pass_fail: task.pass_fail,
        test_input: testInput,
        target,
        metrics,
      })
    }

    // 构建 report_json
    const updatedReportJson = {
      ...(report?.report_json || {}),
      vllm_ascend_version: vllmAscendVersion,
      dtype,
      feature: features,
      serve_cmd: serveCmd,
      environment: environment,
      tasks: serializedTasks,
    }

    const updateData = {
      pass_fail: passFail,
      auto_pass_fail: autoPassFail,
      manual_override: manualOverride,
      report_json: updatedReportJson,
      // 同步更新顶层字段
      vllm_version: vllmVersion,
      hardware,
      dtype,
      features,
      serve_cmd: serveCmd,
      environment: environment,
      tasks: serializedTasks,
    }

    updateMutation.mutate(updateData)
  }

  if (!report) return null

  return (
    <Modal
      title={
        <Space>
          <EditOutlined />
          编辑报告 #{report.id}
        </Space>
      }
      open={visible}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            onClick={handleSave}
            loading={updateMutation.isPending}
          >
            保存
          </Button>
        </Space>
      }
      width={1200}
      className="stripe-modal"
    >
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        
        {/* 基本信息 */}
        <div>
          <Title level={5}>基本信息</Title>
          <Descriptions column={3} bordered size="small">
            <Descriptions.Item label="报告时间">
              {new Date(report.created_at).toLocaleString('zh-CN')}
            </Descriptions.Item>
            <Descriptions.Item label="Workflow Run ID">
              {report.workflow_run_id || '-'}
            </Descriptions.Item>
            <Descriptions.Item label="Pass/Fail 状态">
              <Select 
                value={passFail} 
                onChange={setPassFail}
                style={{ width: 120 }}
              >
                <Select.Option value="pass">通过</Select.Option>
                <Select.Option value="fail">未通过</Select.Option>
              </Select>
            </Descriptions.Item>
            <Descriptions.Item label="vLLM 版本">
              <Input 
                value={vllmVersion} 
                onChange={(e) => setVllmVersion(e.target.value)}
                style={{ width: 120 }}
                placeholder="v0.19.0"
              />
            </Descriptions.Item>
            <Descriptions.Item label="vLLM Ascend 版本">
              <Input 
                value={vllmAscendVersion} 
                onChange={(e) => setVllmAscendVersion(e.target.value)}
                style={{ width: 120 }}
                placeholder="0.5.0"
              />
            </Descriptions.Item>
            <Descriptions.Item label="硬件类型">
              <Select 
                value={hardware} 
                onChange={setHardware}
                style={{ width: 100 }}
              >
                <Select.Option value="A2">A2</Select.Option>
                <Select.Option value="A3">A3</Select.Option>
                <Select.Option value="A5">A5</Select.Option>
                <Select.Option value="310P">310P</Select.Option>
              </Select>
            </Descriptions.Item>
            <Descriptions.Item label="权重类型">
              <Input 
                value={dtype} 
                onChange={(e) => setDtype(e.target.value)}
                style={{ width: 120 }}
                placeholder="w8a8, fp16, bf16 等"
              />
            </Descriptions.Item>
          </Descriptions>
        </div>

        {/* 特性列表 */}
        <div>
          <Title level={5}>特性列表</Title>
          <Space wrap>
            {features.map((feature: string, index: number) => (
              <Tag 
                key={index} 
                color="cyan" 
                closable 
                onClose={() => removeFeature(index)}
              >
                {feature}
              </Tag>
            ))}
            <Input 
              placeholder="+ 添加特性" 
              size="small"
              style={{ width: 150 }}
              onPressEnter={(e) => {
                const value = e.currentTarget.value.trim()
                if (value) {
                  addFeature(value)
                  e.currentTarget.value = ''
                }
              }}
            />
          </Space>
        </div>

        {/* 部署配置 */}
        <div>
          <Title level={5}>
            <SettingOutlined /> 部署配置
          </Title>
          <Card size="small" type="inner">
            <Space direction="vertical" size="middle" style={{ width: '100%' }}>
              <Radio.Group 
                value={serveCmdType} 
                onChange={(e) => setServeCmdType(e.target.value)}
              >
                <Radio.Button value="mix">标准部署 (Mix)</Radio.Button>
                <Radio.Button value="pd">PD 分离部署</Radio.Button>
              </Radio.Group>

              {serveCmdType === 'mix' ? (
                <div>
                  <Text strong>启动命令：</Text>
                  <TextArea
                    value={serveCmdMix}
                    onChange={(e) => setServeCmdMix(e.target.value)}
                    rows={3}
                    style={{ fontFamily: 'monospace', marginTop: 8 }}
                    placeholder="vllm server --model ..."
                  />
                </div>
              ) : (
                <div>
                  <Space style={{ marginBottom: 8 }}>
                    <Text strong>PD 节点配置：</Text>
                    <Button 
                      type="dashed" 
                      size="small" 
                      icon={<PlusOutlined />}
                      onClick={addPdNode}
                    >
                      添加节点
                    </Button>
                  </Space>
                  {serveCmdPdList.map((node) => (
                    <Card key={node.id} size="small" type="inner" style={{ marginBottom: 8 }}>
                      <Space style={{ width: '100%' }}>
                        <Input 
                          value={node.key}
                          onChange={(e) => updatePdNode(node.id, 'key', e.target.value)}
                          style={{ width: 150 }}
                          placeholder="节点名称"
                        />
                        <TextArea
                          value={node.value}
                          onChange={(e) => updatePdNode(node.id, 'value', e.target.value)}
                          rows={2}
                          style={{ flex: 1, fontFamily: 'monospace' }}
                          placeholder="启动命令"
                        />
                        <Popconfirm
                          title="确定删除此节点？"
                          onConfirm={() => removePdNode(node.id)}
                        >
                          <Button danger size="small" icon={<DeleteOutlined />} />
                        </Popconfirm>
                      </Space>
                    </Card>
                  ))}
                </div>
              )}
            </Space>
          </Card>
        </div>

        {/* 环境变量 */}
        <div>
          <Title level={5}>
            <EnvironmentOutlined /> 环境变量
          </Title>
          <Card size="small" type="inner">
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={envList}
              columns={[
                {
                  title: '变量名 (Key)',
                  dataIndex: 'key',
                  key: 'key',
                  width: 200,
                  render: (text: string, record: KeyValueItem<string>) => (
                    <Input
                      value={text}
                      onChange={(e) => updateEnv(record.id, 'key', e.target.value)}
                      placeholder="例如：ASCEND_RT_VISIBLE_DEVICES"
                    />
                  ),
                },
                {
                  title: '变量值 (Value)',
                  dataIndex: 'value',
                  key: 'value',
                  render: (text: string, record: KeyValueItem<string>) => (
                    <Input
                      value={text}
                      onChange={(e) => updateEnv(record.id, 'value', e.target.value)}
                      placeholder="例如：0,1,2,3"
                      style={{ fontFamily: 'monospace' }}
                    />
                  ),
                },
                {
                  title: '操作',
                  key: 'action',
                  width: 80,
                  render: (_: unknown, record: KeyValueItem<string>) => (
                    <Button
                      type="link"
                      danger
                      size="small"
                      icon={<DeleteOutlined />}
                      onClick={() => removeEnv(record.id)}
                    />
                  ),
                },
              ]}
            />
            <Button
              type="dashed"
              block
              icon={<PlusOutlined />}
              onClick={addEnv}
              style={{ marginTop: 8 }}
            >
              添加环境变量
            </Button>
          </Card>
        </div>

        {/* Tasks 列表 */}
        {tasks && tasks.length > 0 && (
          <div>
            <Title level={5}><CodeOutlined /> 测试任务详情 ({tasks.length})</Title>
            <Collapse
              defaultActiveKey={[]}
              expandIconPosition="end"
              items={tasks.map((task) => ({
                key: task.id,
                label: (
                  <Space>
                    <Tag color={task.pass_fail === 'pass' ? 'green' : 'red'}>
                      {task.pass_fail === 'pass' ? '✓' : '✗'}
                    </Tag>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Input
                        value={task.name}
                        onChange={(e) => updateTaskField(task.id, 'name', e.target.value)}
                        style={{ width: 300 }}
                        placeholder="Task 名称"
                      />
                    </span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Select
                        value={task.pass_fail}
                        onChange={(val) => updateTaskField(task.id, 'pass_fail', val)}
                        style={{ width: 100 }}
                      >
                        <Select.Option value="pass">pass</Select.Option>
                        <Select.Option value="fail">fail</Select.Option>
                      </Select>
                    </span>
                  </Space>
                ),
                children: (
                  <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                    {/* 测试输入参数 */}
                    <Card title="测试输入参数" size="small" type="inner">
                      <Table
                        size="small"
                        rowKey="id"
                        pagination={false}
                        dataSource={task.test_input}
                        columns={[
                          {
                            title: '参数名',
                            dataIndex: 'key',
                            key: 'key',
                            width: 200,
                            render: (text: string, record: KeyValueItem<unknown>) => (
                              <Input
                                value={text}
                                onChange={(e) =>
                                  updateTaskKv(task.id, 'test_input', record.id, 'key', e.target.value)
                                }
                                placeholder="例如：batch_size"
                              />
                            ),
                          },
                          {
                            title: '参数值',
                            dataIndex: 'value',
                            key: 'value',
                            width: 150,
                            render: (value: unknown, record: KeyValueItem<unknown>) => (
                              <InputNumber
                                value={value as number}
                                onChange={(val) =>
                                  updateTaskKv(task.id, 'test_input', record.id, 'value', val)
                                }
                                style={{ width: '100%' }}
                              />
                            ),
                          },
                          {
                            title: '操作',
                            key: 'action',
                            width: 80,
                            render: (_: unknown, record: KeyValueItem<unknown>) => (
                              <Button
                                type="link"
                                danger
                                size="small"
                                icon={<DeleteOutlined />}
                                onClick={() => removeTaskKv(task.id, 'test_input', record.id)}
                              />
                            ),
                          },
                        ]}
                      />
                      <Button
                        type="dashed"
                        block
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => addTaskKv(task.id, 'test_input', 'new_param')}
                        style={{ marginTop: 8 }}
                      >
                        添加参数
                      </Button>
                    </Card>

                    {/* 目标阈值 */}
                    <Card title="目标阈值" size="small" type="inner">
                      <Table
                        size="small"
                        rowKey="id"
                        pagination={false}
                        dataSource={task.target}
                        columns={[
                          {
                            title: '阈值名',
                            dataIndex: 'key',
                            key: 'key',
                            width: 200,
                            render: (text: string, record: KeyValueItem<unknown>) => (
                              <Input
                                value={text}
                                onChange={(e) =>
                                  updateTaskKv(task.id, 'target', record.id, 'key', e.target.value)
                                }
                                placeholder="例如：baseline"
                              />
                            ),
                          },
                          {
                            title: '阈值',
                            dataIndex: 'value',
                            key: 'value',
                            width: 150,
                            render: (value: unknown, record: KeyValueItem<unknown>) => (
                              <InputNumber
                                value={value as number}
                                onChange={(val) =>
                                  updateTaskKv(task.id, 'target', record.id, 'value', val)
                                }
                                style={{ width: '100%' }}
                                step={0.01}
                              />
                            ),
                          },
                          {
                            title: '操作',
                            key: 'action',
                            width: 80,
                            render: (_: unknown, record: KeyValueItem<unknown>) => (
                              <Button
                                type="link"
                                danger
                                size="small"
                                icon={<DeleteOutlined />}
                                onClick={() => removeTaskKv(task.id, 'target', record.id)}
                              />
                            ),
                          },
                        ]}
                      />
                      <Button
                        type="dashed"
                        block
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => addTaskKv(task.id, 'target', 'new_threshold')}
                        style={{ marginTop: 8 }}
                      >
                        添加阈值
                      </Button>
                    </Card>

                    {/* Metrics */}
                    <Card title="性能指标" size="small" type="inner">
                      <Table
                        size="small"
                        rowKey="id"
                        pagination={false}
                        dataSource={task.metrics}
                        columns={[
                          {
                            title: '指标名',
                            dataIndex: 'key',
                            key: 'key',
                            width: 250,
                            render: (text: string, record: KeyValueItem<unknown>) => (
                              <Input
                                value={text}
                                onChange={(e) =>
                                  updateTaskKv(task.id, 'metrics', record.id, 'key', e.target.value)
                                }
                                placeholder="例如：accuracy"
                              />
                            ),
                          },
                          {
                            title: '指标值',
                            dataIndex: 'value',
                            key: 'value',
                            render: (value: unknown, record: KeyValueItem<unknown>) => (
                              <InputNumber
                                value={value as number}
                                onChange={(val) =>
                                  updateTaskKv(task.id, 'metrics', record.id, 'value', val)
                                }
                                style={{ width: '100%' }}
                                step={0.0001}
                              />
                            ),
                          },
                          {
                            title: '操作',
                            key: 'action',
                            width: 80,
                            render: (_: unknown, record: KeyValueItem<unknown>) => (
                              <Button
                                type="link"
                                danger
                                size="small"
                                icon={<DeleteOutlined />}
                                onClick={() => removeTaskKv(task.id, 'metrics', record.id)}
                              />
                            ),
                          },
                        ]}
                      />
                    </Card>
                  </Space>
                ),
              }))}
            />
          </div>
        )}

      </Space>
    </Modal>
  )
}
