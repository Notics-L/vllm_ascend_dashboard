import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { message } from 'antd'
import { isAxiosError } from 'axios'
import { saveEvaluation, type AnalysisRow, type Evaluation, type getAnalysisPage } from '../../../services/dailyAnalysis'

type Draft = Pick<Evaluation, 'classification' | 'localization' | 'reason'>
type Page = Awaited<ReturnType<typeof getAnalysisPage>>
const analysesKey = ['daily-pipeline', 'agent-evaluation', 'analyses']

function updatePage(page: Page | undefined, id: string, review: Evaluation | null) {
  const row = page?.items.find(item => item.id === id)
  if (!page || !row) return page
  const score = (key: 'classification' | 'localization') => {
    const before = row?.review?.[key]
    const after = review?.[key]
    return {
      rated: page[key].rated + Number(!!after) - Number(!!before),
      bingo: page[key].bingo + Number(after === 'bingo') - Number(before === 'bingo'),
    }
  }
  return {
    ...page, classification: score('classification'), localization: score('localization'),
    items: page.items.map(item => item.id === id ? { ...item, review } : item),
  }
}

export function useInlineEvaluation() {
  const client = useQueryClient()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const pending = useRef(new Map<string, Promise<Evaluation | null>>())

  function update(row: AnalysisRow, change: Partial<Draft>) {
    const { id, review } = row
    const current = drafts[id] ?? review
    const draft = {
      classification: current?.classification ?? null, localization: current?.localization ?? null,
      reason: current?.reason ?? '', ...change,
    }
    setDrafts(previous => ({ ...previous, [id]: draft }))

    // Keep rapid edits to one row in order, using the server version from the preceding write.
    const previous = pending.current.get(id) ?? Promise.resolve(review)
    const request = previous.then(last => saveEvaluation(id, draft, last?.updatedAt))
    pending.current.set(id, request)
    void request.then(saved => {
      client.setQueriesData<Page>({ queryKey: analysesKey }, page => updatePage(page, id, saved))
    }, error => {
      if (pending.current.get(id) !== request) return
      const detail = isAxiosError(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : '评价保存失败，请稍后重试')
      void client.invalidateQueries({ queryKey: analysesKey })
    }).finally(() => {
      if (pending.current.get(id) !== request) return
      pending.current.delete(id)
      setDrafts(previous => {
        const next = { ...previous }
        delete next[id]
        return next
      })
    })
  }

  return { drafts, update }
}
