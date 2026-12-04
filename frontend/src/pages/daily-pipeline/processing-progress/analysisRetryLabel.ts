import type { AdviceTurn } from '../../../services/dailyAnalysis'

export function retryLabel(event: AdviceTurn['events'][number]) {
  return event.retry != null ? `模型重试（${event.retry}${event.maxRetries ? '/' + event.maxRetries : ''}）` : '模型重试'
}
