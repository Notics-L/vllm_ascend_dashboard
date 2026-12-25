import { useRef, useEffect } from 'react'
import { Button, Card, Checkbox, Popover } from 'antd'
import { SettingOutlined } from '@ant-design/icons'
import {
  ProFormSelect,
  ProFormText,
  QueryFilter,
  type ProFormInstance,
} from '@ant-design/pro-components'
import type { Dayjs } from 'dayjs'
import CIDateRefreshBar from '../components/CIDateRefreshBar'
import {
  ALL_TABLE_COLUMN_KEYS,
  PROBLEM_CATEGORIES,
  TABLE_COLUMN_OPTIONS,
  type FailureTrackingFilters,
} from './dailyFailureHelpers'

export interface DailyFailureFilterOptions {
  branches: Array<{ label: string; value: string }>
  hardwares: Array<{ label: string; value: string }>
  modelFos: Array<{ label: string; value: string }>
  owners: Array<{ label: string; value: string }>
}

export function DailyFailureFilterBar({
  dateRange,
  handleDateChange,
  handleToday,
  visibleColumnKeys,
  visibleColumnKeySet,
  updateVisibleColumnKeys,
  filterFormRef,
  filterCollapsed,
  setFilterCollapsed,
  filterFieldOptions,
  applyFilters,
}: {
  dateRange: [Dayjs | null, Dayjs | null] | null
  handleDateChange: (nextStart: Dayjs | null, nextEnd: Dayjs | null) => void
  handleToday: () => void
  visibleColumnKeys: string[]
  visibleColumnKeySet: Set<string>
  updateVisibleColumnKeys: (next: string[]) => void
  filterFormRef: React.MutableRefObject<ProFormInstance<FailureTrackingFilters> | undefined>
  filterCollapsed: boolean
  setFilterCollapsed: (collapsed: boolean) => void
  filterFieldOptions: DailyFailureFilterOptions
  applyFilters: (values: FailureTrackingFilters, options?: { forceRefetch?: boolean }) => void
}) {
  const filterDebounceRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (filterDebounceRef.current !== null) {
      window.clearTimeout(filterDebounceRef.current)
    }
  }, [])

  const columnSelectorContent = (
    <div style={{ width: 'min(320px, calc(100vw - 56px))' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 8,
          marginBottom: 8,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <Checkbox
          indeterminate={visibleColumnKeys.length > 0 && visibleColumnKeys.length < ALL_TABLE_COLUMN_KEYS.length}
          checked={visibleColumnKeys.length === ALL_TABLE_COLUMN_KEYS.length}
          onChange={(e) => {
            if (e.target.checked) {
              updateVisibleColumnKeys(ALL_TABLE_COLUMN_KEYS)
            } else {
              updateVisibleColumnKeys(['test_model'])
            }
          }}
        >
          列展示（{visibleColumnKeys.length}/{ALL_TABLE_COLUMN_KEYS.length}）
        </Checkbox>
        <Button
          type="link"
          size="small"
          style={{ padding: 0 }}
          onClick={() => updateVisibleColumnKeys(ALL_TABLE_COLUMN_KEYS)}
        >
          重置
        </Button>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '6px 12px',
          maxHeight: 'min(320px, 50dvh)',
          overflowY: 'auto',
        }}
      >
        {TABLE_COLUMN_OPTIONS.map((col) => {
          const checked = visibleColumnKeySet.has(col.key)
          return (
            <Checkbox
              key={col.key}
              checked={checked}
              onChange={(e) => {
                if (e.target.checked) {
                  const nextSet = new Set(visibleColumnKeys)
                  nextSet.add(col.key)
                  updateVisibleColumnKeys(ALL_TABLE_COLUMN_KEYS.filter((k) => nextSet.has(k)))
                } else {
                  updateVisibleColumnKeys(visibleColumnKeys.filter((k) => k !== col.key))
                }
              }}
            >
              {col.label}
            </Checkbox>
          )
        })}
      </div>
    </div>
  )

  return (
    <Card className="ci-filter-card" bordered={false}>
      <CIDateRefreshBar
        startDate={dateRange?.[0] ?? null}
        endDate={dateRange?.[1] ?? null}
        onRangeChange={handleDateChange}
        onToday={handleToday}
        onAll={() => handleDateChange(null, null)}
        showRefreshButton={false}
        showAutoRefresh={false}
        allowClear
        extra={(
          <Popover
            content={columnSelectorContent}
            trigger="click"
            placement="bottomRight"
          >
            <Button size="small" icon={<SettingOutlined />} style={{ height: 30 }}>
              列设置
              {visibleColumnKeys.length < ALL_TABLE_COLUMN_KEYS.length
                ? ` (${visibleColumnKeys.length}/${ALL_TABLE_COLUMN_KEYS.length})`
                : ''}
            </Button>
          </Popover>
        )}
      />
      <div className="ci-filter-divider" />
      <QueryFilter<FailureTrackingFilters>
        formRef={filterFormRef}
        labelWidth="auto"
        collapsed={filterCollapsed}
        onCollapse={setFilterCollapsed}
        defaultCollapsed
        span={{ xs: 24, sm: 12, md: 8, lg: 6, xl: 6, xxl: 6 }}
        style={{ padding: '4px 0 0' }}
        onValuesChange={(changedValues, allValues) => {
          if (filterDebounceRef.current !== null) {
            window.clearTimeout(filterDebounceRef.current)
            filterDebounceRef.current = null
          }
          const changedKeys = Object.keys(changedValues)
          const textOnly = changedKeys.length > 0 && changedKeys.every((k) => k === 'keyword' || k === 'runId')
          const clearedText = textOnly && changedKeys.every((k) => {
            const val = (changedValues as Record<string, unknown>)[k]
            return val === '' || val === undefined || val === null
          })
          if (!textOnly || clearedText) {
            applyFilters(allValues)
          } else {
            filterDebounceRef.current = window.setTimeout(() => {
              filterDebounceRef.current = null
              applyFilters(allValues)
            }, 300)
          }
        }}
        onFinish={async (values) => {
          if (filterDebounceRef.current !== null) {
            window.clearTimeout(filterDebounceRef.current)
            filterDebounceRef.current = null
          }
          applyFilters(values, { forceRefetch: true })
          return true
        }}
        onReset={() => {
          if (filterDebounceRef.current !== null) {
            window.clearTimeout(filterDebounceRef.current)
            filterDebounceRef.current = null
          }
          applyFilters({}, { forceRefetch: true })
        }}
      >
        <ProFormSelect
          name="branches"
          label="分支"
          mode="multiple"
          options={filterFieldOptions.branches}
          fieldProps={{ maxTagCount: 'responsive', allowClear: true }}
        />
        <ProFormText
          name="keyword"
          label="用例名称"
          fieldProps={{ allowClear: true }}
        />
        <ProFormText
          name="runId"
          label="Run ID"
          fieldProps={{ allowClear: true }}
        />
        <ProFormSelect
          name="hardwares"
          label="覆盖机型"
          mode="multiple"
          options={filterFieldOptions.hardwares}
          fieldProps={{ maxTagCount: 'responsive', allowClear: true }}
        />
        <ProFormSelect
          name="modelFos"
          label="模型FO"
          mode="multiple"
          options={filterFieldOptions.modelFos}
          fieldProps={{ maxTagCount: 'responsive', allowClear: true }}
        />
        <ProFormSelect
          name="owners"
          label="责任人"
          mode="multiple"
          options={filterFieldOptions.owners}
          fieldProps={{ maxTagCount: 'responsive', allowClear: true }}
        />
        <ProFormSelect
          name="isCiIssue"
          label="CI 问题"
          options={[
            { label: '是', value: 'yes' },
            { label: '否', value: 'no' },
            { label: '未标记', value: 'unset' },
          ]}
          fieldProps={{ allowClear: true }}
        />
        <ProFormSelect
          name="problemCategories"
          label="实际问题分类"
          mode="multiple"
          options={[
            ...PROBLEM_CATEGORIES.map((category) => ({ label: category, value: category })),
            { label: '未分类', value: '__unset__' },
          ]}
          fieldProps={{ maxTagCount: 'responsive', allowClear: true }}
        />
      </QueryFilter>
    </Card>
  )
}
