import { isIP } from 'node:net'
import { stripVTControlCharacters } from 'node:util'

export const blockedSourceLabel = 'graph:blocked-source'
export const deniedSourceLabel = 'graph:source-denied'
const copilotLogins = ['Copilot', 'copilot-swe-agent', 'copilot-swe-agent[bot]']
const addressList = 'I tried to connect to the following addresses, but was blocked by firewall rules:'

function isCopilot(user) {
  return user?.type === 'Bot' && copilotLogins.includes(user.login)
}

function isCopilotRun(run) {
  return run.path === 'dynamic/copilot-swe-agent/copilot' && run.status === 'completed'
}

export function blockedHosts(text, { log = false } = {}) {
  const hosts = new Set()
  let readingAddresses = false
  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const line = log
      ? stripVTControlCharacters(rawLine.replace(/^\d{4}-\d\d-\d\dT\S+ /, ''))
      : rawLine.replace(/^> ?/, '')
    if (line.includes(addressList) && (log || rawLine.startsWith('>'))) {
      readingAddresses = true
      continue
    }
    if (!readingAddresses) continue
    if (!log && !rawLine.startsWith('>')) {
      readingAddresses = false
      continue
    }
    if (!line.trim() || /^\s+-\s+Triggering Command:/i.test(line)) continue

    const address = line.match(/^- `([^\s`]+)`\s*$/)?.[1]
    if (!address) {
      readingAddresses = false
      continue
    }

    const url = URL.parse(address.includes('://') ? address : `https://${address}`)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue
    const host = url.hostname.replace(/\.$/, '')
    const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
    if (host.length <= 253 && dnsName.test(host) && !isIP(host)) hosts.add(host)
  }
  return hosts
}

export function githubApi(base, token) {
  return async (path, { body, method = body ? 'POST' : 'GET', optional = [], plain = false } = {}) => {
    const response = await fetch(`${base}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (optional.includes(response.status)) return null
    if (!response.ok) throw new Error(`GitHub API returned ${response.status} for ${path}`)
    return plain ? response.text() : response.json()
  }
}

async function* pages(api, path, key) {
  const separator = path.includes('?') ? '&' : '?'
  for (let page = 1; ; page += 1) {
    const response = await api(`${path}${separator}per_page=100&page=${page}`)
    const items = key ? response[key] : response
    yield* items
    if (items.length < 100) return
  }
}

export async function ensureLabel(api, name, color, description) {
  if (!await api(`labels/${encodeURIComponent(name)}`, { optional: [404] })) {
    await api('labels', { body: { name, color, description } })
  }
}

export async function* blockedSourceIssues(api) {
  for await (const issue of pages(api, `issues?state=all&labels=${encodeURIComponent(blockedSourceLabel)}`)) {
    const host = issue.body?.match(/^<!-- graph-blocked-source: ([a-z0-9.-]+) -->$/m)?.[1]
    if (!issue.pull_request && issue.user?.login === 'github-actions[bot]' && host) yield { host, issue }
  }
}

async function graphPull(api, repo, branch) {
  const owner = repo.split('/')[0]
  const head = encodeURIComponent(`${owner}:${branch}`)
  for await (const pr of pages(api, `pulls?state=all&head=${head}`)) {
    if (pr.head.repo?.full_name !== repo) continue
    for await (const event of pages(api, `issues/${pr.number}/timeline`)) {
      if (event.event !== 'connected' || !isCopilot(event.actor)) continue
      if (event.subject?.repository?.full_name !== repo) continue
      const issue = await api(`issues/${event.subject.number}`)
      if (issue.labels.some(({ name }) => name === 'graph:approved' || name === 'graph:agent-started')) {
        return pr
      }
    }
  }
}

export async function reviewBlockedSources({ api, repo, server, runId = '', now = new Date() }) {
  if (runId && !/^\d+$/.test(runId)) throw new Error('Enter a numeric Copilot Actions run ID.')
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const runs = runId
    ? [await api(`actions/runs/${runId}`)]
    : pages(api, `actions/runs?event=dynamic&status=completed&created=${encodeURIComponent(`>=${since}`)}`, 'workflow_runs')
  const sources = new Map()
  const scan = (text, options, link) => {
    for (const host of blockedHosts(text, options)) {
      if (!sources.has(host)) sources.set(host, link)
    }
  }
  const checkedBranches = new Map()
  for await (const run of runs) {
    if (!isCopilotRun(run) || run.head_repository?.full_name !== repo) {
      if (runId) throw new Error('Select a completed Copilot Actions run from this repository.')
      continue
    }
    const branch = run.head_branch
    if (!checkedBranches.has(branch)) {
      const pr = await graphPull(api, repo, branch)
      checkedBranches.set(branch, pr)
      if (pr) {
        const link = `${server}/${repo}/pull/${pr.number}`
        scan(pr.body, {}, link)
        for await (const comment of pages(api, `issues/${pr.number}/comments`)) {
          if (isCopilot(comment.user)) scan(comment.body, {}, `${link}#issuecomment-${comment.id}`)
        }
      }
    }
    if (!checkedBranches.get(branch)) {
      if (runId) throw new Error('This run has no pull request linked by Copilot to an approved graph issue.')
      continue
    }

    for await (const job of pages(api, `actions/runs/${run.id}/jobs`, 'jobs')) {
      if (job.name !== 'copilot') continue
      const logs = await api(`actions/jobs/${job.id}/logs`, { optional: [403, 404, 410], plain: true })
      if (logs === null) {
        console.warn(`::warning::Copilot job ${job.id} logs are unavailable. Checked the pull request for warnings.`)
      } else {
        scan(logs, { log: true }, `${server}/${repo}/actions/runs/${run.id}/job/${job.id}`)
      }
    }
  }

  if (sources.size === 0) return []
  await ensureLabel(api, blockedSourceLabel, 'D4C5F9', 'Copilot firewall destinations to review')

  const recorded = new Set()
  for await (const { host } of blockedSourceIssues(api)) recorded.add(host)
  const created = []
  for (const [host, link] of sources) {
    if (recorded.has(host)) continue
    const issue = await api('issues', {
      body: {
        title: `[Source] Review blocked host ${host}`.slice(0, 256),
        labels: [blockedSourceLabel],
        body: [
          `<!-- graph-blocked-source: ${host} -->`,
          `GitHub Copilot reported a firewall block for \`${host}\` while working on a graph contribution.`,
          `[See the original warning](${link}) for the requested address and context.`,
          'If approved, add the narrowest trusted rule in Copilot’s internet access settings. This issue closes automatically when a domain rule covers the hostname. For a path-specific approval, close it after checking the original warning. If you decide to keep the source blocked, document why here, apply the `graph:source-denied` label, and close the issue.',
        ].join('\n\n'),
      },
    })
    created.push(issue.number)
  }
  return created
}

if (import.meta.main) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GH_TOKEN, COPILOT_RUN_ID } = process.env
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_SERVER_URL || !GH_TOKEN) {
    throw new Error('Run this script from GitHub Actions with the built-in token.')
  }
  const github = githubApi(GITHUB_API_URL, GH_TOKEN)
  const created = await reviewBlockedSources({
    api: (path, options) => github(`repos/${GITHUB_REPOSITORY}/${path}`, options),
    repo: GITHUB_REPOSITORY,
    server: GITHUB_SERVER_URL,
    runId: COPILOT_RUN_ID,
  })
  console.log(`Opened ${created.length} blocked-source review issue(s).`)
}
