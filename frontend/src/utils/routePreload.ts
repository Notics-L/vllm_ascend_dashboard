// Lightweight route chunk preloader for React.lazy pages declared in App.tsx.
// Calling preloadRoute(path) on pointer hover / focus warms the module before click.

type Loader = () => Promise<unknown>

const ROUTE_LOADERS: ReadonlyArray<readonly [string, Loader]> = [
  ['/account/settings', () => import('../pages/AccountSettings')],
  ['/ci', () => import('../pages/CIBoard')],
  ['/runners', () => import('../pages/RunnerMonitoring')],
  ['/workflow-actions/schedules', () => import('../pages/WorkflowActionSchedules')],
  ['/workflow-actions', () => import('../pages/WorkflowActions')],
  ['/image-build-monitor', () => import('../pages/ImageBuildMonitor')],
  ['/image-build-overview', () => import('../pages/ImageBuildOverview')],
  ['/image-build', () => import('../pages/ImageBuild')],
  ['/daily-pipeline/overview', () => import('../pages/daily-pipeline/overview')],
  ['/daily-pipeline/configuration', () => import('../pages/daily-pipeline/configuration')],
  ['/daily-pipeline/cases', () => import('../pages/daily-pipeline/cases')],
  ['/daily-pipeline/collection', () => import('../pages/daily-pipeline/collection')],
  ['/daily-pipeline/issue-tracking', () => import('../pages/daily-pipeline/issue-tracking')],
  ['/daily-pipeline/processing-progress', () => import('../pages/daily-pipeline/processing-progress')],
  ['/daily-pipeline/agent-evaluation', () => import('../pages/daily-pipeline/agent-evaluation')],
  ['/release-management', () => import('../components/release/ReleaseManagement')],
  ['/contributor-board', () => import('../pages/ContributorBoard')],
  ['/main2main/upgrades', () => import('../pages/Main2MainUpgrades')],
  ['/main2main/bugfix', () => import('../pages/Main2MainBugfix')],
  ['/pr-pipeline', () => import('../pages/PRPipelineBoard')],
  ['/test-board', () => import('../pages/TestObservabilityDashboard')],
  ['/models', () => import('../pages/Models')],
  ['/upstream-test', () => import('../pages/UpstreamTest')],
  ['/issue-board', () => import('../pages/IssueBoard')],
  ['/code-metrics', () => import('../pages/CodeMetricsBoard')],
  ['/resources', () => import('../pages/ResourceDashboard')],
  ['/alert-rules', () => import('../pages/AlertRulesManagement')],
  ['/issue-diagnosis', () => import('../pages/IssueDiagnosis')],
  ['/logs', () => import('../pages/LogCenter')],
  ['/user-stats', () => import('../pages/UserStats')],
  ['/admin/users/permissions', () => import('../components/WorkflowActionPermissions')],
  ['/admin/users/stats', () => import('../pages/UserStats')],
  ['/admin/users', () => import('../pages/UserManagement')],
  ['/admin/system', () => import('../pages/SystemConfig')],
  ['/admin/github-operations', () => import('../pages/GitHubOperations')],
  ['/admin/feedback', () => import('../pages/FeedbackManagement')],
  ['/admin/notifications', () => import('../pages/SmtpConfig')],
  ['/admin/daily-report', () => import('../pages/DailyReportConfig')],
  ['/admin/ci-board-config', () => import('../pages/CIBoardConfig')],
  ['/admin/model-board-config', () => import('../pages/ModelBoardConfig')],
  ['/admin/project-board-config', () => import('../pages/ProjectBoardConfig')],
  ['/admin/resource-dashboard-config', () => import('../pages/ResourceDashboardConfig')],
  ['/admin', () => import('../pages/Admin')],
  ['/', () => import('../pages/Dashboard')],
]

const preloadedKeys = new Set<string>()

export function preloadRoute(rawPath: string | undefined): void {
  if (!rawPath) return
  const pathname = rawPath.split(/[?#]/)[0].replace(/\/+$/, '') || '/'

  for (const [prefix, load] of ROUTE_LOADERS) {
    const matched = prefix === '/'
      ? pathname === '/'
      : pathname === prefix || pathname.startsWith(`${prefix}/`)
    if (!matched) continue
    if (preloadedKeys.has(prefix)) return
    preloadedKeys.add(prefix)
    void load().catch(() => {
      // Allow retry if a transient network glitch aborted prefetch.
      preloadedKeys.delete(prefix)
    })
    return
  }
}
