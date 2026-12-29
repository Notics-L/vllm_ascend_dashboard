import { isAxiosError } from 'axios'
import { bugfix, type Edits, type Ticket } from '../../services/main2mainBugfix'

// One queue per ticket, shared across pagination. Never silently rebase on someone else's edit.
export class RowEdits {
  private listeners = new Set<() => void>()
  private version = 0
  private revision?: number
  private pending: Edits = {}
  private failed: Edits = {}
  private active = false
  draft: Edits = {}
  error = ''
  conflict = false
  saved?: Ticket

  constructor(
    readonly id: number,
    private refresh: () => void,
    private prNumber?: string | null
  ) {}
  get label() {
    return this.prNumber ? '#' + this.prNumber : '记录 ' + this.id
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.version
  private notify() {
    this.version++
    this.listeners.forEach((fn) => fn())
  }
  current(row: Ticket) {
    return this.saved && this.saved.revision > row.revision ? this.saved : row
  }
  get busy() {
    return this.active
  }
  get dirty() {
    return Object.keys(this.draft).length > 0
  }
  retry() {
    const retry = { ...this.failed }
    for (const key of Object.keys(retry) as (keyof Edits)[]) {
      retry[key] = this.draft[key] ?? retry[key]
    }
    return this.submit(retry)
  }
  stage(row: Ticket, changes: Edits) {
    this.revision ??= this.current(row).revision
    Object.assign(this.draft, changes)
    this.notify()
  }
  discard() {
    if (this.active) return
    this.draft = {}
    this.pending = {}
    this.failed = {}
    this.revision = undefined
    this.error = ''
    this.conflict = false
    this.notify()
    this.refresh()
  }
  async submit(fields: Edits) {
    if (this.conflict || this.revision === undefined) return
    Object.assign(this.pending, fields)
    if (this.active) return
    this.active = true
    this.notify()
    try {
      while (Object.keys(this.pending).length) {
        const changes = this.pending
        this.pending = {}
        Object.assign(this.failed, changes)
        this.saved = await bugfix.save(this.id, this.revision, changes)
        this.revision = this.saved.revision
        for (const key of Object.keys(changes) as (keyof Edits)[]) {
          delete this.failed[key]
          if (this.draft[key] === changes[key] && !(key in this.pending)) delete this.draft[key]
        }
        if (!Object.keys(this.failed).length) this.error = ''
        this.notify()
      }
      if (!this.dirty) this.revision = undefined
    } catch (error) {
      this.failed = { ...this.failed, ...this.pending }
      this.pending = {}
      const response = isAxiosError(error) ? error.response : undefined
      this.conflict = response?.status === 409
      const detail = response?.data?.detail
      this.error = typeof detail === 'string' ? detail : '保存失败，草稿已保留'
    } finally {
      this.active = false
      this.notify()
      this.refresh()
    }
  }
}
