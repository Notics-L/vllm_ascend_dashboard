import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import type { ModelLatestResult, WorkflowLatestResult } from '../services/dashboard'
import Dashboard from './Dashboard'

function renderOverview(workflows: WorkflowLatestResult[], models: ModelLatestResult[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['workflow-latest-results'], workflows)
  client.setQueryData(['models-latest-results'], models)
  client.setQueryData(['system-status'], {
    database: { connected: true }, scheduler: { running: false },
    timestamp: '2026-12-20T04:00:00Z',
  })
  const date = dayjs().subtract(1, 'day').format('YYYY-MM-DD')
  for (const project of ['ascend', 'vllm']) {
    client.setQueryData(['daily-data', project, date], {
      counts: { prs: 9, issues: 8, commits: 17 }, has_data: true,
    })
  }
  try {
    return renderToStaticMarkup(
      <MemoryRouter><QueryClientProvider client={client}><Dashboard /></QueryClientProvider></MemoryRouter>,
    )
  } finally {
    client.clear()
  }
}

it('shows the operational dashboard at /, without treating missing results as success or failure', () => {
  const html = renderOverview([{ workflow_name: 'Nightly-A3', hardware: 'A3', latest_run: null }])
  expect(html).toContain('社区运营总览')
  expect(html).toContain('href="/?view=shortcuts"')
  expect(html).not.toContain('全部模块速览')
  expect(html).toContain('已启用 1 个 Workflow')
  expect(html).toContain('暂无运行记录')
  expect(html).toContain('暂无模型数据')
  expect(html).not.toContain('0%')
  expect(html).not.toContain('暂无失败或阻塞')
  expect(html).not.toContain('href="/ci/runs/')
  expect(html).not.toContain('核心服务正常')
})

it('distinguishes configured models without reports from failed validations', () => {
  const html = renderOverview([], [{
    model_id: 7, model_name: 'Unverified', series: null, report_id: null, status: null,
    accuracy: null, throughput: null, first_token_latency: null, created_at: null, github_html_url: null,
  }])
  expect(html).toContain('已配置 1 个模型，暂无报告')
  expect(html).toContain('href="/models/7"')
  expect(html).not.toContain('最新验证成功的模型')
})

it('restores the summary, individual runs, model reports and both community projects', () => {
  const html = renderOverview(['success', 'timed_out', null, 'cancelled'].map((conclusion, i) => ({
    workflow_name: 'Nightly-' + i, hardware: 'A3',
    latest_run: {
      run_id: 100 + i, conclusion, status: conclusion ? 'completed' : 'in_progress',
      started_at: '2026-12-20T04:00:00Z', duration_seconds: 125,
      github_html_url: 'https://github.com/example/repo/actions/runs/' + (100 + i),
    },
  })), [{
    model_id: 42, model_name: 'Model A', series: 'A', report_id: 7, status: 'success',
    accuracy: 0.9525, throughput: 0, first_token_latency: 41, created_at: null, github_html_url: null,
  }])
  expect(html).toContain('25%')
  expect(html).toContain('1 个交付风险需要处理')
  expect(html).toContain('进行中')
  expect(html).toContain('12-20 12:00')
  expect(html).toContain('95.25%')
  expect(html).toContain('0.00 tok/s')
  expect(html).toContain('41.00 ms')
  for (const path of ['/ci/runs/101', '/ci/daily-report', '/models/42', '/github-activity/ascend', '/github-activity/vllm']) {
    expect(html).toContain('href="' + path + '"')
  }
  expect(html).toContain('共 4 项')
  expect(html).toContain('通过 1')
  expect(html).toContain('异常 1')
  expect(html).toContain('共 1 个')
  expect(html).toContain('快捷工作台')
  expect(html).toContain('ws-page-header')
  expect(html).toContain('ws-kpi-band')
  expect(html).not.toContain('快速搜索')
  expect(html).not.toContain('Ctrl K')
})
