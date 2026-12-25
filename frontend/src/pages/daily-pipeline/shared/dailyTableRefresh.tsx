import type { ReactElement } from 'react'
import type { TableProps } from 'antd'
import { RefreshButton, RefreshLayout } from './DailyTableRefreshLayout'

type PaginationConfig = Exclude<TableProps['pagination'], undefined>

interface TableQueryState {
  isLoading: boolean
  isPlaceholderData: boolean
}

export function dailyTableRefresh(refresh: () => unknown, refreshing: boolean, pagination: PaginationConfig,
  { isLoading, isPlaceholderData }: TableQueryState,
) {
  return {
    loading: isLoading,
    options: false as const,
    pagination: pagination === false ? false as const : {
      ...pagination,
      showTotal: (total: number, range: [number, number]) => <span className="daily-table-pagination-total">
        <RefreshButton disabled={refreshing} />
        <span>{pagination.showTotal ? pagination.showTotal(total, range) : `第 ${range[0]}–${range[1]} 条，共 ${total} 条`}</span>
      </span>,
    },
    tableViewRender: (_props: unknown, table: ReactElement) => (
      <RefreshLayout table={table} refresh={refresh} refreshing={refreshing} initialLoading={isLoading} stale={isPlaceholderData} />
    ),
  }
}
