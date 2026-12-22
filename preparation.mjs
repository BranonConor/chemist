import {isDeepStrictEqual as same} from 'node:util'
import {assign, decide, rehearse, replay, simulate} from './engine.mjs'

// These are the settings supported by the local engine, not live flag definitions.
const assignment = {audience: 'staff', percent: 0, pilot: 3, expanded: 30, b: 33, cOfRemainder: 50}
const events = {view: 'view', exposure: 'exposure', loaded: 'loaded', open: 'open', outcome: 'outcome', windowMs: 600_000}
export const arms = ['A', 'B', 'C']
export const briefFields = ['title', 'hypothesis', 'goal', 'audience', 'surface']

// A rough size read from the one-line description. Quoted copy is ignored so a
// label such as “Open the new page” doesn't count as building a page.
const large = [
  [/\b(multi[- ]?step|wizard|onboarding|flows?|workflows?)\b/i, 'only the first step'],
  [/\bnew (pages?|screens?|views?|dashboards?)\b/i, 'the entry point that leads to it'],
  [/\bnew (components?|features?|sections?|panels?)\b/i, 'one static version in the current layout'],
  [/\bredesign/i, 'the one change you expect to matter most'],
]
const medium = /\b(layouts?|reorder\w*|move\w*|components?|modals?|dialogs?|menus?|tables?|filters?|sort\w*|banners?|cards?|tooltips?|empty states?|illustrations?|images?|icons?)\b/i

export function size(description = '') {
  const text = description.replace(/[“"‘][^”"’]*[”"’]/g, ' ')
  for (const [pattern, example] of large) {
    if (pattern.test(text)) {
      return {size: 'Large', flag: 'Too big for one experiment',
        alternative: `Test the smallest visible part first, e.g. ${example}.`}
    }
  }
  return {size: medium.test(text) ? 'Medium' : 'Small', flag: null, alternative: null}
}

// Shared work each variant PR carries: the flag and assignment, and the success
// tracking. Verify still checks both; they just aren't PRs of their own.
const shared = ['assignment', 'events']

// The plan is derived from the brief alone, so the same brief always proposes
// the same PRs: one per experimental variant. A needs nothing built.
export function propose(plan) {
  return plan.variants.filter(v => v.id !== 'A').map(v => ({
    id: v.id, kind: 'variant', linked: v.pr ?? null,
    title: v.pr ? `Use linked PR for ${v.id}: ${v.name}` : `Build ${v.id}: ${v.name}`,
    detail: v.pr
      ? 'Reuse the linked PR. Copilot reviews it against the brief, then adds the flag and tracking.'
      : 'Copilot writes this variant behind the experiment flag, with its tracking.',
    ...size(v.description),
  }))
}

export function build(plan) {
  // `reference` is the first link, so builds saved before links existed still verify.
  const designs = Object.fromEntries(plan.variants.map(v => [v.id, {
    name: v.name, description: v.description, reference: v.links?.[0]?.url ?? null, pr: v.pr ?? null,
    preview: v.preview ? {button: v.preview.button, hint: v.preview.hint ?? null} : null,
  }]))
  const brief = Object.fromEntries(briefFields.map(key => [key, plan[key]]))
  return {...brief, designs, assignment: {...assignment}, events: {...events}}
}

export function footer(artifact, arm) {
  if (arm !== null && !arms.includes(arm)) throw new RangeError('Expected A, B, C or null')
  const preview = artifact.designs[arm ?? 'A']?.preview
  return preview ? {button: preview.button, hint: preview.hint ?? null} : {button: null, hint: null}
}

function checkAssignment(config) {
  if (!same(config, assignment)) return false
  const flags = {eligible: true, enrolled: true, b: true, c: true}
  if (decide(flags) !== 'B' || decide({...flags, b: null}) !== null || assign('visitor', config.expanded) !== null) return false

  const pilot = new Set()
  for (let i = 1; i <= 3000; i++) {
    const actor = `staff-${i}`
    if (assign(actor, config.percent) !== null) return false
    const arm = assign(actor, config.pilot)
    if (arm === null) continue
    if (assign(actor, config.expanded) !== arm) return false
    pilot.add(arm)
  }
  return arms.every(arm => pilot.has(arm))
}

function checkEvents(config) {
  if (!same(config, events)) return false
  return arms.every(arm => {
    const view = [[0, config.view, arm], [1, config.exposure, arm]]
    const loaded = [...view, [10, 'click'], [210, config.loaded, 7, 200], [211, 'focus', 7]]
    const open = [...loaded, [config.windowMs, config.open, 7]]
    const receipt = [config.windowMs + 1, config.outcome, 7, arm]
    const hit = replay(arm, [...open, receipt])
    const miss = replay(arm, [...loaded, [220, config.open, 1], [config.windowMs + 1, config.open, 7]])
    return hit.ok && hit.viewed && hit.opened && miss.ok && miss.viewed && !miss.opened &&
      !replay(arm, open).ok && !replay(null, view).ok
  })
}

function distinct(design, current) {
  return design.description.trim().toLowerCase() !== current.description.trim().toLowerCase() &&
    !(design.preview && current.preview && same(design.preview, current.preview))
}

export const reviewIds = ['brief', ...arms, 'assignment', 'events']

export function review(artifact, plan) {
  const expected = build(plan)
  const brief = briefFields.every(key => typeof expected[key] === 'string' && artifact?.[key] === expected[key])
  const checks = [{id: 'brief', label: 'Brief', ok: brief, detail: brief
    ? 'Title, experiment goal, success metric, audience and location match the brief.'
    : 'The saved brief doesn’t match this build. Rebuild from the current brief.'}]
  for (const id of arms) {
    const want = expected.designs[id]
    const ok = same(artifact?.designs?.[id], want) &&
      (id === 'A' || distinct(want, expected.designs.A)) &&
      same(footer(artifact, id), footer(expected, id))
    checks.push({id, label: `${id}: ${want.name}`, ok, detail: ok
      ? id === 'A' ? 'Unchanged. A is what’s live today.' : 'Matches the brief and differs from A.'
      : 'This design doesn’t match the brief. Rebuild from the current brief.'})
  }
  const routing = checkAssignment(artifact?.assignment)
  const tracking = checkEvents(artifact?.events)
  checks.push(
    {id: 'assignment', label: 'Flag and assignment', ok: routing, detail: routing
      ? 'Built with enrollment off. Widening the sample keeps each participant in the same group.'
      : 'Check audience access, disabled enrollment and the order of the two flags.'},
    {id: 'events', label: 'Tracking', ok: tracking, detail: tracking
      ? 'Every design records the success metric within 10 minutes of the first view.'
      : 'View or success tracking is missing or doesn’t match the 10-minute window.'},
  )
  return checks
}

// Read back the artifact supplied by the controller, never a previous pass result.
export function verify(artifact, plan) {
  const checks = review(artifact, plan).map(({label, detail, ok}) => ({label, detail, ok}))
  if (checks.some(check => !check.ok)) return {ok: false, checks}

  const off = simulate(artifact.assignment.percent)
  const excluded = replay(null, [[0, artifact.events.view, 'A']])
  const quiet = off.enrolled === 0 && off.arms.every(row => !row.viewers && !row.opens) &&
    excluded.ok && !excluded.viewed && !excluded.opened
  checks.push({
    label: 'Enrollment off', ok: quiet,
    detail: quiet ? 'Nobody joined or recorded an experiment view at 0%.' : 'Activity detected with enrollment off.',
  })
  const rehearsal = rehearse()
  checks.push(...rehearsal.checks)
  return {ok: quiet && rehearsal.ok, checks}
}

const statuses = ['draft', 'review', 'checks', 'failed', 'blocked', 'merged', 'deployed']
const waits = {
  draft: 'Waiting on Copilot', review: 'Waiting on code owners', checks: 'Waiting on checks',
  failed: 'Waiting on Copilot', blocked: 'Waiting on a rebuild', merged: 'Waiting on deploy',
}

function waiting(status, linked) {
  if (status === 'draft' && linked) return 'Waiting on the author'
  return waits[status] ?? null
}

function piece(artifact, id) {
  return arms.includes(id) ? artifact.designs?.[id] : artifact[id]
}

// A saved rehearsal by itself (including one from an earlier format) cannot
// authorize a pilot. Every PR must match this round's reviewed, deployed copy.
export function progress({plan, round, phase, release, rehearsal}) {
  if (!plan) {
    return {stage: 'build', approved: false, surface: null, changes: [], merged: false, deployed: false,
      ready: false, automatic: false, issue: null}
  }
  const legacy = Boolean(release) && !Array.isArray(release.prs)
  const live = release && !legacy ? release : null
  const changes = propose(plan).map(change => {
    const pr = live?.prs.find(item => item.id === change.id)
    const status = pr ? pr.status : live ? 'missing' : 'planned'
    const check = [change.id, ...shared].map(id => live?.reviews?.find(item => item.id === id))
      .find(item => item && item.ok !== true)
    return {
      ...change, status, fixed: pr?.fixed === true, waiting: waiting(status, change.linked),
      detail: check ? check.detail : change.detail,
    }
  })
  // A build saved before round 7 may still hold separate flag and tracking PRs.
  // They stay hidden, but the build isn't done until they are.
  const hidden = live?.prs.filter(pr => !changes.some(item => item.id === pr.id)) ?? []
  const merged = [...changes, ...hidden].every(item => ['merged', 'deployed'].includes(item.status))
  const deployed = [...changes, ...hidden].every(item => item.status === 'deployed')
  const reviewed = changes.some(item => ['checks', 'failed', 'merged', 'deployed'].includes(item.status))
  let issue = null
  if (legacy) {
    issue = 'The build no longer matches this brief.'
  } else if (live) {
    const passed = Array.isArray(live.reviews) &&
      reviewIds.every(id => live.reviews.find(item => item.id === id)?.ok === true)
    if (live.round !== round || !same(live.candidate, build(plan)) ||
        [...changes, ...hidden].some(item => !statuses.includes(item.status))) {
      issue = 'The build no longer matches this brief.'
    } else if ([...changes, ...hidden].some(item => item.status === 'blocked') || (reviewed && !passed)) {
      issue = 'Not all changes passed review.'
    } else if (changes.some(item => item.status === 'deployed' &&
        !same(piece(live.deployed, item.id), piece(live.candidate, item.id))) ||
        (deployed && !same(live.deployed, live.candidate))) {
      issue = 'The deployment doesn’t match the reviewed build.'
    } else if (rehearsal && (!deployed || !rehearsal.ok || !same(rehearsal, verify(live.deployed, plan)))) {
      issue = 'The deployed changes haven’t passed all checks.'
    }
  }
  const ready = deployed && !issue && rehearsal?.ok === true
  const automatic = Boolean(phase === 'draft' && live && !issue && !ready)
  let stage = live && merged ? 'verify' : 'build'
  if (ready) stage = 'launch'
  if (phase === 'pilot' || phase === 'expanded') {
    stage = 'monitor'
    if (!ready) issue = 'No verified build for this pilot. Stop before trying another round.'
  }
  if (phase === 'stopped') stage = 'conclude'
  return {stage, approved: Boolean(live), surface: plan.surface, changes, merged: Boolean(live) && merged,
    deployed: Boolean(live) && deployed, ready, automatic, issue}
}

export function opening(plan) {
  return propose(plan).map(change => ({id: change.id, status: change.linked ? 'review' : 'draft'}))
}

function noun(id) {
  if (id === 'assignment') return 'the flag PR'
  if (id === 'events') return 'the tracking PR'
  return `the ${id} PR`
}

// Exactly one failing check per odd round, on the first variant Copilot writes,
// so the honest failure-then-fix path is visible and tests stay deterministic.
function flaky(round, plan) {
  if (round % 2 === 0) return null
  const variants = plan.variants.filter(v => v.id !== 'A')
  return (variants.find(v => !v.pr) ?? variants[0])?.id ?? null
}

function describe(moves, from, to, verb, single = verb) {
  const ids = moves.filter(move => move.from === from && move.to === to).map(move => move.id)
  if (!ids.length) return null
  return ids.length === 1 ? `${single} ${noun(ids[0])}` : `${verb} ${ids.length} PRs`
}

// One release event per write, so a restart picks up at the first outstanding
// step. Only the lab, never a client, can run these steps. With deploy off, merged
// PRs wait for the person to approve the build before they deploy.
export function prepareNext({release, plan}, {deploy = true} = {}) {
  const {prs, candidate} = release
  if (prs.every(pr => pr.status === 'deployed')) {
    const rehearsal = verify(release.deployed, plan)
    return [{rehearsal}, rehearsal.ok ? 'Verified the deployment and passed A/A' : 'Verification failed']
  }
  const drafting = prs.some(pr => pr.status === 'draft')
  const reviews = drafting ? release.reviews : release.reviews ?? review(candidate, plan)
  const deployed = {...release.deployed, designs: {...release.deployed.designs}}
  const moves = []
  const next = prs.map(pr => {
    let status = pr.status
    let fixed = pr.fixed
    if (drafting) {
      if (status === 'draft') status = 'review'
    } else if (status === 'review') {
      // A variant PR carries the flag and tracking, so their reviews gate it too.
      const ids = arms.includes(pr.id) ? [pr.id, ...shared] : [pr.id]
      status = ids.every(id => reviews.find(item => item.id === id)?.ok === true) ? 'checks' : 'blocked'
    } else if (status === 'checks') {
      status = pr.id === flaky(release.round, plan) && !pr.fixed ? 'failed' : 'merged'
    } else if (status === 'failed') {
      status = 'checks'
      fixed = true
    } else if (status === 'merged' && deploy) {
      status = 'deployed'
      if (arms.includes(pr.id)) {
        deployed.designs[pr.id] = candidate.designs[pr.id]
        for (const id of shared) deployed[id] = candidate[id]
      } else deployed[pr.id] = candidate[pr.id]
    }
    if (status !== pr.status) moves.push({id: pr.id, from: pr.status, to: status})
    return fixed ? {...pr, status, fixed} : {...pr, status}
  })
  const blocked = moves.some(move => move.to === 'blocked')
  const opened = describe(moves, 'draft', 'review', 'Opened')
  const label = blocked ? 'Review blocked the build' : [
    opened && `${opened} for review`,
    describe(moves, 'review', 'checks', 'Code owners approved'),
    describe(moves, 'checks', 'merged', 'Merged'),
    describe(moves, 'checks', 'failed', 'Checks failed on'),
    describe(moves, 'merged', 'deployed', 'Deployed'),
    describe(moves, 'failed', 'checks', 'Copilot pushed fixes to', 'Copilot pushed a fix to'),
  ].filter(Boolean).join(' · ')
  return [{release: {...release, prs: next, reviews, deployed}}, label]
}
