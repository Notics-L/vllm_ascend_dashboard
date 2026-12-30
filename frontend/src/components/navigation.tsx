import type { MenuDataItem } from '@ant-design/pro-components'
import type { MenuProps } from 'antd'
import {
  AppstoreOutlined,
  BellOutlined,
  BugOutlined,
  CheckCircleOutlined,
  CloudServerOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  ContainerOutlined,
  DashboardOutlined,
  DeploymentUnitOutlined,
  ExperimentOutlined,
  GithubOutlined,
  MergeOutlined,
  MessageOutlined,
  NotificationOutlined,
  PullRequestOutlined,
  PlayCircleOutlined,
  ReadOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ScheduleOutlined,
  SendOutlined,
  SettingOutlined,
  TeamOutlined,
} from '@ant-design/icons'
import { canVisit, preferredLanding, type Can } from '../utils/routeAccess'
import { appUrl } from '../utils/basePath'
import { isPRDetailPath, prPipelineViews } from '../utils/prPipelineViews'
import { normalizeCommandPath } from './commandShortcuts'

export type NavItem = MenuDataItem & {
  details?: Record<string, string>
  children?: NavItem[]
}

// This tree controls display order and breadcrumbs; routeAccess owns permissions.
const navigation: NavItem[] = [
  { path: '/', icon: <DashboardOutlined />, name: '运营总览', details: { '/github-activity': '项目动态' } },
  {
    key: 'delivery',
    icon: <RocketOutlined />,
    name: '研发交付',
    children: [
      {
        key: 'pr-pipeline',
        icon: <PullRequestOutlined />,
        name: 'PR 流水线',
        children: prPipelineViews.map(({ path, name }) => ({ path, name })),
      },
      {
        path: '/workflow-actions',
        icon: <PlayCircleOutlined />,
        name: '触发命令',
        children: [
          { path: '/workflow-actions/commands', name: '命令触发' },
          { path: '/workflow-actions/schedules', name: '定时任务' },
          { path: '/workflow-actions/logs', name: '操作日志' },
        ],
      },
      {
        key: 'images',
        icon: <ContainerOutlined />,
        name: '镜像',
        children: [
          { path: '/image-build', name: '镜像构建' },
          { path: '/image-build-overview', name: '日构建镜像' },
          { path: '/image-build-monitor', name: '定时监控' },
        ],
      },
      {
        path: '/daily-pipeline',
        icon: <ScheduleOutlined />,
        name: 'Daily 冒烟',
        children: [
          { path: '/daily-pipeline/overview', name: '概览' },
          { path: '/daily-pipeline/configuration', name: '配置' },
          { path: '/daily-pipeline/cases', name: 'Daily 用例' },
          { path: '/daily-pipeline/collection', name: '流水线采集' },
          {
            path: '/daily-pipeline/issue-tracking', name: '问题跟踪',
            details: { '/daily-pipeline/processing-progress': '处理进展' },
          },
          { path: '/daily-pipeline/agent-evaluation', name: 'Agent 评价' },
        ],
      },
      {
        path: '/ci',
        icon: <CheckCircleOutlined />,
        name: 'Nightly 冒烟',
        children: [
          { path: '/ci/config', name: '配置' },
          { path: '/ci/daily-report', name: '综合报告' },
          { path: '/ci/nightly-cases', name: 'Nightly 用例' },
          {
            path: '/ci/workflow-status',
            name: 'Workflow 状态',
            details: {
              '/ci/runs': 'Workflow 运行详情',
              '/ci/jobs': 'Job 详情',
            },
          },
          { path: '/ci/daily-failure', name: '每日失败追踪' },
          { path: '/ci/agent-evaluation', name: 'Agent 评价' },
        ],
      },
      { path: '/runners', icon: <DeploymentUnitOutlined />, name: 'Runner 管理' },
      {
        path: '/main2main',
        icon: <MergeOutlined />,
        name: 'main2main 专项',
        children: [
          { path: '/main2main/upgrades', name: 'Main2Main 升级' },
          { path: '/main2main/bugfix', name: 'Bugfix 适配' },
        ],
      },
      { path: '/release-management', icon: <CloudUploadOutlined />, name: '发布件管理' },
      { path: '/contributor-board', icon: <CodeOutlined />, name: '贡献者分析' },
    ],
  },
  {
    key: 'quality',
    icon: <SafetyCertificateOutlined />,
    name: '质量与模型',
    children: [
      { path: '/test-board', icon: <DashboardOutlined />, name: '测试质量' },
      { path: '/models', icon: <ExperimentOutlined />, name: '模型验证' },
      { path: '/upstream-test', icon: <DeploymentUnitOutlined />, name: '上游测试' },
      { path: '/issue-board', icon: <BugOutlined />, name: 'Issue 看板' },
      { path: '/code-metrics', icon: <CodeOutlined />, name: '代码健康' },
    ],
  },
  {
    key: 'operations',
    icon: <CloudServerOutlined />,
    name: '资源与响应',
    children: [
      { path: '/resources', icon: <CloudServerOutlined />, name: '算力资源' },
      { path: '/alert-rules', icon: <BellOutlined />, name: '告警规则' },
      { path: '/issue-diagnosis', icon: <SearchOutlined />, name: 'AI 问题定位' },
      ...(import.meta.env.DEV
        ? [{ path: '/logs', icon: <ReadOutlined />, name: '日志中心' }]
        : []),
    ],
  },
  {
    key: 'management',
    icon: <SettingOutlined />,
    name: '管理中心',
    children: [
      {
        key: 'admin-iam',
        icon: <TeamOutlined />,
        name: '用户与权限',
        children: [
          { path: '/admin/users', name: '用户管理' },
          { path: '/admin/users/permissions', name: '权限中心' },
          { path: '/admin/users/stats', name: '使用统计' },
        ],
      },
      {
        key: 'admin-boards',
        icon: <AppstoreOutlined />,
        name: '看板配置',
        children: [
          { path: '/admin/project-board-config', name: '项目看板配置' },
          { path: '/admin/ci-board-config', name: 'CI 看板配置' },
          { path: '/admin/model-board-config', name: '模型看板配置' },
          { path: '/admin/resource-dashboard-config', name: '资源看板配置' },
        ],
      },
      { path: '/admin/system', icon: <SettingOutlined />, name: '系统配置' },
      { path: '/admin/notifications', icon: <NotificationOutlined />, name: '通知服务' },
      { path: '/admin/daily-report', icon: <SendOutlined />, name: '运行日报推送' },
      { path: '/admin/github-operations', icon: <GithubOutlined />, name: 'GitHub 操作记录' },
      { path: '/admin/feedback', icon: <MessageOutlined />, name: '意见反馈' },
    ],
  },
]

export interface PageContext {
  key: string
  sectionKey: string
  sectionName: string
  parents: string[]
  titles: string[]
  isDetail: boolean
}

export function filterNavigationItems(items: NavItem[], can: Can): NavItem[] {
  const result: NavItem[] = []
  for (const item of items) {
    if (item.children) {
      const filteredChildren = filterNavigationItems(item.children, can)
      if (filteredChildren.length === 0) {
        continue
      }
      result.push({
        ...item,
        key: item.key ?? item.path,
        children: filteredChildren,
      })
    } else if (item.path && canVisit(item.path, can)) {
      result.push({
        ...item,
        key: item.key ?? item.path,
      })
    }
  }
  return result
}

export function getNavigation(can: Can): NavItem[] {
  return filterNavigationItems(navigation, can)
}

export function getFirstLeafPath(item: NavItem): string | undefined {
  if (!item.children?.length) return item.path
  return preferredLanding(item.children.map(getFirstLeafPath)) ?? item.path
}

export function getSectionMenu(items: NavItem[], sectionKey: string): NavItem[] {
  return items.find(item => item.key === sectionKey)?.children ?? []
}

// BrowserRouter writes history before Suspense commits the destination.
// A click back to the still-visible page must supersede the pending route.
export function getMenuDestination(
  key: string,
  current: Pick<Location, 'pathname' | 'search' | 'hash'>,
  browserPath: string,
): string | undefined {
  if (normalizeCommandPath(appUrl(key)) === normalizeCommandPath(browserPath)) return undefined
  if (key === normalizeCommandPath(current.pathname)) {
    return current.pathname + current.search + current.hash
  }
  return key
}

export function getSectionTarget(section: NavItem, can: Can, remembered?: string) {
  // Session history may predate a permission change.
  if (remembered && canVisit(remembered, can) && getPageContext([section], remembered.split(/[?#]/)[0]).sectionKey === section.key) {
    return remembered
  }
  return getFirstLeafPath(section)
}

export function getPageContext(items: NavItem[], pathname: string, prOrigin?: string): PageContext {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/'
  if (isPRDetailPath(normalizedPath)) {
    const path = prOrigin === 'kanban' || prOrigin === 'metrics' ? `/pr-pipeline/${prOrigin}` : '/pr-pipeline/list'
    const source = getPageContext(items, path)
    if (source.key === path) {
      return { ...source, titles: [...source.titles.slice(0, -1), 'PR 详情'], isDetail: true }
    }
  }
  if (normalizedPath === '/account/settings') {
    return {
      key: '/account/settings',
      sectionKey: 'account',
      sectionName: '个人设置',
      parents: [],
      titles: ['个人设置'],
      isDetail: false,
    }
  }
  let match: PageContext = {
    key: '/',
    sectionKey: '/',
    sectionName: '运营总览',
    parents: [],
    titles: ['运营总览'],
    isDetail: false,
  }
  let length = 0
  function visit(nodes: NavItem[], parents: string[], titles: string[], topSection?: { key: string; name: string }) {
    for (const item of nodes) {
      const key = item.key!
      const name = item.name!
      const section = topSection ?? { key, name }
      const candidates: Array<readonly [string, string, boolean]> = []
      if (item.path) {
        candidates.push([item.path, name, false])
      }
      if (item.details) {
        for (const [detailPath, detailTitle] of Object.entries(item.details)) {
          candidates.push([detailPath, detailTitle, true])
        }
      }
      for (const [path, title, isDetail] of candidates) {
        if (path.length > length && (normalizedPath === path || normalizedPath.startsWith(path + '/'))) {
          length = path.length
          match = {
            key,
            sectionKey: section.key,
            sectionName: section.name,
            parents,
            titles: [...titles, title],
            isDetail,
          }
        }
      }
      if (item.children) visit(item.children, titles.length ? [...parents, key] : parents, [...titles, name], section)
    }
  }
  if (normalizedPath !== '/') visit(items, [], [])
  return match
}

export function getDrawerItems(items: NavItem[], top = true): NonNullable<MenuProps['items']> {
  return items.map(({ key, icon, name, children }) => {
    const item = { key: key!, icon, label: name }
    if (!children) return item
    const nested = getDrawerItems(children, false)
    return top ? { ...item, type: 'group', children: nested } : { ...item, children: nested }
  })
}
