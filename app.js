import {setupAppearance} from './appearance.js'
import {focusPlan, showPlan} from './run-plan.js'

const $ = selector => document.querySelector(selector)
const tabs = [...document.querySelectorAll('[role="tab"]')]
const cards = [...document.querySelectorAll('.variant')]
const samples = [...document.querySelectorAll('[data-preview]')]
const firstSeen = new Map()
const briefFields = ['title', 'hypothesis', 'goal', 'audience', 'surface']
const variantFields = ['name', 'description', 'reference', 'pr']
const stages = {live: 'Live today', described: 'Described', preview: 'Preview', flag: 'Live behind flag'}
const captions = {live: 'Live', preview: 'PR preview', flag: 'Live'}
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

// Close on a click that starts and ends on the backdrop, so a text selection
// dragged out of a field doesn't dismiss the dialog.
for (const dialog of document.querySelectorAll('dialog')) {
  let fromBackdrop = false
  const outside = event => {
    const box = dialog.getBoundingClientRect()
    return event.target === dialog && (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom)
  }
  dialog.addEventListener('pointerdown', event => { fromBackdrop = outside(event) })
  dialog.addEventListener('click', event => {
    if (fromBackdrop && outside(event)) dialog.close()
    fromBackdrop = false
  })
}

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
  $('#cohort').textContent = `${state.expanded ? '30% rollout' : '3% pilot'} · ${result.enrolled} enrolled`
  $('#explanation').textContent = `${viewers} viewers. ${state.expanded ? 'The pilot is included, not added again.' : 'Each viewer counts once.'}`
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

// Each PR moves draft → review → checks → merged → deployed, then the A/A check runs.
const flow = {planned: 0, missing: 0, draft: 0, review: 1, blocked: 1, checks: 2, failed: 2, merged: 3, deployed: 4}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function preparing({changes}) {
  const count = status => changes.filter(change => change.status === status).length
  const done = changes.reduce((sum, change) => sum + flow[change.status], 0)
  let label = 'Running the A/A check…'
  if (count('draft')) label = `Opening ${plural(count('draft'), 'PR')}…`
  else if (count('failed')) label = 'Copilot is fixing a check…'
  else if (count('review')) label = 'Waiting on code owners…'
  else if (count('checks')) label = 'Running checks…'
  else if (count('merged')) label = `Deploying ${count('deployed') + 1} of ${changes.length}…`
  return [(done + 0.5) / (changes.length * 4 + 1), label]
}

function names(ids) {
  return ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}` : ids[0]
}

function decision() {
  if (!state.plan) return
  const next = state.choices[0]
  const last = state.expanded ?? state.pilot
  const {run, held, percent} = state
  const large = run.changes.filter(change => change.flag).map(change => change.id)
  const copy = {
    build: run.issue ? ['Build on hold', run.issue]
      : large.length ? ['Review the build plan', `${names(large)} ${large.length > 1 ? 'look' : 'looks'} too big for one experiment. Check the smaller option before you approve.`]
      : ['Review the build plan', `Approve to let Copilot open ${plural(run.changes.length, 'PR')} with enrollment off.`],
    working: run.stage === 'build'
      ? ['Building the changes', 'PRs move on their own. Nothing is needed from you yet.']
      : ['Verifying the build', 'Checking the deployment before anyone joins.'],
    start: ['Ready for your approval', 'All checks passed. The pilot invites 90 people.'],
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
    primary.style.setProperty('--done', String(done))
  }
  $('#stop').hidden = !state.choices.slice(1).some(option => option.action === 'stop')
  const hold = state.choices.find(option => option.action === 'hold')
  $('#hold').hidden = !hold
  if (hold) $('#hold').setAttribute('aria-label', hold.label)
  $('#stop').setAttribute('aria-label', 'Stop and draft findings')
  buttons()
}

function image(url) {
  return /^https:[^?#]+\.(png|jpe?g|gif|webp|avif|svg)([?#]|$)/i.test(url ?? '')
}

function referenceLabel(url) {
  const {hostname, pathname} = new URL(url)
  if (/(^|\.)figma\.com$/i.test(hostname)) return 'Figma design'
  if (/storybook|chromatic/i.test(hostname + pathname)) return 'Storybook story'
  if (image(url)) return 'Screenshot'
  return `Reference on ${hostname.replace(/^www\./, '')}`
}

// Cards grow with the run: description and reference, then the PR preview,
// then the variant live behind its flag. A is live from the start.
function variants() {
  for (const card of cards) {
    const design = state.designs.find(item => item.id === card.dataset.arm)
    card.hidden = !design
    if (!design) continue
    card.dataset.stage = design.stage
    card.querySelector('.name').textContent = design.name
    card.querySelector('.chip').textContent = stages[design.stage]
    card.querySelector('.description').textContent = design.description
    const reference = card.querySelector('.reference')
    reference.hidden = !design.reference
    if (design.reference) {
      reference.href = design.reference
      reference.textContent = referenceLabel(design.reference)
    }
    const pr = card.querySelector('.pr')
    pr.hidden = !design.pr
    if (design.pr) pr.href = design.pr
    card.querySelector('.links').hidden = !design.reference && !design.pr
    const thumb = card.querySelector('.thumb')
    const picture = thumb.querySelector('img')
    thumb.hidden = !image(design.reference)
    if (!thumb.hidden && picture.getAttribute('src') !== design.reference) {
      thumb.href = design.reference
      picture.onerror = () => { thumb.hidden = true }
      picture.src = design.reference
    }
    const specimen = card.querySelector('.specimen')
    specimen.hidden = !design.preview || design.stage === 'described'
    if (specimen.hidden) continue
    specimen.querySelector('figcaption').textContent = captions[design.stage]
    const hint = specimen.querySelector('.sample > span')
    hint.textContent = design.preview.hint ?? ''
    hint.hidden = !design.preview.hint
    specimen.querySelector('[data-preview]').textContent = design.preview.button
  }
}

function previews(value) {
  return JSON.stringify(value.designs.map(design => design.preview))
}

function render(next) {
  if (state && (next.revision < state.revision ||
    (next.revision === state.revision && (!next.run.issue || next.run.issue === state.run.issue)))) return
  const previous = state
  state = next
  const empty = !state.plan
  $('#connection').hidden = true
  $('#work').hidden = false
  $('#work').toggleAttribute('data-empty', empty)
  $('footer').hidden = empty
  $('#title').textContent = empty ? 'New experiment' : state.plan.title
  $('.hypothesis').hidden = empty
  $('#start').hidden = !empty
  $('#hypothesis').textContent = state.plan?.hypothesis ?? ''
  $('#edit').hidden = empty || state.phase !== 'draft'
  variants()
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
      previews(previous) !== previews(state)) {
    firstSeen.clear()
  }
  if ($('#allocation').open && !state.run.automatic) trace()
  if (!previous || previous.phase !== state.phase) {
    showTab(state.phase === 'draft' ? 'designs' : 'results')
  }
  const fromChat = previous && state.history.at(-1)?.source === 'Chat'
  $('#feedback').textContent = fromChat ? `${state.history.at(-1).label} in chat.` : ''
  if ($('#editor').open && editRevision !== state.revision) {
    $('#edit-error').textContent = 'The experiment changed. Copy your edits and reopen Edit details before saving.'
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
function field(name) {
  return $('#brief').elements.namedItem(name)
}

function fillBrief() {
  for (const key of briefFields) field(key).value = state.plan[key]
  for (const variant of state.plan.variants) {
    for (const key of variantFields) {
      if (field(`${variant.id}.${key}`)) field(`${variant.id}.${key}`).value = variant[key] ?? ''
    }
  }
  editRevision = state.revision
}

// Dismissing keeps unsaved edits for next time, unless the experiment has changed.
$('#edit').onclick = () => {
  if (editRevision !== state.revision) fillBrief()
  $('#edit-error').textContent = ''
  $('#editor').showModal()
}
for (const input of $('#brief').querySelectorAll('[type="url"]')) {
  input.oninput = () => input.setCustomValidity('')
  input.oninvalid = () => {
    if (input.validity.typeMismatch || input.validity.patternMismatch) input.setCustomValidity('Enter an http or https link.')
  }
}
$('#brief').onsubmit = event => {
  event.preventDefault()
  const value = name => field(name).value.replace(/\s+/g, ' ').trim()
  const patch = Object.fromEntries(briefFields.map(key => [key, value(key)]))
  patch.variants = state.plan.variants.map(({id}) => id === 'A' ? {id, description: value('A.description')} : {
    id, name: value(`${id}.name`), description: value(`${id}.description`),
    reference: value(`${id}.reference`) || null, pr: value(`${id}.pr`) || null,
  })
  apply('edit', editRevision, patch)
}

$('#copy-example').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#example').textContent)
    $('#example-copied').textContent = 'Prompt copied. Paste it in chat and change the details.'
  } catch {
    getSelection().selectAllChildren($('#example'))
    $('#example-copied').textContent = 'Clipboard unavailable. The prompt is selected for copying.'
  }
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
    const now = row.included ? `${row.current}, ${row.name}` : `A, ${row.name}, excluded`
    $('#assignment').textContent = `${row.actor} · 3%: ${row.pilot ?? 'out'} · 30%: ${row.expanded ?? 'out'} · Now: ${now}`
    if (!row.button) return
    $('#actor-hint').textContent = row.hint ?? ''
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
