const $ = selector => document.querySelector(selector)
const checkpoints = [...document.querySelectorAll('.checkpoint')]
const meter = [...document.querySelectorAll('#step .meter path')]
const labels = {
  missing: 'Missing', draft: 'Draft', review: 'In review', checks: 'Checks running', failed: 'Checks failed',
  blocked: 'Blocked', merged: 'Merged', deployed: 'Deployed',
  planned: 'Planned', building: 'Building', open: 'Opened', approved: 'Approved', closed: 'Closed',
}
const tones = {missing: 'danger', failed: 'danger', blocked: 'danger', closed: 'danger', merged: 'done', deployed: 'done'}
const counts = ['no', 'one', 'two', 'three', 'four']
const rows = new Map()

function element(tag, className, text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.textContent = text
  return node
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function every(total) {
  return total === 1 ? 'The PR' : total === 2 ? 'Both PRs' : `All ${total} PRs`
}

// Mirrors live.mjs: quiet after 5 minutes without a report, silent after 15.
function age(activity) {
  if (!activity?.at) return {minutes: 0, quiet: false, silent: false}
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(activity.at)) / 60_000))
  return {minutes, quiet: minutes >= 5, silent: minutes >= 15}
}

function ageText(activity) {
  const {minutes, quiet, silent} = age(activity)
  return silent ? 'Copilot hasn’t reported in a while. Ask in chat.' : quiet ? `Last update ${minutes} min ago` : ''
}

function disclose(button, open) {
  button.setAttribute('aria-expanded', String(open))
  document.getElementById(button.getAttribute('aria-controls')).hidden = !open
}

for (const button of checkpoints) {
  button.onclick = () => disclose(button, button.getAttribute('aria-expanded') !== 'true')
}

export function focusPlan() {
  const current = $('#steps [aria-current="step"]')
  disclose(current, true)
  current.focus({preventScroll: true})
  // The method sits just under the brief, so scroll only as far as the step needs.
  current.scrollIntoView({block: 'nearest'})
}

$('#step').onclick = focusPlan

// Mirror the plan in the footer and ease in the next decision when the step turns.
function showStep(stage, marks) {
  const index = checkpoints.findIndex(button => button.getAttribute('aria-controls') === stage)
  const name = checkpoints[index].querySelector('strong').textContent
  const label = `Step ${index + 1} of ${checkpoints.length} · ${name}`
  const step = $('#step')
  marks.forEach((mark, position) => { meter[position].dataset.mark = mark })
  $('#step-label').textContent = label
  step.setAttribute('aria-label', `Step ${index + 1} of ${checkpoints.length}, ${name}. Show in Experiment method`)
  if (step.dataset.stage && step.dataset.stage !== stage) {
    const cue = step.parentElement
    cue.classList.remove('turn')
    void cue.offsetWidth
    cue.classList.add('turn')
  }
  step.dataset.stage = stage
}

// Rows are kept and updated in place, so focus on a linked PR survives each status change.
function row(id) {
  if (rows.has(id)) return rows.get(id)
  const item = element('li', 'pr')
  const head = element('div', 'pr-head')
  const title = element('strong')
  const chip = element('span', 'chip')
  head.append(title, chip)
  const meta = element('p', 'pr-meta')
  const waiting = element('span', 'waiting')
  const size = element('span', 'size')
  const link = element('a', 'linked', 'Linked PR')
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  const session = element('span', 'session', 'Own session')
  session.title = 'Copilot can work on this PR in its own session.'
  const now = element('span', 'now')
  const kid = element('span', 'kid mini')
  kid.setAttribute('aria-hidden', 'true')
  now.append(kid, 'Building now')
  const stale = element('span', 'stale')
  meta.append(now, waiting, size, link, session, stale)
  const detail = element('p', 'pr-detail muted')
  const flag = element('p', 'flag')
  flag.innerHTML = '<svg viewBox="0 0 26 26" aria-hidden="true"><use href="#step-blocked"/></svg>'
  const flagText = element('span')
  flag.append(flagText)
  const fix = element('p', 'fix muted', 'Checks failed → Copilot pushed a fix')
  item.append(head, meta, detail, flag, fix)
  const parts = {item, title, chip, waiting, size, link, session, now, kid, stale, detail, flag, flagText, fix}
  rows.set(id, parts)
  return parts
}

function pullRequests({mode, changes, approved, activity}) {
  const live = mode === 'live'
  const list = $('#changes')
  for (const id of rows.keys()) if (!changes.some(change => change.id === id)) rows.delete(id)
  const items = changes.map(change => {
    const parts = row(change.id)
    parts.item.dataset.status = change.status
    parts.title.textContent = change.title
    const chip = approved ? labels[change.status] : change.size ?? ''
    if (parts.chip.textContent && parts.chip.textContent !== chip) {
      parts.chip.classList.remove('turn')
      void parts.chip.offsetWidth
      parts.chip.classList.add('turn')
    }
    parts.chip.textContent = chip
    parts.chip.hidden = !chip
    parts.chip.dataset.tone = approved ? tones[change.status] ?? '' : change.flag ? 'danger' : ''
    parts.waiting.textContent = approved ? change.waiting ?? '' : ''
    parts.waiting.hidden = !parts.waiting.textContent
    parts.size.textContent = approved && change.size ? change.size : ''
    parts.size.hidden = !parts.size.textContent
    parts.link.hidden = !change.linked
    parts.link.textContent = change.number ? `PR #${change.number}` : 'Linked PR'
    parts.session.hidden = !approved || live
    if (change.linked) parts.link.href = change.linked
    const building = Boolean(change.building)
    parts.item.toggleAttribute('data-building', building)
    parts.now.hidden = !building
    parts.kid.classList.toggle('still', building && age(activity).silent)
    parts.stale.textContent = building ? ageText(activity) : ''
    parts.stale.hidden = !parts.stale.textContent
    const note = building ? activity.note ?? change.note : change.note
    const explain = !approved || ['missing', 'blocked'].includes(change.status)
    parts.detail.textContent = (live && approved && note) || (explain ? change.detail : '')
    parts.detail.hidden = !parts.detail.textContent
    parts.flag.hidden = !change.flag
    parts.flagText.textContent = change.flag ? `${change.flag}. ${change.alternative}` : ''
    parts.fix.hidden = !change.fixed
    return parts.item
  })
  if (items.some((item, index) => list.children[index] !== item) || list.children.length !== items.length) {
    list.replaceChildren(...items)
  }
}

// While Copilot plans a live build, NanoKid stands in for the PR list.
function showActivity({mode, run, github}) {
  const planning = mode === 'live' && run.activity?.state === 'planning'
  $('#activity').hidden = !planning
  if (planning) {
    $('#activity .kid').classList.toggle('still', age(run.activity).silent)
    $('#activity-note').textContent = run.activity.note ?? ''
    $('#activity-note').hidden = !run.activity.note
    $('#activity-age').textContent = ageText(run.activity)
    $('#activity-age').hidden = !$('#activity-age').textContent
  }
  const note = mode !== 'live' || !github?.message || !run.changes.some(change => change.linked) ? ''
    : github.connected ? github.message : `${github.message}. Showing what Copilot reported.`
  $('#github-note').textContent = note
  $('#github-note').hidden = !note
}

// Ages are relative to now, so a quiet agent shows up without a new state.
export function showAges(state) {
  if (state?.mode !== 'live') return
  showActivity(state)
  pullRequests(state.run)
}

function preparation({mode, run, rehearsal}) {
  const live = mode === 'live'
  const total = run.changes.length
  const merged = run.changes.filter(change => ['merged', 'deployed'].includes(change.status)).length
  const copy = run.issue && !run.automatic ? run.issue
    : live && !run.proposed ? (run.activity?.state === 'planning' ? '' : 'Ask Copilot in chat to propose the PRs for this brief.')
    : !run.approved ? ''
    : live ? (run.merged ? `${every(total)} merged.` : `${merged} of ${plural(total, 'PR')} merged.`)
    : run.merged ? `${every(total)} merged with enrollment off.`
    : `${merged} of ${total} PRs merged. Enrollment stays off.`
  $('#build-copy').textContent = copy
  $('#build-copy').hidden = !copy
  pullRequests(run)
  if (live) {
    $('#verify-copy').textContent = run.verified ? 'Every PR merged with its checks green.'
      : run.issue ?? (run.merged ? 'Waiting for checks to finish on the merged PRs.' : `${every(total)} must merge before Verify.`)
    $('#deployments').replaceChildren(...(run.merged ? run.facts : run.changes).map(({title, status, detail, ok}) => {
      const item = document.createElement('li')
      const text = run.merged ? detail : status === 'merged' ? 'Merged' : 'Not merged yet'
      const label = element('span', '', text)
      if (run.merged && !ok) label.dataset.tone = 'danger'
      item.append(title, label)
      return item
    }))
    $('#rehearsal').hidden = true
    return
  }
  $('#verify-copy').textContent = run.ready ? 'The deployed build passed with enrollment off.'
    : run.issue ?? (run.deployed ? 'Checking the deployed changes, flags and events.'
      : `${every(total)} must deploy before the A/A check.`)
  $('#deployments').replaceChildren(...run.changes.map(({title, status}) => {
    const item = document.createElement('li')
    item.append(title, element('span', '', status === 'merged' ? 'Waiting on deploy' : labels[status] ?? 'Not started'))
    return item
  }))
  $('#rehearsal').hidden = !rehearsal || !run.merged
  if (rehearsal && !rehearsal.ok) $('#rehearsal').open = true
}

function monitoring({mode, run, pilot, expanded, draft, cleanup}) {
  const live = mode === 'live'
  $('#launch-note').hidden = live
  $('#view-results').hidden = live
  if (live) {
    $('#launch-copy').textContent = `${run.locked} to show the variants to people. No one is enrolled.`
    $('#monitor-copy').textContent = 'Results need a feature flag connection.'
    $('#conclude-copy').textContent = 'Copilot drafts the findings after a launch.'
    $('#view-drafts').hidden = true
    return
  }
  $('#launch-copy').textContent = pilot ? `Started with ${pilot.enrolled} people at 3%.`
    : 'You decide when to invite 90 of 3,000 eligible people. No one has joined yet.'
  const snapshot = expanded ?? pilot
  if (!snapshot) return
  const viewers = snapshot.arms.reduce((sum, arm) => sum + arm.viewers, 0)
  const opens = snapshot.arms.reduce((sum, arm) => sum + arm.opens, 0)
  const failures = snapshot.checks.filter(item => !item.ok).map(item => item.label)
  const health = failures.length ? `Check ${failures.join(', ')}.` : 'All rollout checks passed.'
  $('#monitor-copy').textContent = `${opens} of ${viewers} viewers met the success metric. ${health}`
  $('#conclude-copy').textContent = cleanup.length
    ? `Enrollment is off. The Discussion and ${counts[cleanup.length] ?? cleanup.length} cleanup PR drafts are ready for review. Nothing has been posted.`
    : 'Enrollment is off. The Discussion draft is ready for review.'
  $('#view-drafts').hidden = !draft
}

export function showPlan(state, previous) {
  const {mode, run, phase, percent, round, pilot, expanded, held, rehearsal} = state
  const live = mode === 'live'
  const done = phase === 'stopped'
  const current = checkpoints.findIndex(button => button.getAttribute('aria-controls') === run.stage)
  const total = run.changes.length
  const deployed = run.changes.filter(change => change.status === 'deployed').length
  const merged = run.changes.filter(change => ['merged', 'deployed'].includes(change.status)).length
  const health = (expanded ?? pilot)?.healthy
  const status = live ? {
    build: !run.proposed ? (run.activity?.state === 'planning' ? 'Planning' : 'Needs a plan')
      : !run.approved ? 'Plan needs approval' : run.merged ? `${plural(total, 'PR')} merged` : `${merged} of ${total} merged`,
    verify: run.verified ? 'Checks passed' : run.merged ? 'Checking' : 'After merge',
    launch: run.verified ? run.locked : 'After verification',
    monitor: 'After launch',
    conclude: 'After monitoring',
  } : {
    build: !run.approved ? 'Plan needs approval' : run.merged ? `${total} PRs merged` : `${merged} of ${total} merged`,
    verify: run.ready ? `${rehearsal.checks.length} checks passed`
      : run.merged ? `${deployed} of ${total} deployed` : 'After merge',
    launch: pilot ? '3% pilot' : run.ready ? 'Needs your approval' : 'After verification',
    monitor: done ? 'Results saved' : !pilot ? 'After launch'
      : !health || held ? `Holding at ${percent}%` : `${percent}% enrolled`,
    conclude: done ? 'Drafts saved' : pilot ? 'When you stop' : 'After pilot',
  }
  $('#round').textContent = `Round ${round}`
  preparation(state)
  monitoring(state)
  showActivity(state)

  checkpoints.forEach((button, index) => {
    const id = button.getAttribute('aria-controls')
    const selected = index === current
    const locked = index > current
    const missing = pilot && !run.ready && (id === 'build' || id === 'verify')
    const blocked = selected && (run.issue || (id === 'monitor' && !health))
    // A verified live build stops at Launch: it stays open to explain why, behind a padlock.
    const gated = live && ['launch', 'monitor', 'conclude'].includes(id)
    const mark = blocked || missing ? 'blocked' : locked || gated ? 'locked' : selected && !done ? 'now' : 'done'
    button.dataset.mark = mark
    // Unlocked steps sit in a carbon ring; a locked step keeps its padlock.
    button.querySelector('.glyph use').setAttribute('href', mark === 'locked' ? '#step-locked' : `#mark-${mark}`)
    button.querySelector('.status').textContent = missing ? 'No verified build' : blocked ? 'On hold' : status[id]
    if (selected) button.setAttribute('aria-current', 'step')
    else button.removeAttribute('aria-current')
    button.disabled = locked
    // Keep the evidence someone is reading open while the next step starts.
    if (locked || !previous || previous.run.stage !== run.stage || previous.round !== round) {
      const inspecting = !locked && button.nextElementSibling.contains(document.activeElement)
      disclose(button, selected || inspecting)
    }
  })
  showStep(run.stage, checkpoints.map(button => button.dataset.mark))
}
