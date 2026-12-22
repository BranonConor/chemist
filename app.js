import {setupAppearance} from './appearance.js'
import {focusPlan, showPlan} from './run-plan.js'

const $ = selector => document.querySelector(selector)
const tabs = [...document.querySelectorAll('[role="tab"]')]
const cards = [...document.querySelectorAll('.variant')]
const firstSeen = new Map()
const briefFields = ['title', 'hypothesis', 'goal', 'audience', 'surface']
const variantFields = ['name', 'description', 'image', 'pr']
const linkLimit = 8
// Mirrors lab.mjs: a bare raster file name from this experiment's assets folder.
const imageFile = /^[a-z0-9][\w-]*(?:\.[\w-]+)*\.(png|jpe?g|gif|webp)$/i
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
  if (!result) return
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
    repeat: ['Enrollment off', 'A new round keeps these drafts with the experiment.'],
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
  $('#suggestions').replaceChildren(...state.choices.map(choice => element('p', choice.prompt)))
  buttons()
}

function host(url) {
  return new URL(url).hostname.replace(/^www\./, '')
}

function reference({label, url}, icon = 'chain') {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  anchor.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><use href="#${icon}"/></svg>`
  anchor.append(element('span', label || host(url)))
  anchor.insertAdjacentHTML('beforeend', '<span class="sr">, opens in a new tab</span><svg class="away" viewBox="0 0 12 12" aria-hidden="true"><use href="#away"/></svg>')
  const item = document.createElement('li')
  item.append(anchor)
  return item
}

// Every card has the same three parts: a badge, one picture and its links.
// A's links point at today's code; B and C link their design resources.
function variants() {
  for (const card of cards) {
    const design = state.designs.find(item => item.id === card.dataset.arm)
    card.hidden = !design
    if (!design) continue
    card.querySelector('.name').textContent = design.name
    const picture = card.querySelector('.shot img')
    const placeholder = card.querySelector('.placeholder')
    const src = !design.image ? '' : /^https:/i.test(design.image) ? design.image : `/assets/${encodeURIComponent(design.image)}`
    picture.alt = design.description
    placeholder.querySelector('.caption').textContent = design.description
    if (picture.dataset.src !== src) {
      picture.dataset.src = src
      picture.hidden = !src
      placeholder.hidden = Boolean(src)
      placeholder.querySelector('strong').textContent = 'No image yet'
      picture.onerror = () => {
        picture.hidden = true
        placeholder.hidden = false
        placeholder.querySelector('strong').textContent = 'Image unavailable'
      }
      if (src) picture.src = src
      else picture.removeAttribute('src')
    }
    // Rebuild the list only when it changes, so a focused link keeps focus.
    const list = card.querySelector('.refs')
    const key = JSON.stringify([design.links, design.pr])
    if (list.dataset.key === key) continue
    list.dataset.key = key
    const items = design.links.map(item => reference(item))
    if (design.pr) items.push(reference({label: 'Linked PR', url: design.pr}, 'pull'))
    if (!items.length) items.push(element('li', 'No links yet'))
    list.replaceChildren(...items)
    list.classList.toggle('none', !design.links.length && !design.pr)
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
  if (state.run.merged && state.rehearsal) $('#proof-label').textContent = checks('#proof', state.rehearsal.checks)
  showPlan(state, previous)
  if (!previous) {
    // Lay out the first plan before enabling transitions, so no panel unfolds on load.
    getComputedStyle($('#steps')).height
    document.documentElement.dataset.settled = ''
  }
  results()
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

function linkRows(arm) {
  return $(`.link-list[data-arm="${arm}"] ul`)
}

function numberLinks(arm) {
  const rows = [...linkRows(arm).children]
  rows.forEach((row, index) => {
    row.querySelector('.link-label').setAttribute('aria-label', `${arm} link ${index + 1} label`)
    row.querySelector('.link-url').setAttribute('aria-label', `${arm} link ${index + 1} URL`)
    const remove = row.querySelector('button')
    remove.setAttribute('aria-label', `Remove ${arm} link ${index + 1}`)
    remove.title = 'Remove link'
  })
  linkRows(arm).hidden = !rows.length
  linkRows(arm).nextElementSibling.hidden = rows.length >= linkLimit
}

function addLink(arm, {label = '', url = ''} = {}) {
  const row = $('#link-row').content.firstElementChild.cloneNode(true)
  row.querySelector('.link-label').value = label
  row.querySelector('.link-url').value = url
  linkRows(arm).append(row)
  numberLinks(arm)
  return row
}

for (const group of document.querySelectorAll('.link-list')) {
  const arm = group.dataset.arm
  const add = group.querySelector(':scope > button')
  add.onclick = () => addLink(arm).querySelector('.link-label').focus()
  linkRows(arm).onclick = event => {
    const row = event.target.closest('button')?.closest('li')
    if (!row) return
    const next = row.nextElementSibling ?? row.previousElementSibling
    row.remove()
    numberLinks(arm)
    ;(next?.querySelector('button') ?? add).focus()
  }
}

function linksFor(arm) {
  const links = [...linkRows(arm).children].map(row => ({
    label: row.querySelector('.link-label').value.replace(/\s+/g, ' ').trim(),
    url: row.querySelector('.link-url').value.trim(),
  })).filter(item => item.url).map(({label, url}) => label ? {label, url} : {url})
  return links.length ? links : null
}

// Typed links must be http(s); images are https or a file from the assets folder.
function validate(target) {
  if (target.matches('[name$=".image"]')) {
    const value = target.value.trim()
    target.setCustomValidity(!value || /^https:\/\/\S+$/i.test(value) || imageFile.test(value) ? ''
      : 'Enter an https image link, or a .png, .jpg, .gif or .webp file name.')
  } else if (target.matches('li')) {
    const url = target.querySelector('.link-url')
    url.setCustomValidity(target.querySelector('.link-label').value.trim() && !url.value.trim()
      ? 'Add a link, or remove this row.' : '')
  } else if (target.type === 'url') target.setCustomValidity('')
}

function fillBrief() {
  for (const key of briefFields) field(key).value = state.plan[key]
  for (const variant of state.plan.variants) {
    for (const key of variantFields) {
      if (field(`${variant.id}.${key}`)) field(`${variant.id}.${key}`).value = variant[key] ?? ''
    }
    linkRows(variant.id).replaceChildren()
    for (const item of variant.links ?? []) addLink(variant.id, item)
    numberLinks(variant.id)
  }
  for (const input of $('#brief').querySelectorAll('[name$=".image"]')) validate(input)
  editRevision = state.revision
}

// Dismissing keeps unsaved edits for next time, unless the experiment has changed.
$('#edit').onclick = () => {
  if (editRevision !== state.revision) fillBrief()
  $('#edit-error').textContent = ''
  $('#editor').showModal()
}
$('#brief').addEventListener('input', event => validate(event.target.closest('li') ?? event.target))
$('#brief').addEventListener('invalid', event => {
  const input = event.target
  if (input.type === 'url' && (input.validity.typeMismatch || input.validity.patternMismatch)) {
    input.setCustomValidity('Enter an http or https link.')
  }
}, true)
$('#brief').onsubmit = event => {
  event.preventDefault()
  const value = name => field(name).value.replace(/\s+/g, ' ').trim()
  const patch = Object.fromEntries(briefFields.map(key => [key, value(key)]))
  patch.variants = state.plan.variants.map(({id}) => ({
    id, ...(id === 'A' ? {} : {name: value(`${id}.name`)}), description: value(`${id}.description`),
    image: value(`${id}.image`) || null, links: linksFor(id), ...(id === 'A' ? {} : {pr: value(`${id}.pr`) || null}),
  }))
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
    problem(`${error.message} You can also type your decision in chat.`)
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
  if (!document.hidden) observer.observe($('#actor-button'))
}
document.addEventListener('visibilitychange', observe)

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
