import { memo, useEffect } from 'react'
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom'
import { ConfigProvider } from 'antd'
import DailyFailureTracking from './DailyFailureTracking'
import CIAgentEvaluation from './CIAgentEvaluation'
import CIDailyComprehensiveReport from './CIDailyComprehensiveReport'
import WorkflowStatusPanel from '../components/WorkflowStatusPanel'
import WorkflowStatusConfig from '../components/WorkflowStatusConfig'
import NightlyCasesPanel from '../components/NightlyCasesPanel'
import './CIBoard.css'

export const CI_BOARD_SECTIONS = [
  'workflow-status',
  'nightly-cases',
  'daily-failure',
  'agent-evaluation',
  'daily-report',
  'config',
] as const

export type CIBoardSection = typeof CI_BOARD_SECTIONS[number]

function isCIBoardSection(value: string | null): value is CIBoardSection {
  return value !== null && (CI_BOARD_SECTIONS as readonly string[]).includes(value)
}

const CI_BOARD_THEME = {
  token: {
    controlHeight: 32,
    fontSize: 13,
  },
}

export const CIRouteLayout = memo(function CIRouteLayout() {
  useEffect(() => {
    document.body.classList.add('ci-board-theme')
    return () => {
      document.body.classList.remove('ci-board-theme')
    }
  }, [])

  return (
    <ConfigProvider theme={CI_BOARD_THEME}>
      <div className="ci-board-page">
        <Outlet />
      </div>
    </ConfigProvider>
  )
})

interface CIBoardProps {
  section?: CIBoardSection
}

function CIBoard({ section }: CIBoardProps) {
  const [searchParams] = useSearchParams()
  const { hash } = useLocation()

  if (!section) {
    const requestedTab = searchParams.get('tab')
    const targetSection = isCIBoardSection(requestedTab) ? requestedTab : 'workflow-status'
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('tab')
    const nextSearch = nextParams.toString()
    const targetPath = `/ci/${targetSection}${nextSearch ? `?${nextSearch}` : ''}${hash}`
    return <Navigate to={targetPath} replace />
  }

  return (
    <>
      {section === 'workflow-status' && <WorkflowStatusPanel />}
      {section === 'nightly-cases' && <NightlyCasesPanel />}
      {section === 'daily-failure' && <DailyFailureTracking />}
      {section === 'agent-evaluation' && <CIAgentEvaluation />}
      {section === 'daily-report' && <CIDailyComprehensiveReport />}
      {section === 'config' && <WorkflowStatusConfig />}
    </>
  )
}

export default CIBoard
