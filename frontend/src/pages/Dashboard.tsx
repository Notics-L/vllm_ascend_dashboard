import { useMemo } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Button, Tooltip } from 'antd'
import {
  AlertOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  GithubOutlined,
  HistoryOutlined,
  PushpinOutlined,
  SearchOutlined,
  StarFilled,
  StarOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { preloadRoute } from '../utils/routePreload'
import { formatTimezone } from '../utils/timezone'
import { getSystemStatus } from '../services/systemConfig'
import { getFirstLeafPath, getNavigation, type NavItem } from '../components/navigation'
import {
  DEFAULT_RECOMMENDED_PATHS,
  flattenNavigationCommands,
  isApplePlatform,
  openCommandPalette,
  useWorkspaceShortcuts,
  type CommandEntry,
} from '../components/commandShortcuts'
import OperationsOverview from './OperationsOverview'
import './Dashboard.css'

const ROLE_LABELS: Record<string, string> = {
  super_admin: '超级管理员',
  admin: '管理员',
  user: '社区成员',
}

function getTimeGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 12) return '上午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

function countDomainLeaves(items: NavItem[] | undefined): number {
  if (!items) return 0
  return items.reduce((sum, item) => {
    if (item.children?.length) return sum + countDomainLeaves(item.children)
    return item.path ? sum + 1 : sum
  }, 0)
}

function Dashboard() {
  const [params] = useSearchParams()
  return params.get('view') === 'shortcuts' ? <WorkspaceShortcuts /> : <OperationsOverview />
}

function WorkspaceShortcuts() {
  const navigate = useNavigate()
  const { data: currentUser } = useCurrentUser()
  const { pinnedPaths, recentPaths, togglePin, clearRecent, isPinned } = useWorkspaceShortcuts()

  const navigation = useMemo(() => getNavigation(currentUser?.role), [currentUser?.role])
  const domains = useMemo(
    () => navigation.filter(item => item.key !== '/' && item.children?.length),
    [navigation],
  )
  const allEntries = useMemo(() => flattenNavigationCommands(navigation), [navigation])
  const entryByPath = useMemo(() => {
    const map = new Map<string, CommandEntry>()
    for (const entry of allEntries) {
      map.set(entry.path, entry)
    }
    return map
  }, [allEntries])

  const shortcutHint = useMemo(() => (isApplePlatform() ? '⌘K' : 'Ctrl K'), [])

  // Reuse existing shared status endpoint quietly (never blocks or shows error noise).
  const { data: systemStatus, isLoading: isStatusLoading } = useQuery({
    queryKey: ['system-status'],
    queryFn: getSystemStatus,
    enabled: Boolean(currentUser),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })

  const pinnedEntries = useMemo(
    () =>
      pinnedPaths
        .map(path => entryByPath.get(path))
        .filter((entry): entry is CommandEntry => Boolean(entry)),
    [entryByPath, pinnedPaths],
  )

  const quickEntries = useMemo(() => {
    if (pinnedEntries.length > 0) return pinnedEntries
    return DEFAULT_RECOMMENDED_PATHS
      .map(path => entryByPath.get(path))
      .filter((entry): entry is CommandEntry => Boolean(entry))
  }, [entryByPath, pinnedEntries])

  const recentEntries = useMemo(
    () =>
      recentPaths
        .map(path => entryByPath.get(path))
        .filter((entry): entry is CommandEntry => Boolean(entry)),
    [entryByPath, recentPaths],
  )

  const totalDomainLeaves = useMemo(
    () => domains.reduce((sum, section) => sum + countDomainLeaves(section.children), 0),
    [domains],
  )

  const lastSyncLabel = systemStatus?.scheduler.last_sync
    ? formatTimezone(systemStatus.scheduler.last_sync, 'MM-DD HH:mm')
    : null

  const overallTelemetryStatus = useMemo(() => {
    if (!systemStatus) return null
    if (!systemStatus.database.connected) {
      return { tone: 'is-danger', label: '数据库异常' }
    }
    if (!systemStatus.scheduler.running) {
      return { tone: 'is-warn', label: '调度已暂停' }
    }
    return { tone: 'is-ok', label: '运行正常' }
  }, [systemStatus])

  return (
    <div className="stripe-dashboard-page workspace-home ws-container-scope ws-stack ws-stack--lg">
      {/* Top Asymmetric Bento Band (8 / 4) */}
      <section className="ws-bento-8-4 workspace-home-top-band" aria-label="工作台快捷入口">
        {/* Left 8 Cols: Unified Greeting + Command Search + 3x2 Pinned/Common Shortcuts */}
        <div className="ws-section-card workspace-home-command-card">
          <div className="workspace-home-hero">
            <div className="workspace-home-hero-top">
              <div className="workspace-home-greeting">
                <div className="workspace-home-title-row">
                  <h1 className="workspace-home-title">
                    {getTimeGreeting()}，{currentUser?.username || '开发者'}
                  </h1>
                  {currentUser?.role && (
                    <span className="workspace-home-role">
                      {ROLE_LABELS[currentUser.role] || currentUser.role}
                    </span>
                  )}
                </div>
              </div>
              <Link to="/" className="workspace-hint-chip"><ArrowLeftOutlined /> 返回运营总览</Link>
            </div>

            <div className="workspace-home-search-block">
              <button
                type="button"
                className="workspace-home-search-trigger"
                onClick={() => openCommandPalette()}
                aria-label={`打开全局命令面板 (${shortcutHint})`}
              >
                <SearchOutlined className="workspace-home-search-icon" aria-hidden />
                <span className="workspace-home-search-placeholder">
                  搜索页面、PR 或 Run ID
                </span>
                <kbd className="workspace-home-kbd">{shortcutHint}</kbd>
              </button>

              <div className="workspace-home-quick-hints">
                <span className="workspace-home-hint-label">快捷指令：</span>
                <button
                  type="button"
                  className="workspace-hint-chip"
                  onClick={() => openCommandPalette('#')}
                >
                  查找 PR
                </button>
                <button
                  type="button"
                  className="workspace-hint-chip"
                  onClick={() => openCommandPalette('run ')}
                >
                  查找 Run
                </button>
                <button
                  type="button"
                  className="workspace-hint-chip"
                  onClick={() => navigate('/ci/daily-failure')}
                >
                  每日失败追踪
                </button>
                <button
                  type="button"
                  className="workspace-hint-chip is-accent"
                  onClick={() => navigate('/issue-diagnosis')}
                >
                  <AlertOutlined />
                  <span>AI 问题定位</span>
                </button>
              </div>
            </div>
          </div>

          <div className="workspace-home-shortcuts-band" aria-label="常用快捷入口">
            <div className="workspace-panel-header">
              <div className="workspace-panel-title-group">
                <PushpinOutlined className="workspace-panel-icon" aria-hidden />
                <h2 className="workspace-panel-title">
                  {pinnedEntries.length > 0 ? '已固定' : '常用入口'}
                </h2>
              </div>
              <span className="workspace-panel-caption">
                {pinnedEntries.length > 0
                  ? `${pinnedEntries.length} 项`
                  : '点击星标固定页面'}
              </span>
            </div>

            <div className="workspace-shortcut-grid">
              {quickEntries.map(entry => {
                const pinned = isPinned(entry.path)
                const contextLabel = entry.groupName
                  ? `${entry.sectionName} · ${entry.groupName}`
                  : entry.sectionName
                return (
                  <div key={entry.path} className="workspace-shortcut-card">
                    <button
                      type="button"
                      className="workspace-shortcut-link"
                      onMouseEnter={() => preloadRoute(entry.path)}
                      onFocus={() => preloadRoute(entry.path)}
                      onClick={() => navigate(entry.path)}
                    >
                      <span className="workspace-shortcut-icon" aria-hidden>
                        {entry.icon}
                      </span>
                      <span className="workspace-shortcut-copy">
                        <span className="workspace-shortcut-title">{entry.title}</span>
                        <span className="workspace-shortcut-meta">{contextLabel}</span>
                      </span>
                    </button>
                    <Tooltip title={pinned ? '取消固定' : '固定到常用入口'}>
                      <button
                        type="button"
                        className={pinned ? 'workspace-pin-button is-pinned' : 'workspace-pin-button'}
                        aria-label={pinned ? `取消固定 ${entry.title}` : `固定 ${entry.title}`}
                        aria-pressed={pinned}
                        onClick={() => togglePin(entry.path)}
                      >
                        {pinned ? <StarFilled /> : <StarOutlined />}
                      </button>
                    </Tooltip>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        {/* Right 4 Cols: System Status Telemetry Card stacked above Recent Visits Card */}
        <div className="ws-stack ws-stack--sm workspace-home-rail">
          <section
            className="ws-section-card ws-section-card--compact workspace-telemetry-card"
            aria-label="系统运行状态"
          >
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <h2 className="ws-section-title">系统运行状态</h2>
              </div>
              {overallTelemetryStatus && (
                <div className="ws-section-actions">
                  <span className={`workspace-status-pill ${overallTelemetryStatus.tone}`}>
                    <span className="workspace-telemetry-dot" aria-hidden />
                    <span>{overallTelemetryStatus.label}</span>
                  </span>
                </div>
              )}
            </div>

            <div className="ws-section-body">
              {systemStatus ? (
                <div className="workspace-telemetry-list">
                  <Tooltip
                    title={
                      lastSyncLabel
                        ? `定时调度间隔 ${systemStatus.scheduler.sync_interval_minutes} 分钟 · 上次同步 ${lastSyncLabel}`
                        : `定时调度间隔 ${systemStatus.scheduler.sync_interval_minutes} 分钟`
                    }
                  >
                    <div className="workspace-telemetry-row">
                      <div className="workspace-telemetry-main">
                        <span
                          className={
                            systemStatus.scheduler.running
                              ? 'workspace-telemetry-icon is-ok'
                              : 'workspace-telemetry-icon is-warn'
                          }
                          aria-hidden
                        >
                          <SyncOutlined spin={systemStatus.scheduler.running} />
                        </span>
                        <div className="workspace-telemetry-copy">
                          <span className="workspace-telemetry-label">
                            {systemStatus.scheduler.running ? '调度运行中' : '调度已暂停'}
                          </span>
                          <span className="workspace-telemetry-sub">
                            {lastSyncLabel
                              ? `上次同步 ${lastSyncLabel}`
                              : `间隔 ${systemStatus.scheduler.sync_interval_minutes} 分钟`}
                          </span>
                        </div>
                      </div>
                      <span
                        className={
                          systemStatus.scheduler.running
                            ? 'workspace-status-pill is-ok'
                            : 'workspace-status-pill is-warn'
                        }
                      >
                        {`${systemStatus.scheduler.sync_interval_minutes}m`}
                      </span>
                    </div>
                  </Tooltip>

                  <div className="workspace-telemetry-row">
                    <div className="workspace-telemetry-main">
                      <span
                        className={
                          systemStatus.database.connected
                            ? 'workspace-telemetry-icon is-ok'
                            : 'workspace-telemetry-icon is-danger'
                        }
                        aria-hidden
                      >
                        <DatabaseOutlined />
                      </span>
                      <div className="workspace-telemetry-copy">
                        <span className="workspace-telemetry-label">
                          {systemStatus.database.connected ? '数据库正常' : '数据库异常'}
                        </span>
                        {systemStatus.database.type && (
                          <span className="workspace-telemetry-sub">
                            {systemStatus.database.type}
                          </span>
                        )}
                      </div>
                    </div>
                    <span
                      className={
                        systemStatus.database.connected
                          ? 'workspace-status-pill is-ok'
                          : 'workspace-status-pill is-danger'
                      }
                    >
                      {systemStatus.database.connected ? '已连接' : '断开'}
                    </span>
                  </div>

                  {systemStatus.github.owner && systemStatus.github.repo && (
                    <div className="workspace-telemetry-row">
                      <div className="workspace-telemetry-main">
                        <span className="workspace-telemetry-icon is-neutral" aria-hidden>
                          <GithubOutlined />
                        </span>
                        <div className="workspace-telemetry-copy">
                          <span
                            className="workspace-telemetry-label workspace-telemetry-repo"
                            title={`${systemStatus.github.owner}/${systemStatus.github.repo}`}
                          >
                            {`${systemStatus.github.owner}/${systemStatus.github.repo}`}
                          </span>
                          <span className="workspace-telemetry-sub">GitHub 监听仓库</span>
                        </div>
                      </div>
                      <span className="workspace-status-pill is-neutral">
                        {systemStatus.github.configured ? '已配置' : '待配置'}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="workspace-telemetry-empty">
                  {isStatusLoading ? '正在获取系统状态…' : '暂无系统遥测数据'}
                </div>
              )}
            </div>
          </section>

          <section
            className="ws-section-card ws-section-card--compact workspace-recent-card"
            aria-label="最近访问"
          >
            <div className="ws-section-header">
              <div className="ws-section-header__copy">
                <span className="workspace-recent-label">
                  <HistoryOutlined aria-hidden />
                  <span>最近访问</span>
                </span>
              </div>
              {recentEntries.length > 0 && (
                <div className="ws-section-actions">
                  <Button
                    type="text"
                    size="small"
                    icon={<DeleteOutlined />}
                    className="workspace-recent-clear"
                    onClick={clearRecent}
                  >
                    清空记录
                  </Button>
                </div>
              )}
            </div>

            <div className="ws-section-body">
              {recentEntries.length > 0 ? (
                <div className="workspace-recent-list">
                  {recentEntries.map(entry => {
                    const pinned = isPinned(entry.path)
                    return (
                      <div key={entry.path} className="workspace-recent-chip">
                        <button
                          type="button"
                          className="workspace-recent-chip-link"
                          onMouseEnter={() => preloadRoute(entry.path)}
                          onFocus={() => preloadRoute(entry.path)}
                          onClick={() => navigate(entry.path)}
                        >
                          <span className="workspace-recent-chip-icon" aria-hidden>
                            {entry.icon}
                          </span>
                          <span className="workspace-recent-chip-title">{entry.title}</span>
                          <span className="workspace-recent-chip-section">
                            {entry.groupName || entry.sectionName}
                          </span>
                        </button>
                        <Tooltip title={pinned ? '取消固定' : '固定到常用'}>
                          <button
                            type="button"
                            className={pinned ? 'workspace-recent-pin is-pinned' : 'workspace-recent-pin'}
                            aria-label={pinned ? `取消固定 ${entry.title}` : `固定 ${entry.title}`}
                            aria-pressed={pinned}
                            onClick={() => togglePin(entry.path)}
                          >
                            {pinned ? <StarFilled /> : <StarOutlined />}
                          </button>
                        </Tooltip>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="workspace-recent-empty">
                  <HistoryOutlined className="workspace-recent-empty-icon" aria-hidden />
                  <span>暂无最近访问记录</span>
                  <span className="workspace-recent-empty-hint">
                    打开任意看板或工具页后将自动显示在此
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      </section>

      {/* Bottom Full Module Directory: Balanced 3-Column Bento Grid */}
      <section className="workspace-home-directory" aria-label="全部模块导航">
        <div className="ws-section-header ws-section-header--plain workspace-panel-header">
          <div className="workspace-panel-title-group">
            <h2 className="workspace-panel-title">全部模块速览</h2>
            <span className="workspace-panel-caption">
              共 {totalDomainLeaves} 个可用视图 · 按当前角色权限展示
            </span>
          </div>
        </div>

        <div className="ws-bento-3col workspace-domain-grid">
          {domains.map(section => {
            const firstLeaf = getFirstLeafPath(section)
            const directItems = (section.children ?? []).filter(child => !child.children?.length && child.path)
            const groupedItems = (section.children ?? []).filter(child => Boolean(child.children?.length))
            const sectionCount = countDomainLeaves(section.children)

            return (
              <div key={section.key} className="ws-section-card workspace-domain-card">
                <div className="workspace-domain-head">
                  <div className="workspace-domain-title-wrap">
                    <span className="workspace-domain-icon" aria-hidden>
                      {section.icon}
                    </span>
                    <h3 className="workspace-domain-title">{section.name}</h3>
                    <span className="workspace-domain-count">{sectionCount}</span>
                  </div>
                  {firstLeaf && (
                    <button
                      type="button"
                      className="workspace-domain-enter"
                      onMouseEnter={() => preloadRoute(firstLeaf)}
                      onFocus={() => preloadRoute(firstLeaf)}
                      onClick={() => navigate(firstLeaf)}
                    >
                      <span>进入</span>
                      <ArrowRightOutlined />
                    </button>
                  )}
                </div>

                {directItems.length > 0 && (
                  <div className="workspace-domain-direct-list">
                    {directItems.map(item => {
                      const path = item.path!
                      const pinned = isPinned(path)
                      return (
                        <div key={path} className="workspace-domain-item">
                          <button
                            type="button"
                            className="workspace-domain-item-link"
                            onMouseEnter={() => preloadRoute(path)}
                            onFocus={() => preloadRoute(path)}
                            onClick={() => navigate(path)}
                          >
                            <span className="workspace-domain-item-icon" aria-hidden>
                              {item.icon}
                            </span>
                            <span className="workspace-domain-item-name">{item.name}</span>
                          </button>
                          <Tooltip title={pinned ? '取消固定' : '固定到常用'}>
                            <button
                              type="button"
                              className={pinned ? 'workspace-domain-pin is-pinned' : 'workspace-domain-pin'}
                              aria-label={pinned ? `取消固定 ${item.name}` : `固定 ${item.name}`}
                              aria-pressed={pinned}
                              onClick={() => togglePin(path)}
                            >
                              {pinned ? <StarFilled /> : <StarOutlined />}
                            </button>
                          </Tooltip>
                        </div>
                      )
                    })}
                  </div>
                )}

                {groupedItems.length > 0 && (
                  <div className="workspace-domain-groups">
                    {groupedItems.map(group => (
                      <div key={group.key || group.name} className="workspace-domain-subgroup">
                        <div className="workspace-domain-subgroup-title">
                          <span className="workspace-domain-subgroup-icon" aria-hidden>
                            {group.icon}
                          </span>
                          <span>{group.name}</span>
                        </div>
                        <div className="workspace-domain-chip-list">
                          {(group.children ?? [])
                            .filter(leaf => Boolean(leaf.path))
                            .map(leaf => {
                              const leafPath = leaf.path!
                              const pinned = isPinned(leafPath)
                              return (
                                <div key={leafPath} className="workspace-domain-chip">
                                  <button
                                    type="button"
                                    className="workspace-domain-chip-link"
                                    onMouseEnter={() => preloadRoute(leafPath)}
                                    onFocus={() => preloadRoute(leafPath)}
                                    onClick={() => navigate(leafPath)}
                                  >
                                    {leaf.name}
                                  </button>
                                  <Tooltip title={pinned ? '取消固定' : '固定到常用'}>
                                    <button
                                      type="button"
                                      className={
                                        pinned
                                          ? 'workspace-domain-chip-pin is-pinned'
                                          : 'workspace-domain-chip-pin'
                                      }
                                      aria-label={
                                        pinned
                                          ? `取消固定 ${group.name} - ${leaf.name}`
                                          : `固定 ${group.name} - ${leaf.name}`
                                      }
                                      aria-pressed={pinned}
                                      onClick={() => togglePin(leafPath)}
                                    >
                                      {pinned ? <StarFilled /> : <StarOutlined />}
                                    </button>
                                  </Tooltip>
                                </div>
                              )
                            })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}

export default Dashboard
