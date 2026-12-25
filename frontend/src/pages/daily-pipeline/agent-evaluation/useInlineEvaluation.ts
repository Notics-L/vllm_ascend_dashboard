import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { message } from 'antd'
import { isAxiosError } from 'axios'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { saveEvaluation, type AdviceTurn, type Evaluation, type EvaluationSection, type getAnalysisPage } from '../../../services/dailyAnalysis'

type Draft = Pick<Evaluation, 'classification' | 'localization' | 'reason'>
type Page = Awaited<ReturnType<typeof getAnalysisPage>>
const analysesKey = ['daily-pipeline', 'agent-evaluation', 'analyses']
const adviceKey = ['daily-pipeline', 'failure-advice']
export type Evaluatable = Pick<AdviceTurn, 'id' | 'review' | 'analysis'>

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
  const { data: user } = useCurrentUser()
  const editable = user?.role === 'admin' || user?.role === 'super_admin'
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftsRef = useRef<Record<string, Draft>>({})
  const pending = useRef(new Map<string, Promise<Evaluation | null>>())
  const lastSaved = useRef(new Map<string, Evaluation | null>())
  const channel = useRef<BroadcastChannel | null>(null)

  const refreshSection = useCallback((section: EvaluationSection) => {
    void client.invalidateQueries({ queryKey: ['daily-pipeline', 'agent-evaluation', section] })
    if (section === 'analyses') void client.invalidateQueries({ queryKey: adviceKey })
  }, [client])

  function notifyDeletion(section: EvaluationSection) {
    refreshSection(section)
    channel.current?.postMessage({ deletedFrom: section })
  }

  // The progress link opens another tab. Never broadcast evaluation contents.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const updates = new BroadcastChannel('daily-agent-evaluation')
    channel.current = updates
    updates.onmessage = ({ data: id }) => {
      if (id?.deletedFrom === 'analyses' || id?.deletedFrom === 'interceptions') {
        refreshSection(id.deletedFrom)
        return
      }
      if (typeof id !== 'string') return
      void client.invalidateQueries({ queryKey: analysesKey })
      void client.invalidateQueries({ queryKey: adviceKey, predicate: query =>
        (query.state.data as AdviceTurn[] | undefined)?.some(turn => turn.id === id) ?? false })
    }
    return () => { updates.close(); channel.current = null }
  }, [client, refreshSection])

  function update(row: Evaluatable, change: Partial<Draft>) {
    const { id, review } = row
    const current = draftsRef.current[id] ?? review
    const draft = {
      classification: current?.classification ?? null, localization: current?.localization ?? null,
      reason: current?.reason ?? '', ...change,
    }
    draftsRef.current = { ...draftsRef.current, [id]: draft }
    setDrafts(draftsRef.current)

    // Keep rapid edits to one row in order, recovering cleanly if an earlier write fails.
    const previous = pending.current.get(id) ?? Promise.resolve(review)
    const request = previous
      .catch(() => lastSaved.current.get(id) ?? review)
      .then(last => saveEvaluation(id, draft, last?.updatedAt))
    pending.current.set(id, request)
    void request.then(saved => {
      lastSaved.current.set(id, saved)
      client.setQueriesData<Page>({ queryKey: analysesKey }, page => updatePage(page, id, saved))
      client.setQueriesData<AdviceTurn[]>({ queryKey: adviceKey }, turns =>
        turns?.map(turn => turn.id === id ? { ...turn, review: saved } : turn))
      if (pending.current.get(id) === request) channel.current?.postMessage(id)
    }, error => {
      if (pending.current.get(id) !== request) return
      const detail = isAxiosError(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : '评价保存失败，请稍后重试')
      void client.invalidateQueries({ queryKey: analysesKey })
      void client.invalidateQueries({ queryKey: adviceKey })
    }).finally(() => {
      if (pending.current.get(id) !== request) return
      pending.current.delete(id)
      lastSaved.current.delete(id)
      const next = { ...draftsRef.current }
      delete next[id]
      draftsRef.current = next
      setDrafts(next)
    })
  }

  return { drafts, update, editable, notifyDeletion }
}
