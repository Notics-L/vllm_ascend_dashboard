import { Button, Descriptions, Form, Input, Radio, Select, Switch, Typography, message } from 'antd'
import { CheckOutlined } from '@ant-design/icons'
import { isAxiosError } from 'axios'
import { useState } from 'react'
import { useCurrentUser } from '../../../hooks/useCurrentUser'
import { useDailyVersionFlowMutations } from '../../../hooks/useDailyPipeline'
import type { DailyVersionFlow, DailyVersionFlowInput } from '../../../types/dailyPipeline'

export default function VersionCompatibilityFlow({ flow, allowManual }: {
  flow: DailyVersionFlow
  allowManual: boolean
}) {
  const { data: user } = useCurrentUser()
  const { update } = useDailyVersionFlowMutations()
  const [enabled, setEnabled] = useState(false)
  const [mode, setMode] = useState<'external_recovered' | 'track_pr'>('track_pr')
  const [buildMode, setBuildMode] = useState<'track_build' | 'complete_build'>('track_build')
  const registeringBuild = flow.status === 'waiting_build' || flow.status === 'build_failed'
  const buildStage = registeringBuild || flow.status === 'building'
  const buildAction = flow.status === 'building' ? 'complete_build' : buildMode
  const registeringResolution = flow.status === 'waiting_resolution' || flow.status === 'waiting_pr'
  const canEdit = allowManual && flow.canEdit && (user?.role === 'admin' || user?.role === 'super_admin')
  const references = flow.resolution.references
  const submit = async (values: Omit<DailyVersionFlowInput, 'action'>) => {
    const action = buildStage ? buildAction : flow.status === 'waiting_pr' ? 'track_pr' : mode
    try {
      await update.mutateAsync({
        failureId: flow.failureId,
        values: action === 'complete_build' ? { action } : { ...values, action },
      })
      setEnabled(false)
      void message.success(action === 'complete_build' ? '已确认镜像构建完成' : action === 'track_build' ? '已登记构建链接' : '已保存配套处理进展')
    } catch (error) {
      const detail = isAxiosError(error) ? error.response?.data?.detail : null
      void message.error(typeof detail === 'string' ? detail : '配套进展提交失败，请稍后重试')
    }
  }
  return <div className="daily-processing-version-section">
    <Typography.Text className="daily-failure-section-title">
      {flow.memberCount > 1 ? `版本配套流程（${flow.memberCount} 条用例共用）` : '版本配套流程'}
    </Typography.Text>
    <Descriptions size="small" column={1} items={[
      ...(references?.repair ? [{ key: 'repair', label: '修复 PR', children: <a href={references.repair.pr_url} target="_blank" rel="noopener noreferrer">#{references.repair.pr_number}</a> }] : []),
      ...(references?.revert ? [{ key: 'revert', label: '回退 PR', children: <a href={references.revert.pr_url} target="_blank" rel="noopener noreferrer">#{references.revert.pr_number}</a> }] : []),
      ...(flow.resolution.note ? [{ key: 'resolution-note', label: '恢复说明', children: flow.resolution.note }] : []),
      ...(flow.triggerUrl && buildStage ? [{ key: 'trigger', label: '构建入口', children: <a href={flow.triggerUrl} target="_blank" rel="noopener noreferrer">打开镜像构建工作流</a> }] : []),
      ...(flow.build.url ? [{ key: 'build', label: '跟踪链接', children: <a href={flow.build.url} target="_blank" rel="noopener noreferrer">Run #{flow.build.run_id}</a> }] : []),
      ...(flow.build.confirmed_by ? [{ key: 'confirmed-by', label: '完成人', children: flow.build.confirmed_by }] : []),
    ]} />
    {canEdit && (buildStage || registeringResolution) && <div className="daily-processing-manual-action">
      <div className={'daily-processing-manual-toggle' + (enabled ? ' is-open' : '')}>
        <label htmlFor={`daily-version-${flow.failureId}`}>人工处理：</label>
        <Switch id={`daily-version-${flow.failureId}`} aria-label="人工处理" size="small" checked={enabled} onChange={setEnabled} disabled={update.isPending} />
      </div>
      {enabled && <Form layout="vertical" size="small" onFinish={submit} disabled={update.isPending}
        initialValues={{ repair_url: references?.repair?.pr_url, revert_url: references?.revert?.pr_url }}>
        {buildStage ? <>
          {registeringBuild && <Form.Item label="处理方式">
            <Radio.Group value={buildAction} onChange={(event) => setBuildMode(event.target.value)} options={[
              { value: 'track_build', label: '登记链接并跟踪' },
              { value: 'complete_build', label: '处理完成' },
            ]} />
          </Form.Item>}
          {buildAction === 'track_build' && <Form.Item name="build_url" label="实际构建 Run 链接" preserve={false}
            rules={[{ required: true, whitespace: true, message: '请填写要跟踪的构建 Run 链接' }]}>
            <Input placeholder="https://github.com/组织/仓库/actions/runs/…" />
          </Form.Item>}
          {buildAction === 'complete_build' && flow.memberCount > 1 &&
            <p>确认后，此流程中仍在处理的共用用例将一并标记为已解决。</p>}
        </> : <>
          {flow.status === 'waiting_resolution' && <Form.Item label="恢复方式">
            <Select value={mode} onChange={setMode} options={[
              { value: 'track_pr', label: '跟踪修复或回退 PR' },
              { value: 'external_recovered', label: '确认外部配套已恢复' },
            ]} />
          </Form.Item>}
          {mode === 'external_recovered' && flow.status === 'waiting_resolution'
            ? <Form.Item name="message" label="恢复说明（选填）" preserve={false}>
              <Input.TextArea rows={3} maxLength={10000} />
            </Form.Item>
            : <>
              <Form.Item name="repair_url" label="修复 PR 链接" preserve={false}><Input /></Form.Item>
              <Form.Item name="revert_url" label="回退 PR 链接" preserve={false}><Input /></Form.Item>
            </>}
        </>}
        <div className="daily-cases-actions">
          <Button type="primary" htmlType="submit" icon={<CheckOutlined />} loading={update.isPending}>
            {buildStage && buildAction === 'complete_build' ? '确认处理完成' : '提交'}
          </Button>
        </div>
      </Form>}
    </div>}
  </div>
}
