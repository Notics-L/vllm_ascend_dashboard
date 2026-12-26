import { useMemo, useState } from 'react'
import {
  Alert,
  Empty,
  Input,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import { useCoverageBreadth, useCoverageLines, useCoverageSyncStatus } from '../../hooks/useTestBoard'
import type { CoverageFileMatrixItem, CoverageJob } from '../../services/testBoard'
import { LoadingState, RefreshProgress } from '../LoadingFeedback'

const { Text } = Typography

function coverageColor(value: number) {
  if (value >= 80) return 'var(--status-success)'
  if (value >= 50) return 'var(--status-warning)'
  return 'var(--status-danger)'
}

interface UTCoverageTabProps {
  active?: boolean
}

export default function UTCoverageTab({ active = true }: UTCoverageTabProps) {
  const { data: breadth, isLoading: breadthLoading, isFetching: breadthFetching } = useCoverageBreadth({ per_page: 500 }, active)
  const { data: lines, isLoading: linesLoading, isFetching: linesFetching } = useCoverageLines({
    per_page: 500,
    sort: 'percent_covered',
    order: 'asc',
  }, active)
  const { data: syncStatus } = useCoverageSyncStatus(active)
  const [search, setSearch] = useState('')
  const [hardware, setHardware] = useState<string>()

  const jobs = useMemo(() => {
    return (breadth?.jobs ?? []).filter((job) => {
      if (job.test_type !== 'ut') return false
      if (hardware && job.hardware !== hardware) return false
      if (search && !job.test_path.toLowerCase().includes(search.toLowerCase())) return false
      return true
    })
  }, [breadth?.jobs, hardware, search])

  const fileMatrix = useMemo(() => {
    return (breadth?.file_matrix ?? []).filter((file) => {
      return !search || file.source_path.toLowerCase().includes(search.toLowerCase())
    })
  }, [breadth?.file_matrix, search])

  const lineFiles = useMemo(() => {
    return (lines?.files ?? []).filter((file) => {
      return !search || file.path.toLowerCase().includes(search.toLowerCase())
    })
  }, [lines?.files, search])

  const summary = lines?.totals
  const utJobCount = breadth?.summary.by_test_type?.ut ?? jobs.length
  const status = lines?.status ?? 'unknown'

  const jobColumns = [
    { title: '测试路径', dataIndex: 'test_path', key: 'test_path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '硬件', dataIndex: 'hardware', key: 'hardware', width: 80, render: (value: string) => <Tag>{value}</Tag> },
    { title: '卡数', dataIndex: 'card_count', key: 'card_count', width: 70, align: 'right' as const },
    { title: '覆盖文件', dataIndex: 'source_files_covered', key: 'source_files_covered', width: 90, align: 'right' as const },
    { title: '执行次数', dataIndex: 'covdata_count', key: 'covdata_count', width: 90, align: 'right' as const },
    { title: 'arcs', dataIndex: 'arcs', key: 'arcs', width: 100, align: 'right' as const, render: (value: number) => value.toLocaleString() },
    { title: '生成时间', dataIndex: 'latest_when', key: 'latest_when', width: 180, render: (value: string | null) => value || '—' },
  ]

  const fileMatrixColumns = [
    { title: '源码文件', dataIndex: 'source_path', key: 'source_path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '模块', dataIndex: 'module', key: 'module', width: 180, ellipsis: true },
    { title: '被覆盖作业数', dataIndex: 'covered_by_jobs', key: 'covered_by_jobs', width: 120, align: 'right' as const },
    {
      title: '覆盖硬件',
      dataIndex: 'covered_by_hardware',
      key: 'covered_by_hardware',
      width: 160,
      render: (values: string[]) => <Space size={[4, 4]} wrap>{values.map((value) => <Tag key={value}>{value}</Tag>)}</Space>,
    },
  ]

  const lineColumns = [
    { title: '文件', dataIndex: 'path', key: 'path', width: 360, fixed: 'left' as const, ellipsis: true },
    { title: '模块', dataIndex: 'module', key: 'module', width: 180, ellipsis: true },
    { title: '语句', dataIndex: 'statements', key: 'statements', width: 80, align: 'right' as const },
    { title: '已覆盖', dataIndex: 'covered', key: 'covered', width: 80, align: 'right' as const },
    { title: '未覆盖', dataIndex: 'missing', key: 'missing', width: 80, align: 'right' as const },
    {
      title: '覆盖率',
      dataIndex: 'percent_covered',
      key: 'percent_covered',
      width: 180,
      render: (value: number) => <Progress percent={Number(value.toFixed(1))} size="small" strokeColor={coverageColor(value)} format={() => `${value.toFixed(1)}%`} />,
    },
  ]

  const moduleColumns = [
    { title: '模块', dataIndex: 'module', key: 'module', width: 220, fixed: 'left' as const, ellipsis: true },
    { title: '文件数', dataIndex: 'files', key: 'files', width: 80, align: 'right' as const },
    { title: '语句', dataIndex: 'statements', key: 'statements', width: 80, align: 'right' as const },
    { title: '已覆盖', dataIndex: 'covered', key: 'covered', width: 80, align: 'right' as const },
    {
      title: '覆盖率',
      dataIndex: 'percent',
      key: 'percent',
      width: 220,
      render: (value: number) => <Progress percent={Number(value.toFixed(1))} size="small" strokeColor={coverageColor(value)} format={() => `${value.toFixed(1)}%`} />,
    },
  ]

  const kpiInitialLoading = (linesLoading && !lines) && (breadthLoading && !breadth)
  const kpiFetching = linesFetching || breadthFetching

  return (
    <div className="ws-stack">
      <div className="ws-command-bar ws-command-bar--subtle">
        <div className="ws-command-bar__start">
          <Input.Search placeholder="搜索 UT 路径或源码文件" allowClear style={{ width: 280 }} onChange={(event) => setSearch(event.target.value)} />
          <Select
            placeholder="硬件"
            allowClear
            style={{ width: 120 }}
            value={hardware}
            onChange={setHardware}
            options={['A2', 'A3', '310P', 'A5'].map((value) => ({ label: value, value }))}
          />
        </div>
        <div className="ws-command-bar__end">
          <Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
            最近同步：{syncStatus?.last_check_at ? new Date(syncStatus.last_check_at).toLocaleString() : '—'}
          </Text>
        </div>
      </div>

      {status === 'partial' && lines?.warning && (
        <Alert type="warning" showIcon message="覆盖率为近似值" description={lines.warning} />
      )}
      {status === 'failed' && (
        <Alert type="error" showIcon message="UT 覆盖率同步失败" description={lines?.warning || '请先执行覆盖率同步'} />
      )}

      {kpiInitialLoading ? (
        <section className="ws-section-card">
          <LoadingState layout="section" label="正在加载 UT 覆盖率" />
        </section>
      ) : (
        <div className="ws-kpi-band ws-kpi-band--cols-5" aria-busy={kpiFetching}>
          {kpiFetching && <RefreshProgress label="正在刷新 UT 覆盖率" />}
          <div className="ws-kpi-item">
            <span className="ws-kpi-label">UT 行覆盖率</span>
            <span className="ws-kpi-value" style={{ color: coverageColor(summary?.percent_covered ?? 0) }}>
              {(summary?.percent_covered ?? 0).toFixed(1)}
              <span style={{ fontSize: '0.7em', color: 'var(--text-tertiary)', marginInlineStart: 2 }}>%</span>
            </span>
          </div>
          <div className="ws-kpi-item">
            <span className="ws-kpi-label">语句总数</span>
            <span className="ws-kpi-value">{(summary?.num_statements ?? 0).toLocaleString()}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--success">
            <span className="ws-kpi-label">已覆盖行</span>
            <span className="ws-kpi-value">{(summary?.covered_lines ?? 0).toLocaleString()}</span>
          </div>
          <div className="ws-kpi-item ws-kpi-item--danger">
            <span className="ws-kpi-label">未覆盖行</span>
            <span className="ws-kpi-value">{(summary?.missing_lines ?? 0).toLocaleString()}</span>
          </div>
          <div className="ws-kpi-item">
            <span className="ws-kpi-label">UT 作业</span>
            <span className="ws-kpi-value">{utJobCount}</span>
          </div>
        </div>
      )}

      <section className="ws-section-card ws-section-card--flush" aria-busy={linesFetching}>
        {linesFetching && !linesLoading && <RefreshProgress label="正在刷新按模块汇总" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">按模块汇总</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {linesLoading && !lines ? (
            <LoadingState layout="section" label="正在加载模块覆盖率" />
          ) : lines?.by_module?.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="按模块汇总表格">
              <Table dataSource={lines.by_module} rowKey="module" columns={moduleColumns} size="small" pagination={false} scroll={{ x: 800 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无模块覆盖率数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={linesFetching}>
        {linesFetching && !linesLoading && <RefreshProgress label="正在刷新 UT 文件覆盖率" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">UT 文件覆盖率</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {linesLoading && !lines ? (
            <LoadingState layout="section" label="正在加载 UT 文件覆盖率" />
          ) : lineFiles.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="UT 文件覆盖率表格">
              <Table dataSource={lineFiles} rowKey="path" columns={lineColumns} size="small" pagination={{ pageSize: 20, showTotal: (total) => `共 ${total} 个文件` }} scroll={{ x: 1000 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 UT 行覆盖率数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={breadthFetching}>
        {breadthFetching && !breadthLoading && <RefreshProgress label="正在刷新 UT 覆盖广度" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">UT 覆盖广度</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {breadthLoading && !breadth ? (
            <LoadingState layout="section" label="正在加载 UT 覆盖广度" />
          ) : jobs.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="UT 覆盖广度表格">
              <Table dataSource={jobs} rowKey={(row: CoverageJob) => `${row.job_dir}-${row.hardware}`} columns={jobColumns} size="small" pagination={{ pageSize: 15, showTotal: (total) => `共 ${total} 个作业` }} scroll={{ x: 1100 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 UT 覆盖作业数据" />
          )}
        </div>
      </section>

      <section className="ws-section-card ws-section-card--flush" aria-busy={breadthFetching}>
        {breadthFetching && !breadthLoading && <RefreshProgress label="正在刷新源码反向矩阵" />}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <h3 className="ws-section-title">源码反向矩阵</h3>
          </div>
        </div>
        <div className="ws-section-body">
          {breadthLoading && !breadth ? (
            <LoadingState layout="section" label="正在加载源码反向矩阵" />
          ) : fileMatrix.length ? (
            <div className="ws-table-scroll" role="region" tabIndex={0} aria-label="源码反向矩阵表格">
              <Table dataSource={fileMatrix} rowKey={(row: CoverageFileMatrixItem) => row.source_path} columns={fileMatrixColumns} size="small" pagination={{ pageSize: 15, showTotal: (total) => `共 ${total} 个文件` }} scroll={{ x: 900 }} />
            </div>
          ) : (
            <Empty className="test-board-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无覆盖源码文件" />
          )}
        </div>
      </section>
    </div>
  )
}
