import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Input, Modal, Tooltip, type InputRef } from 'antd'
import {
  AlertOutlined,
  AppstoreOutlined,
  BgColorsOutlined,
  DashboardOutlined,
  EnterOutlined,
  HistoryOutlined,
  LinkOutlined,
  MoonOutlined,
  PushpinOutlined,
  SearchOutlined,
  StarFilled,
  StarOutlined,
  SunOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import type { NavItem } from './navigation'
import { preloadRoute } from '../utils/routePreload'
import {
  DEFAULT_RECOMMENDED_PATHS,
  OPEN_COMMAND_PALETTE_EVENT,
  buildQuickActions,
  filterCommandItems,
  filterQuickActions,
  flattenNavigationCommands,
  normalizeCommandPath,
  openAppearanceSettings,
  parseEntityShortcut,
  toggleWorkspaceTheme,
  useWorkspaceShortcuts,
  type CommandEntry,
  type EntityShortcut,
  type QuickActionCommand,
  type QuickActionId,
} from './commandShortcuts'
import './CommandPalette.css'

interface CommandPaletteProps {
  navigation: NavItem[]
  currentPath: string
  navTheme?: 'light' | 'realDark'
  isShortcutsHome?: boolean
  onNavigate: (path: string) => void
  onToggleTheme?: () => void
  onOpenAppearance?: () => void
}

type RenderRow =
  | { kind: 'entity'; id: string; entity: EntityShortcut }
  | { kind: 'action'; id: string; action: QuickActionCommand }
  | { kind: 'entry'; id: string; entry: CommandEntry; groupKey: string }

interface RenderGroup {
  key: string
  label: string
  rows: RenderRow[]
}

function getRowPreloadPath(row: RenderRow | undefined): string | undefined {
  if (!row) return undefined
  if (row.kind === 'entity') return row.entity.path
  if (row.kind === 'action') return row.action.preloadPath
  return row.entry.path
}

function getQuickActionIcon(id: QuickActionId, navTheme: 'light' | 'realDark', isShortcutsHome: boolean) {
  switch (id) {
    case 'toggle-theme':
      return navTheme === 'realDark' ? <SunOutlined /> : <MoonOutlined />
    case 'open-appearance':
      return <BgColorsOutlined />
    case 'jump-ai-diagnosis':
      return <AlertOutlined />
    case 'switch-home-view':
      return isShortcutsHome ? <DashboardOutlined /> : <AppstoreOutlined />
  }
}

function readDomTheme(): 'light' | 'realDark' {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.dataset.workspaceTheme === 'realDark' ? 'realDark' : 'light'
}

interface OpenState {
  open: boolean
  query: string
  token: number
}

interface CommandPaletteDialogProps extends CommandPaletteProps {
  initialQuery: string
  openToken: number
  onClose: () => void
}

function CommandPaletteDialog({
  navigation,
  currentPath,
  navTheme,
  isShortcutsHome,
  onNavigate,
  onToggleTheme,
  onOpenAppearance,
  initialQuery,
  openToken,
  onClose,
}: CommandPaletteDialogProps) {
  const [query, setQuery] = useState(initialQuery)
  const [activeIndex, setActiveIndex] = useState(0)
  const [domTheme, setDomTheme] = useState<'light' | 'realDark'>(() => readDomTheme())
  const [scrollIndicators, setScrollIndicators] = useState({ top: false, bottom: false })
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const listboxId = useId()
  const inputRef = useRef<InputRef>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const focusRafRef = useRef<number | null>(null)
  const lastTokenRef = useRef(openToken)
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null)
  const keyboardNavRef = useRef(false)
  const { pinnedPaths, recentPaths, togglePin, isPinned } = useWorkspaceShortcuts()

  const setListRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node
    setListEl(node)
  }, [])

  const effectiveNavTheme = navTheme ?? domTheme
  const effectiveShortcutsHome =
    isShortcutsHome ??
    (typeof window !== 'undefined' &&
      window.location.pathname === '/' &&
      new URLSearchParams(window.location.search).get('view') === 'shortcuts')

  useEffect(() => {
    if (navTheme !== undefined) return
    setDomTheme(readDomTheme())
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    const observer = new MutationObserver(() => {
      setDomTheme(readDomTheme())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-workspace-theme'],
    })
    return () => observer.disconnect()
  }, [navTheme])

  const allEntries = useMemo(() => flattenNavigationCommands(navigation), [navigation])
  const quickActions = useMemo(
    () => buildQuickActions({ navTheme: effectiveNavTheme, isShortcutsHome: effectiveShortcutsHome }),
    [effectiveNavTheme, effectiveShortcutsHome],
  )
  const entryByPath = useMemo(() => {
    const map = new Map<string, CommandEntry>()
    for (const entry of allEntries) {
      map.set(entry.path, entry)
    }
    return map
  }, [allEntries])

  const normalizedCurrent = normalizeCommandPath(currentPath)

  const focusInput = useCallback(() => {
    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current)
    }
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null
      inputRef.current?.focus({ cursor: 'end' })
    })
  }, [])

  useEffect(() => {
    focusInput()
  }, [focusInput])

  useEffect(() => {
    if (lastTokenRef.current === openToken) return
    lastTokenRef.current = openToken
    setQuery(initialQuery)
    setActiveIndex(0)
    pointerPosRef.current = null
    keyboardNavRef.current = false
    focusInput()
  }, [focusInput, initialQuery, openToken])

  const groups = useMemo<RenderGroup[]>(() => {
    const trimmed = query.trim()

    if (trimmed) {
      const result: RenderGroup[] = []
      const entity = parseEntityShortcut(trimmed)
      if (entity) {
        result.push({
          key: 'entity',
          label: '快捷直达',
          rows: [{ kind: 'entity', id: `entity:${entity.path}`, entity }],
        })
      }

      const matchedActions = filterQuickActions(quickActions, trimmed)
      if (matchedActions.length > 0) {
        result.push({
          key: 'actions',
          label: '快捷操作',
          rows: matchedActions.map(action => ({
            kind: 'action',
            id: `action:${action.id}`,
            action,
          })),
        })
      }

      const matched = filterCommandItems(allEntries, trimmed)
      if (matched.length > 0) {
        result.push({
          key: 'matches',
          label: `匹配页面 (${matched.length})`,
          rows: matched.map(entry => ({
            kind: 'entry',
            id: `match:${entry.path}`,
            entry,
            groupKey: 'matches',
          })),
        })
      }
      return result
    }

    const result: RenderGroup[] = []
    const shownPaths = new Set<string>()

    const pinnedEntries = pinnedPaths
      .map(path => entryByPath.get(path))
      .filter((entry): entry is CommandEntry => Boolean(entry))

    if (pinnedEntries.length > 0) {
      for (const entry of pinnedEntries) shownPaths.add(entry.path)
      result.push({
        key: 'pinned',
        label: '已固定常用',
        rows: pinnedEntries.map(entry => ({
          kind: 'entry',
          id: `pinned:${entry.path}`,
          entry,
          groupKey: 'pinned',
        })),
      })
    }

    if (quickActions.length > 0) {
      result.push({
        key: 'actions',
        label: '快捷操作',
        rows: quickActions.map(action => ({
          kind: 'action',
          id: `action:${action.id}`,
          action,
        })),
      })
    }

    const recentEntries = recentPaths
      .map(path => entryByPath.get(path))
      .filter((entry): entry is CommandEntry => entry !== undefined && !shownPaths.has(entry.path))
      .slice(0, 5)

    if (recentEntries.length > 0) {
      for (const entry of recentEntries) shownPaths.add(entry.path)
      result.push({
        key: 'recent',
        label: '最近访问',
        rows: recentEntries.map(entry => ({
          kind: 'entry',
          id: `recent:${entry.path}`,
          entry,
          groupKey: 'recent',
        })),
      })
    }

    if (pinnedEntries.length === 0) {
      const recommended = DEFAULT_RECOMMENDED_PATHS
        .map(path => entryByPath.get(path))
        .filter((entry): entry is CommandEntry => entry !== undefined && !shownPaths.has(entry.path))
      if (recommended.length > 0) {
        for (const entry of recommended) shownPaths.add(entry.path)
        result.push({
          key: 'recommended',
          label: '常用推荐',
          rows: recommended.map(entry => ({
            kind: 'entry',
            id: `rec:${entry.path}`,
            entry,
            groupKey: 'recommended',
          })),
        })
      }
    }

    const remaining = allEntries.filter(entry => !shownPaths.has(entry.path))
    if (remaining.length > 0) {
      result.push({
        key: 'all',
        label: '全部模块',
        rows: remaining.map(entry => ({
          kind: 'entry',
          id: `all:${entry.path}`,
          entry,
          groupKey: 'all',
        })),
      })
    }

    return result
  }, [allEntries, entryByPath, pinnedPaths, query, quickActions, recentPaths])

  const flatRows = useMemo(() => groups.flatMap(group => group.rows), [groups])

  useEffect(() => {
    setActiveIndex(prev => {
      if (flatRows.length === 0) return 0
      return prev >= flatRows.length ? 0 : prev
    })
  }, [flatRows.length])

  const updateScrollIndicators = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const top = el.scrollTop > 4
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4
    setScrollIndicators(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
  }, [])

  const scheduleScrollIndicators = useCallback(() => {
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      updateScrollIndicators()
    })
  }, [updateScrollIndicators])

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
      if (focusRafRef.current !== null) {
        window.cancelAnimationFrame(focusRafRef.current)
        focusRafRef.current = null
      }
    }
  }, [])

  // Attach ResizeObserver once while open; never tear down/recreate on query or flatRows changes.
  useEffect(() => {
    if (!listEl) return
    scheduleScrollIndicators()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      scheduleScrollIndicators()
    })
    observer.observe(listEl)
    return () => {
      observer.disconnect()
    }
  }, [listEl, scheduleScrollIndicators])

  useEffect(() => {
    if (!listEl) return
    scheduleScrollIndicators()
  }, [flatRows.length, listEl, query, scheduleScrollIndicators])

  useEffect(() => {
    if (!listEl) return
    const activeEl = listEl.querySelector<HTMLElement>('[data-command-active="true"]')
    activeEl?.scrollIntoView({ block: 'nearest' })
    scheduleScrollIndicators()
  }, [activeIndex, listEl, query, scheduleScrollIndicators])

  // Warm the highlighted route chunk on keyboard navigation and pointer highlight.
  useEffect(() => {
    const targetPath = getRowPreloadPath(flatRows[activeIndex])
    if (targetPath) {
      preloadRoute(targetPath)
    }
  }, [activeIndex, flatRows])

  const selectRow = useCallback(
    (row: RenderRow) => {
      onClose()
      setQuery('')
      if (row.kind === 'entity') {
        onNavigate(row.entity.path)
        return
      }
      if (row.kind === 'action') {
        if (row.action.id === 'toggle-theme') {
          if (onToggleTheme) {
            onToggleTheme()
          } else {
            toggleWorkspaceTheme()
          }
          return
        }
        if (row.action.id === 'open-appearance') {
          const openAppearance = onOpenAppearance ?? openAppearanceSettings
          openAppearance()
          return
        }
        if (row.action.targetPath) {
          onNavigate(row.action.targetPath)
        }
        return
      }
      onNavigate(row.entry.path)
    },
    [onClose, onNavigate, onOpenAppearance, onToggleTheme],
  )

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (flatRows.length > 0) {
        keyboardNavRef.current = true
        setActiveIndex(prev => (prev + 1) % flatRows.length)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (flatRows.length > 0) {
        keyboardNavRef.current = true
        setActiveIndex(prev => (prev - 1 + flatRows.length) % flatRows.length)
      }
      return
    }
    if (event.key === 'Enter') {
      const selected = flatRows[activeIndex]
      if (selected) {
        event.preventDefault()
        selectRow(selected)
      }
    }
  }

  const handleItemMouseMove = (rowIndex: number, event: React.MouseEvent<HTMLDivElement>) => {
    const prev = pointerPosRef.current
    const moved = !prev || prev.x !== event.clientX || prev.y !== event.clientY
    if (!moved) return
    pointerPosRef.current = { x: event.clientX, y: event.clientY }
    if (keyboardNavRef.current) {
      if (!prev) return
      keyboardNavRef.current = false
    }
    setActiveIndex(rowIndex)
  }

  const activeOptionId = flatRows[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined

  let runningIndex = -1

  return (
    <Modal
      open
      onCancel={onClose}
      footer={null}
      closable={false}
      width={620}
      centered={false}
      transitionName=""
      maskTransitionName=""
      rootClassName="command-palette-modal"
      styles={{ body: { padding: 0 } }}
      afterOpenChange={visible => {
        if (visible) focusInput()
      }}
    >
      <div className="command-palette-shell" aria-label="全局快捷命令面板">
        <div className="command-palette-search">
          <SearchOutlined className="command-palette-search-icon" aria-hidden />
          <Input
            ref={inputRef}
            variant="borderless"
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索页面、快捷操作（暗色/外观/诊断），或输入 #PR号 / run ID…"
            allowClear
            role="combobox"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-label="搜索工作台页面、快捷操作或实体 ID"
            className="command-palette-input"
          />
          <button
            type="button"
            className="command-palette-esc"
            onClick={onClose}
            aria-label="关闭命令面板"
          >
            Esc
          </button>
        </div>

        <div
          className="command-palette-list-wrap"
          data-scroll-top={scrollIndicators.top ? 'true' : undefined}
          data-scroll-bottom={scrollIndicators.bottom ? 'true' : undefined}
        >
          <div
            id={listboxId}
            className="command-palette-list"
            ref={setListRef}
            role="listbox"
            onScroll={scheduleScrollIndicators}
          >
          {flatRows.length === 0 ? (
            <div className="command-palette-empty">
              <p className="command-palette-empty-title">未找到匹配「{query.trim()}」的页面或操作</p>
              <p className="command-palette-empty-hint">
                试试搜索 <code>暗色</code>、<code>外观</code>、<code>runner</code>、<code>模型</code>，或直接输入{' '}
                <code>#584</code> / <code>run 1234567890</code>
              </p>
            </div>
          ) : (
            groups.map(group => (
              <div key={group.key} className="command-palette-group">
                <div className="command-palette-group-label">
                  {group.key === 'pinned' && <PushpinOutlined aria-hidden />}
                  {group.key === 'actions' && <ThunderboltOutlined aria-hidden />}
                  {group.key === 'recent' && <HistoryOutlined aria-hidden />}
                  {group.key === 'entity' && <LinkOutlined aria-hidden />}
                  <span>{group.label}</span>
                </div>
                {group.rows.map(row => {
                  runningIndex += 1
                  const rowIndex = runningIndex
                  const isActive = rowIndex === activeIndex
                  const optionId = `${listboxId}-opt-${rowIndex}`

                  if (row.kind === 'entity') {
                    return (
                      <div
                        key={row.id}
                        id={optionId}
                        role="option"
                        aria-selected={isActive}
                        data-command-active={isActive ? 'true' : undefined}
                        className={isActive ? 'command-palette-item is-active' : 'command-palette-item'}
                        onMouseEnter={() => preloadRoute(row.entity.path)}
                        onMouseMove={event => handleItemMouseMove(rowIndex, event)}
                        onClick={() => selectRow(row)}
                      >
                        <span className="command-palette-item-icon is-entity" aria-hidden>
                          <LinkOutlined />
                        </span>
                        <div className="command-palette-item-body">
                          <div className="command-palette-item-title-row">
                            <span className="command-palette-item-title">{row.entity.title}</span>
                            <span className="command-palette-badge">{row.entity.badge}</span>
                          </div>
                          <span className="command-palette-item-trail">{row.entity.subtitle}</span>
                        </div>
                        <span className="command-palette-enter-hint" aria-hidden>
                          <EnterOutlined />
                        </span>
                      </div>
                    )
                  }

                  if (row.kind === 'action') {
                    return (
                      <div
                        key={row.id}
                        id={optionId}
                        role="option"
                        aria-selected={isActive}
                        data-command-active={isActive ? 'true' : undefined}
                        className={isActive ? 'command-palette-item is-active' : 'command-palette-item'}
                        onMouseEnter={() => {
                          if (row.action.preloadPath) preloadRoute(row.action.preloadPath)
                        }}
                        onMouseMove={event => handleItemMouseMove(rowIndex, event)}
                        onClick={() => selectRow(row)}
                      >
                        <span className="command-palette-item-icon is-action" aria-hidden>
                          {getQuickActionIcon(row.action.id, effectiveNavTheme, effectiveShortcutsHome)}
                        </span>
                        <div className="command-palette-item-body">
                          <div className="command-palette-item-title-row">
                            <span className="command-palette-item-title">{row.action.title}</span>
                            <span className="command-palette-action-badge">{row.action.badge}</span>
                          </div>
                          <span className="command-palette-item-trail">{row.action.subtitle}</span>
                        </div>
                        <span className="command-palette-enter-hint" aria-hidden>
                          <EnterOutlined />
                        </span>
                      </div>
                    )
                  }

                  const { entry } = row
                  const pinned = isPinned(entry.path)
                  const isCurrent = entry.path === normalizedCurrent
                  const trailText = entry.trail.length > 1
                    ? entry.trail.slice(0, -1).join(' / ')
                    : entry.sectionName

                  return (
                    <div
                      key={row.id}
                      id={optionId}
                      role="option"
                      aria-selected={isActive}
                      data-command-active={isActive ? 'true' : undefined}
                      className={isActive ? 'command-palette-item is-active' : 'command-palette-item'}
                      onMouseEnter={() => preloadRoute(entry.path)}
                      onMouseMove={event => handleItemMouseMove(rowIndex, event)}
                      onClick={() => selectRow(row)}
                    >
                      <span className="command-palette-item-icon" aria-hidden>
                        {entry.icon}
                      </span>
                      <div className="command-palette-item-body">
                        <div className="command-palette-item-title-row">
                          <span className="command-palette-item-title">{entry.title}</span>
                          {isCurrent && <span className="command-palette-current">当前</span>}
                        </div>
                        <span className="command-palette-item-trail">{trailText}</span>
                      </div>
                      {entry.path !== '/' && (
                        <Tooltip title={pinned ? '取消固定' : '固定到常用入口'}>
                          <button
                            type="button"
                            className={pinned ? 'command-palette-pin is-pinned' : 'command-palette-pin'}
                            aria-label={pinned ? `取消固定 ${entry.title}` : `固定 ${entry.title} 到常用入口`}
                            onClick={event => {
                              event.stopPropagation()
                              togglePin(entry.path)
                            }}
                          >
                            {pinned ? <StarFilled /> : <StarOutlined />}
                          </button>
                        </Tooltip>
                      )}
                      <span className="command-palette-enter-hint" aria-hidden>
                        <EnterOutlined />
                      </span>
                    </div>
                  )
                })}
              </div>
            ))
          )}
          </div>
        </div>

        <div className="command-palette-footer">
          <span className="command-palette-hint-group">
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            <span>切换</span>
            <kbd>Enter</kbd>
            <span>进入</span>
          </span>
          <span className="command-palette-hint-tips">
            支持 <code>#PR号</code> · <code>run ID</code> · <code>job ID</code> · <code>model ID</code>
          </span>
        </div>
      </div>
    </Modal>
  )
}

const CommandPalette = memo(function CommandPalette(props: CommandPaletteProps) {
  const [state, setState] = useState<OpenState>({ open: false, query: '', token: 0 })

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.repeat &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault()
        setState(prev =>
          prev.open
            ? { open: false, query: '', token: prev.token }
            : { open: true, query: '', token: prev.token + 1 },
        )
      }
    }

    const handleCustomOpen = (event: Event) => {
      const customEvent = event as CustomEvent<{ query?: string }>
      const nextQuery = customEvent.detail?.query ?? ''
      setState(prev => ({
        open: true,
        query: nextQuery,
        token: prev.token + 1,
      }))
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleCustomOpen)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleCustomOpen)
    }
  }, [])

  const handleClose = useCallback(() => {
    setState(prev => (prev.open ? { open: false, query: '', token: prev.token } : prev))
  }, [])

  if (!state.open) {
    return null
  }

  return (
    <CommandPaletteDialog
      {...props}
      initialQuery={state.query}
      openToken={state.token}
      onClose={handleClose}
    />
  )
})

export default CommandPalette
