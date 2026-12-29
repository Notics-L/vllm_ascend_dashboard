import { useMemo } from 'react'
import { Modal, Table, Space, Typography, Tag, Card, Empty, Collapse, Descriptions } from 'antd'
import type { TableColumnsType } from 'antd'
import type { ModelComparisonResponse } from '../types/models'
import dayjs from 'dayjs'
import { EChartBox, type EChartsOption } from './charts/EChartBox'
import { useChartPalette } from '../utils/chartPalette'
import './Modal.css'

const { Text } = Typography

interface ModelCompareModalProps {
  visible: boolean
  comparisonData: ModelComparisonResponse | null
  onClose: () => void
}

interface CompareMetricPoint {
  metric: string
  baseline: number | null
  current: number | null
  rawBaseline: number | null
  rawCurrent: number | null
  absoluteChange: number | null
  percentChange: number | null
  scaleMode: 'ratio' | 'percent' | 'relative'
}

// 智能格式化数值（不强制百分比）
function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '-'
  if (typeof value !== 'number') return String(value)
  if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(2)}M`
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)}K`
  if (value >= 0 && value <= 1) return `${(value * 100).toFixed(2)}%`
  return Number(value.toFixed(4)).toLocaleString()
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 报告对比弹窗组件
 * 展示两个报告的指标对比和水平分组对比图
 */
export function ModelCompareModal({
  visible,
  comparisonData,
  onClose,
}: ModelCompareModalProps) {
  const palette = useChartPalette()

  // 按每个指标自身量纲归一化到 [0, 100] 以便横向并排对比，同时保留真实值供条末标签与 Tooltip 展示
  const comparePoints = useMemo<CompareMetricPoint[]>(() => {
    const changes = comparisonData?.changes
    if (!changes) return []
    const points = Object.entries(changes).reduce<CompareMetricPoint[]>((acc, [key, change]) => {
      const rawBaseline = typeof change.baseline === 'number' && Number.isFinite(change.baseline)
        ? change.baseline
        : null
      const rawCurrent = typeof change.current === 'number' && Number.isFinite(change.current)
        ? change.current
        : null
      if (rawBaseline === null && rawCurrent === null) return acc

      const numericValues = [rawBaseline, rawCurrent].filter((v): v is number => v !== null)
      const minVal = Math.min(...numericValues)
      const maxVal = Math.max(...numericValues)

      let scaleMode: CompareMetricPoint['scaleMode'] = 'percent'
      const normalize = (v: number): number => {
        if (minVal >= 0 && maxVal <= 1) {
          scaleMode = 'ratio'
          return Number((v * 100).toFixed(2))
        }
        if (minVal >= 0 && maxVal <= 100) {
          scaleMode = 'percent'
          return Number(v.toFixed(2))
        }
        scaleMode = 'relative'
        if (minVal >= 0 && maxVal > 0) {
          return Number(((v / maxVal) * 100).toFixed(2))
        }
        if (maxVal === minVal) return 50
        return Number((((v - minVal) / (maxVal - minVal)) * 100).toFixed(2))
      }

      const baseline = rawBaseline !== null ? normalize(rawBaseline) : null
      const current = rawCurrent !== null ? normalize(rawCurrent) : null

      acc.push({
        metric: key,
        baseline,
        current,
        rawBaseline,
        rawCurrent,
        absoluteChange: change.absolute_change,
        percentChange: change.percent_change,
        scaleMode,
      })
      return acc
    }, [])

    return points.sort((a, b) => {
      const diffA = a.percentChange !== null && Number.isFinite(a.percentChange) ? Math.abs(a.percentChange) : -1
      const diffB = b.percentChange !== null && Number.isFinite(b.percentChange) ? Math.abs(b.percentChange) : -1
      if (diffB !== diffA) return diffB - diffA
      const maxA = Math.max(a.current ?? 0, a.baseline ?? 0)
      const maxB = Math.max(b.current ?? 0, b.baseline ?? 0)
      if (maxB !== maxA) return maxB - maxA
      return a.metric.localeCompare(b.metric)
    })
  }, [comparisonData?.changes])

  const comparisonChartOption = useMemo<EChartsOption>(() => {
    const baselineColor = palette.brand
    const currentColor = palette.series[1] || palette.info

    return {
      animation: false,
      color: [baselineColor, currentColor],
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        extraCssText: `border-radius: 10px; box-shadow: ${palette.isDark ? '0 10px 28px rgba(0, 0, 0, 0.45)' : '0 10px 28px rgba(18, 35, 63, 0.12)'};`,
        formatter: (raw: unknown) => {
          const rows = Array.isArray(raw) ? raw : [raw]
          const first = rows[0] as { dataIndex?: number } | undefined
          const point = first?.dataIndex !== undefined ? comparePoints[first.dataIndex] : undefined
          if (!point) return ''

          const relBase = point.scaleMode === 'relative' && point.baseline !== null ? `（相对 ${point.baseline}）` : ''
          const relCurr = point.scaleMode === 'relative' && point.current !== null ? `（相对 ${point.current}）` : ''
          const dotStyle = 'display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;'

          let deltaLine = ''
          if (point.percentChange !== null && point.percentChange !== undefined) {
            const deltaColor = point.percentChange >= 0 ? palette.successInk : palette.dangerInk
            const sign = point.percentChange >= 0 ? '+' : ''
            deltaLine = `<div style="margin-top:4px;padding-top:4px;border-top:1px solid ${palette.tooltipBorder};color:${deltaColor};font-weight:600;font-variant-numeric:tabular-nums">变化：${sign}${point.percentChange.toFixed(2)}%</div>`
          }

          return [
            `<div style="font-weight:600;margin-bottom:4px;color:${palette.text}">${escapeHtml(point.metric)}</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}"><span style="${dotStyle}background:${baselineColor}"></span>基准值：<strong style="color:${palette.text}">${escapeHtml(formatValue(point.rawBaseline))}</strong>${relBase}</div>`,
            `<div style="font-variant-numeric:tabular-nums;color:${palette.textSecondary}"><span style="${dotStyle}background:${currentColor}"></span>当前值：<strong style="color:${palette.text}">${escapeHtml(formatValue(point.rawCurrent))}</strong>${relCurr}</div>`,
            deltaLine,
          ].join('')
        },
      },
      legend: {
        top: 0,
        right: 8,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 16,
        textStyle: { color: palette.textSecondary, fontSize: 12 },
        data: ['基准', '当前'],
      },
      grid: {
        top: 34,
        left: 12,
        right: 92,
        bottom: 24,
        containLabel: true,
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: 'dashed' } },
        axisLabel: { color: palette.textTertiary, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: comparePoints.map((p) => p.metric),
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: {
          color: palette.textSecondary,
          fontSize: 12,
          width: 176,
          overflow: 'truncate',
        },
      },
      series: [
        {
          name: '基准',
          type: 'bar',
          barMaxWidth: 12,
          barGap: '24%',
          barCategoryGap: '34%',
          itemStyle: {
            color: baselineColor,
            borderRadius: [0, 3, 3, 0],
          },
          label: {
            show: true,
            position: 'right',
            distance: 6,
            color: palette.textSecondary,
            fontSize: 11,
            formatter: (raw: unknown) => {
              const idx = (raw as { dataIndex?: number }).dataIndex
              const point = idx !== undefined ? comparePoints[idx] : undefined
              return point ? formatValue(point.rawBaseline) : ''
            },
          },
          data: comparePoints.map((p) => p.baseline),
        },
        {
          name: '当前',
          type: 'bar',
          barMaxWidth: 12,
          itemStyle: {
            color: currentColor,
            borderRadius: [0, 3, 3, 0],
          },
          label: {
            show: true,
            position: 'right',
            distance: 6,
            color: palette.text,
            fontSize: 11,
            fontWeight: 500,
            formatter: (raw: unknown) => {
              const idx = (raw as { dataIndex?: number }).dataIndex
              const point = idx !== undefined ? comparePoints[idx] : undefined
              return point ? formatValue(point.rawCurrent) : ''
            },
          },
          data: comparePoints.map((p) => p.current),
        },
      ],
    }
  }, [comparePoints, palette])

  if (!comparisonData) return null

  const { reports, changes, tasks_comparison } = comparisonData
  const chartHeight = Math.max(260, Math.min(560, comparePoints.length * 46 + 68))

  // 对比表格列
  const columns: TableColumnsType<{ key: string; baseline: unknown; current: unknown; absolute_change: number | null; percent_change: number | null }> = [
    {
      title: '指标名称',
      dataIndex: 'key',
      key: 'key',
      width: 250,
      fixed: 'left',
      render: (text: string) => <Text code>{text}</Text>,
    },
    {
      title: '基准值',
      dataIndex: 'baseline',
      key: 'baseline',
      width: 120,
      align: 'right',
      render: (value: unknown) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(value)}</span>,
    },
    {
      title: '当前值',
      dataIndex: 'current',
      key: 'current',
      width: 120,
      align: 'right',
      render: (value: unknown) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(value)}</span>,
    },
    {
      title: '绝对变化',
      dataIndex: 'absolute_change',
      key: 'absolute_change',
      width: 120,
      align: 'right',
      render: (value: number | null) => {
        if (value === null || value === undefined) return '-'
        const color = value >= 0 ? 'var(--success-ink, var(--status-success))' : 'var(--danger-ink, var(--status-danger))'
        return (
          <Text style={{ color, fontVariantNumeric: 'tabular-nums' }}>
            {value >= 0 ? '+' : ''}{Number(value.toFixed(4)).toLocaleString()}
          </Text>
        )
      },
    },
    {
      title: '百分比变化',
      dataIndex: 'percent_change',
      key: 'percent_change',
      width: 120,
      align: 'right',
      render: (value: number | null) => {
        if (value === null || value === undefined) return '-'
        const color = value >= 0 ? 'var(--success-ink, var(--status-success))' : 'var(--danger-ink, var(--status-danger))'
        return (
          <Text style={{ color, fontVariantNumeric: 'tabular-nums' }}>
            {value >= 0 ? '+' : ''}{value.toFixed(2)}%
          </Text>
        )
      },
    },
  ]

  // 表格数据
  const tableData = Object.entries(changes).map(([key, change]) => ({
    key,
    ...change,
  }))

  return (
    <Modal
      title="报告对比"
      open={visible}
      onCancel={onClose}
      footer={null}
      width={1200}
      className="stripe-modal"
    >
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        {/* 报告基本信息 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
            gap: 16,
            alignItems: 'stretch',
          }}
        >
          <Card size="small" style={{ height: '100%' }}>
            <Space direction="vertical" size="small">
              <Text strong>基准报告</Text>
              <div>
                <Tag color={reports[0]?.pass_fail === 'pass' ? 'success' : 'error'}>
                  {reports[0]?.pass_fail === 'pass' ? '通过' : '未通过'}
                </Tag>
              </div>
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>时间：{dayjs(reports[0]?.created_at).format('YYYY-MM-DD HH:mm:ss')}</Text>
              <Space wrap size={4}>
                {reports[0]?.vllm_version && (
                  <Tag color="blue">vLLM {reports[0].vllm_version}</Tag>
                )}
                {reports[0]?.dtype && (
                  <Tag color="orange">权重 {reports[0].dtype}</Tag>
                )}
                {reports[0]?.report_json?.['vllm_ascend_version'] && (
                  <Tag color="cyan">Ascend {reports[0].report_json['vllm_ascend_version']}</Tag>
                )}
                {reports[0]?.hardware && (
                  <Tag color="purple">{reports[0].hardware}</Tag>
                )}
              </Space>
              {reports[0]?.features && reports[0].features.length > 0 && (
                <Space wrap size={4}>
                  {reports[0].features.map((f: string, i: number) => (
                    <Tag key={i} color="cyan">{f}</Tag>
                  ))}
                </Space>
              )}
            </Space>
          </Card>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 24,
              color: 'var(--text-tertiary)',
              padding: '0 4px',
            }}
          >
            VS
          </div>

          <Card size="small" style={{ height: '100%' }}>
            <Space direction="vertical" size="small">
              <Text strong>当前报告</Text>
              <div>
                <Tag color={reports[1]?.pass_fail === 'pass' ? 'success' : 'error'}>
                  {reports[1]?.pass_fail === 'pass' ? '通过' : '未通过'}
                </Tag>
              </div>
              <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>时间：{dayjs(reports[1]?.created_at).format('YYYY-MM-DD HH:mm:ss')}</Text>
              <Space wrap size={4}>
                {reports[1]?.vllm_version && (
                  <Tag color="blue">vLLM {reports[1].vllm_version}</Tag>
                )}
                {reports[1]?.dtype && (
                  <Tag color="orange">权重 {reports[1].dtype}</Tag>
                )}
                {reports[1]?.report_json?.['vllm_ascend_version'] && (
                  <Tag color="cyan">Ascend {reports[1].report_json['vllm_ascend_version']}</Tag>
                )}
                {reports[1]?.hardware && (
                  <Tag color="purple">{reports[1].hardware}</Tag>
                )}
              </Space>
              {reports[1]?.features && reports[1].features.length > 0 && (
                <Space wrap size={4}>
                  {reports[1].features.map((f: string, i: number) => (
                    <Tag key={i} color="cyan">{f}</Tag>
                  ))}
                </Space>
              )}
            </Space>
          </Card>
        </div>

        {/* 指标水平分组对比图 */}
        <Card
          title="指标对比图"
          extra={<Text type="secondary" style={{ fontSize: 12 }}>各指标按 0–100 标度归一化并按变化幅度排序，条末与悬停显示真实值</Text>}
        >
          {comparePoints.length > 0 ? (
            <EChartBox
              option={comparisonChartOption}
              height={chartHeight}
              ariaLabel="基准与当前模型报告指标水平分组对比图"
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="无对比数据" />
          )}
        </Card>

        {/* 详细对比表格 */}
        <Card title="详细对比数据">
          <Table
            columns={columns}
            dataSource={tableData}
            rowKey="key"
            pagination={false}
            scroll={{ x: 800, y: 400 }}
            size="small"
          />
        </Card>

        {/* Task 级别对比（新模板） */}
        {tasks_comparison && tasks_comparison.length > 0 && (
          <Card title="Task 级别对比">
            <Collapse
              defaultActiveKey={[]}
              expandIconPosition="end"
              items={tasks_comparison.map((task, index) => ({
                key: index,
                label: (
                  <Space>
                    <Text strong>{task.name}</Text>
                    {task.only_in_baseline && (
                      <Tag color="orange">仅基准</Tag>
                    )}
                    {task.only_in_current && (
                      <Tag color="cyan">仅当前</Tag>
                    )}
                    {task.is_common && (
                      <Space size="small">
                        <Tag color={task.baseline.pass_fail === 'pass' ? 'green' : 'red'}>
                          基准：{task.baseline.pass_fail}
                        </Tag>
                        <Tag color={task.current.pass_fail === 'pass' ? 'green' : 'red'}>
                          当前：{task.current.pass_fail}
                        </Tag>
                      </Space>
                    )}
                  </Space>
                ),
                children: (
                  <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                    {/* 测试输入参数对比 */}
                    {(Object.keys(task.baseline.test_input || {}).length > 0 || 
                      Object.keys(task.current.test_input || {}).length > 0) && (
                      <Card title="测试输入参数" size="small" type="inner">
                        <Descriptions column={3} size="small" bordered>
                          {Object.entries(task.baseline.test_input || {}).map(([key, value]) => (
                            <Descriptions.Item key={`b-${key}`} label={`基准-${key}`}>
                              {typeof value === 'number' ? value.toFixed(2) : String(value)}
                            </Descriptions.Item>
                          ))}
                          {Object.entries(task.current.test_input || {}).map(([key, value]) => (
                            <Descriptions.Item key={`c-${key}`} label={`当前-${key}`}>
                              {typeof value === 'number' ? value.toFixed(2) : String(value)}
                            </Descriptions.Item>
                          ))}
                        </Descriptions>
                      </Card>
                    )}

                    {/* 目标阈值对比 */}
                    {(Object.keys(task.baseline.target || {}).length > 0 || 
                      Object.keys(task.current.target || {}).length > 0) && (
                      <Card title="目标阈值" size="small" type="inner">
                        <Descriptions column={3} size="small" bordered>
                          {Object.entries(task.baseline.target || {}).map(([key, value]) => (
                            <Descriptions.Item key={`b-${key}`} label={`基准-${key}`}>
                              {typeof value === 'number' ? value.toFixed(4) : String(value)}
                            </Descriptions.Item>
                          ))}
                          {Object.entries(task.current.target || {}).map(([key, value]) => (
                            <Descriptions.Item key={`c-${key}`} label={`当前-${key}`}>
                              {typeof value === 'number' ? value.toFixed(4) : String(value)}
                            </Descriptions.Item>
                          ))}
                        </Descriptions>
                      </Card>
                    )}

                    {/* Task 指标对比表格 */}
                    {Object.keys(task.changes).length > 0 && (
                      <Table
                        size="small"
                        pagination={false}
                        dataSource={Object.entries(task.changes).map(([key, change]) => ({
                          key,
                          metric: key,
                          baseline: change.baseline,
                          current: change.current,
                          absolute_change: change.absolute_change,
                          percent_change: change.percent_change,
                        }))}
                        columns={[
                          {
                            title: '指标名称',
                            dataIndex: 'metric',
                            key: 'metric',
                            width: 200,
                            render: (text: string) => <Text code>{text}</Text>,
                          },
                          {
                            title: '基准值',
                            dataIndex: 'baseline',
                            key: 'baseline',
                            width: 100,
                            align: 'right',
                            render: (value: unknown) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(value)}</span>,
                          },
                          {
                            title: '当前值',
                            dataIndex: 'current',
                            key: 'current',
                            width: 100,
                            align: 'right',
                            render: (value: unknown) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(value)}</span>,
                          },
                          {
                            title: '绝对变化',
                            dataIndex: 'absolute_change',
                            key: 'absolute_change',
                            width: 100,
                            align: 'right',
                            render: (value: number | null) => {
                              if (value === null || value === undefined) return '-'
                              const color = value >= 0 ? 'var(--success-ink, var(--status-success))' : 'var(--danger-ink, var(--status-danger))'
                              return (
                                <Text style={{ color, fontVariantNumeric: 'tabular-nums' }}>
                                  {value >= 0 ? '+' : ''}{Number(value.toFixed(4)).toLocaleString()}
                                </Text>
                              )
                            },
                          },
                        ]}
                        scroll={{ x: 600 }}
                      />
                    )}
                  </Space>
                ),
              }))}
            />
          </Card>
        )}
      </Space>
    </Modal>
  )
}
