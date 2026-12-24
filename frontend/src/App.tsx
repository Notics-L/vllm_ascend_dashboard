import { Suspense, lazy, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button, ConfigProvider, Spin } from 'antd'
import zhCN from 'antd/locale/zh_CN'

import Layout from './components/Layout'
import Login from './pages/Login'
import { useCurrentUser } from './hooks/useCurrentUser'
import { credentialsRejected, serviceUnavailable } from './services/api'
import { appBasePath } from './utils/basePath'

// Route-level code splitting: keeps the initial JS payload lean while preserving every route.
const Register = lazy(() => import('./pages/Register'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const CIBoard = lazy(() => import('./pages/CIBoard'))
const CIRouteLayout = lazy(() => import('./pages/CIBoard').then((m) => ({ default: m.CIRouteLayout })))
const WorkflowRuleEditorPage = lazy(() => import('./components/WorkflowRuleEditorPage'))
const RunnerMonitoring = lazy(() => import('./pages/RunnerMonitoring'))
const WorkflowDetail = lazy(() => import('./pages/WorkflowDetail'))
const WorkflowCreatePage = lazy(() => import('./components/ActionFunctions').then((m) => ({ default: m.WorkflowCreatePage })))
const WorkflowCommands = lazy(() => import('./pages/WorkflowActions').then((m) => ({ default: m.WorkflowCommands })))
const WorkflowActionLogs = lazy(() => import('./pages/WorkflowActions').then((m) => ({ default: m.WorkflowActionLogs })))
const JobDetail = lazy(() => import('./pages/JobDetail'))
const JobRuns = lazy(() => import('./pages/JobRuns'))
const DailyPipelineOverview = lazy(() => import('./pages/daily-pipeline/overview'))
const DailyPipelineConfiguration = lazy(() => import('./pages/daily-pipeline/configuration'))
const DailyPipelineCollection = lazy(() => import('./pages/daily-pipeline/collection'))
const DailyPipelineIssueTracking = lazy(() => import('./pages/daily-pipeline/issue-tracking'))
const DailyAgentEvaluation = lazy(() => import('./pages/daily-pipeline/agent-evaluation'))
const IssueProgressPage = lazy(() => import('./pages/daily-pipeline/issue-tracking/IssueProgressPage'))
const DailyPipelineProcessingProgress = lazy(() => import('./pages/daily-pipeline/processing-progress'))
const CollectionDetailPage = lazy(() => import('./pages/daily-pipeline/collection/CollectionDetailPage'))
const DailyPipelineCases = lazy(() => import('./pages/daily-pipeline/cases'))
const DailyCaseConfig = lazy(() => import('./pages/daily-pipeline/cases/DailyCaseConfig'))
const DailyCaseEdit = lazy(() => import('./pages/daily-pipeline/cases/DailyCaseEdit'))
const Admin = lazy(() => import('./pages/Admin'))
const GitHubOperations = lazy(() => import('./pages/GitHubOperations'))
const Models = lazy(() => import('./pages/Models'))
const ModelDetail = lazy(() => import('./pages/ModelDetail'))
const ModelBoardConfig = lazy(() => import('./pages/ModelBoardConfig'))
const CIBoardConfig = lazy(() => import('./pages/CIBoardConfig'))
const GitHubActivityDetail = lazy(() => import('./pages/GitHubActivityDetail'))
const CommitAnalysisDetail = lazy(() => import('./pages/CommitAnalysisDetail'))
const ProjectBoard = lazy(() => import('./pages/ProjectBoard'))
const ContributorBoard = lazy(() => import('./pages/ContributorBoard'))
const ContributorDetailPage = lazy(() => import('./pages/ContributorBoard').then((m) => ({ default: m.ContributorDetailPage })))
const ProjectBoardConfig = lazy(() => import('./pages/ProjectBoardConfig'))
const PRPipelineBoard = lazy(() => import('./pages/PRPipelineBoard'))
const PRDetail = lazy(() => import('./pages/PRDetail'))
const ResourceDashboard = lazy(() => import('./pages/ResourceDashboard'))
const ResourceDashboardConfig = lazy(() => import('./pages/ResourceDashboardConfig'))
const DailyReportConfigPage = lazy(() => import('./pages/DailyReportConfig'))
const SmtpConfig = lazy(() => import('./pages/SmtpConfig'))
const AlertRulesManagement = lazy(() => import('./pages/AlertRulesManagement'))
const IssueDiagnosis = lazy(() => import('./pages/IssueDiagnosis'))
const CodeMetricsBoard = lazy(() => import('./pages/CodeMetricsBoard'))
const UserStats = lazy(() => import('./pages/UserStats'))
const TestObservabilityDashboard = lazy(() => import('./pages/TestObservabilityDashboard'))
const LogCenter = lazy(() => import('./pages/LogCenter'))
const ShareReport = lazy(() => import('./pages/ShareReport'))
const ShareContributorReport = lazy(() => import('./pages/ShareContributorReport'))
const ReleaseManagement = lazy(() => import('./components/release/ReleaseManagement'))
const BuildRunDetail = lazy(() => import('./pages/BuildRunDetail'))
const ImageBuild = lazy(() => import('./pages/ImageBuild'))
const ImageBuildCollectionDetail = lazy(() => import('./pages/ImageBuildCollection').then((m) => ({ default: m.ImageBuildCollectionDetail })))
const ImageBuildMonitor = lazy(() => import('./pages/ImageBuildMonitor'))
const UpstreamTest = lazy(() => import('./pages/UpstreamTest'))
const IssueBoard = lazy(() => import('./pages/IssueBoard'))
const UpstreamVersionDetail = lazy(() => import('./pages/upstream-test/VersionDetail'))
const UpstreamCiDetail = lazy(() => import('./pages/upstream-test/CiDetail'))
const UpstreamIssueDetail = lazy(() => import('./pages/upstream-test/IssueDetail'))
const UpstreamLandscape = lazy(() => import('./pages/upstream-test/Landscape'))
const UpstreamFeatureReview = lazy(() => import('./pages/upstream-test/FeatureReview'))

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30_000,
    },
  },
})

function RouteSuspenseFallback() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 260 }}>
      <Spin size="large" />
    </div>
  )
}

function UserCheckFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const unavailable = serviceUnavailable(error)

  // 服务端暂时不可用（数据库重启、网关 503、网络中断）不能当成登录失败：
  // 保留 token，稍后自动重试，避免用户被永久钉在错误页上。
  useEffect(() => {
    if (!unavailable) return
    const timer = window.setTimeout(() => retry(), 5000)
    return () => window.clearTimeout(timer)
  }, [unavailable, retry, error])

  if (!unavailable && credentialsRejected(error)) {
    localStorage.removeItem('access_token')
    localStorage.removeItem('refresh_token')
    return <Navigate to="/login" replace />
  }

  return (
    <div className="route-loading-state">
      <span>{unavailable ? '服务暂时不可用，正在自动重试…' : '暂时无法获取用户信息'}</span>
      <Button onClick={retry}>重试</Button>
    </div>
  )
}

// 需要登录的路由保护组件
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('access_token')
  const location = useLocation()
  const { data: currentUser, isLoading, error, refetch } = useCurrentUser()

  // 首先检查 token 是否存在
  if (!token) {
    const target = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to="/login" replace state={{ from: target }} />
  }

  // 使用 React Query 获取最新用户信息
  // 加载中，显示加载状态
  if (isLoading) {
    return (
      <div className="route-loading-state">
        <Spin size="large" />
        <span>正在进入社区工作台…</span>
      </div>
    )
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  return <>{children}</>
}

// 仅管理员路由需要登录和权限
function AdminRoute({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('access_token')
  const { data: currentUser, isLoading, error, refetch } = useCurrentUser()

  // 首先检查 token 是否存在
  if (!token) {
    return <Navigate to="/login" replace />
  }

  // 使用 React Query 获取最新用户信息
  // 加载中，显示加载状态
  if (isLoading) {
    return (
      <div className="route-loading-state">
        <Spin size="large" />
        <span>正在验证管理权限…</span>
      </div>
    )
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  // 检查用户是否为管理员
  if (currentUser.role !== 'admin' && currentUser.role !== 'super_admin') {
    return <Navigate to="/" replace />
  }

  return <>{children}</>
}

// 仅超级管理员可访问的路由
function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('access_token')
  const { data: currentUser, isLoading, error, refetch } = useCurrentUser()

  if (!token) return <Navigate to="/login" replace />

  if (isLoading) {
    return (
      <div className="route-loading-state">
        <Spin size="large" />
        <span>正在验证权限…</span>
      </div>
    )
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  if (currentUser.role !== 'super_admin') return <Navigate to="/" replace />

  return <>{children}</>
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ConfigProvider
        locale={zhCN}
        theme={{
          token: {
            colorPrimary: '#1163d8',
            colorInfo: '#1163d8',
            colorLink: '#105fcf',
            colorSuccess: '#138258',
            colorWarning: '#c2730a',
            colorError: '#d63444',
            colorText: '#12233f',
            colorTextSecondary: '#415575',
            colorTextTertiary: '#5f718b',
            colorTextPlaceholder: '#73829a',
            colorTextDisabled: '#75849a',
            colorBorder: '#d3deeb',
            colorBorderSecondary: '#e4ebf4',
            colorBgLayout: '#f5f8fc',
            borderRadius: 10,
            borderRadiusLG: 16,
            controlHeight: 38,
            fontFamily: 'var(--font-primary)',
            fontSizeHeading3: 24,
            fontWeightStrong: 600,
            controlOutline: 'rgba(17, 99, 216, .12)',
          },
          components: {
            Button: {
              fontWeight: 600, primaryShadow: 'var(--action-shadow)',
              defaultShadow: 'inset 0 1px 1px white, 0 2px 4px #1b47700a',
              defaultBorderColor: '#cfdbeb', defaultColor: '#283f5f', defaultHoverBg: '#f6faff',
              borderRadius: 11, borderRadiusSM: 8,
            },
            Select: { optionSelectedBg: '#e8f2ff', optionSelectedColor: '#0b53bd', optionActiveBg: '#f4f8ff' },
            DatePicker: { cellHoverBg: '#edf5ff' },
            Statistic: { titleFontSize: 14, contentFontSize: 26 },
            Tag: { defaultBg: '#f1f5fa', defaultColor: '#435675' },
            Card: { headerBg: 'transparent', headerFontSize: 15 },
            Table: {
              headerBg: '#f3f7fc', headerColor: '#354b69', rowHoverBg: '#f4f8ff',
              rowSelectedBg: '#edf5ff', rowSelectedHoverBg: '#e1efff',
              cellPaddingBlock: 13, headerSplitColor: '#e1e9f3',
            },
            Menu: {
              itemBorderRadius: 11, itemHeight: 40, itemMarginInline: 0, itemMarginBlock: 3,
              itemColor: '#3d506b', itemHoverBg: '#eff5fc', itemHoverColor: '#124da8',
              itemSelectedColor: '#075acf', itemSelectedBg: '#e5f0ff',
              subMenuItemBg: 'transparent', iconSize: 17,
            },
            Segmented: { trackBg: '#eaf0f8', itemSelectedColor: '#105fcf', trackPadding: 4 },
            Tabs: { horizontalItemGutter: 24 },
            Pagination: { itemActiveBg: '#edf5ff' },
          },
        }}
      >
        <BrowserRouter basename={appBasePath}>
          <Suspense fallback={<RouteSuspenseFallback />}>
            <Routes>
              {/* 公开分享页面 */}
              <Route path="/share/contributor/:token" element={<ShareContributorReport />} />
              <Route path="/share/:token" element={<ShareReport />} />
              {/* 登录页面 */}
              <Route path="/login" element={<Login />} />
              {/* 注册页面 */}
              <Route path="/register" element={<Register />} />

              {/* 需要登录的路由（默认） */}
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<Dashboard />} />
                <Route path="ci" element={<CIRouteLayout />}>
                  <Route index element={<CIBoard />} />
                  <Route path="workflow-status" element={<CIBoard section="workflow-status" />} />
                  <Route path="nightly-cases" element={<CIBoard section="nightly-cases" />} />
                  <Route path="daily-failure" element={<CIBoard section="daily-failure" />} />
                  <Route path="agent-evaluation" element={<CIBoard section="agent-evaluation" />} />
                  <Route path="daily-report" element={<CIBoard section="daily-report" />} />
                  <Route path="config" element={<CIBoard section="config" />} />
                  <Route path="config/rules/new" element={<WorkflowRuleEditorPage />} />
                  <Route path="config/rules/:ruleId/edit" element={<WorkflowRuleEditorPage />} />
                  <Route path="runs/:runId" element={<WorkflowDetail />} />
                  <Route path="jobs/:jobId" element={<JobDetail />} />
                  <Route path="jobs/:workflowName/:jobName" element={<JobRuns />} />
                </Route>
                <Route path="runners" element={<RunnerMonitoring />} />
                <Route path="workflow-actions">
                  <Route index element={<Navigate to="commands" replace />} />
                  <Route path="commands" element={<WorkflowCommands />} />
                  <Route path="commands/new" element={<WorkflowCreatePage />} />
                  <Route path="commands/:id/edit" element={<WorkflowCreatePage />} />
                  <Route path="logs" element={<WorkflowActionLogs />} />
                </Route>
                <Route path="image-build" element={<ImageBuild />} />
                <Route path="image-build/collection/runs/:runId" element={<ImageBuildCollectionDetail />} />
                <Route path="image-build-monitor" element={<ImageBuildMonitor />} />
                <Route path="daily-pipeline">
                  <Route index element={<Navigate to="overview" replace />} />
                  <Route path="overview" element={<DailyPipelineOverview />} />
                  <Route path="configuration" element={<DailyPipelineConfiguration />} />
                  <Route path="trigger" element={<Navigate to="/daily-pipeline/configuration" replace />} />
                  <Route path="collection" element={<DailyPipelineCollection />} />
                  <Route path="issue-tracking" element={<DailyPipelineIssueTracking />} />
                  <Route path="agent-evaluation" element={<DailyAgentEvaluation />} />
                  <Route path="issue-tracking/issues/:issueNumber/progress" element={<IssueProgressPage />} />
                  <Route path="issue-tracking/cases/:failureId/progress" element={<DailyPipelineProcessingProgress />} />
                  <Route path="processing-progress" element={<DailyPipelineProcessingProgress />} />
                  <Route path="collection/runs/:runId" element={<CollectionDetailPage />} />
                  <Route path="cases" element={<DailyPipelineCases />} />
                  <Route path="cases/new" element={<DailyCaseConfig />} />
                  <Route path="cases/:caseId/edit" element={<DailyCaseEdit />} />
                </Route>
                {/* Project Dashboard */}
                <Route path="project" element={<ProjectBoard />} />
                {/* Contributor Board - super_admin only */}
                <Route path="contributor-board" element={<SuperAdminRoute><ContributorBoard /></SuperAdminRoute>} />
                <Route path="contributor-board/detail/:login" element={<SuperAdminRoute><ContributorDetailPage /></SuperAdminRoute>} />
                {/* 模型管理页面 */}
                <Route path="models" element={<Models />} />
                <Route path="models/:id" element={<ModelDetail />} />
                {/* 上游测试 */}
                <Route path="upstream-test" element={<UpstreamTest />} />
                {/* Issue 看板 */}
                <Route path="issue-board" element={<IssueBoard />} />
                <Route path="upstream-test/version" element={<UpstreamVersionDetail />} />
                <Route path="upstream-test/ci" element={<UpstreamCiDetail />} />
                <Route path="upstream-test/issues" element={<UpstreamIssueDetail />} />
                <Route path="upstream-test/landscape" element={<UpstreamLandscape />} />
                <Route path="upstream-test/feature-review" element={<UpstreamFeatureReview />} />
                <Route path="resources" element={<ResourceDashboard />} />
                {/* 告警规则 */}
                <Route path="alert-rules" element={<AlertRulesManagement />} />
                {/* 问题定位（所有用户） */}
                <Route path="issue-diagnosis" element={<IssueDiagnosis />} />
                {/* 代码度量（所有用户） */}
                <Route path="code-metrics" element={<CodeMetricsBoard />} />
                {/* 用户统计（管理员） */}
                <Route
                  path="user-stats"
                  element={
                    <AdminRoute>
                      <UserStats />
                    </AdminRoute>
                  }
                />
                {/* GitHub 动态详情页面 */}
                <Route path="github-activity/:project" element={<GitHubActivityDetail />} />
                <Route path="github-activity/:project/commits/:sha" element={<CommitAnalysisDetail />} />
                {/* PR Pipeline Kanban */}
                <Route path="pr-pipeline" element={<PRPipelineBoard />} />
                <Route path="pr-pipeline/:prNumber" element={<PRDetail />} />
                {/* Test Observability Dashboard */}
                <Route path="test-board" element={<TestObservabilityDashboard />} />
                {/* 发布件管理 */}
                <Route path="release-management" element={<ReleaseManagement />} />
                {/* 构建运行详情 */}
                <Route path="release-management/runs/:runId" element={<BuildRunDetail />} />
                {/* 日志中心（仅开发模式） */}
                {import.meta.env.DEV && <Route path="logs" element={<LogCenter />} />}

                {/* 仅管理员访问的路由 */}
                <Route
                  path="admin"
                  element={
                    <AdminRoute>
                      <Admin />
                    </AdminRoute>
                  }
                />
                <Route path="admin/github-operations" element={<AdminRoute><GitHubOperations /></AdminRoute>} />
                {/* CI 看板配置（管理员） */}
                <Route
                  path="admin/ci-board-config"
                  element={
                    <AdminRoute>
                      <CIBoardConfig />
                    </AdminRoute>
                  }
                />
                {/* 模型看板配置（管理员） */}
                <Route
                  path="admin/model-board-config"
                  element={
                    <AdminRoute>
                      <ModelBoardConfig />
                    </AdminRoute>
                  }
                />
                {/* 项目看板配置（管理员） */}
                <Route
                  path="admin/project-board-config"
                  element={
                    <AdminRoute>
                      <ProjectBoardConfig />
                    </AdminRoute>
                  }
                />
                {/* 资源看板配置（管理员） */}
                <Route
                  path="admin/resource-dashboard-config"
                  element={
                    <AdminRoute>
                      <ResourceDashboardConfig />
                    </AdminRoute>
                  }
                />
                {/* 通知服务（管理员） */}
                <Route
                  path="admin/notifications"
                  element={
                    <AdminRoute>
                      <SmtpConfig />
                    </AdminRoute>
                  }
                />
                <Route path="admin/smtp-config" element={<Navigate to="/admin/notifications" replace />} />
                {/* 每日运行报告（管理员） */}
                <Route
                  path="admin/daily-report"
                  element={
                    <AdminRoute>
                      <DailyReportConfigPage />
                    </AdminRoute>
                  }
                />
              </Route>

              {/* 404 重定向 */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

export default App
