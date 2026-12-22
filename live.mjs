import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {delimiter} from 'node:path'

// A live experiment is built and run for real by the Copilot agent in chat. Chemist
// records what the agent proposes and reports, reads PR status from GitHub, and
// holds the person's decisions. The flag tool, not Chemist, enrolls people.
export const sizes = ['Small', 'Medium', 'Large']
export const activities = ['planning', 'building', 'idle']
// Before a PR has a URL the agent reports its state; after that GitHub does.
export const agentStatuses = ['planned', 'building', 'blocked']
export const parts = ['ui', 'telemetry', 'flag']
export const flagStates = ['planned', 'created', 'in_code', 'error']
export const checkStatuses = ['pending', 'pass', 'fail']
export const recommendations = ['ship B', 'ship C', 'keep A', 'iterate']
export const maxAsset = 10 * 1024 * 1024
export const pollMs = 60_000
// The first rollout Chemist suggests. The owner sets it in the flag tool.
export const firstPercent = 3
const quiet = 5
const silent = 15
// Results older than this read as stale: a daily check has been missed.
export const staleResults = 26 * 60
const day = 86_400_000

const waits = {
  building: 'Waiting on Copilot', blocked: 'Waiting on Copilot', draft: 'Waiting on Copilot',
  review: 'Waiting on review', checks: 'Waiting on checks', failed: 'Waiting on a fix', approved: 'Waiting on merge',
}

export function prompt(title, revision) {
  return `Chemist: the build plan for “${title}” is approved (revision ${revision}). ` +
    'Create the flags off at 0%, build the PRs in order and report progress with set_activity, update_flag and update_pr.'
}

export const handoff = 'Chemist, the build plan is approved. Create the flags off, build the PRs in order and report progress here.'

// What Chemist tells the agent after a person's decision in the canvas (prompt),
// and what the person can paste in chat when that message can't be sent (handoff).
export function notice(message, plan) {
  const title = plan?.title ?? 'this experiment'
  if (message.kind === 'changes') {
    const name = plan?.variants.find(variant => variant.id === message.variant)?.name ?? message.variant
    return {
      prompt: `Chemist: the owner says ${message.variant} (“${name}”) needs changes before launch in “${title}”: ` +
        `“${message.note}” (revision ${message.revision}). Fix it, capture ${message.variant} in production again with ` +
        'add_asset kind shipped, and report progress. Don’t change any rollout percentage.',
      handoff: `Chemist, ${message.variant} needs changes before launch: “${message.note}”. Fix it and capture it again.`,
    }
  }
  return {
    prompt: `Chemist: the owner chose to ${message.choice} for “${title}” (revision ${message.revision}). ` +
      'Follow the playbook’s Conclude step: propose the cleanup PRs in chat before opening any, and leave publishing the Discussion to the owner.',
    handoff: `Chemist, I chose to ${message.choice}. Propose the cleanup PRs.`,
  }
}

// 95% interval for the difference in success rates, variant minus control, in
// percentage points: (p₂ − p₁) ± 1.96·√(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂).
export function interval(control, variant) {
  const n1 = control?.participants
  const n2 = variant?.participants
  if (!(n1 > 0) || !(n2 > 0)) return null
  const p1 = control.conversions / n1
  const p2 = variant.conversions / n2
  const margin = 1.96 * Math.sqrt(p1 * (1 - p1) / n1 + p2 * (1 - p2) / n2) * 100
  const diff = (p2 - p1) * 100
  return {diff, low: diff - margin, high: diff + margin}
}

// Where the experiment stands against its stopping rule. Days count from the first
// confirmed rollout above 0%. Conclude is ready once every group reaches its size
// after the minimum days, the maximum days pass, or the owner stops the rollout.
export function monitorOf({rule, results, launchedAt, stopped, variants}, now = Date.now()) {
  if (!launchedAt) return null
  const elapsed = Math.max(0, (now - Date.parse(launchedAt)) / day)
  const minDays = rule?.minDays ?? 7
  const groups = variants.map(id => {
    const found = results?.groups.find(group => group.variant === id)
    const participants = found?.participants ?? 0
    const conversions = found?.conversions ?? 0
    return {variant: id, participants, conversions, rate: participants ? conversions / participants : null, interval: null}
  })
  for (const group of groups.slice(1)) group.interval = interval(groups[0], group)
  const smallest = groups.length ? Math.min(...groups.map(group => group.participants)) : 0
  const met = Boolean(rule) && groups.every(group => group.participants >= rule.minPerGroup) && elapsed >= minDays
  const expired = Boolean(rule) && elapsed >= rule.maxDays
  const reason = stopped ? 'stopped' : met ? 'met' : expired ? 'max' : null
  const checked = results?.at ?? launchedAt
  return {
    groups, smallest, minPerGroup: rule?.minPerGroup ?? null, maxDays: rule?.maxDays ?? null, minDays,
    day: Math.min(Math.floor(elapsed) + 1, rule?.maxDays ?? Infinity), ready: Boolean(reason), reason,
    breach: (results?.guardrails ?? []).filter(item => !item.ok).map(item => item.metric),
    guardrails: results?.guardrails ?? [], srm: results?.srm ?? null, source: results?.source ?? null,
    checkedAt: results?.at ?? null, stale: now - Date.parse(checked) >= staleResults * 60_000,
  }
}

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
// what the agent proposed and reported, what GitHub says and what the person chose.
export function liveProgress({plan, live}, now = Date.now()) {
  const activity = present(live?.activity, now)
  const approved = Boolean(plan && live?.approved)
  const changes = (plan ? live?.prs ?? [] : []).map(pr => {
    const status = !approved ? 'planned' : pr.github?.status ?? (pr.url ? 'open' : pr.status ?? 'planned')
    return {
      id: pr.id, kind: 'pr', variant: pr.variant ?? null, title: pr.title, detail: pr.summary, size: pr.size,
      includes: pr.includes ?? [],
      flag: pr.size === 'Large' ? 'Too big for one experiment' : null, alternative: pr.smallerAlternative ?? null,
      linked: pr.url ?? null, number: pr.number ?? null, status, checks: pr.github?.checks ?? null,
      waiting: approved ? pr.github?.waiting ?? waits[status] ?? null : null, note: pr.note ?? null, fixed: false,
      building: approved && activity?.state === 'building' && activity.prId === pr.id && !['merged', 'closed'].includes(status),
    }
  })
  const flags = (plan ? live?.flags ?? [] : []).map(flag => ({
    id: flag.id, name: flag.name, purpose: flag.purpose, state: approved ? flag.state ?? 'planned' : 'planned',
    url: flag.url ?? null, note: flag.note ?? null,
  }))
  const experimental = (plan?.variants ?? []).filter(variant => variant.id !== 'A').map(variant => variant.id)
  const parity = live?.parity ?? {}
  const shipped = live?.shipped ?? {}
  const sentBack = experimental.filter(id => parity[id]?.verdict === 'changes')
  const merged = approved && changes.length > 0 && changes.every(change => change.status === 'merged')
  const flagsReady = flags.every(flag => ['created', 'in_code'].includes(flag.state))
  const built = merged && flagsReady && !sentBack.length
  const facts = merged ? changes.map(fact) : []
  const verification = live?.checks ?? []
  const review = experimental.map(id => ({
    variant: id, shipped: Boolean(shipped[id]?.image), verdict: parity[id]?.verdict ?? null, note: parity[id]?.note ?? null,
  }))
  const verified = built && facts.every(item => item.ok) && verification.length > 0 &&
    verification.every(check => check.status === 'pass') && review.every(item => item.verdict === 'right')
  const rollouts = live?.rollouts ?? []
  const launchedAt = rollouts.find(item => item.percent > 0)?.confirmedAt ?? null
  const rollout = rollouts.at(-1) ?? null
  const launched = approved && Boolean(launchedAt)
  const stopped = launched && rollout.percent === 0
  const rule = live?.stoppingRule ?? null
  const monitor = launched ? monitorOf({
    rule, results: live?.results, launchedAt, stopped, variants: (plan?.variants ?? []).map(variant => variant.id),
  }, now) : null
  let issue = null
  if (!launched) {
    const closed = changes.find(change => change.status === 'closed')
    const broken = flags.find(flag => flag.state === 'error')
    const failed = verification.find(check => check.status === 'fail')
    if (closed) issue = `${closed.title} was closed without merging. Ask Copilot in chat to reopen or replace it.`
    else if (merged && changes.some(change => change.checks === 'failing')) issue = 'Checks failed on a merged PR. Ask Copilot in chat to fix them.'
    else if (broken) issue = `The ${broken.name} flag needs attention${broken.note ? `: ${broken.note}` : ''}. Copilot is fixing it.`
    else if (sentBack.length) {
      const id = sentBack[0]
      issue = `${id} needs changes: “${parity[id].note}”. Copilot is fixing it.`
    } else if (built && failed) issue = `${failed.label} failed. Copilot fixes it and runs the check again.`
  } else if (monitor.breach.length && !stopped) {
    issue = `Guardrail breached: ${monitor.breach.join(', ')}. Hold the rollout in your flag tool; stopping is your call.`
  }
  const stage = launched ? (monitor.ready ? 'conclude' : 'monitor') : verified ? 'launch' : built ? 'verify' : 'build'
  return {
    mode: 'live', stage, approved, proposed: changes.length > 0, surface: plan?.surface ?? null, changes, flags,
    merged, built, deployed: false, ready: false, automatic: false, issue, verified, facts, verification, review,
    stoppingRule: rule, rollout, launchedAt, launched, stopped, monitor,
    launch: {percent: firstPercent, audience: plan?.audience ?? null},
    conclusion: live?.conclusion ?? null, decision: live?.decision ?? null, activity,
  }
}
