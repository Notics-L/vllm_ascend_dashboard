import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Empty, Input, Pagination, Select, Spin, Typography, message } from 'antd'
import {
  BarsOutlined,
  BranchesOutlined,
  HistoryOutlined,
  PieChartOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  bugfix,
  conclusions,
  statuses,
  filterLabels,
  queryKey,
  type Filter,
  type Filters,
  type Summary,
} from '../../services/main2mainBugfix'
import { formatTimezone } from '../../utils/timezone'
import { responseErrorText } from '../../utils/requestError'
import { GithubLink, HiddenConflict, Imports, ItemDetails } from './Details'
import ItemRow from './ItemRow'
import { RowEdits } from './edits'
import './index.css'

const count = (value: number) => value.toLocaleString('en-US')
const summaryKey = [...queryKey, 'summary']
const columns = [
  ['PR / 记录', '9%'],
  ['标题或摘要', 'var(--bf-title, 21%)'],
  ['影响场景', '15%'],
  ['Ascend 结论', 'var(--bf-conclusion, 9%)'],
  ['第一责任人', '9%'],
  ['专项负责人', '9%'],
  ['状态', 'var(--bf-status, 10%)'],
  ['闭环处理', 'auto'],
]

function commitLink(data: Summary) {
  const repo = data.latest?.upstream_pr_url?.match(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?=\/pull\/)/)
  return repo && data.latest?.merge_sha ? repo[0] + '/commit/' + data.latest.merge_sha : null
}

function Metrics({ data, showImports }: { data: Summary; showImports: () => void }) {
  return (
    <section className="ws-section-card bf-metrics" aria-label="入库概览">
      <div>
        当前记录<b>{count(data.total)}</b>
        <small>全部 Bugfix</small>
      </div>
      <div>
        入库批次<b>{data.batches}</b>
        <button className="bf-link" onClick={showImports}>
          查看入库记录 →
        </button>
      </div>
      <div>
        已接收增量<b>{data.sequence}</b>
        <small>按发布序号累计</small>
      </div>
      <div>
        今日新增<b>{data.today.new}</b>
        <small>
          待适配 {data.today.adapt} · 待确认 {data.today.pending}
        </small>
      </div>
      <div>
        今日闭环<b>{data.today.closed}</b>
        <small>转为静态闭环</small>
      </div>
      <div>
        最新覆盖的上游合入
        <strong>{formatTimezone(data.latest?.merge_time)}</strong>
        <code>
          <GithubLink url={commitLink(data)} label={data.latest?.merge_sha?.slice(0, 12) || '—'} />
        </code>
      </div>
    </section>
  )
}

export default function Main2MainBugfix() {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey })
  const [messages, messageHolder] = message.useMessage()
  const [editors] = useState(() => new Map<number, RowEdits>())
  const [conflicts, setConflicts] = useState<RowEdits[]>([])
  const afterEdit = () => {
    setConflicts([...editors.values()].filter((edit) => edit.conflict))
    refresh()
  }
  const [filters, setFilters] = useState<Filters>({})
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(50)
  const [drawer, setDrawer] = useState<number | 'imports'>()
  const params = { ...filters, page, page_size: size }
  const overview = useQuery({
    queryKey: summaryKey,
    queryFn: () => {
      const cached = client.getQueryState<Summary>(summaryKey)
      return bugfix.summary(cached?.isInvalidated ? undefined : cached?.data)
    },
    refetchInterval: ({ state }) => {
      if (state.data?.sync_running) return 2000
      return state.data?.sync_enabled ? 60000 : false
    },
  })
  // A queued or scheduled receipt can finish while the user is working on this page.
  const previousSync = useRef<string | null | undefined>(undefined)
  const syncedAt = overview.data?.synced_at
  useEffect(() => {
    if (syncedAt === undefined) return
    if (previousSync.current !== undefined && previousSync.current !== syncedAt) {
      void client.invalidateQueries({ queryKey, predicate: (q) => q.queryKey[1] !== 'summary' })
    }
    previousSync.current = syncedAt
  }, [client, syncedAt])
  const sync = useMutation({
    mutationFn: bugfix.sync,
    retry: false,
    onSuccess: (result) => {
      if (result.status !== 'completed') {
        void messages.info(result.status === 'queued' ? '已提交同步任务' : '同步任务正在执行')
      } else if (!result.applied && !result.rows.import_batches && !result.rows.bugfix_items) {
        void messages.success('已是最新数据，无新增量')
      } else {
        void messages.success(
          '同步完成，接收 ' + result.applied + ' 个增量，更新 ' + count(result.rows.bugfix_items) + ' 条工单'
        )
      }
    },
    onError: (error) => void messages.error(responseErrorText(error) || '同步请求失败，请刷新查看结果'),
    onSettled: () => client.invalidateQueries({ queryKey: summaryKey }),
  })
  const list = useQuery({
    queryKey: [...queryKey, 'items', params],
    queryFn: () => bugfix.items(params),
  })
  const data = overview.data
  const syncing = sync.isPending || data?.sync_running
  const result = list.data
  const apply = (next: Filters) => {
    setFilters(next)
    setPage(1)
  }
  const change = (key: Filter, value?: string) => apply({ ...filters, [key]: value })
  const options = {
    ascend_conclusion: conclusions,
    status: statuses,
    ...data?.options,
  }

  return (
    <div className="ws-container-scope ws-stack bf-page">
      {messageHolder}
      <div className="ws-page-header bf-toolbar">
        <div>
          <div className="bf-heading">
            <Typography.Title level={3} className="stripe-page-title">
              Bugfix 适配
            </Typography.Title>
            {data && (
              <span
                className="bf-sync-badge"
                data-enabled={data.sync_enabled}
                title={data.sync_enabled ? '每日 10:30（北京时间）自动接收增量' : undefined}
              >
                {data.sync_enabled ? '每日自动增量同步' : '未开启自动同步'}
              </span>
            )}
          </div>
          <small>最近同步 {data?.synced_at ? formatTimezone(data.synced_at) : '—'}</small>
        </div>
        <div className="bf-actions">
          <Button icon={<HistoryOutlined />} onClick={() => setDrawer('imports')}>
            入库记录{data ? ' (' + count(data.batches) + ')' : ''}
          </Button>
          <Button icon={<ReloadOutlined />} onClick={refresh} loading={list.isFetching}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<SyncOutlined />}
            loading={syncing}
            disabled={!data?.sync_enabled}
            onClick={() => sync.mutate()}
          >
            {syncing ? '同步中' : '手动同步'}
          </Button>
        </div>
      </div>
      {(overview.isError || list.isError) && (
        <Alert type="error" showIcon message="Bugfix 数据加载失败，请刷新重试" />
      )}
      {data?.failed && (
        <Alert type="warning" showIcon message="最近一次同步失败，当前展示上次成功接收的数据" />
      )}
      {overview.isLoading && <Spin />}
      {data && (
        <>
          <Metrics data={data} showImports={() => setDrawer('imports')} />
          <div className="bf-distributions">
            {(['ascend_conclusion', 'status'] as const).map((key) => {
              const isStatus = key === 'status'
              const counts = isStatus ? data.statuses : data.conclusions
              return (
                <section key={key} className="ws-section-card">
                  <h2 className="ws-section-title">
                    {isStatus ? <PieChartOutlined /> : <BranchesOutlined />}
                    {isStatus ? '当前状态分布' : 'Agent 结论分布'}
                  </h2>
                  <div className="bf-tiles">
                    {options[key].map((name, index) => (
                      <button
                        key={name}
                        data-tone={index}
                        aria-pressed={filters[key] === name}
                        onClick={() => change(key, filters[key] === name ? undefined : name)}
                      >
                        <span>
                          {name}
                          {isStatus && name === '待适配' && (
                            <small title="已指定专项负责人的待适配工单"> · 已跟踪 {data.tracked}</small>
                          )}
                        </span>
                        <b>{count(counts[name])}</b>
                      </button>
                    ))}
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}
      {conflicts.map((edit) => (
        <HiddenConflict key={edit.id} edit={edit} items={result?.items} open={() => setDrawer(edit.id)} />
      ))}
      <section className="ws-section-card bf-list">
        <div className="ws-page-header">
          <h2 className="ws-section-title">
            <BarsOutlined />
            Bugfix 清单
            {result && <span aria-live="polite">筛选命中 {count(result.total)} 条</span>}
          </h2>
          <small>负责人、责任田和状态自动保存 · 闭环处理需点保存 · 点击 PR 查看详情</small>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            apply({ ...filters, q: search.trim() })
          }}
        >
          <Input
            prefix={<SearchOutlined />}
            allowClear
            aria-label="搜索工单"
            placeholder="搜索 PR、标题、摘要或 SHA"
            maxLength={500}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button htmlType="submit" type="primary">
            筛选
          </Button>
          <Button
            onClick={() => {
              setSearch('')
              apply({})
            }}
          >
            清空
          </Button>
        </form>
        <div className="bf-filters">
          {(Object.keys(filterLabels) as Filter[]).map((key) => (
            <Select
              key={key}
              aria-label={'筛选' + filterLabels[key]}
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={'全部' + filterLabels[key]}
              value={filters[key]}
              onChange={(value) => change(key, value)}
              options={options[key]?.map((value) => ({ value, label: value }))}
            />
          ))}
        </div>
        {list.isLoading ? (
          <Spin />
        ) : (
          result && (
            <>
              <div className="ws-table-scroll" role="region" aria-label="工单列表" tabIndex={0}>
                <table aria-label="Bugfix 清单">
                  <thead>
                    <tr>
                      {columns.map(([label, width]) => (
                        <th key={label} style={{ width }}>
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.items.map((row) => {
                      let edit = editors.get(row.id)
                      if (!edit) {
                        edit = new RowEdits(row.id, afterEdit, row.pr_number)
                        editors.set(row.id, edit)
                      }
                      return <ItemRow key={row.id} row={row} edit={edit} open={() => setDrawer(row.id)} />
                    })}
                  </tbody>
                </table>
              </div>
              {result.total === 0 ? (
                <Empty description={data?.total ? '没有符合条件的工单' : '暂无已接收的 Bugfix 数据'} />
              ) : (
                <Pagination
                  current={result.page}
                  pageSize={result.page_size}
                  total={result.total}
                  showSizeChanger
                  pageSizeOptions={[20, 50, 100]}
                  showTotal={(n) => '共 ' + count(n) + ' 条'}
                  onChange={(p, s) => {
                    setPage(s === size ? p : 1)
                    setSize(s)
                  }}
                />
              )}
            </>
          )
        )}
      </section>
      {drawer === 'imports' ? (
        <Imports close={() => setDrawer(undefined)} />
      ) : (
        drawer && <ItemDetails id={drawer} close={() => setDrawer(undefined)} />
      )}
    </div>
  )
}
