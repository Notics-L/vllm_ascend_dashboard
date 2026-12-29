import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bugfix, type Ticket } from '../../services/main2mainBugfix'
import { RowEdits } from './edits'

vi.mock('../../services/main2mainBugfix', () => ({ bugfix: { save: vi.fn() } }))
const save = vi.mocked(bugfix.save)
const row = { id: 3, revision: 1, owner: 'A' } as Ticket
beforeEach(() => save.mockReset())

describe('Bugfix inline saves', () => {
  it('queues field edits and uses the last accepted revision', async () => {
    const edit = new RowEdits(3, vi.fn())
    save
      .mockResolvedValueOnce({ ...row, revision: 2, owner: 'B' })
      .mockResolvedValueOnce({ ...row, revision: 3, owner: 'C' })
    edit.stage(row, { owner: 'B' })
    const result = edit.submit({ owner: 'B' })
    edit.stage(row, { owner: 'C' })
    void edit.submit({ owner: 'C' })
    expect(save).toHaveBeenCalledTimes(1)
    await result
    expect(save.mock.calls).toEqual([
      [3, 1, { owner: 'B' }],
      [3, 2, { owner: 'C' }],
    ])
    expect(edit.current(row).owner).toBe('C')
    expect(edit.dirty).toBe(false)
  })

  it('keeps an explicit clear during a refetch and never replays a conflict', async () => {
    const edit = new RowEdits(3, vi.fn())
    edit.stage(row, { owner: '' })
    edit.stage({ ...row, revision: 5 }, { status: '静态闭环' })
    save.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { detail: '冲突' } } })
    await edit.submit({ owner: '' })
    expect(save).toHaveBeenCalledWith(3, 1, { owner: '' })
    expect(edit.conflict).toBe(true)
    expect(edit.draft).toEqual({ owner: '', status: '静态闭环' })
    await edit.retry()
    expect(save).toHaveBeenCalledTimes(1)
    edit.discard()
    expect(edit.dirty).toBe(false)
  })

  it('retries only failed edits without submitting an unconfirmed closure', async () => {
    const edit = new RowEdits(3, vi.fn())
    edit.stage(row, { closure_pr: '45', owner: 'B' })
    save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...row, revision: 2 })
    await edit.submit({ owner: 'B' })
    expect(edit.error).toBeTruthy()
    await edit.retry()
    expect(save).toHaveBeenLastCalledWith(3, 1, { owner: 'B' })
    expect(edit.draft).toEqual({ closure_pr: '45' })
    expect(edit.error).toBe('')
  })

  it('preserves a newer unsaved value while an earlier request completes', async () => {
    const edit = new RowEdits(3, vi.fn())
    edit.stage(row, { closure_pr: '45', archive_scenario: 'one' })
    save.mockResolvedValueOnce({ ...row, revision: 2 })
    const saved = edit.submit({ ...edit.draft })
    edit.stage(row, { archive_scenario: 'two' })
    await saved
    expect(edit.draft).toEqual({ archive_scenario: 'two' })
    expect(edit.current({ ...row, revision: 4 }).revision).toBe(4)
  })
})
