import { createContext, useContext, type ReactElement } from 'react'
import { Button } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { RefreshProgress } from '../../../components/LoadingFeedback'
import { useDailyRefreshFeedback } from './useDailyRefreshFeedback'
import './DailyTableRefresh.css'

const RefreshContext = createContext<(() => void) | undefined>(undefined)

export function RefreshButton({ disabled }: { disabled: boolean }) {
  const refresh = useContext(RefreshContext)
  return <Button className="daily-table-refresh-button" type="text" size="small" aria-label="刷新表格"
    icon={<ReloadOutlined />} disabled={disabled || !refresh} onClick={refresh} />
}

export function RefreshLayout({ table, refresh, refreshing, initialLoading, stale = false }: {
  table: ReactElement
  refresh: () => unknown
  refreshing: boolean
  /** The table owns the first-load spinner; only subsequent reads get a line. */
  initialLoading: boolean
  /** Previous page/filter results must not be actionable during a transition. */
  stale?: boolean
}) {
  const { pending, run } = useDailyRefreshFeedback(refresh)
  const busy = initialLoading || pending || refreshing
  return (
    <RefreshContext.Provider value={busy ? undefined : run}>
      <div className="daily-table-refresh-layout" aria-busy={busy} inert={stale}>
        {table}
        <div className="daily-table-refresh-action"><RefreshButton disabled={busy} /></div>
        {busy && !initialLoading && <RefreshProgress label="正在刷新表格" />}
      </div>
    </RefreshContext.Provider>
  )
}
