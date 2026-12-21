const $ = selector => document.querySelector(selector)
const checkpoints = [...document.querySelectorAll('.checkpoint')]
const meter = [...document.querySelectorAll('#step .meter path')]
const changeRows = {designs: $('#designs-change'), assignment: $('#allocation'), events: $('#events-change')}
const labels = {planned: 'Planned', review: 'In review', failed: 'Needs work', merged: 'Merged', deployed: 'Deployed'}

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
  $('#run-plan').scrollIntoView({block: 'start'})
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
  step.setAttribute('aria-label', `Step ${index + 1} of ${checkpoints.length}, ${name}. Show in run plan`)
  if (step.dataset.stage && step.dataset.stage !== stage) {
    const cue = step.parentElement
    cue.classList.remove('turn')
    void cue.offsetWidth
    cue.classList.add('turn')
  }
  step.dataset.stage = stage
}

function preparation({plan, run, rehearsal}) {
  $('#build-copy').textContent = run.merged ? 'All three simulated PRs merged with enrollment off.'
    : run.automatic ? 'Chemist is reviewing the three local changes.'
    : 'Copilot prepares these changes with enrollment off. PRs and deployments are simulated.'
  $('#variant-copy').textContent = `B: “${plan.label}”. C: “${plan.hint}” above the original button.`
  for (const {id, detail, status} of run.changes) {
    const row = changeRows[id]
    row.querySelector('summary span').textContent = labels[status]
    row.querySelector('.receipt').textContent = detail
  }
  $('#verify-copy').textContent = run.ready ? 'The deployed build passed with enrollment off.'
    : run.issue ?? (run.deployed ? 'Checking the deployed footers, flags and events.'
      : 'All three changes must deploy before the identical-design check.')
  $('#deployments').replaceChildren(...run.changes.map(({label, status}) => {
    const row = document.createElement('li')
    const receipt = document.createElement('span')
    receipt.textContent = status === 'merged' ? 'Waiting for deploy' : labels[status]
    row.append(label, receipt)
    return row
  }))
  $('#rehearsal').hidden = !rehearsal || !run.merged
  if (rehearsal && !rehearsal.ok) $('#rehearsal').open = true
}

function monitoring({pilot, expanded, draft, cleanup}) {
  $('#launch-copy').textContent = pilot ? `Started with ${pilot.enrolled} simulated staff at 3%.`
    : 'You decide when to invite 90 of 3,000 simulated staff. No one has joined yet.'
  const snapshot = expanded ?? pilot
  if (!snapshot) return
  const viewers = snapshot.arms.reduce((sum, arm) => sum + arm.viewers, 0)
  const opens = snapshot.arms.reduce((sum, arm) => sum + arm.opens, 0)
  const failures = snapshot.checks.filter(item => !item.ok).map(item => item.label)
  const health = failures.length ? `Check ${failures.join(', ')}.` : 'All rollout checks passed.'
  $('#monitor-copy').textContent = `${opens} of ${viewers} viewers opened a new finding in time. ${health}`
  $('#conclude-copy').textContent = cleanup.length
    ? 'Enrollment is off. The Discussion and two cleanup PR drafts are saved locally. Nothing was posted.'
    : 'Enrollment is off. The Discussion draft is saved locally.'
  $('#view-drafts').hidden = !draft
}

export function showPlan(state, previous) {
  const {run, phase, percent, round, pilot, expanded, held, rehearsal} = state
  const done = phase === 'stopped'
  const current = checkpoints.findIndex(button => button.getAttribute('aria-controls') === run.stage)
  const deployed = run.changes.filter(change => change.status === 'deployed').length
  const health = (expanded ?? pilot)?.healthy
  const status = {
    build: run.merged ? '3 PRs merged' : run.automatic ? 'In review' : '3 changes',
    verify: run.ready ? `${rehearsal.checks.length} checks passed`
      : run.merged ? `${deployed} of 3 deployed` : 'After merge',
    launch: pilot ? '3% pilot' : run.ready ? 'Needs your approval' : 'After verification',
    monitor: done ? 'Results saved' : !pilot ? 'After launch'
      : !health || held ? `Holding at ${percent}%` : `${percent}% enrolled`,
    conclude: done ? 'Drafts saved' : pilot ? 'When you stop' : 'After pilot',
  }
  $('#round').textContent = `Round ${round}`
  preparation(state)
  monitoring(state)

  checkpoints.forEach((button, index) => {
    const id = button.getAttribute('aria-controls')
    const selected = index === current
    const locked = index > current
    const missing = pilot && !run.ready && (id === 'build' || id === 'verify')
    const blocked = selected && (run.issue || (id === 'monitor' && !health))
    const mark = blocked || missing ? 'blocked' : locked ? 'locked' : selected && !done ? 'now' : 'done'
    button.dataset.mark = mark
    button.querySelector('use').setAttribute('href', `#step-${mark}`)
    button.querySelector('span').textContent = missing ? 'No verified build' : blocked ? 'On hold' : status[id]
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
