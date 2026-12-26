import {
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Drawer,
  Empty,
  Input,
  Modal,
  Radio,
  Row,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  PlusOutlined,
} from '@ant-design/icons'
import type { Dayjs } from 'dayjs'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { LoadingState } from '../components/LoadingFeedback'
import type { DailyFailureJob } from '../services/ci'
import { chartTooltipStyle, useChartPalette, type ChartPalette } from '../utils/chartPalette'
import { renderConclusionTag } from '../utils/ciRenderers'
import { formatTimezone } from '../utils/timezone'
import { STATUS_CONFIG, failureTimingColumns } from './DailyFailureColumns'
import {
  EXPORT_COLUMNS,
  PROBLEM_CATEGORIES,
  type DailyFailureRow,
  type ExportColumnFilter,
  type FailureDetailFilter,
} from './dailyFailureHelpers'

const { Text } = Typography
const { TextArea } = Input

function resolveFailureStatusColor(item: { name: string; color: string }, p: ChartPalette): string {
  if (item.name === '已关闭') return p.success
  if (item.name === '处理中') return p.brand
  if (item.name === '未处理') return p.warning
  if (item.name === '已忽略' || item.name === '误报') return p.neutral
  return item.color
}

function FailureChartTooltip({
  active,
  payload,
  palette,
}: {
  active?: boolean
  payload?: { name?: string; value?: number; payload?: { name?: string } }[]
  palette: ChartPalette
}) {
  if (!active || !payload?.length) return null
  const item = payload[0]
  const name = item?.payload?.name || item?.name || '-'
  return (
    <div style={{ ...chartTooltipStyle(palette), padding: '8px 10px', fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ color: 'var(--text-primary)', fontWeight: 600, marginBottom: 3 }}>{name}</div>
      <div style={{ color: 'var(--text-secondary)' }}>失败数量：<span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{item.value}</span></div>
    </div>
  )
}

export interface DailyFailureChartData {
  trend: Array<{
    date: string
    isoDate: string
    total: number
    unprocessed: number
    processing: number
    closed: number
    dataStatus?: string
  }>
  breakdown: Array<{ name: string; value: number }>
  categories: Array<{ name: string; value: number }>
  status: Array<{ name: string; value: number; color: string }>
}

export function DailyFailureAnalysisView({
  loading,
  failure,
  displayMode,
  setDisplayMode,
  openExportModal,
  chartData,
  breakdownDimension,
  setBreakdownDimension,
  breakdownField,
  openChartDetail,
  openCategoryDetail,
  detailFilter,
  setDetailFilter,
  detailJobs,
}: {
  loading: boolean
  failure: React.ReactNode
  displayMode: 'list' | 'analysis'
  setDisplayMode: (mode: 'list' | 'analysis') => void
  openExportModal: () => void
  chartData: DailyFailureChartData
  breakdownDimension: 'workflow' | 'owner'
  setBreakdownDimension: (dim: 'workflow' | 'owner') => void
  breakdownField: keyof DailyFailureJob
  openChartDetail: (title: string, field?: keyof DailyFailureJob, value?: string, date?: string) => void
  openCategoryDetail: (category: string) => void
  detailFilter: FailureDetailFilter | null
  setDetailFilter: (filter: FailureDetailFilter | null) => void
  detailJobs: DailyFailureRow[]
}) {
  const p = useChartPalette()
  return (
    <>
      {displayMode === 'analysis' && (
        <Card
          title="失败趋势与维度分析"
          className="workspace-wrap-head"
          variant="borderless"
          extra={(
            <Space size={8}>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={openExportModal}
              >
                导出 Excel
              </Button>
              <Segmented
                size="small"
                value={displayMode}
                onChange={(value) => setDisplayMode(value as 'list' | 'analysis')}
                options={[{ label: '列表', value: 'list' }, { label: '视图', value: 'analysis' }]}
              />
            </Space>
          )}
        >
          {failure || (loading ? <LoadingState layout="section" label="正在加载失败趋势..." /> :
            !chartData.trend.some(point => point.total > 0) ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前条件下没有可分析的失败记录" style={{ padding: '48px 0', margin: 0 }} />
            ) : (
          <Row gutter={[24, 24]}>
            <Col xs={24} lg={14}>
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid var(--hairline, var(--border-subtle))' }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>每日失败趋势</span>
                  <Text type="secondary" style={{ fontSize: 12 }}>灰色点：当天无失败记录或尚未同步</Text>
                </div>
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart
                    data={chartData.trend}
                    margin={{ top: 20, right: 20, left: 0, bottom: 0 }}
                    onClick={(event) => {
                      const point = event?.activePayload?.[0]?.payload
                      if (point?.isoDate && point.dataStatus !== 'no-data') openChartDetail(`${point.isoDate} · 失败详情`, undefined, undefined, point.isoDate)
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={p.grid} vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 12, fill: p.textTertiary }} axisLine={{ stroke: p.axis }} tickLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: p.textTertiary }} axisLine={false} tickLine={false} />
                    <ChartTooltip contentStyle={chartTooltipStyle(p)} itemStyle={{ color: p.text }} />
                    <Legend wrapperStyle={{ color: p.textSecondary }} />
                    <Line type="monotone" dataKey="total" name="失败总数" stroke={p.danger} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                    <Line type="monotone" dataKey="unprocessed" name="未处理" stroke={p.warning} strokeWidth={2} dot={{ r: 3 }} />
                    <Line type="monotone" dataKey="closed" name="已关闭" stroke={p.success} strokeWidth={2} dot={{ r: 3 }} />
                    {chartData.trend.filter(point => point.dataStatus === 'no-data').map(point => (
                      <ReferenceDot key={point.date} x={point.date} y={0} r={5} fill={p.neutral} stroke={p.surface} label={{ value: '无数据', position: 'top', fill: p.textTertiary, fontSize: 11 }} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Col>
            <Col xs={24} lg={10}>
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid var(--hairline, var(--border-subtle))' }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>处理状态分布</span>
                </div>
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart><Pie data={chartData.status} dataKey="value" nameKey="name" innerRadius={65} outerRadius={100} paddingAngle={0} stroke="none" labelLine={false} onClick={(entry) => {
                    const status = entry?.name || entry?.payload?.name
                    if (status) openChartDetail(`${status} · 失败详情`, 'processing_status', status)
                  }}>
                    {chartData.status.map(item => <Cell key={item.name} fill={resolveFailureStatusColor(item, p)} />)}
                  </Pie><ChartTooltip contentStyle={chartTooltipStyle(p)} itemStyle={{ color: p.text }} /><Legend wrapperStyle={{ color: p.textSecondary }} /></PieChart>
                </ResponsiveContainer>
              </div>
            </Col>
            <Col xs={24} lg={12}>
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid var(--hairline, var(--border-subtle))' }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>失败来源排行</span>
                  <Select size="small" value={breakdownDimension} onChange={setBreakdownDimension} options={[{ label: 'Workflow', value: 'workflow' }, { label: '负责人', value: 'owner' }]} />
                </div>
                <ResponsiveContainer width="100%" height={230}>
                  <BarChart data={chartData.breakdown} layout="vertical" barCategoryGap="42%" margin={{ left: 12, right: 18, top: 8, bottom: 8 }}>
                    <CartesianGrid horizontal={false} stroke={p.grid} strokeDasharray="3 3" />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                    <YAxis dataKey="name" type="category" width={88} tick={{ fontSize: 12, fill: p.textSecondary }} tickLine={false} axisLine={false} />
                    <ChartTooltip content={<FailureChartTooltip palette={p} />} cursor={{ fill: p.brandSoft }} />
                    <Bar dataKey="value" name="失败数量" fill={p.brand} radius={[0, 3, 3, 0]} barSize={12} activeBar={{ opacity: 0.72 }} cursor="pointer" onClick={(entry) => {
                      const value = entry?.payload?.name || entry?.name
                      if (value) openChartDetail(`${value} · 失败详情`, breakdownField, value)
                    }} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Col>
            <Col xs={24} lg={12}>
              <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid var(--hairline, var(--border-subtle))' }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>问题分类分布</span>
                </div>
                <ResponsiveContainer width="100%" height={230}>
                  <BarChart data={chartData.categories} barCategoryGap="42%" margin={{ left: 8, right: 18, top: 8, bottom: 8 }} onClick={(event) => openCategoryDetail(event?.activeLabel || event?.activePayload?.[0]?.payload?.name)}>
                    <CartesianGrid vertical={false} stroke={p.grid} strokeDasharray="3 3" />
                    <XAxis dataKey="name" tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={{ stroke: p.axis }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: p.textTertiary }} tickLine={false} axisLine={false} />
                    <ChartTooltip content={<FailureChartTooltip palette={p} />} cursor={{ fill: p.brandSoft }} />
                    <Bar dataKey="value" name="失败数量" fill={p.warning} radius={[3, 3, 0, 0]} barSize={16} cursor="pointer" activeBar={{ opacity: 0.72 }} onClick={(entry) => openCategoryDetail(entry?.payload?.name || entry?.name)} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Col>
          </Row>
          ))}
        </Card>
      )}

      <Drawer title={detailFilter?.title || '失败详情'} open={!!detailFilter} onClose={() => setDetailFilter(null)} width={1200}>
        <Table
          rowKey={(record) => `${(record as DailyFailureJob & { _date: string })._date}-${record.id}`}
          dataSource={detailJobs}
          pagination={{
            pageSize: 20,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50],
            showTotal: (total) => `共 ${total} 条记录`,
          }}
          columns={[
            { title: '日期', dataIndex: '_date', width: 110 },
            { title: 'Workflow', dataIndex: 'workflow_name' },
            { title: '失败用例', dataIndex: 'display_name', render: (value: string | null, record: DailyFailureJob) => value || record.job_name },
            { title: '结果', dataIndex: 'conclusion', render: renderConclusionTag },
            { title: '负责人', dataIndex: 'owner', render: (value: string | null) => value || '-' },
            ...failureTimingColumns,
          ]}
          scroll={{ x: 760 }}
          size="small"
        />
      </Drawer>
    </>
  )
}

export function DailyFailureExportModal({
  open,
  failure,
  onCancel,
  isFullFetching,
  isExportAnalysesFetching,
  exportMatchedCount,
  exportColumns,
  reuseTableColumns,
  onToggleReuse,
  onConfirm,
  exportScope,
  onChangeScope,
  selectedCount,
  allJobsCount,
  exportFilters,
  setExportFilters,
  exportColumnValueOptions,
  onAddFilter,
  updateExportColumnsManual,
}: {
  open: boolean
  failure: React.ReactNode
  onCancel: () => void
  isFullFetching: boolean
  isExportAnalysesFetching: boolean
  exportMatchedCount: number
  exportColumns: string[]
  reuseTableColumns: boolean
  onToggleReuse: (checked: boolean) => void
  onConfirm: () => void
  exportScope: 'selected' | 'all'
  onChangeScope: (scope: 'selected' | 'all') => void
  selectedCount: number
  allJobsCount: number
  exportFilters: ExportColumnFilter[]
  setExportFilters: React.Dispatch<React.SetStateAction<ExportColumnFilter[]>>
  exportColumnValueOptions: Map<string, string[]>
  onAddFilter: () => void
  updateExportColumnsManual: (next: string[]) => void
}) {
  const isLoading = isFullFetching || isExportAnalysesFetching
  return (
    <Modal
      title={(
        <Space wrap>
          <DownloadOutlined />
          <span>导出 Excel</span>
          <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
            {failure ? null : isLoading ? '正在加载导出数据...' : `将导出 ${exportMatchedCount} 条 / ${exportColumns.length} 列`}
          </Text>
        </Space>
      )}
      open={open}
      onCancel={onCancel}
      width={640}
      footer={(
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <Checkbox checked={reuseTableColumns} onChange={(e) => onToggleReuse(e.target.checked)}>
            复用列设置
          </Checkbox>
          <Space size={8}>
            <Button onClick={onCancel}>取消</Button>
            <Button type="primary" loading={isLoading} disabled={isLoading || !!failure || !exportMatchedCount || !exportColumns.length} onClick={onConfirm}>
              {failure ? '确认导出' : isLoading ? '加载中...' : `确认导出（${exportMatchedCount} 条）`}
            </Button>
          </Space>
        </div>
      )}
    >
      {failure}
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>导出范围</Text>
          <Radio.Group
            value={exportScope}
            onChange={(e) => onChangeScope(e.target.value as 'selected' | 'all')}
            style={{ width: '100%' }}
          >
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Radio value="selected" disabled={selectedCount === 0}>
                仅导出已勾选记录（{selectedCount} 条）
              </Radio>
              <Radio value="all">
                导出当前筛选的全部记录（{isFullFetching ? '加载中...' : `${allJobsCount} 条`}）
              </Radio>
            </Space>
          </Radio.Group>
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <Text strong>按列匹配筛选行（可选，多条件同时满足）</Text>
            <Space size={8}>
              {exportFilters.length > 0 && (
                <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setExportFilters([])}>
                  清空条件
                </Button>
              )}
              <Button size="small" icon={<PlusOutlined />} onClick={onAddFilter}>
                添加列条件
              </Button>
            </Space>
          </div>
          {exportFilters.length > 0 && (
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              {exportFilters.map(filter => {
                const options = (exportColumnValueOptions.get(filter.columnKey) || []).map(v => ({ label: v, value: v }))
                return (
                  <div key={filter.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Select
                      size="small"
                      value={filter.columnKey}
                      style={{ width: 150, flexShrink: 0 }}
                      options={EXPORT_COLUMNS.map(col => ({ label: col.label, value: col.key }))}
                      onChange={(nextKey) => {
                        setExportFilters(prev => prev.map(item => (
                          item.id === filter.id ? { ...item, columnKey: nextKey, values: [] } : item
                        )))
                      }}
                    />
                    <Select
                      size="small"
                      mode="tags"
                      allowClear
                      showSearch
                      placeholder="选择或输入匹配值（支持多选/关键词）"
                      style={{ flex: 1, minWidth: 0 }}
                      value={filter.values}
                      options={options}
                      onChange={(nextValues) => {
                        setExportFilters(prev => prev.map(item => (
                          item.id === filter.id ? { ...item, values: nextValues } : item
                        )))
                      }}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => setExportFilters(prev => prev.filter(item => item.id !== filter.id))}
                    />
                  </div>
                )
              })}
            </Space>
          )}
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <Text strong>导出列（已选 {exportColumns.length} / {EXPORT_COLUMNS.length}）</Text>
            <Space size={8}>
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => updateExportColumnsManual(EXPORT_COLUMNS.map(c => c.key))}>
                全选
              </Button>
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => updateExportColumnsManual([])}>
                清空
              </Button>
            </Space>
          </div>
          <Checkbox.Group
            value={exportColumns}
            onChange={(values) => updateExportColumnsManual(values as string[])}
            style={{ width: '100%' }}
          >
            <Row gutter={[8, 8]}>
              {EXPORT_COLUMNS.map(col => (
                <Col span={8} key={col.key}>
                  <Checkbox value={col.key}>{col.label}</Checkbox>
                </Col>
              ))}
            </Row>
          </Checkbox.Group>
        </div>
      </Space>
    </Modal>
  )
}

export function DailyFailureBatchEditModal({
  open,
  selectedCount,
  confirmLoading,
  onOk,
  onCancel,
  batchOwner,
  setBatchOwner,
  batchProcessingTime,
  setBatchProcessingTime,
  batchClosureTime,
  setBatchClosureTime,
  batchStatus,
  setBatchStatus,
  batchProblemCategory,
  setBatchProblemCategory,
  batchIsCiIssue,
  setBatchIsCiIssue,
  batchRelatedPr,
  setBatchRelatedPr,
  batchNotes,
  setBatchNotes,
}: {
  open: boolean
  selectedCount: number
  confirmLoading: boolean
  onOk: () => void
  onCancel: () => void
  batchOwner: string | undefined
  setBatchOwner: (v: string | undefined) => void
  batchProcessingTime: Dayjs | null | undefined
  setBatchProcessingTime: (v: Dayjs | null | undefined) => void
  batchClosureTime: Dayjs | null | undefined
  setBatchClosureTime: (v: Dayjs | null | undefined) => void
  batchStatus: string | undefined
  setBatchStatus: (v: string | undefined) => void
  batchProblemCategory: string[] | undefined
  setBatchProblemCategory: (v: string[] | undefined) => void
  batchIsCiIssue: 'yes' | 'no' | 'clear' | undefined
  setBatchIsCiIssue: (v: 'yes' | 'no' | 'clear' | undefined) => void
  batchRelatedPr: string | undefined
  setBatchRelatedPr: (v: string | undefined) => void
  batchNotes: string | undefined
  setBatchNotes: (v: string | undefined) => void
}) {
  return (
    <Modal
      title={<Space><EditOutlined /><span>批量更新（{selectedCount} 条）</span></Space>}
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      confirmLoading={confirmLoading}
      okText="保存"
      cancelText="取消"
      width={480}
    >
      <Text type="secondary">只更新填写的字段，未填写的字段保持原值。</Text>
      <Space direction="vertical" size={16} style={{ width: '100%', marginTop: 16 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text type="secondary">责任人：</Text>
            <Space size={4}>
              <Button type="link" size="small" onClick={() => setBatchOwner(undefined)}>
                不修改
              </Button>
              <Button type="link" size="small" onClick={() => setBatchOwner('')}>
                清空责任人
              </Button>
            </Space>
          </div>
          <Input
            value={batchOwner ?? ''}
            onChange={(event) => setBatchOwner(event.target.value)}
            allowClear
            placeholder="不修改；输入责任人账号"
            style={{ marginTop: 4 }}
          />
          {batchOwner !== undefined && (
            <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
              {batchOwner.trim() ? `将责任人更新为 ${batchOwner.trim()}` : '将清空责任人'}
            </Text>
          )}
        </div>
        <div>
          <Text type="secondary">处理时间：</Text>
          <DatePicker
            value={batchProcessingTime}
            onChange={setBatchProcessingTime}
            showTime
            allowClear
            placeholder="不修改"
            format="YYYY-MM-DD HH:mm:ss"
            style={{ width: '100%', marginTop: 4 }}
          />
        </div>
        <div>
          <Text type="secondary">闭环时间：</Text>
          <DatePicker
            value={batchClosureTime}
            onChange={setBatchClosureTime}
            showTime
            allowClear
            placeholder="不修改"
            format="YYYY-MM-DD HH:mm:ss"
            style={{ width: '100%', marginTop: 4 }}
          />
        </div>
        <div>
          <Text type="secondary">处理状态：</Text>
          <Select
            value={batchStatus}
            onChange={setBatchStatus}
            allowClear
            placeholder="不修改"
            style={{ width: '100%', marginTop: 4 }}
            options={Object.entries(STATUS_CONFIG).map(([value, config]) => ({
              label: <Space>{config.icon}<span>{config.label}</span></Space>,
              value,
            }))}
          />
        </div>
        <div>
          <Text type="secondary">实际问题分类（可多选）：</Text>
          <Select
            mode="multiple"
            value={batchProblemCategory}
            onChange={(vals) => setBatchProblemCategory(vals.length > 0 ? vals : undefined)}
            allowClear
            placeholder="不修改"
            style={{ width: '100%', marginTop: 4 }}
            options={PROBLEM_CATEGORIES.map(category => ({ label: category, value: category }))}
          />
        </div>
        <div>
          <Text type="secondary">是否为 CI 问题导致失败：</Text>
          <Select
            value={batchIsCiIssue}
            onChange={setBatchIsCiIssue}
            allowClear
            placeholder="不修改"
            style={{ width: '100%', marginTop: 4 }}
            options={[
              { label: <Tag color="orange" style={{ marginInlineEnd: 0 }}>是</Tag>, value: 'yes' },
              { label: <Tag color="blue" style={{ marginInlineEnd: 0 }}>否</Tag>, value: 'no' },
              { label: '清空标记', value: 'clear' },
            ]}
          />
        </div>
        <div>
          <Text type="secondary">关联 PR：</Text>
          <Input
            value={batchRelatedPr}
            onChange={(event) => setBatchRelatedPr(event.target.value)}
            placeholder="不修改；填写如 1234"
            style={{ marginTop: 4 }}
          />
        </div>
        <div>
          <Text type="secondary">备注：</Text>
          <TextArea
            value={batchNotes}
            onChange={(event) => setBatchNotes(event.target.value)}
            placeholder="不修改"
            rows={4}
            style={{ marginTop: 4 }}
          />
        </div>
      </Space>
    </Modal>
  )
}

export function DailyFailureSingleEditModal({
  editingJob,
  confirmLoading,
  onOk,
  onCancel,
  editProcessingTime,
  setEditProcessingTime,
  editClosureTime,
  setEditClosureTime,
  editOwner,
  setEditOwner,
  editStatus,
  setEditStatus,
  editProblemCategory,
  setEditProblemCategory,
  editIsCiIssue,
  setEditIsCiIssue,
  editRelatedPr,
  setEditRelatedPr,
  editNotes,
  setEditNotes,
}: {
  editingJob: DailyFailureJob | null
  confirmLoading: boolean
  onOk: () => void
  onCancel: () => void
  editProcessingTime: Dayjs | null
  setEditProcessingTime: (v: Dayjs | null) => void
  editClosureTime: Dayjs | null
  setEditClosureTime: (v: Dayjs | null) => void
  editOwner: string
  setEditOwner: (v: string) => void
  editStatus: string
  setEditStatus: (v: string) => void
  editProblemCategory: string[]
  setEditProblemCategory: (v: string[]) => void
  editIsCiIssue: 'yes' | 'no' | undefined
  setEditIsCiIssue: (v: 'yes' | 'no' | undefined) => void
  editRelatedPr: string
  setEditRelatedPr: (v: string) => void
  editNotes: string
  setEditNotes: (v: string) => void
}) {
  return (
    <Modal
      title={<Space><EditOutlined /><span>更新失败记录</span></Space>}
      open={!!editingJob}
      onOk={onOk}
      onCancel={onCancel}
      confirmLoading={confirmLoading}
      okText="保存"
      cancelText="取消"
      width={480}
    >
      {editingJob && (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div>
            <Text type="secondary">处理时间：</Text>
            <DatePicker
              value={editProcessingTime}
              onChange={setEditProcessingTime}
              showTime
              allowClear
              format="YYYY-MM-DD HH:mm:ss"
              style={{ width: '100%', marginTop: 4 }}
            />
          </div>
          <div>
            <Text type="secondary">闭环时间：</Text>
            <DatePicker
              value={editClosureTime}
              onChange={setEditClosureTime}
              showTime
              allowClear
              format="YYYY-MM-DD HH:mm:ss"
              style={{ width: '100%', marginTop: 4 }}
            />
          </div>
          <div>
            <Text strong>{editingJob.workflow_name}</Text>
            <Text type="secondary"> / </Text>
            <Text>{editingJob.job_name}</Text>
            {editingJob.display_name && (
              <div><Text style={{ fontSize: 12, color: 'var(--brand-text, var(--brand-700))' }}>{editingJob.display_name}</Text></div>
            )}
          </div>
          <div>
            <Text type="secondary">责任人：</Text>
            <Input
              value={editOwner}
              onChange={(event) => setEditOwner(event.target.value)}
              allowClear
              placeholder="输入责任人账号；留空表示清除"
              style={{ marginTop: 4 }}
            />
          </div>
          <div>
            <Text type="secondary">失败时间：</Text>
            <Text>{editingJob.started_at ? formatTimezone(editingJob.started_at, 'YYYY-MM-DD HH:mm:ss') : '-'}</Text>
          </div>
          <div>
            <Text type="secondary">处理状态：</Text>
            <Select
              value={editStatus}
              onChange={setEditStatus}
              style={{ width: '100%', marginTop: 4 }}
              options={Object.entries(STATUS_CONFIG).map(([value, config]) => ({
                label: <Space>{config.icon}<span>{config.label}</span></Space>,
                value,
              }))}
            />
          </div>
          <div>
            <Text type="secondary">问题分类（可多选）：</Text>
            <Select
              mode="multiple"
              value={editProblemCategory}
              onChange={(v) => setEditProblemCategory(v)}
              placeholder="选择问题分类"
              allowClear
              style={{ width: '100%', marginTop: 4 }}
              options={PROBLEM_CATEGORIES.map(c => ({ label: c, value: c }))}
            />
          </div>
          <div>
            <Text type="secondary">是否为 CI 问题导致失败：</Text>
            <Select
              value={editIsCiIssue}
              onChange={setEditIsCiIssue}
              placeholder="未标记"
              allowClear
              style={{ width: '100%', marginTop: 4 }}
              options={[
                { label: <Tag color="orange" style={{ marginInlineEnd: 0 }}>是</Tag>, value: 'yes' },
                { label: <Tag color="blue" style={{ marginInlineEnd: 0 }}>否</Tag>, value: 'no' },
              ]}
            />
          </div>
          <div>
            <Text type="secondary">关联 PR{editProblemCategory.includes('代码问题') || editProblemCategory.includes('开发代码') ? ' (建议填写)' : ''}：</Text>
            <Input
              value={editRelatedPr}
              onChange={(e) => setEditRelatedPr(e.target.value)}
              placeholder="如 1234"
              style={{ marginTop: 4 }}
            />
          </div>
          <div>
            <Text type="secondary">备注：</Text>
            <TextArea
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="输入处理备注..."
              rows={4}
              style={{ marginTop: 4 }}
            />
          </div>
        </Space>
      )}
    </Modal>
  )
}
