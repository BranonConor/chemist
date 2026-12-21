import {isDeepStrictEqual as same} from 'node:util'
import {assign, decide, rehearse, replay, simulate} from './engine.mjs'

// These are the settings supported by the local engine, not live flag definitions.
const assignment = {audience: 'staff', percent: 0, pilot: 3, expanded: 30, b: 33, cOfRemainder: 50}
const events = {view: 'view', exposure: 'exposure', loaded: 'loaded', open: 'open', outcome: 'outcome', windowMs: 600_000}
const arms = ['A', 'B', 'C']
const required = [
  {id: 'designs', label: 'Footer designs', detail: 'Build the three footers behind a disabled flag.'},
  {id: 'assignment', label: 'Staff assignment', detail: 'Keep the same design for each participant as the pilot grows.'},
  {id: 'events', label: 'Views and opens', detail: 'Record the first visible footer and any qualifying open.'},
]

export function build({title, hypothesis, label, hint}, control) {
  return {
    title, hypothesis,
    designs: {
      A: {button: control, hint: null},
      B: {button: label, hint: null},
      C: {button: control, hint},
    },
    assignment: {...assignment},
    events: {...events},
  }
}

export function footer(artifact, arm) {
  if (arm !== null && !arms.includes(arm)) throw new RangeError('Expected A, B, C or null')
  const {button, hint} = artifact.designs[arm ?? 'A']
  return {button, hint}
}

function matchesBrief(artifact, plan, control) {
  const {title, hypothesis, label, hint} = plan
  return [title, hypothesis, label, hint, control].every(text => typeof text === 'string' && text.trim()) &&
    label.trim() !== control.trim() && artifact?.title === title && artifact.hypothesis === hypothesis &&
    same(artifact.designs, build(plan, control).designs) &&
    same(footer(artifact, null), {button: control, hint: null}) &&
    same(footer(artifact, 'A'), {button: control, hint: null}) &&
    same(footer(artifact, 'B'), {button: label, hint: null}) &&
    same(footer(artifact, 'C'), {button: control, hint})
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

export function review(artifact, plan, control) {
  const designs = matchesBrief(artifact, plan, control)
  const routing = checkAssignment(artifact?.assignment)
  const tracking = checkEvents(artifact?.events)
  return [
    {...required[0], ok: designs, detail: designs
      ? 'A keeps the original. B changes the button. C adds only the hint.'
      : 'The saved brief or footer designs do not match. Rebuild from the current brief.'},
    {...required[1], ok: routing, detail: routing
      ? 'Built with enrollment off. Widening the sample keeps each participant in the same group.'
      : 'Check staff access, disabled enrollment and the order of the two flags.'},
    {...required[2], ok: tracking, detail: tracking
      ? 'All three designs count new findings opened within 10 minutes of the first view.'
      : 'View or open tracking is missing or does not match the 10-minute goal.'},
  ]
}

// Read back the artifact supplied by the controller, never a previous pass result.
export function verify(artifact, plan, control) {
  const checks = review(artifact, plan, control).map(({label, detail, ok}) => ({label, detail, ok}))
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

// A saved rehearsal by itself (including one from the old simulator) cannot
// authorize a pilot. All three changes must match this round's deployed copy.
export function progress({plan, round, phase, release, rehearsal}, control) {
  const changes = required.map(piece => {
    const check = release?.reviews?.find(item => item.id === piece.id)
    if (!check) return {...piece, status: release ? 'review' : 'planned'}
    if (check.ok !== true) return {...piece, status: 'failed', detail: check.detail}
    const sent = Object.hasOwn(release.deployed, piece.id)
    return {...piece, status: sent ? 'deployed' : 'merged', detail: check.detail}
  })
  const merged = changes.every(item => ['merged', 'deployed'].includes(item.status))
  const deployed = changes.every(item => item.status === 'deployed')
  let issue = null
  if (release) {
    if (release.round !== round || !same(release.candidate, build(plan, control))) {
      issue = 'The build no longer matches this brief.'
    } else if (release.reviews && !merged) {
      issue = 'Not all changes passed review.'
    } else if (deployed && !same(release.deployed, release.candidate)) {
      issue = 'The deployment doesn’t match the reviewed build.'
    } else if (rehearsal && (!deployed || !rehearsal.ok || !same(rehearsal, verify(release.deployed, plan, control)))) {
      issue = 'The deployed changes haven’t passed all checks.'
    }
  }
  const ready = deployed && !issue && rehearsal?.ok === true
  const automatic = Boolean(phase === 'draft' && release && !issue && !ready)
  let stage = merged ? 'verify' : 'build'
  if (ready) stage = 'launch'
  if (phase === 'pilot' || phase === 'expanded') {
    stage = 'monitor'
    if (!ready) issue = 'No verified build for this pilot. Stop before trying another round.'
  }
  if (phase === 'stopped') stage = 'conclude'
  return {stage, changes, merged, deployed, ready, automatic, issue}
}

// One simulated release event per write, so a restart can pick up at the
// first outstanding change. Only the lab, never a client, can run these steps.
export function prepareNext({release, plan}, control) {
  if (!release.reviews) {
    const reviews = review(release.candidate, plan, control)
    const ok = reviews.every(item => item.ok)
    return [{release: {...release, reviews}}, ok ? 'Reviewed and merged three simulated PRs' : 'Review blocked the build']
  }
  const pending = required.find(piece => !Object.hasOwn(release.deployed, piece.id))
  if (pending) {
    const deployed = {...release.deployed, [pending.id]: release.candidate[pending.id]}
    return [{release: {...release, deployed}}, `Deployed locally: ${pending.label}`]
  }
  const rehearsal = verify(release.deployed, plan, control)
  return [{rehearsal}, rehearsal.ok ? 'Verified the deployment and passed A/A' : 'Verification failed']
}
