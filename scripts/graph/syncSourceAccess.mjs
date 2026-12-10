import { blockedSourceIssues, deniedSourceLabel, ensureLabel, githubApi } from './blockedSources.mjs'

const recordPath = 'contents/docs/graph/source-access.json'
const configPath = 'copilot/cloud-agent/configuration'

export function reconcileSourceAccess(record, configuration, issues) {
  const githubFirewall = { ...record.github_firewall }
  if (configuration) {
    const {
      is_firewall_enabled: enabled,
      is_firewall_recommended_allowlist_enabled: recommended,
      custom_allowlist: rules,
    } = configuration
    if (typeof enabled !== 'boolean' || typeof recommended !== 'boolean' ||
        !Array.isArray(rules) || rules.some((rule) => typeof rule !== 'string')) {
      throw new Error('Unexpected Copilot firewall configuration. Preserving the access record.')
    }
    githubFirewall.enabled = enabled
    githubFirewall.recommended_allowlist_enabled = recommended
    githubFirewall.custom_allowlist = [...new Set(rules)].sort()
  }

  // A bare domain covers its subdomains. A URL rule needs the exact requested
  // URL to decide coverage, and the blocked-source issue only records a host.
  const domains = githubFirewall.custom_allowlist
    .filter((rule) => !rule.includes('://'))
    .map((rule) => rule.toLowerCase().replace(/\.$/, ''))
  const hosts = new Set([
    ...record.observed_blocks_without_matching_custom_rule,
    ...record.observed_blocks_now_allowlisted,
  ])
  const denied = new Map()
  for (const { host, issue } of issues) {
    hosts.add(host)
    if (issue.labels.some(({ name }) => name === deniedSourceLabel)) denied.set(host, issue.html_url)
  }

  const withoutRule = []
  const allowlisted = []
  for (const host of [...hosts].sort()) {
    const matches = domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
    const destination = matches ? allowlisted : withoutRule
    destination.push(host)
  }

  return {
    ...record,
    github_firewall: githubFirewall,
    observed_blocks_without_matching_custom_rule: withoutRule,
    observed_blocks_now_allowlisted: allowlisted,
    denylist: [...denied.keys()].sort().map((match) => ({ match, decision_url: denied.get(match) })),
  }
}

export async function syncSourceAccess({ api, settingsApi, branch, now = new Date() }) {
  await ensureLabel(api, deniedSourceLabel, 'B60205', 'Maintainer decided to keep this graph source blocked')
  const configuration = await settingsApi(configPath, { optional: [401, 403, 404] })
  if (!configuration) {
    console.warn('::warning::Live Copilot settings are unavailable. Preserving the last allowlist. Set COPILOT_FIREWALL_READ_TOKEN with Copilot agent settings read access.')
  }
  const issues = await Array.fromAsync(blockedSourceIssues(api))
  const file = await api(`${recordPath}?ref=${encodeURIComponent(branch)}`)
  const original = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
  const updated = reconcileSourceAccess(original, configuration, issues)
  const recordChanged = JSON.stringify(original) !== JSON.stringify(updated)
  if (recordChanged) {
    updated.updated_on = now.toISOString().slice(0, 10)
    await api(recordPath, {
      method: 'PUT',
      body: {
        message: 'docs: sync graph source access',
        branch,
        sha: file.sha,
        content: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`).toString('base64'),
      },
    })
  }

  const closed = []
  if (configuration) {
    const allowlisted = new Set(updated.observed_blocks_now_allowlisted)
    for (const { host, issue } of issues) {
      if (issue.state !== 'open' || !allowlisted.has(host)) continue
      await api(`issues/${issue.number}`, {
        method: 'PATCH',
        body: { state: 'closed', state_reason: 'completed' },
      })
      closed.push(issue.number)
    }
  }
  return { recordChanged, closed }
}

if (import.meta.main) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN, COPILOT_FIREWALL_READ_TOKEN, DEFAULT_BRANCH } = process.env
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GH_TOKEN || !DEFAULT_BRANCH) {
    throw new Error('Run this script from GitHub Actions with the built-in token and default branch.')
  }
  const base = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}`
  const { recordChanged, closed } = await syncSourceAccess({
    api: githubApi(base, GH_TOKEN),
    settingsApi: githubApi(base, COPILOT_FIREWALL_READ_TOKEN || GH_TOKEN),
    branch: DEFAULT_BRANCH,
  })
  console.log(recordChanged ? 'Updated graph source access.' : 'Graph source access is unchanged.')
  console.log(`Closed ${closed.length} allowlisted source issue(s).`)
}
