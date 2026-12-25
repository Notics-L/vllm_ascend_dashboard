import { describe, expect, it } from 'vitest'
import {
  WORKFLOW_STATUS_CATEGORY_LABELS,
  getWorkflowStatusCategoryLabel,
} from './ci'

describe('WorkflowStatusCategory hardcoded UI label conversion', () => {
  it('maps internal backend category "scheduled" to display label "Nightly"', () => {
    expect(WORKFLOW_STATUS_CATEGORY_LABELS.scheduled).toBe('Nightly')
    expect(getWorkflowStatusCategoryLabel('scheduled')).toBe('Nightly')
  })

  it('preserves all other workflow categories and unknown fallbacks unchanged', () => {
    expect(getWorkflowStatusCategoryLabel('PR')).toBe('PR')
    expect(getWorkflowStatusCategoryLabel('Daily')).toBe('Daily')
    expect(getWorkflowStatusCategoryLabel('Weekly')).toBe('Weekly')
    expect(getWorkflowStatusCategoryLabel('Image')).toBe('Image')
    expect(getWorkflowStatusCategoryLabel('Other')).toBe('Other')
    expect(getWorkflowStatusCategoryLabel('Custom')).toBe('Custom')
  })
})
