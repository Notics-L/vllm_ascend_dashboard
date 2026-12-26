import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Input, Select, Space, Tag, Typography, Upload, message } from 'antd'
import { DownloadOutlined, SyncOutlined, UploadOutlined } from '@ant-design/icons'
import { ProTable, type ProColumns } from '@ant-design/pro-components'
import DailyCasePage from '../pages/daily-pipeline/cases/DailyCasePage'
import { QueryFailure } from './QueryFailure'
import { dailyTableRefresh } from '../pages/daily-pipeline/shared/dailyTableRefresh'
import { formatTimezone } from '../utils/timezone'
import {
  exportNightlyConfigCases,
  getNightlyConfigCases,
  importNightlyConfigCases,
  syncNightlyConfigCases,
  updateNightlyConfigCaseModelFo,
  updateNightlyConfigCasePl,
  type NightlyConfigCaseItem,
  type NightlyConfigCasesResponse,
} from '../services/ci'

const HARDWARE_COLORS: Record<string, string> = {
  A2: 'cyan',
  A3: 'geekblue',
  'A3-560T': 'purple',
  A5: 'volcano',
  '310P': 'default',
}

const NODE_SIZE_LABELS: Record<number, string> = {
  2: '双机',
  3: '三机',
  4: '四机',
  8: '八机',
}

function formatCoverageModel(item: NightlyConfigCaseItem): string {
  const hw = item.hardware
  if (item.section === 'double_node' || item.section === 'multi_node') {
    if (item.size > 1) return `${hw}${NODE_SIZE_LABELS[item.size] || `${item.size}机`}`
    return `${hw}多机`
  }
  return `${hw}单机`
}

interface InlineEditableCellProps {
  value: string
  placeholder: string
  saving: boolean
  onSave: (nextValue: string) => void
}

function InlineEditableCell({ value, placeholder, saving, onSave }: InlineEditableCellProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const cancelledRef = useRef(false)

  const commit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false
      return
    }
    setEditing(false)
    const next = draft.trim()
    if (next !== value.trim()) {
      onSave(next)
    }
  }

  if (editing) {
    return (
      <Input
        size="small"
        autoFocus
        aria-label={placeholder}
        maxLength={100}
        value={draft}
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onPressEnter={(event) => {
          if (!event.nativeEvent.isComposing) commit()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            cancelledRef.current = true
            setDraft(value)
            setEditing(false)
          }
        }}
        placeholder={placeholder}
        style={{ width: '100%' }}
      />
    )
  }

  return (
    <div
      role="button"
      aria-label={`${placeholder}，${value || '未填写'}`}
      aria-disabled={saving}
      tabIndex={saving ? -1 : 0}
      onClick={() => {
        if (saving) return
        cancelledRef.current = false
        setDraft(value)
        setEditing(true)
      }}
      onKeyDown={(e) => {
        if (!saving && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          cancelledRef.current = false
          setDraft(value)
          setEditing(true)
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        minHeight: 24,
        padding: '1px 6px',
        margin: '-1px -6px',
        borderRadius: 4,
        cursor: saving ? 'progress' : 'pointer',
      }}
      className="nightly-fo-cell"
    >
      <Typography.Text
        ellipsis={{ tooltip: value || undefined }}
        style={{ color: value ? undefined : 'var(--text-tertiary)' }}
      >
        {value || '—'}
      </Typography.Text>
    </div>
  )
}

export default function NightlyCasesPanel() {
  const queryClient = useQueryClient()
  const location = useLocation()
  const [branch, setBranch] = useState('')
  const [coverageFilter, setCoverageFilter] = useState<string | undefined>(undefined)
  const [keywordInput, setKeywordInput] = useState('')
  const [composing, setComposing] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const lastLocationKeyRef = useRef(location.key)

  useEffect(() => {
    const next = keywordInput.trim()
    if (composing || next === keyword) return
    const timer = window.setTimeout(() => {
      setKeyword(next)
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [composing, keyword, keywordInput])

  const queryKey = useMemo(
    () => ['ci-nightly-config-cases', branch, coverageFilter || '', keyword, page, pageSize] as const,
    [branch, coverageFilter, keyword, page, pageSize],
  )

  const query = useQuery({
    queryKey,
    queryFn: () => getNightlyConfigCases({
      branch: branch || undefined,
      coverage: coverageFilter || undefined,
      keyword: keyword || undefined,
      page,
      page_size: pageSize,
    }),
    staleTime: 0,
    refetchOnMount: 'always',
    placeholderData: (prev) => prev,
  })

  const { refetch } = query

  useEffect(() => {
    if (lastLocationKeyRef.current !== location.key) {
      lastLocationKeyRef.current = location.key
      void refetch()
    }
  }, [location.key, refetch])

  const data = query.data
  const items = useMemo(() => data?.items ?? [], [data?.items])
  const activeBranch = branch || data?.branch || ''

  const syncMutation = useMutation({
    mutationFn: () => syncNightlyConfigCases({ branch: activeBranch }),
    onSuccess: (synced) => {
      const nextBranch = synced.branch || ''
      if (branch && nextBranch && nextBranch !== branch) setBranch(nextBranch)
      setPage(1)
      void queryClient.invalidateQueries({ queryKey: ['ci-nightly-config-cases'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      if (synced.source === 'unconfigured') {
        message.warning('请先在配置中设置代码仓和同步分支')
      } else if (synced.source === 'missing') {
        message.warning('未找到匹配分支的 nightly_config.yaml')
      } else {
        message.success(`已同步 ${synced.branches.length} 个分支（当前 ${synced.total} 条用例）`)
      }
    },
    onError: () => {
      message.error('同步失败')
    },
  })

  const exportMutation = useMutation({
    mutationFn: () => exportNightlyConfigCases({
      branch: activeBranch || undefined,
      coverage: coverageFilter || undefined,
      keyword: keyword || undefined,
    }),
    onSuccess: ({ blob, filename, rowCount }) => {
      const url = window.URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.URL.revokeObjectURL(url)
      message.success(rowCount > 0 ? `已导出 ${rowCount} 条用例` : '已导出模板文件')
    },
    onError: () => {
      message.error('导出失败')
    },
  })

  const importMutation = useMutation({
    mutationFn: (file: File) => importNightlyConfigCases(file),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['ci-nightly-config-cases'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      const summary = `导入完成：更新 ${res.updated_cases} 条用例（模型FO ${res.updated_fo}，PL ${res.updated_pl}），未变更 ${res.unchanged} 条`
      if (res.unmatched_count > 0) {
        const sample = res.unmatched_names.slice(0, 3).join('、')
        const more = res.unmatched_count > 3 ? ` 等 ${res.unmatched_count} 条` : ''
        message.warning(`${summary}；跳过未匹配用例：${sample}${more}`, 6)
      } else {
        message.success(summary)
      }
    },
    onError: (err: unknown) => {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      message.error(detail || '导入失败')
    },
  })

  const updateFoMutation = useMutation({
    mutationFn: (vars: { row: NightlyConfigCaseItem; model_fo: string }) =>
      updateNightlyConfigCaseModelFo({
        name: vars.row.name,
        model_path: vars.row.model_path,
        section: vars.row.section,
        branch: activeBranch,
        model_fo: vars.model_fo,
      }),
    onMutate: ({ row }) => {
      setSavingKey(`${row.key}::fo`)
    },
    onSuccess: (res, { row }) => {
      queryClient.setQueryData<NightlyConfigCasesResponse>(
        queryKey,
        (prev) => {
          if (!prev) return prev
          return {
            ...prev,
            items: prev.items.map((item) => (
              item.name === row.name ? { ...item, model_fo: res.model_fo } : item
            )),
          }
        },
      )
      void queryClient.invalidateQueries({ queryKey: ['ci-nightly-config-cases'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      message.success('模型FO已保存')
    },
    onError: () => {
      message.error('保存模型FO失败')
    },
    onSettled: () => {
      setSavingKey(null)
    },
  })

  const updatePlMutation = useMutation({
    mutationFn: (vars: { row: NightlyConfigCaseItem; pl: string }) =>
      updateNightlyConfigCasePl({
        name: vars.row.name,
        model_path: vars.row.model_path,
        section: vars.row.section,
        branch: activeBranch,
        pl: vars.pl,
      }),
    onMutate: ({ row }) => {
      setSavingKey(`${row.key}::pl`)
    },
    onSuccess: (res, { row }) => {
      queryClient.setQueryData<NightlyConfigCasesResponse>(
        queryKey,
        (prev) => {
          if (!prev) return prev
          return {
            ...prev,
            items: prev.items.map((item) => (
              item.name === row.name ? { ...item, pl: res.pl } : item
            )),
          }
        },
      )
      void queryClient.invalidateQueries({ queryKey: ['ci-nightly-config-cases'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures'] })
      void queryClient.invalidateQueries({ queryKey: ['daily-failures-page'] })
      message.success('PL已保存')
    },
    onError: () => {
      message.error('保存PL失败')
    },
    onSettled: () => {
      setSavingKey(null)
    },
  })

  useEffect(() => {
    if (!query.isPlaceholderData && branch && data && data.branch && data.branch !== branch) {
      setBranch(data.branch)
    }
  }, [branch, data, query.isPlaceholderData])

  const coverageOptions = useMemo(() => {
    const raw = data?.coverage_options?.length
      ? data.coverage_options
      : [...new Set(items.map(formatCoverageModel))]
    return raw.map(v => ({ label: v, value: v }))
  }, [data?.coverage_options, items])

  const columns: ProColumns<NightlyConfigCaseItem>[] = [
    {
      title: '用例名称',
      dataIndex: 'name',
      width: 280,
      render: (_, row) => (
        <Typography.Text style={{ overflowWrap: 'anywhere' }}>
          {row.name}{row.run_on_recipe ? '-Recipe' : ''}
        </Typography.Text>
      ),
    },
    {
      title: 'run-on-recipe',
      dataIndex: 'run_on_recipe',
      width: 128,
      render: (_, row) => (
        <Tag color={row.run_on_recipe ? 'green' : 'default'}>
          {row.run_on_recipe ? 'true' : 'false'}
        </Tag>
      ),
    },
    {
      title: '覆盖机型',
      key: 'coverage',
      width: 132,
      render: (_, row) => (
        <Tag color={HARDWARE_COLORS[row.hardware] || 'blue'} style={{ marginInlineEnd: 0 }}>
          {formatCoverageModel(row)}
        </Tag>
      ),
    },
    {
      title: '测试配置',
      dataIndex: 'model_path',
      width: 340,
      render: (_, row) => {
        const values = row.models && row.models.length > 0
          ? row.models
          : (row.model_path ? [row.model_path] : [])
        if (values.length === 0) return '—'
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: '100%', minWidth: 0 }}>
            {values.map(val => (
              <Tag
                key={val}
                style={{
                  marginInlineEnd: 0,
                  maxWidth: '100%',
                  whiteSpace: 'normal',
                  wordBreak: 'break-all',
                  overflowWrap: 'anywhere',
                }}
              >
                {val}
              </Tag>
            ))}
          </div>
        )
      },
    },
    {
      title: 'Runner',
      dataIndex: 'runner_os',
      width: 170,
      ellipsis: true,
      render: (_, row) => row.runner_os || '—',
    },
    {
      title: '模型FO',
      dataIndex: 'model_fo',
      width: 150,
      fixed: 'right',
      render: (_, row) => (
        <InlineEditableCell
          value={row.model_fo || ''}
          placeholder="输入模型FO"
          saving={savingKey === `${row.key}::fo`}
          onSave={(next) => updateFoMutation.mutate({ row, model_fo: next })}
        />
      ),
    },
    {
      title: 'PL',
      dataIndex: 'pl',
      width: 130,
      fixed: 'right',
      render: (_, row) => (
        <InlineEditableCell
          value={row.pl || ''}
          placeholder="输入PL"
          saving={savingKey === `${row.key}::pl`}
          onSave={(next) => updatePlMutation.mutate({ row, pl: next })}
        />
      ),
    },
  ]

  const loadError = query.isError && (
    <QueryFailure subject="Nightly 用例" error={query.error} hasData={!!data} retrying={query.isFetching} onRetry={refetch} />
  )
  return (
    <div className="ci-board-section ci-viewport-section">
      {data && loadError}
      <DailyCasePage>
      <ProTable<NightlyConfigCaseItem>
        className="daily-cases-pro-table"
        tableClassName="daily-cases-table"
        size="small"
        rowKey="key"
        columns={columns}
        dataSource={items}
        tableRender={loadError && !data ? (_, __, { toolbar }) => <>{toolbar}{loadError}</> : undefined}
        search={false}
        cardProps={false}
        tableAlertRender={false}
        headerTitle={(
          <Space size={8} wrap>
            <Select
              size="small"
              value={activeBranch || undefined}
              placeholder="选择分支"
              aria-label="选择 Nightly 分支"
              onChange={(nextBranch) => {
                if (nextBranch === activeBranch) return
                setBranch(nextBranch)
                setCoverageFilter(undefined)
                setPage(1)
              }}
              style={{ width: 170 }}
              showSearch
              options={(data?.branches ?? []).map(b => ({ label: b, value: b }))}
            />
            <Select
              size="small"
              allowClear
              showSearch
              placeholder="覆盖机型"
              aria-label="筛选覆盖机型"
              value={coverageFilter}
              onChange={(nextCoverage) => {
                setCoverageFilter(nextCoverage)
                setPage(1)
              }}
              style={{ width: 140 }}
              options={coverageOptions}
            />
            <Input.Search
              size="small"
              allowClear
              aria-label="搜索 Nightly 用例、配置、FO 或 PL"
              placeholder="搜索用例 / 配置 / FO / PL"
              value={keywordInput}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={(e) => {
                const val = e.target.value
                setKeywordInput(val)
                if (!val) {
                  setKeyword('')
                  setPage(1)
                }
              }}
              onSearch={(value, _, info) => {
                if (composing || info?.source === 'clear') return
                const next = value.trim()
                const unchanged = next === keyword && page === 1
                setKeyword(next)
                setPage(1)
                if (unchanged) {
                  void refetch()
                }
              }}
              style={{ width: 'min(244px, 100%)' }}
            />
          </Space>
        )}
        toolBarRender={() => [
          data?.synced_at ? (
            <Typography.Text
              key="synced-at"
              type="secondary"
              style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
            >
              同步时间：{formatTimezone(data.synced_at, 'YYYY-MM-DD HH:mm:ss')}
            </Typography.Text>
          ) : null,
          <Upload
            key="import"
            accept=".xlsx,.csv"
            showUploadList={false}
            disabled={importMutation.isPending}
            beforeUpload={(file) => {
              importMutation.mutate(file)
              return false
            }}
          >
            <Button
              size="small"
              icon={<UploadOutlined />}
              loading={importMutation.isPending}
            >
              导入
            </Button>
          </Upload>,
          <Button
            key="export"
            size="small"
            icon={<DownloadOutlined />}
            disabled={!data || query.isPlaceholderData || composing || keywordInput.trim() !== keyword}
            loading={exportMutation.isPending}
            onClick={() => exportMutation.mutate()}
          >
            导出
          </Button>,
          <Button
            key="sync"
            size="small"
            icon={<SyncOutlined />}
            loading={syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
          >
            同步
          </Button>,
        ]}
        {...dailyTableRefresh(
          async () => {
            await query.refetch()
          },
          query.isFetching || syncMutation.isPending,
          {
            current: page,
            pageSize,
            total: data?.total ?? 0,
            showSizeChanger: true,
            pageSizeOptions: ['10', '20', '50', '100'],
            showTotal: (total) => `共 ${total} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPageSize === pageSize ? nextPage : 1)
              setPageSize(nextPageSize)
            },
          },
          query,
        )}
        scroll={{ x: 1330 }}
      />
      </DailyCasePage>
    </div>
  )
}
