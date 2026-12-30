import { usePermissions } from '../../../hooks/usePermissions'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Modal, message } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'
import { ProTable } from '@ant-design/pro-components'
import type { ProColumns } from '@ant-design/pro-components'
import { useDailyCollectionRunsPage, useDeleteDailyCollectionRuns } from '../../../hooks/useDailyPipeline'
import type { DailyCollectionRun } from '../../../types/dailyPipeline'
import DailyCasePage from '../cases/DailyCasePage'
import CollectionDuration from './CollectionDuration'
import CollectionIssueLink from './CollectionIssueLink'
import DailyTriggerHistory from '../trigger/DailyTriggerHistory'
import { collectionGithubLink, executionResult, formatCollectionTime } from './collectionDisplay'
import { dailyTableRefresh } from '../shared/dailyTableRefresh'
import { useDailyQueryError } from '../shared/useDailyQueryError'
import './Collection.css'

function DailyPipelineCollection() {
  const can = usePermissions()
  const canDelete = can('daily.collection.delete')
  const canSeeHistory = can('daily.config.read')
  const [historyId, setHistoryId] = useState<string | null>(null)
  const [selectedRunIds, setSelectedRunIds] = useState<number[]>([])
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [resultFilters, setResultFilters] = useState<string[]>([])
  const queryParams = useMemo(() => ({
    results: resultFilters.length ? resultFilters : undefined,
    page: currentPage,
    pageSize,
  }), [currentPage, pageSize, resultFilters])
  const runs = useDailyCollectionRunsPage(queryParams)
  const loading = runs.isFetching
  useDailyQueryError(runs, '采集记录加载失败')
  const deleteRuns = useDeleteDailyCollectionRuns()
  const [modal, contextHolder] = Modal.useModal()
  const handleDelete = () => {
    const runIds = [...selectedRunIds]
    if (!runIds.length || loading || deleteRuns.isPending) return
    modal.confirm({
      title: `删除选中的 ${runIds.length} 条采集记录？`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          const result = await deleteRuns.mutateAsync(runIds)
          setSelectedRunIds([])
          setCurrentPage(1)
          message.success(`已删除 ${result.deleted} 条记录`)
        } catch (error) {
          message.error(isAxiosError<{ detail?: string }>(error)
            ? error.response?.data?.detail || '删除失败，请重试' : '删除失败，请重试')
          throw error
        }
      },
    })
  }

  const columns: ProColumns<DailyCollectionRun>[] = [
    { title: 'Run ID', key: 'runId', dataIndex: 'runId', width: 125, search: false },
    {
      title: '流水线结果',
      dataIndex: 'result',
      width: 115,
      filters: ['执行中', '成功', '失败', '已取消'].map((value) => ({ text: value, value })),
      filteredValue: resultFilters.length ? resultFilters : null,
      valueType: 'select',
      valueEnum: { 执行中: '执行中', 成功: '成功', 失败: '失败', 已取消: '已取消' },
      render: (_, row) => executionResult(row.result),
    },
    { title: '开始时间', dataIndex: 'startedAt', width: 180, search: false, render: (_, row) => formatCollectionTime(row.startedAt) },
    { title: '结束时间', dataIndex: 'endedAt', width: 180, search: false, render: (_, row) => formatCollectionTime(row.endedAt) },
    { title: '耗时', key: 'duration', width: 120, search: false, render: (_, row) => <CollectionDuration run={row} /> },
    { title: 'Issue', dataIndex: 'issue', width: 150, search: false, render: (_, row) => <CollectionIssueLink issue={row.issue} /> },
    { title: '关联', key: 'triggerHistory', width: 120, search: false, render: (_, row) =>
      <Button type="link" className="daily-collection-link daily-collection-history-link" onClick={() => setHistoryId(row.triggerHistoryId)}>触发日志</Button> },
    { title: '链接', dataIndex: 'githubUrl', width: 76, search: false, render: (_, row) => collectionGithubLink(row.githubUrl) },
    { title: '操作', key: 'actions', width: 85, search: false, render: (_, row) =>
      <Link className="daily-collection-link" to={'/daily-pipeline/collection/runs/' + row.runId} state={{ returnTo: '/daily-pipeline/collection' }}>详情</Link> },
  ]
  return <DailyCasePage viewport>
    {contextHolder}
    <div className="daily-collection-page">
      <ProTable<DailyCollectionRun> className="daily-collection-table" size="small" rowKey="runId" columns={canSeeHistory ? columns : columns.filter(col => col.key !== 'triggerHistory')}
          dataSource={runs.data?.items ?? []}
          cardProps={false}
          onChange={(_pagination, tableFilters, _sorter, extra) => {
            if (extra.action === 'filter') {
              const next = (tableFilters.result ?? []).map(String)
              const unchanged = currentPage === 1 && JSON.stringify(next) === JSON.stringify(resultFilters)
              setResultFilters(next)
              setCurrentPage(1)
              if (unchanged) {
                void runs.refetch()
              }
            }
          }}
          headerTitle={canDelete && <div className="daily-cases-actions"><Button danger size="small" icon={<DeleteOutlined />} onClick={handleDelete} disabled={!selectedRunIds.length || loading || deleteRuns.isPending} loading={deleteRuns.isPending}>删除</Button></div>}
          {...dailyTableRefresh(runs.refetch, loading || deleteRuns.isPending, {
            current: currentPage,
            pageSize,
            total: runs.data?.total ?? 0,
            onChange: (page, nextPageSize) => {
              setCurrentPage(nextPageSize === pageSize ? page : 1)
              setPageSize(nextPageSize)
            },
            pageSizeOptions: ['5', '10', '20'],
            showSizeChanger: true,
          }, runs)}
          tableAlertRender={false}
          rowSelection={canDelete ? {
            columnWidth: 48,
            selectedRowKeys: selectedRunIds,
            preserveSelectedRowKeys: true,
            onChange: (keys) => setSelectedRunIds(keys.map(Number)),
            getCheckboxProps: () => ({ disabled: deleteRuns.isPending }),
          } : undefined}
          search={false} scroll={{ x: 1199 }}
           />
    </div>
    {canSeeHistory && <DailyTriggerHistory open={Boolean(historyId)} focusId={historyId} onClose={() => setHistoryId(null)} />}
  </DailyCasePage>
}

export default DailyPipelineCollection
