import { Button, Popconfirm, Tag, message } from 'antd'
import { isAxiosError } from 'axios'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { useRerunDailyWorkflow } from '../../../hooks/useDailyPipeline'
import type { CollectedWorkflowRun } from '../../../types/dailyPipeline'
import { executionResult } from './collectionDisplay'

export default function CollectionWorkflowRuns({ runId, runs }: { runId: string; runs: CollectedWorkflowRun[] }) {
  const { data: user } = useCurrentUser()
  const rerun = useRerunDailyWorkflow()
  const canManage = user?.role === 'admin' || user?.role === 'super_admin'

  const submit = async (sourceRunId: string) => {
    try {
      const result = await rerun.mutateAsync({ runId, sourceRunId })
      if (result.collectionQueued) void message.success('GitHub 已受理重跑，结果将更新到本次采集记录')
      else void message.warning('GitHub 已受理重跑，采集服务暂未响应，请稍后重新采集')
    } catch (error) {
      const detail = isAxiosError<{ detail?: string }>(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : '重跑失败，请稍后重试')
    }
  }

  return <section className="daily-workflows" aria-label="本次流水线">
    <h3 className="daily-collection-execution-title">本次流水线</h3>
    <ul className="daily-workflow-list">
      {runs.map((run) => <li key={run.runId}>
        <span>{run.workflow}</span>
        {run.rerunPending ? <Tag color="processing">等待重跑结果</Tag> : executionResult(run.result)}
        {canManage && run.canRerun && !run.rerunPending && <Popconfirm
          title={run.workflow}
          description="重跑全部失败任务和依赖它们的后续任务？"
          classNames={{ root: 'daily-cases-actions' }}
          styles={{ root: { maxWidth: 'min(320px, calc(100vw - 24px))', overflowWrap: 'anywhere' } }}
          disabled={rerun.isPending} okText="重跑" cancelText="取消" onConfirm={() => submit(run.runId)}>
          <Button type="link" size="small" className="daily-collection-link" disabled={rerun.isPending}
            loading={rerun.isPending && rerun.variables?.sourceRunId === run.runId}>重跑失败任务</Button>
        </Popconfirm>}
      </li>)}
    </ul>
  </section>
}
