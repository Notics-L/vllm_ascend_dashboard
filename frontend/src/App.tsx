import { useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button, ConfigProvider, Spin } from 'antd'
import zhCN from 'antd/locale/zh_CN'

import Login from './pages/Login'
import Landing from './pages/Landing'
import Layout from './components/Layout'
import Dashboard from './pages/Dashboard'
import CIBoard, { CIRouteLayout } from './pages/CIBoard'
import WorkflowRuleEditorPage from './components/WorkflowRuleEditorPage'
import RunnerMonitoring from './pages/RunnerMonitoring'
import WorkflowDetail from './pages/WorkflowDetail'
import { WorkflowCreatePage } from './components/ActionFunctions'
import { WorkflowCommands, WorkflowActionLogs } from './pages/WorkflowActions'
import JobDetail from './pages/JobDetail'
import JobRuns from './pages/JobRuns'
import CIDailyReport from './pages/CIDailyReport'
import DailyPipelineOverview from './pages/daily-pipeline/overview'
import DailyPipelineConfiguration from './pages/daily-pipeline/configuration'
import DailyPipelineCollection from './pages/daily-pipeline/collection'
import DailyPipelineIssueTracking from './pages/daily-pipeline/issue-tracking'
import DailyAgentEvaluation from './pages/daily-pipeline/agent-evaluation'
import IssueProgressPage from './pages/daily-pipeline/issue-tracking/IssueProgressPage'
import DailyPipelineProcessingProgress from './pages/daily-pipeline/processing-progress'
import CollectionDetailPage from './pages/daily-pipeline/collection/CollectionDetailPage'
import DailyPipelineCases from './pages/daily-pipeline/cases'
import DailyCaseConfig from './pages/daily-pipeline/cases/DailyCaseConfig'
import DailyCaseEdit from './pages/daily-pipeline/cases/DailyCaseEdit'
import Admin from './pages/Admin'
import GitHubOperations from './pages/GitHubOperations'
import Models from './pages/Models'
import ModelDetail from './pages/ModelDetail'
import ModelDailyReport from './pages/ModelDailyReport'
import ModelBoardConfig from './pages/ModelBoardConfig'
import CIBoardConfig from './pages/CIBoardConfig'
import GitHubActivityDetail from './pages/GitHubActivityDetail'
import CommitAnalysisDetail from './pages/CommitAnalysisDetail'
import ProjectBoard from './pages/ProjectBoard'
import ContributorBoard, { ContributorDetailPage } from './pages/ContributorBoard'
import ProjectBoardConfig from './pages/ProjectBoardConfig'
import PRPipelineBoard from './pages/PRPipelineBoard'
import PRDetail from './pages/PRDetail'
import ResourceDashboard from './pages/ResourceDashboard'
import ResourceDashboardConfig from './pages/ResourceDashboardConfig'
import DailyReportConfigPage from './pages/DailyReportConfig'
import SmtpConfig from './pages/SmtpConfig'
import AlertRulesManagement from './pages/AlertRulesManagement'
import IssueDiagnosis from './pages/IssueDiagnosis'
import CodeMetricsBoard from './pages/CodeMetricsBoard'
import Register from './pages/Register'
import UserStats from './pages/UserStats'
import TestObservabilityDashboard from './pages/TestObservabilityDashboard'
import LogCenter from './pages/LogCenter'
import ShareReport from './pages/ShareReport'
import ShareContributorReport from './pages/ShareContributorReport'
import ReleaseManagement from './components/release/ReleaseManagement'
import BuildRunDetail from './pages/BuildRunDetail'
import ImageBuild from './pages/ImageBuild'
import { ImageBuildCollectionDetail } from './pages/ImageBuildCollection'
import ImageBuildMonitor from './pages/ImageBuildMonitor'
import UpstreamTest from './pages/UpstreamTest'
import IssueBoard from './pages/IssueBoard'
import UpstreamVersionDetail from './pages/upstream-test/VersionDetail'
import UpstreamCiDetail from './pages/upstream-test/CiDetail'
import UpstreamIssueDetail from './pages/upstream-test/IssueDetail'
import UpstreamLandscape from './pages/upstream-test/Landscape'
import UpstreamFeatureReview from './pages/upstream-test/FeatureReview'
import { useCurrentUser } from './hooks/useCurrentUser'
import { credentialsRejected, serviceUnavailable } from './services/api'
import { appBasePath } from './utils/basePath'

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
function ProtectedRoute({ children, allowLanding = false }: { children: React.ReactNode; allowLanding?: boolean }) {
  const token = localStorage.getItem('access_token')
  const location = useLocation()
  const { data: currentUser, isLoading, error, refetch } = useCurrentUser()

  // 首先检查 token 是否存在
  if (!token) {
    if (allowLanding && location.pathname === '/') return <Landing />
    const target = `${location.pathname}${location.search}`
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
            colorPrimary: '#5b46f5',
            colorInfo: '#5b46f5',
            colorSuccess: '#16a34a',
            colorWarning: '#d97706',
            colorError: '#dc2626',
            colorText: '#10213a',
            colorTextSecondary: '#52627a',
            colorBorder: '#dfe6ef',
            colorBgLayout: '#f6f8fc',
            borderRadius: 10,
            controlHeight: 38,
            fontFamily: "'Inter', 'SF Pro Display', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          },
          components: {
            Button: { fontWeight: 600, primaryShadow: '0 8px 20px rgba(91, 70, 245, 0.2)' },
            Card: { headerBg: '#ffffff' },
            Table: { headerBg: '#f7f9fc', headerColor: '#52627a' },
            Menu: { itemBorderRadius: 9 },
          },
        }}
      >
        <BrowserRouter basename={appBasePath}>
          <Routes>
            {/* 公开分享页面 */}
            <Route path="/share/contributor/:token" element={<ShareContributorReport />} />
            <Route path="/share/:token" element={<ShareReport />} />
            {/* 登录页面 */}
            <Route path="/login" element={<Login />} />
            {/* 注册页面 */}
            <Route path="/register" element={<Register />} />

            {/* 需要登录的路由（默认） */}
            <Route path="/" element={
              <ProtectedRoute allowLanding>
                <Layout />
              </ProtectedRoute>
            }>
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
                <Route path="reports/:date" element={<CIDailyReport />} />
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
              {/* 模型每日报告页面 */}
              <Route path="models/reports/:date" element={<ModelDailyReport />} />
              {/* 告警规则 */}
              <Route path="alert-rules" element={<AlertRulesManagement />} />
              {/* 问题定位（所有用户） */}
              <Route
                path="issue-diagnosis"
                element={<IssueDiagnosis />}
              />
              {/* 代码度量（所有用户） */}
              <Route
                path="code-metrics"
                element={<CodeMetricsBoard />}
              />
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
        </BrowserRouter>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

export default App
