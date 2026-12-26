import { describe, expect, it } from 'vitest'
import { formatWorkflowActionDetail, getQuickActionLoadError, getWorkflowActionError } from './workflowActions'

describe('getQuickActionLoadError', () => {
  it('explains a legacy route parsing quick as a function ID only on the shortcut list', () => {
    const detail = [{ loc: ['path', 'function_id'], type: 'int_parsing', msg: 'Expected integer' }]
    const error = { isAxiosError: true, response: { status: 422, data: { detail } } }
    expect(getQuickActionLoadError(error)).toContain('检查后端版本')
    expect(getWorkflowActionError(error)).toBe('path.function_id: Expected integer')
  })

  it('preserves unrelated validation errors', () => {
    const detail = [{ loc: ['body', 'function_id'], type: 'int_parsing', msg: 'Expected integer' }]
    expect(getQuickActionLoadError({ isAxiosError: true, response: { status: 422, data: { detail } } }))
      .toBe('body.function_id: Expected integer')
  })
})

describe('formatWorkflowActionDetail', () => {
  it('formats FastAPI validation error arrays as text', () => {
    expect(
      formatWorkflowActionDetail([
        { loc: ['body', 'ref'], msg: 'Field required', type: 'missing' },
        {
          loc: ['body', 'cron_expression'],
          msg: 'Invalid cron',
          type: 'value_error',
        },
      ]),
    ).toBe('body.ref: Field required\nbody.cron_expression: Invalid cron')
  })

  it('keeps strings and serializes object details', () => {
    expect(formatWorkflowActionDetail('plain error')).toBe('plain error')
    expect(formatWorkflowActionDetail({ message: 'failed' })).toBe(
      '{"message":"failed"}',
    )
  })
})
