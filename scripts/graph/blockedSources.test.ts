import { describe, expect, it, vi } from 'vitest'
import { blockedHosts, reviewBlockedSources } from './blockedSources.mjs'

const repo = 'alexandrehebert/soundlines'
const copilot = { type: 'Bot', login: 'Copilot' }
const heading = 'I tried to connect to the following addresses, but was blocked by firewall rules:'

function prWarning(...lines: string[]) {
  return ['[!WARNING]', '<details>', `#### ${heading}`, '', ...lines, '', 'If you need access:', '</details>']
    .map((line) => `> ${line}`).join('\n')
}

describe('Copilot source review', () => {
  it('extracts only normalized hostnames from a GitHub PR warning', () => {
    const body = prWarning(
      '- `https://Research.example/path?token=secret#section`',
      '  - Triggering command: `curl https://unrelated.example` (http block)',
      '- `research.example.`',
      '- `https://user:pass@credentials.example/path`',
      '- `127.0.0.1`',
      '- `file:///etc/hosts`',
      '- `http://another.example:8080/path`',
    ) + '\n> - `after-warning.example`'
    expect([...blockedHosts(body)]).toEqual(['research.example', 'another.example'])
    expect(blockedHosts('The publisher responded with a 403.').size).toBe(0)
    expect(blockedHosts(`${heading}\n- \`outside-warning.example\``).size).toBe(0)
  })

  it('extracts blocked sites from timestamped Actions logs', () => {
    const log = [`⚠️ Warning: ${heading}`, '- `archive.example`', '  - Triggering Command: example', '', '##[endgroup]']
      .map((line) => `2026-12-10T13:23:00.0000000Z ${line}`).join('\n')
    expect([...blockedHosts(log, { log: true })]).toEqual(['archive.example'])
  })

  it('records each new host once across PRs, comments and logs and honors closed decisions', async () => {
    const run = {
      id: 42,
      path: 'dynamic/copilot-swe-agent/copilot',
      status: 'completed',
      head_branch: 'copilot/graph',
      head_repository: { full_name: repo },
    }
    const pr = {
      number: 12,
      head: { repo: { full_name: repo } },
      body: prWarning('- `research.example`', '- `reviewed.example`'),
    }
    const responses: Record<string, unknown> = {
      'actions/runs/42': run,
      'pulls?state=all&head=alexandrehebert%3Acopilot%2Fgraph&per_page=100&page=1': [pr],
      'issues/12/timeline?per_page=100&page=1': [
        { event: 'connected', actor: copilot, subject: { number: 11, repository: { full_name: repo } } },
      ],
      'issues/11': { labels: [{ name: 'graph:agent-started' }] },
      'issues/12/comments?per_page=100&page=1': [
        { id: 25, user: { type: 'User', login: 'reviewer' }, body: prWarning('- `ignored.example`') },
        { id: 26, user: copilot, body: prWarning('- `journals.example`', '- `research.example`') },
      ],
      'actions/runs/42/jobs?per_page=100&page=1': { jobs: [{ id: 33, name: 'copilot' }] },
      'actions/jobs/33/logs': `⚠️ Warning: ${heading}\n- \`archive.example\`\n- \`research.example\``,
      'labels/graph%3Ablocked-source': null,
      'issues?state=all&labels=graph%3Ablocked-source&per_page=100&page=1': [{
        state: 'closed',
        user: { login: 'github-actions[bot]' },
        body: '<!-- graph-blocked-source: reviewed.example -->',
      }],
    }
    const api = vi.fn(async (path: string, options?: { body?: { title?: string; body?: string } }) => {
      if (options?.body) return { number: 50 }
      if (Object.hasOwn(responses, path)) return responses[path]
      throw new Error(`Unexpected API request ${path}`)
    })
    const input = { api, repo, server: 'https://github.com', runId: '42' }
    expect(await reviewBlockedSources(input)).toHaveLength(3)
    const issues = api.mock.calls.filter(([path]) => path === 'issues').map(([, options]) => options?.body)
    expect(issues.map((issue) => issue?.title)).toEqual([
      '[Source] Review blocked host research.example',
      '[Source] Review blocked host journals.example',
      '[Source] Review blocked host archive.example',
    ])
    expect(issues[1]?.body).toContain('/pull/12#issuecomment-26')
    expect(issues[2]?.body).toContain('/actions/runs/42/job/33')

    api.mockClear()
    responses['issues/11'] = { labels: [] }
    await expect(reviewBlockedSources(input)).rejects.toThrow('approved graph issue')
    expect(api.mock.calls.some(([, options]) => options?.body)).toBe(false)
  })
})
