import { Suspense, lazy, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button, ConfigProvider, Result } from 'antd'
import zhCN from 'antd/locale/zh_CN'

import { useCurrentUser } from './hooks/useCurrentUser'
import { loadingTheme } from './components/appearance'
import { LoadingRing, LoadingState } from './components/LoadingFeedback'
import { credentialsRejected, serviceUnavailable } from './services/api'
import { appBasePath } from './utils/basePath'

// Route-level code splitting: keeps the initial JS payload lean while preserving every route.
const Layout = lazy(() => import('./components/Layout'))
const Login = lazy(() => import('./pages/Login'))
const GitHubCallback = lazy(() => import('./pages/GitHubCallback'))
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
const UserManagement = lazy(() => import('./pages/UserManagement'))
const WorkflowActionPermissions = lazy(() => import('./components/WorkflowActionPermissions'))
const SystemConfig = lazy(() => import('./pages/SystemConfig'))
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

function UserCheckFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const unavailable = serviceUnavailable(error)
  const rejected = !unavailable && credentialsRejected(error)
  const from = `${location.pathname}${location.search}${location.hash}`

  // 服务端暂时不可用（数据库重启、网关 503、网络中断）不能当成登录失败：
  // 保留 token，稍后自动重试，避免用户被永久钉在错误页上。
  useEffect(() => {
    if (!unavailable) return
    const timer = window.setTimeout(() => retry(), 5000)
    return () => window.clearTimeout(timer)
  }, [unavailable, retry, error])

  useEffect(() => {
    if (!rejected) return
    localStorage.removeItem('access_token')
    localStorage.removeItem('refresh_token')
    navigate('/login', { replace: true, state: { from } })
  }, [rejected, navigate, from])

  if (rejected) {
    return <LoadingState layout="page" label="登录已过期，正在跳转到登录页…" />
  }

  return (
    <div className="route-loading-state">
      <span>{unavailable ? '服务暂时不可用，正在自动重试…' : '暂时无法获取用户信息'}</span>
      <Button onClick={retry}>重试</Button>
    </div>
  )
}

function ForbiddenPage({ requiredRole }: { requiredRole: 'admin' | 'super_admin' }) {
  const navigate = useNavigate()
  return (
    <div style={{ padding: '48px 24px' }}>
      <Result
        status="403"
        title="无访问权限"
        subTitle={
          requiredRole === 'super_admin'
            ? '当前页面仅限超级管理员访问，如需开通权限请联系平台管理员。'
            : '当前页面仅限管理员访问，如需开通权限请联系平台管理员。'
        }
        extra={
          <Button type="primary" onClick={() => navigate('/')}>
            返回首页
          </Button>
        }
      />
    </div>
  )
}

function NotFoundPage() {
  const navigate = useNavigate()
  return (
    <div style={{ padding: '48px 24px' }}>
      <Result
        status="404"
        title="页面不存在"
        subTitle="您访问的页面不存在或已被移除，请检查访问地址。"
        extra={
          <Button type="primary" onClick={() => navigate('/')}>
            返回首页
          </Button>
        }
      />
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
    return <LoadingState layout="page" label="正在进入工作台…" />
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  return <>{children}</>
}

// 仅管理员路由需要登录和权限
function AdminRoute({ children }: { children: React.ReactNode }) {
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
    return <LoadingState layout="page" label="正在验证权限…" />
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  // 检查用户是否为管理员
  if (currentUser.role !== 'admin' && currentUser.role !== 'super_admin') {
    return <ForbiddenPage requiredRole="admin" />
  }

  return <>{children}</>
}

// 仅超级管理员可访问的路由
function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('access_token')
  const location = useLocation()
  const { data: currentUser, isLoading, error, refetch } = useCurrentUser()

  if (!token) {
    const target = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to="/login" replace state={{ from: target }} />
  }

  if (isLoading) {
    return <LoadingState layout="page" label="正在验证权限…" />
  }

  if (error || !currentUser) {
    return <UserCheckFailure error={error} retry={() => void refetch()} />
  }

  if (currentUser.role !== 'super_admin') {
    return <ForbiddenPage requiredRole="super_admin" />
  }

  return <>{children}</>
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ConfigProvider
        locale={zhCN}
        spin={{ indicator: <LoadingRing /> }}
        theme={{
          token: {
            colorPrimary: '#1163d8',
            colorInfo: '#1163d8',
            colorLink: '#105fcf',
            colorSuccess: '#107451',
            colorWarning: '#b8680a',
            colorError: '#c93445',
            colorText: '#12233f',
            colorTextSecondary: '#415575',
            colorTextTertiary: '#5f718b',
            colorTextPlaceholder: '#7b8ba3',
            colorTextDisabled: '#8d9cb2',
            colorBorder: '#d2ddea',
            colorBorderSecondary: '#e3eaf3',
            colorBgLayout: '#f4f7fb',
            colorBgContainer: '#ffffff',
            colorBgElevated: '#ffffff',
            colorFillAlter: '#f7f9fc',
            colorFillTertiary: '#eff4fa',
            colorFillQuaternary: '#f5f8fc',
            borderRadius: 10,
            borderRadiusSM: 8,
            borderRadiusLG: 16,
            borderRadiusXS: 6,
            controlHeight: 38,
            fontFamily: 'var(--font-primary)',
            fontSizeHeading3: 24,
            fontWeightStrong: 600,
            controlOutline: 'rgba(17, 99, 216, 0.14)',
            boxShadowSecondary:
              '0 0 0 1px rgba(36, 69, 114, 0.08), 0 8px 24px -4px rgba(18, 35, 63, 0.10), 0 2px 6px rgba(18, 35, 63, 0.05)',
          },
          components: {
            Spin: loadingTheme.Spin,
            Button: {
              ...loadingTheme.Button,
              fontWeight: 600,
              primaryShadow: 'var(--action-shadow)',
              defaultShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 2px rgba(18, 35, 63, 0.05)',
              defaultBorderColor: '#cedae9',
              defaultColor: '#243a58',
              defaultHoverBg: '#f4f8fe',
              defaultHoverBorderColor: '#a8c2e3',
              borderRadius: 10,
              borderRadiusSM: 8,
            },
            Input: {
              hoverBorderColor: '#8eb5eb',
              activeShadow: '0 0 0 3px rgba(17, 99, 216, 0.12)',
            },
            Select: {
              optionSelectedBg: '#e8f2ff',
              optionSelectedColor: '#0b53bd',
              optionActiveBg: '#f3f7fe',
              optionPadding: '7px 12px',
            },
            DatePicker: { cellHoverBg: '#edf5ff' },
            Statistic: { titleFontSize: 14, contentFontSize: 26 },
            Tag: { defaultBg: '#f1f5fb', defaultColor: '#3f5372', borderRadiusSM: 7 },
            Card: {
              headerBg: 'transparent',
              headerFontSize: 15,
              headerHeight: 54,
              headerHeightSM: 44,
              bodyPadding: 20,
              bodyPaddingSM: 14,
              actionsBg: 'transparent',
            },
            Table: {
              headerBg: '#f6f9fd',
              headerColor: '#415575',
              rowHoverBg: '#f3f7fe',
              rowSelectedBg: '#edf4ff',
              rowSelectedHoverBg: '#e1eeff',
              cellPaddingBlock: 13,
              cellPaddingBlockSM: 9,
              headerSplitColor: 'transparent',
              borderColor: '#e8eef6',
              footerBg: '#f8fafd',
            },
            Menu: {
              itemBorderRadius: 10,
              itemHeight: 38,
              itemMarginInline: 0,
              itemMarginBlock: 2,
              itemColor: '#3d506b',
              itemHoverBg: '#eff5fc',
              itemHoverColor: '#124da8',
              itemSelectedColor: '#075acf',
              itemSelectedBg: '#e5f0ff',
              subMenuItemBg: 'transparent',
              iconSize: 17,
            },
            Segmented: { trackBg: '#eaeff7', itemSelectedColor: '#105fcf', trackPadding: 4 },
            Tabs: { horizontalItemGutter: 24, cardBg: '#f5f8fc' },
            Pagination: { itemActiveBg: '#edf5ff' },
            Modal: { borderRadiusLG: 16, headerBg: 'transparent', footerBg: 'transparent' },
            Drawer: { footerPaddingBlock: 14, footerPaddingInline: 24 },
            Tooltip: { colorBgSpotlight: '#16253d', borderRadius: 8 },
            Alert: { borderRadiusLG: 12, defaultPadding: '10px 14px' },
            Descriptions: { labelBg: '#f6f9fd' },
          },
        }}
      >
        <BrowserRouter basename={appBasePath}>
          <Suspense fallback={<LoadingState layout="page" />}>
            <Routes>
              {/* 公开分享页面 */}
              <Route path="/share/contributor/:token" element={<ShareContributorReport />} />
              <Route path="/share/:token" element={<ShareReport />} />
              {/* 登录页面 */}
              <Route path="/login" element={<Login />} />
              {/* GitHub OAuth 回调页面 */}
              <Route path="/auth/github/callback" element={<GitHubCallback />} />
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
                  <Route path="processing-progress" element={<Navigate to="/daily-pipeline/issue-tracking" replace />} />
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
                {/* 旧用户统计路由向后兼容重定向 */}
                <Route path="user-stats" element={<Navigate to="/admin/users/stats" replace />} />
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
                <Route
                  path="admin/users"
                  element={
                    <SuperAdminRoute>
                      <UserManagement />
                    </SuperAdminRoute>
                  }
                />
                <Route
                  path="admin/users/permissions"
                  element={
                    <AdminRoute>
                      <WorkflowActionPermissions />
                    </AdminRoute>
                  }
                />
                <Route
                  path="admin/users/stats"
                  element={
                    <AdminRoute>
                      <UserStats />
                    </AdminRoute>
                  }
                />
                <Route
                  path="admin/system"
                  element={
                    <SuperAdminRoute>
                      <SystemConfig />
                    </SuperAdminRoute>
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
                {/* 404 兜底页面（保留工作台导航与深浅色主题） */}
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

export default App
