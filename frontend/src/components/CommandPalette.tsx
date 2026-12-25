import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Input, Modal, Tooltip, type InputRef } from 'antd'
import {
  EnterOutlined,
  HistoryOutlined,
  LinkOutlined,
  PushpinOutlined,
  SearchOutlined,
  StarFilled,
  StarOutlined,
} from '@ant-design/icons'
import type { NavItem } from './navigation'
import {
  DEFAULT_RECOMMENDED_PATHS,
  OPEN_COMMAND_PALETTE_EVENT,
  filterCommandItems,
  flattenNavigationCommands,
  normalizeCommandPath,
  parseEntityShortcut,
  useWorkspaceShortcuts,
  type CommandEntry,
  type EntityShortcut,
} from './commandShortcuts'
import './CommandPalette.css'

interface CommandPaletteProps {
  navigation: NavItem[]
  currentPath: string
  onNavigate: (path: string) => void
}

type RenderRow =
  | { kind: 'entity'; id: string; entity: EntityShortcut }
  | { kind: 'entry'; id: string; entry: CommandEntry; groupKey: string }

interface RenderGroup {
  key: string
  label: string
  rows: RenderRow[]
}

function CommandPalette({ navigation, currentPath, onNavigate }: CommandPaletteProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<InputRef>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null)
  const keyboardNavRef = useRef(false)
  const { pinnedPaths, recentPaths, togglePin, isPinned } = useWorkspaceShortcuts()

  const allEntries = useMemo(() => flattenNavigationCommands(navigation), [navigation])
  const entryByPath = useMemo(() => {
    const map = new Map<string, CommandEntry>()
    for (const entry of allEntries) {
      map.set(entry.path, entry)
    }
    return map
  }, [allEntries])

  const normalizedCurrent = normalizeCommandPath(currentPath)

  const focusInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ cursor: 'end' })
    })
  }, [])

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
        setOpen(prev => {
          const next = !prev
          if (next) {
            setQuery('')
            setActiveIndex(0)
            pointerPosRef.current = null
            keyboardNavRef.current = false
          }
          return next
        })
      }
    }

    const handleCustomOpen = (event: Event) => {
      const customEvent = event as CustomEvent<{ query?: string }>
      setQuery(customEvent.detail?.query ?? '')
      setActiveIndex(0)
      pointerPosRef.current = null
      keyboardNavRef.current = false
      setOpen(true)
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleCustomOpen)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleCustomOpen)
    }
  }, [])

  useEffect(() => {
    if (open) focusInput()
  }, [open, focusInput])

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
  }, [allEntries, entryByPath, pinnedPaths, query, recentPaths])

  const flatRows = useMemo(() => groups.flatMap(group => group.rows), [groups])

  useEffect(() => {
    setActiveIndex(prev => {
      if (flatRows.length === 0) return 0
      return prev >= flatRows.length ? 0 : prev
    })
  }, [flatRows.length])

  useEffect(() => {
    if (!open || !listRef.current) return
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-command-active="true"]')
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open, query])

  const selectRow = useCallback(
    (row: RenderRow) => {
      const targetPath = row.kind === 'entity' ? row.entity.path : row.entry.path
      setOpen(false)
      setQuery('')
      onNavigate(targetPath)
    },
    [onNavigate],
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

  let runningIndex = -1

  return (
    <Modal
      open={open}
      onCancel={() => setOpen(false)}
      footer={null}
      closable={false}
      width={620}
      centered={false}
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
            placeholder="搜索页面、英文简称，或输入 #PR号 / run ID 直达…"
            allowClear
            aria-label="搜索工作台页面或实体 ID"
            className="command-palette-input"
          />
          <button
            type="button"
            className="command-palette-esc"
            onClick={() => setOpen(false)}
            aria-label="关闭命令面板"
          >
            Esc
          </button>
        </div>

        <div className="command-palette-list" ref={listRef} role="listbox">
          {flatRows.length === 0 ? (
            <div className="command-palette-empty">
              <p className="command-palette-empty-title">未找到匹配「{query.trim()}」的页面</p>
              <p className="command-palette-empty-hint">
                试试搜索 <code>runner</code>、<code>模型</code>、<code>失败</code>，或直接输入{' '}
                <code>#584</code> / <code>run 1234567890</code>
              </p>
            </div>
          ) : (
            groups.map(group => (
              <div key={group.key} className="command-palette-group">
                <div className="command-palette-group-label">
                  {group.key === 'pinned' && <PushpinOutlined aria-hidden />}
                  {group.key === 'recent' && <HistoryOutlined aria-hidden />}
                  {group.key === 'entity' && <LinkOutlined aria-hidden />}
                  <span>{group.label}</span>
                </div>
                {group.rows.map(row => {
                  runningIndex += 1
                  const rowIndex = runningIndex
                  const isActive = rowIndex === activeIndex

                  if (row.kind === 'entity') {
                    return (
                      <div
                        key={row.id}
                        role="option"
                        aria-selected={isActive}
                        data-command-active={isActive ? 'true' : undefined}
                        className={isActive ? 'command-palette-item is-active' : 'command-palette-item'}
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

                  const { entry } = row
                  const pinned = isPinned(entry.path)
                  const isCurrent = entry.path === normalizedCurrent
                  const trailText = entry.trail.length > 1
                    ? entry.trail.slice(0, -1).join(' / ')
                    : entry.sectionName

                  return (
                    <div
                      key={row.id}
                      role="option"
                      aria-selected={isActive}
                      data-command-active={isActive ? 'true' : undefined}
                      className={isActive ? 'command-palette-item is-active' : 'command-palette-item'}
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

export default CommandPalette
