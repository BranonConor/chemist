import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {delimiter} from 'node:path'

// A live experiment is built for real by the Copilot agent in chat. Chemist only
// records what the agent proposes and reports, and reads PR status from GitHub.
export const locked = 'Needs a feature flag connection'
export const sizes = ['Small', 'Medium', 'Large']
export const activities = ['planning', 'building', 'idle']
// Before a PR has a URL the agent reports its state; after that GitHub does.
export const agentStatuses = ['planned', 'building', 'blocked']
export const maxAsset = 10 * 1024 * 1024
export const pollMs = 60_000
const quiet = 5
const silent = 15

const waits = {
  building: 'Waiting on Copilot', blocked: 'Waiting on Copilot', draft: 'Waiting on Copilot',
  review: 'Waiting on review', checks: 'Waiting on checks', failed: 'Waiting on a fix', approved: 'Waiting on merge',
}

export function prompt(title, revision) {
  return `Chemist: the build plan for “${title}” is approved (revision ${revision}). ` +
    'Build the PRs in order and report progress with set_activity and update_pr.'
}

export const handoff = 'Chemist, the build plan is approved. Build the PRs in order and report progress here.'

// https only, a single host, and the /owner/repo/pull/N shape of github.com and GHE.
export function pullRequestUrl(text) {
  let url
  try {
    url = new URL(text)
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
  const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d{0,9})\/?$/.exec(url.pathname)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !match) return null
  return {url: `https://${url.hostname}/${match[1]}/${match[2]}/pull/${match[3]}`, number: Number(match[3])}
}

const failing = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

// statusCheckRollup mixes check runs (status + conclusion) and commit statuses (state).
// statusCheckRollup mixes check runs (status + conclusion) and commit statuses (state).
export function checksOf(rollup) {
  if (!Array.isArray(rollup) || !rollup.length) return 'none'
  let pending = false
  for (const item of rollup) {
    const conclusion = String(item?.conclusion ?? '').toUpperCase()
    const state = String(item?.state ?? '').toUpperCase()
    if (failing.has(conclusion) || failing.has(state)) return 'failing'
    if (item?.__typename === 'StatusContext' || (state && !item?.status)) pending ||= state !== 'SUCCESS'
    else pending ||= String(item?.status ?? '').toUpperCase() !== 'COMPLETED'
  }
  return pending ? 'pending' : 'passing'
}

// Maps `gh pr view --json state,isDraft,reviewDecision,statusCheckRollup,mergedAt`.
export function prStatus(view) {
  if (!view || typeof view !== 'object') return null
  const state = String(view.state ?? '').toUpperCase()
  const checks = checksOf(view.statusCheckRollup)
  if (state === 'MERGED' || view.mergedAt) return {status: 'merged', checks, waiting: null}
  if (state === 'CLOSED') return {status: 'closed', checks, waiting: null}
  if (view.isDraft) return {status: 'draft', checks, waiting: waits.draft}
  if (checks === 'failing') return {status: 'failed', checks, waiting: waits.failed}
  if (checks === 'pending') return {status: 'checks', checks, waiting: waits.checks}
  if (view.reviewDecision === 'APPROVED') return {status: 'approved', checks, waiting: waits.approved}
  if (view.reviewDecision === 'CHANGES_REQUESTED') return {status: 'review', checks, waiting: 'Waiting on changes'}
  return {status: 'review', checks, waiting: waits.review}
}

export class GhError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

export const connectGitHub = 'Connect GitHub CLI to see live status'

export function ghView(url, run = execFile) {
  const env = {
    ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1',
    PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter),
  }
  const args = ['pr', 'view', url, '--json', 'state,isDraft,reviewDecision,statusCheckRollup,mergedAt']
  return new Promise((resolve, reject) => {
    run('gh', args, {env, timeout: 20_000, maxBuffer: 1 << 20, windowsHide: true}, (error, stdout, stderr) => {
      if (error) {
        if (error.code === 'ENOENT') return reject(new GhError('missing', connectGitHub))
        if (/auth login|not logged|authenticat|HTTP 401/i.test(String(stderr))) return reject(new GhError('auth', connectGitHub))
        return reject(new GhError('failed', 'GitHub CLI couldn’t read a linked PR. Retrying every minute.'))
      }
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new GhError('failed', 'GitHub CLI returned unreadable output. Retrying every minute.'))
      }
    })
  })
}

export function sniffImage(data) {
  const bytes = (offset, ...values) => values.every((value, i) => data[offset + i] === value)
  if (data.length >= 8 && bytes(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (data.length >= 3 && bytes(0, 0xff, 0xd8, 0xff)) return 'jpeg'
  if (data.length >= 6 && (data.toString('latin1', 0, 6) === 'GIF87a' || data.toString('latin1', 0, 6) === 'GIF89a')) return 'gif'
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return null
}

// A bare, lowercase name that matches lab.mjs's imageFile pattern. The content hash
// changes the name when a screenshot is replaced, so the card reloads it.
export function assetName(variant, label, type, data) {
  const base = String(label ?? '').replace(/\.(png|jpe?g|gif|webp)$/i, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 8)
  return `${variant.toLowerCase()}-${base || 'screenshot'}-${hash}.${type === 'jpeg' ? 'jpg' : type}`
}

function present(activity, now) {
  if (!activity || activity.state === 'idle') return null
  const minutes = Math.max(0, Math.floor((now - Date.parse(activity.at)) / 60_000))
  return {...activity, minutes, quiet: minutes >= quiet, silent: minutes >= silent}
}

function fact(change) {
  if (change.status !== 'merged') return {id: change.id, title: change.title, ok: false, detail: 'Not merged yet'}
  const detail = {
    passing: 'Merged · checks passed', none: 'Merged · no checks reported',
    pending: 'Merged · checks still running', failing: 'Merged · checks failed',
  }[change.checks] ?? 'Merged'
  return {id: change.id, title: change.title, ok: ['passing', 'none'].includes(change.checks), detail}
}

// The live counterpart of preparation.progress(): the same run shape, built from
// what the agent proposed and what GitHub reports. Nothing here enrolls anyone.
export function liveProgress({plan, live}, now = Date.now()) {
  const activity = present(live?.activity, now)
  const approved = Boolean(plan && live?.approved)
  const changes = (plan ? live?.prs ?? [] : []).map(pr => {
    const status = !approved ? 'planned' : pr.github?.status ?? (pr.url ? 'open' : pr.status ?? 'planned')
    return {
      id: pr.id, kind: 'pr', variant: pr.variant ?? null, title: pr.title, detail: pr.summary, size: pr.size,
      flag: pr.size === 'Large' ? 'Too big for one experiment' : null, alternative: pr.smallerAlternative ?? null,
      linked: pr.url ?? null, number: pr.number ?? null, status, checks: pr.github?.checks ?? null,
      waiting: approved ? pr.github?.waiting ?? waits[status] ?? null : null, note: pr.note ?? null, fixed: false,
      building: approved && activity?.state === 'building' && activity.prId === pr.id && !['merged', 'closed'].includes(status),
    }
  })
  const merged = approved && changes.length > 0 && changes.every(change => change.status === 'merged')
  const facts = merged ? changes.map(fact) : []
  const verified = merged && facts.every(item => item.ok)
  const closed = changes.find(change => change.status === 'closed')
  let issue = null
  if (closed) issue = `${closed.title} was closed without merging. Ask Copilot in chat to reopen or replace it.`
  else if (merged && changes.some(change => change.checks === 'failing')) issue = 'Checks failed on a merged PR. Ask Copilot in chat to fix them.'
  return {
    mode: 'live', stage: verified ? 'launch' : merged ? 'verify' : 'build', approved,
    proposed: changes.length > 0, surface: plan?.surface ?? null, changes, merged, deployed: false, ready: false,
    automatic: false, issue, locked, verified, facts, activity,
  }
}
