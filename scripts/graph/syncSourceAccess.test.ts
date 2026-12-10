import { describe, expect, it, vi } from 'vitest'
import { reconcileSourceAccess, syncSourceAccess } from './syncSourceAccess.mjs'

const record = {
  updated_on: '2026-12-10',
  github_firewall: {
    enabled: true,
    recommended_allowlist_enabled: true,
    custom_allowlist: ['removed.example'],
  },
  observed_blocks_without_matching_custom_rule: ['news.archive.example', 'path.example'],
  observed_blocks_now_allowlisted: ['removed.example'],
  denylist: [],
}
const configuration = {
  is_firewall_enabled: true,
  is_firewall_recommended_allowlist_enabled: false,
  custom_allowlist: ['https://path.example/articles/', 'archive.example'],
}
const issue = {
  body: '<!-- graph-blocked-source: blocked.example -->',
  user: { login: 'github-actions[bot]' },
  labels: [{ name: 'graph:source-denied' }],
  html_url: 'https://github.com/alexandrehebert/soundlines/issues/15',
}
const settingsApi = async () => configuration
const path = 'contents/docs/graph/source-access.json'
const now = new Date('2026-12-11T13:23:00Z')

describe('graph source access sync', () => {
  it('applies domain and subdomain rules, preserves observed hosts and records explicit denials', () => {
    const result = reconcileSourceAccess(record, configuration, [{ host: 'blocked.example', issue }])
    expect(result).toMatchObject({
      github_firewall: {
        enabled: true,
        recommended_allowlist_enabled: false,
        custom_allowlist: ['archive.example', 'https://path.example/articles/'],
      },
      observed_blocks_without_matching_custom_rule: ['blocked.example', 'path.example', 'removed.example'],
      observed_blocks_now_allowlisted: ['news.archive.example'],
      denylist: [{ match: 'blocked.example', decision_url: issue.html_url }],
    })
    expect(reconcileSourceAccess(result, null, [{ host: 'blocked.example', issue: { ...issue, labels: [] } }]))
      .toEqual({ ...result, denylist: [] })
  })

  it('commits only meaningful changes using the current file SHA', async () => {
    let content = Buffer.from(JSON.stringify(record)).toString('base64')
    const api = vi.fn(async (route: string, options?: { method?: string; body?: { content?: string } }) => {
      if (route === 'labels/graph%3Asource-denied') return { name: 'graph:source-denied' }
      if (route === 'issues?state=all&labels=graph%3Ablocked-source&per_page=100&page=1') return [issue]
      if (route === `${path}?ref=main`) return { content, sha: 'file-sha' }
      if (route === path && options?.method === 'PUT' && options.body?.content) {
        content = options.body.content
        return {}
      }
      throw new Error(`Unexpected request: ${route}`)
    })
    const input = { api, settingsApi, branch: 'main', now }
    expect(await syncSourceAccess(input)).toEqual({ recordChanged: true, closed: [] })
    expect(api).toHaveBeenCalledWith(path, {
      method: 'PUT',
      body: { message: 'docs: sync graph source access', branch: 'main', sha: 'file-sha', content },
    })
    expect(JSON.parse(Buffer.from(content, 'base64').toString('utf8')).updated_on).toBe('2026-12-11')
    expect(await syncSourceAccess({ ...input, now: new Date('2026-12-12') }))
      .toEqual({ recordChanged: false, closed: [] })
    expect(api.mock.calls.filter(([route]) => route === path)).toHaveLength(1)
  })

  it.each([true, false])('only closes matching open issues with live settings available (%s)', async (available) => {
    const reviewIssue = (number: number, host: string, state = 'open', login = 'github-actions[bot]') => ({
      number, state, user: { login }, labels: [], body: `<!-- graph-blocked-source: ${host} -->`,
    })
    const issues = [
      reviewIssue(15, 'news.archive.example'),
      reviewIssue(16, 'path.example'),
      reviewIssue(17, 'news.archive.example', 'closed'),
      reviewIssue(18, 'news.archive.example', 'open', 'user'),
    ]
    const cached = reconcileSourceAccess(record, configuration, [])
    const api = vi.fn(async (route: string, options?: { method?: string; body?: object }) => {
      if (route === 'labels/graph%3Asource-denied') return { name: 'graph:source-denied' }
      if (route === 'issues?state=all&labels=graph%3Ablocked-source&per_page=100&page=1') return issues
      if (route === `${path}?ref=main`) return { content: Buffer.from(JSON.stringify(cached)).toString('base64') }
      if (route === 'issues/15' && options?.method === 'PATCH') return { state: 'closed' }
      throw new Error(`Unexpected request: ${route}`)
    })
    const readSettings = async () => available ? configuration : null
    expect(await syncSourceAccess({ api, settingsApi: readSettings, branch: 'main', now }))
      .toEqual({ recordChanged: false, closed: available ? [15] : [] })
    expect(api.mock.calls.filter(([, options]) => options?.method === 'PATCH')).toEqual(available ? [[
      'issues/15', { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } },
    ]] : [])
  })

  it('keeps the previous allowlist when settings access is unavailable', () => {
    const result = reconcileSourceAccess(record, null, [{ host: 'blocked.example', issue }])
    expect(result.github_firewall).toEqual(record.github_firewall)
    expect(result.observed_blocks_without_matching_custom_rule).toContain('blocked.example')
    expect(() => reconcileSourceAccess(record, {}, [])).toThrow('Unexpected Copilot firewall configuration')
  })
})
