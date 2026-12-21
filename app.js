import {setupAppearance} from './appearance.js'
import {focusPlan, showPlan} from './run-plan.js'

const $ = selector => document.querySelector(selector)
const tabs = [...document.querySelectorAll('[role="tab"]')]
const samples = [...document.querySelectorAll('[data-preview]')]
const firstSeen = new Map()
let state
let saving = false
let asking = false
let editRevision
let reportURL

function element(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function showTab(id, moveFocus = false) {
  for (const tab of tabs) {
    const active = tab.getAttribute('aria-controls') === id
    tab.setAttribute('aria-selected', String(active))
    tab.tabIndex = active ? 0 : -1
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active
    if (active && moveFocus) tab.focus()
  }
}

tabs.forEach((tab, index) => {
  tab.onclick = () => showTab(tab.getAttribute('aria-controls'))
  tab.onkeydown = event => {
    const positions = {Home: 0, End: tabs.length - 1, ArrowLeft: index - 1, ArrowRight: index + 1}
    if (!Object.hasOwn(positions, event.key)) return
    event.preventDefault()
    const target = tabs[(positions[event.key] + tabs.length) % tabs.length]
    showTab(target.getAttribute('aria-controls'), true)
  }
})

setupAppearance(request)

$('#view-results').onclick = () => showTab('results', true)
$('#view-drafts').onclick = () => {
  showTab('results')
  $('#draft').focus()
}

for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close()

function problem(message) {
  $('#problem').hidden = !message
  $('#problem').textContent = message
}

async function request(path, input) {
  const response = await fetch(path, input ? {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input),
  } : {})
  const result = await response.json()
  if (!response.ok) {
    if (response.status === 409) render(await request('/state'))
    throw new Error(result.error)
  }
  return result
}

function checks(id, items) {
  $(id).replaceChildren(...items.map(check => {
    const row = document.createElement('li')
    row.classList.toggle('failed', !check.ok)
    row.append(element('strong', `${check.ok ? '' : 'Failed: '}${check.label}`), element('p', check.detail))
    return row
  }))
  return `${items.filter(check => check.ok).length} of ${items.length} passed`
}

function table(id, data) {
  $(id).replaceChildren(...data.map(([name, ...values]) => {
    const row = document.createElement('tr')
    const head = document.createElement('th')
    head.scope = 'row'
    const label = element('span', name)
    label.className = 'letter'
    head.append(label)
    row.append(head, ...values.map(value => element('td', value)))
    return row
  }))
}

function cleanupDrafts(drafts) {
  return drafts.map(({title, body}) => {
    const details = document.createElement('details')
    details.className = 'line'
    details.append(element('summary', title), element('p', body))
    return details
  })
}

function results() {
  const result = state.expanded ?? state.pilot
  $('#empty').hidden = Boolean(result)
  $('#comparison').hidden = !result
  $('#report').hidden = !state.draft
  $('#copied').textContent = ''
  if (reportURL) URL.revokeObjectURL(reportURL)
  if (!result) {
    $('#empty-copy').textContent = state.run.ready
      ? 'The pilot is ready for your approval. Previews and rehearsal visits don’t count.'
      : 'Results begin when you approve the 3% pilot. Build and verification visits stay separate.'
    return
  }
  const viewers = result.arms.reduce((sum, row) => sum + row.viewers, 0)
  $('#cohort').textContent = `${state.expanded ? '30% rollout' : '3% pilot'} · ${result.enrolled} simulated staff`
  $('#explanation').textContent = `${viewers} saw the footer. ${state.expanded ? 'The pilot is included, not added again.' : 'Each viewer counts once.'}`
  table('#rates', state.comparison.map(row => [row.id, `${row.opens} / ${row.viewers}`, row.rate, row.difference]))
  table('#health-table', result.arms.map(row => [row.id, row.assigned, row.failures, row.p95Ms === null ? '—' : `${row.p95Ms} ms`]))
  $('#health-label').textContent = checks('#health-checks', result.checks)
  $('#health').open = !result.healthy
  if (state.draft) {
    $('#draft').value = state.draft
    reportURL = URL.createObjectURL(new Blob([state.draft], {type: 'text/markdown'}))
    $('#download').href = reportURL
    $('#cleanup-title').hidden = !state.cleanup.length
    $('#cleanup').replaceChildren(...cleanupDrafts(state.cleanup))
  }
}

function history() {
  const rows = state.history.slice().reverse().map(entry => {
    const row = element('li', entry.label)
    const stamp = new Date(entry.at).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})
    row.append(element('small', `Round ${entry.round} · ${entry.source} · ${stamp}`))
    if (entry.draft) {
      const details = document.createElement('details')
      details.append(element('summary', 'Read drafts'), element('pre', entry.draft), ...cleanupDrafts(entry.cleanup ?? []))
      row.append(details)
    }
    return row
  })
  $('#timeline').replaceChildren(...(rows.length ? rows : [element('li', 'No decisions yet.')]))
  $('#say').textContent = state.choices.map(choice => `“${choice.prompt}”`).join(' or ') || '“Chemist, how is the build going?”'
  $('#suggestions').replaceChildren(...state.choices.map(choice => element('p', choice.prompt)))
}

function buttons() {
  const busy = saving || state.run.automatic
  $('#primary').disabled = $('#stop').disabled = $('#hold').disabled = busy
  $('#edit').disabled = busy
  $('#brief [type=submit]').disabled = saving
  $('#chat').disabled = busy || asking
  $('#chat span').textContent = asking ? 'Waiting…' : state.canPrompt ? 'Ask in chat' : 'Use chat'
}

// Preparation is one review, three deploys and one check. Count the finished ones.
function preparing({merged, changes}) {
  const deployed = changes.filter(change => change.status === 'deployed').length
  if (!merged) return [0, 'Reviewing 3 changes…']
  if (deployed < 3) return [1 + deployed, `Deploying ${deployed + 1} of 3…`]
  return [4, 'Running checks…']
}

function decision() {
  const next = state.choices[0]
  const last = state.expanded ?? state.pilot
  const {run, held, percent} = state
  const copy = {
    build: run.issue ? ['Build on hold', run.issue] : ['Ready to build', 'Copilot will verify the changes and wait for your approval.'],
    working: run.stage === 'build'
      ? ['Reviewing the changes', 'You don’t need to do anything yet.']
      : ['Verifying the build', 'Checking the local deployment before anyone joins.'],
    start: ['Ready for your approval', 'All checks passed. The pilot includes 90 simulated staff.'],
    expand: held ? ['Holding at 3%', 'No one else joins until you expand.']
      : ['Pilot checks passed', 'Keep the first 90 assignments and invite 810 more.'],
    stop: last?.healthy && !run.issue
      ? [held ? `Holding at ${percent}%` : 'Ready to wrap up', 'Stop enrollment and save the findings and cleanup drafts.']
      : ['Rollout on hold', run.issue ?? 'Review the failed checks in Results. You can stop now.'],
    repeat: ['Enrollment off', 'A new round keeps these drafts in History.'],
  }
  const [title, reason] = copy[next?.action ?? 'working']
  $('#next').textContent = title
  $('#reason').textContent = reason
  const primary = $('#primary')
  primary.toggleAttribute('data-busy', !next)
  if (next) {
    primary.textContent = next.label
    primary.style.removeProperty('--done')
  } else {
    const [done, label] = preparing(run)
    primary.textContent = label
    primary.style.setProperty('--done', String((done + 0.5) / 5))
  }
  $('#stop').hidden = !state.choices.slice(1).some(option => option.action === 'stop')
  const hold = state.choices.find(option => option.action === 'hold')
  $('#hold').hidden = !hold
  if (hold) $('#hold').setAttribute('aria-label', hold.label)
  $('#stop').setAttribute('aria-label', 'Stop and draft findings')
  buttons()
}

function render(next) {
  if (state && (next.revision < state.revision ||
    (next.revision === state.revision && (!next.run.issue || next.run.issue === state.run.issue)))) return
  const previous = state
  state = next
  $('#connection').hidden = true
  $('#work').hidden = $('footer').hidden = false
  $('#title').textContent = state.plan.title
  $('#hypothesis').textContent = state.plan.hypothesis
  $('#edit').hidden = state.phase !== 'draft'
  $('#goal').textContent = state.goal
  $('#sample-hint').textContent = state.designs.C.hint
  for (const sample of samples) sample.textContent = state.designs[sample.dataset.preview].button
  $('#earlier').hidden = !state.previousRehearsal
  if (state.previousRehearsal) checks('#earlier-checks', state.previousRehearsal.checks)
  if (state.run.merged && state.rehearsal) $('#proof-label').textContent = checks('#proof', state.rehearsal.checks)
  showPlan(state, previous)
  if (!previous) {
    // Lay out the first plan before enabling transitions, so no panel unfolds on load.
    getComputedStyle($('#steps')).height
    document.documentElement.dataset.settled = ''
  }
  results()
  history()
  decision()
  if (!previous || previous.percent !== state.percent || previous.round !== state.round ||
      previous.plan.label !== state.plan.label || previous.plan.hint !== state.plan.hint) {
    firstSeen.clear()
  }
  if ($('#allocation').open && !state.run.automatic) trace()
  if (!previous || previous.phase !== state.phase) {
    showTab(state.phase === 'draft' ? 'designs' : 'results')
  }
  const fromChat = previous && state.history.at(-1)?.source === 'Chat'
  $('#feedback').textContent = fromChat ? `${state.history.at(-1).label} in chat.` : ''
  if ($('#editor').open && editRevision !== state.revision) {
    $('#edit-error').textContent = 'The experiment changed. Copy your edits and reopen the brief before saving.'
  }
}

async function apply(action, revision, patch) {
  if (saving) return
  saving = true
  buttons()
  problem('')
  $('#feedback').textContent = $('#edit-error').textContent = ''
  try {
    const next = await request('/apply', {action, revision, patch})
    if (action === 'edit') $('#editor').close()
    render(next)
  } catch (error) {
    if ($('#editor').open) $('#edit-error').textContent = error.message
    else problem(error.message)
    return
  } finally {
    saving = false
    buttons()
  }
  if (action === 'build') focusPlan()
  else if (action === 'hold') $('#primary').focus()
  else showTab(state.phase === 'draft' ? 'designs' : 'results', true)
}

// Don't let a press begin on one decision and end on a different one.
for (const button of [$('#primary'), $('#stop'), $('#hold')]) {
  let pressedRevision
  button.onpointerdown = () => { pressedRevision = saving ? null : state.revision }
  button.onkeydown = event => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    if (event.repeat) event.preventDefault()
    else pressedRevision = state.revision
  }
  button.onclick = event => {
    const revision = pressedRevision
    pressedRevision = undefined
    if (event.detail > 1 || revision === null || !state.choices.length) return
    if (revision !== undefined && revision !== state.revision) {
      return problem('The experiment changed. Review the new step before deciding.')
    }
    apply(button.id === 'primary' ? state.choices[0].action : button.id, state.revision)
  }
}
$('#edit').onclick = () => {
  editRevision = state.revision
  for (const [key, value] of Object.entries(state.plan)) $('#brief').elements.namedItem(key).value = value
  $('#edit-error').textContent = ''
  $('#editor').showModal()
}
$('#brief').onsubmit = event => {
  event.preventDefault()
  apply('edit', editRevision, Object.fromEntries(new FormData(event.target)))
}

$('#chat').onclick = async () => {
  if (!state.canPrompt) return $('#shortcut').showModal()
  asking = true
  buttons()
  problem('')
  $('#feedback').textContent = ''
  try {
    const result = await request('/prompt', {revision: state.revision})
    render(result.state)
    $('#feedback').textContent = result.changed ? 'Decision saved from Copilot.' : 'No decision recorded.'
  } catch (error) {
    problem(`${error.message} You can also type the prompt in History.`)
  } finally {
    asking = false
    buttons()
  }
}

$('#copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(state.draft)
    $('#copied').textContent = 'Draft copied.'
  } catch {
    $('#draft').select()
    $('#copied').textContent = 'Clipboard unavailable. The draft is selected for manual copying.'
  }
}

async function trace() {
  const number = $('#actor').valueAsNumber
  const revision = state.revision
  $('.trace').hidden = true
  $('#assignment').textContent = ''
  if (!$('#actor').checkValidity()) return
  try {
    const row = await request('/participant', {number})
    if (revision !== state.revision || number !== $('#actor').valueAsNumber) return
    const now = row.included ? `Design ${row.current}` : 'original, excluded'
    $('#assignment').textContent = `${row.actor} · 3%: ${row.pilot ?? 'out'} · 30%: ${row.expanded ?? 'out'} · Now: ${now}`
    $('#actor-hint').textContent = row.hint
    $('#actor-hint').hidden = !row.hint
    $('#actor-button').textContent = row.button
    $('#actor-button').onclick = () => preview(row.current, $('#actor-button'))
    $('.trace').hidden = false
  } catch (error) {
    $('#assignment').textContent = error.message
  }
}
$('#allocation').ontoggle = () => {
  if ($('#allocation').open) trace()
}
$('#actor').oninput = () => {
  firstSeen.delete($('#actor-button'))
  $('.trace').hidden = true
  $('#assignment').textContent = ''
}
$('#lookup').onsubmit = event => {
  event.preventDefault()
  trace()
}

// Start the clock on the first visible sample, not when results load.
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting && !document.hidden && !firstSeen.has(entry.target)) {
      firstSeen.set(entry.target, performance.now())
    }
  }
})
function observe() {
  observer.disconnect()
  if (!document.hidden) for (const button of [...samples, $('#actor-button')]) observer.observe(button)
}
document.addEventListener('visibilitychange', observe)
for (const sample of samples) sample.onclick = () => preview(sample.dataset.preview, sample)

function preview(arm, button) {
  const trial = $('#trial')
  const openedAt = firstSeen.get(button) ?? performance.now()
  const elapsed = () => Math.round(performance.now() - openedAt)
  const clicked = elapsed()
  const events = [[0, 'view', arm ?? 'A']]
  if (arm) events.push([0, 'exposure', arm])
  events.push([clicked, 'click'])
  trial.classList.remove('reached')
  $('#trial-title').textContent = `${arm ? `Design ${arm}` : 'Outside the pilot'} · Preview`
  $('#trial-message').textContent = '50 more findings loaded. Open a new one to try the goal.'
  $('#trial-detail').textContent = ''
  const rows = $('#rows')
  const packages = ['acorn', 'semver', 'debug', 'express', 'lodash', 'axios']
  rows.replaceChildren()
  let reached = false
  for (let id = 49; id <= 100; id++) {
    const pkg = packages[id % packages.length]
    const row = element('button', `#${id} · ${pkg}`)
    row.append(element('small', id > 50 ? 'New' : 'Already loaded'))
    row.setAttribute('aria-pressed', 'false')
    row.onclick = async () => {
      for (const item of rows.children) item.setAttribute('aria-pressed', String(item === row))
      $('#trial-detail').textContent = `Finding #${id} · ${pkg} dependency in example/service-${id}.`
      const ms = elapsed()
      const visit = [...events, [ms, 'open', id]]
      if (arm && id > 50 && ms <= 600_000) visit.push([ms, 'outcome', id, arm])
      try {
        const receipt = await request('/preview', {arm, events: visit})
        if (!row.isConnected || !trial.open) return
        if (!receipt.ok) throw new Error('Preview events could not be attributed.')
        reached ||= receipt.opened
        if (row.getAttribute('aria-pressed') !== 'true') return
        trial.classList.toggle('reached', receipt.viewed && reached)
        $('#trial-message').textContent = !receipt.viewed ? 'Outside the test. This open is not counted as A.'
          : reached ? 'Goal met. One viewer, one qualifying open, even if you open more.'
          : id <= 50 ? 'Already on the first page. Try finding #51 or later.'
          : 'This open is outside the 10-minute window.'
      } catch (error) {
        if (row.isConnected) {
          trial.classList.remove('reached')
          $('#trial-message').textContent = error.message
        }
      }
    }
    rows.append(row)
  }
  const loaded = elapsed()
  for (let id = 51; id <= 100; id++) events.push([loaded, 'loaded', id, loaded - clicked])
  trial.showModal()
  rows.scrollTop = 0
  rows.children[2].focus({preventScroll: true})
  events.push([elapsed(), 'focus', 51])
}

const updates = new EventSource('/events')
updates.onmessage = event => {
  $('#connection').hidden = true
  render(JSON.parse(event.data))
  observe()
}
updates.onerror = () => {
  $('#connection').textContent = 'Reconnecting to Chemist. Reopen the canvas if this persists.'
  $('#connection').hidden = false
}
