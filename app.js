import {setupAppearance} from './appearance.js'
import {focusPlan, showAges, showPlan} from './run-plan.js'

const $ = selector => document.querySelector(selector)
const tabs = [...document.querySelectorAll('[role="tab"]')]
const cards = [...document.querySelectorAll('.variant')]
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
  // A live build moves with Copilot and GitHub; between decisions there's nothing to press.
  if (state.mode === 'live' && !state.choices.length) $('#primary').disabled = true
  $('#edit').disabled = busy
  $('#brief [type=submit]').disabled = saving
  $('#chat').disabled = busy || asking
  $('#chat span').textContent = asking ? 'Waiting…' : state.canPrompt && state.choices.length ? 'Ask in chat' : 'Use chat'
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

// What to type in chat when a live experiment is waiting on Copilot, not you.
function livePrompts({run}) {
  if (run.handoff) return [run.handoff.prompt]
  if (!run.proposed) return ['Chemist, propose the build plan for this brief.']
  if (run.issue) return ['Chemist, fix the build and update the canvas.']
  if (!run.merged) return ['Chemist, how is the build going? Update the canvas.']
  return ['Chemist, what’s left before launch?']
}

function liveDecision() {
  const {run} = state
  const next = state.choices[0]
  const total = run.changes.length
  const merged = run.changes.filter(change => change.status === 'merged').length
  const building = run.changes.findIndex(change => change.building)
  const planning = run.activity?.state === 'planning'
  const silent = run.activity && run.activity.state !== 'idle' && Date.now() - Date.parse(run.activity.at) >= 15 * 60_000
  const large = run.changes.filter(change => change.flag).map(change => change.title)
  const working = 'Nothing is needed from you.'
  let title, reason, label, done = null
  if (next) {
    title = 'Review the build plan'
    reason = large.length
      ? `${names(large)} ${large.length > 1 ? 'look' : 'looks'} too big for one experiment. Check the smaller option before you approve.`
      : `Approve to let Copilot build ${plural(total, 'PR')} with enrollment off.`
  } else if (!run.proposed) {
    title = planning ? 'Copilot is planning the build' : 'Waiting on a build plan'
    reason = planning ? run.activity.note ?? 'It sizes each PR before you approve anything.'
      : 'Ask Copilot in chat to propose the PRs for this brief.'
    label = planning ? 'Planning…' : 'Waiting on Copilot'
    done = planning ? 0.08 : 0
  } else if (run.handoff) {
    title = 'Tell Copilot to start'
    reason = run.handoff.problem ?? 'Copilot hasn’t heard about the approval yet. Use chat to send it.'
    label = 'Plan approved'
    done = 0
  } else if (run.issue) {
    title = `${run.merged ? 'Verify' : 'Build'} on hold`
    reason = run.issue
    label = 'On hold'
  } else if (!run.merged) {
    const pending = run.changes.find(change => change.status !== 'merged')
    title = 'Copilot is building'
    reason = silent ? 'Copilot hasn’t reported in a while. Ask in chat.'
      : building >= 0 ? `Working on ${run.changes[building].title}. ${working}`
      : pending?.waiting ? `${pending.waiting} for “${pending.title}”.` : `${merged} of ${plural(total, 'PR')} merged.`
    label = building >= 0 ? `Building ${building + 1} of ${total}…` : `${merged} of ${total} merged…`
    done = (merged + (building >= 0 ? 0.5 : 0)) / total
  } else if (!run.verified) {
    title = 'Verifying the build'
    reason = 'Waiting for checks to finish on the merged PRs.'
    label = 'Checking PRs…'
    done = 0.6
  } else {
    title = 'Build verified'
    reason = `${run.locked} to launch. No one is enrolled.`
    label = 'Launch'
  }
  $('#next').textContent = title
  $('#reason').textContent = reason
  const primary = $('#primary')
  primary.toggleAttribute('data-busy', done !== null)
  primary.textContent = next ? next.label : label
  if (done === null) primary.style.removeProperty('--done')
  else primary.style.setProperty('--done', String(done))
  $('#stop').hidden = $('#hold').hidden = true
  const prompts = next ? state.choices.map(choice => choice.prompt) : livePrompts(state)
  $('#shortcut-title').textContent = run.handoff ? 'Tell Copilot to start' : 'Ask Copilot'
  $('#shortcut-copy').textContent = 'Type this in the chat next to this canvas. It uses the same saved experiment.'
  $('#suggestions').replaceChildren(...prompts.map(prompt => element('p', prompt)))
  buttons()
}

function decision() {
  if (!state.plan) return
  if (state.mode === 'live') return liveDecision()
  $('#shortcut-title').textContent = 'Decide in Copilot'
  $('#shortcut-copy').textContent = 'Type one of these in the chat next to this canvas. Both use the same saved experiment.'
  const next = state.choices[0]
  const last = state.expanded ?? state.pilot
  const {run, held, percent} = state
  const large = run.changes.filter(change => change.flag).map(change => change.id)
  const copy = {
    build: run.issue ? ['Build on hold', run.issue]
      : large.length ? ['Review the build plan', `${names(large)} ${large.length > 1 ? 'look' : 'looks'} too big for one experiment. Check the smaller option before you approve.`]
      : ['Review the build plan', `Approve to let Copilot build ${names(run.changes.map(change => change.id))} with enrollment off.`],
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
    // A live experiment lists the PRs Copilot opened for this variant.
    const prs = state.mode !== 'live' ? [] : state.run.changes.filter(change => change.variant === design.id && change.linked)
      .map(change => ({label: change.number ? `PR #${change.number}` : 'Linked PR', url: change.linked}))
    if (design.pr && !prs.some(item => item.url === design.pr)) prs.push({label: 'Linked PR', url: design.pr})
    const key = JSON.stringify([design.links, prs])
    if (list.dataset.key === key) continue
    list.dataset.key = key
    const items = [...design.links.map(item => reference(item)), ...prs.map(item => reference(item, 'pull'))]
    if (!items.length) items.push(element('li', 'No links yet'))
    list.replaceChildren(...items)
    list.classList.toggle('none', !items.length || (!design.links.length && !prs.length))
  }
}

// Revisions order decisions; a live pulse orders saves between them (activity, GitHub).
function outdated(next) {
  if (!state) return false
  if (next.revision !== state.revision) return next.revision < state.revision
  if (next.pulse !== state.pulse) return next.pulse < state.pulse
  return !next.run.issue || next.run.issue === state.run.issue
}

function render(next) {
  if (outdated(next)) return
  const previous = state
  state = next
  const live = state.mode === 'live'
  $('#empty-copy').textContent = live ? 'Results need a feature flag connection. Copilot builds and verifies the PRs first.'
    : 'Results will pour in here once you’ve started the live experiment.'
  for (const label of document.querySelectorAll('.demo-only')) label.hidden = live
  $('#edit-note').textContent = live ? 'A is what’s live today. Saving keeps the build plan.'
    : 'A is what’s live today. Saving clears the build and its checks.'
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

// A live experiment can test one experimental variant or two.
function showC(present) {
  $('#variant-c').hidden = $('#variant-c').disabled = !present
  $('#toggle-c').hidden = state.mode !== 'live'
  $('#toggle-c').textContent = present ? 'Remove variant C' : '+ Add variant C'
}

$('#toggle-c').onclick = () => {
  const adding = $('#variant-c').hidden
  showC(adding)
  if (adding) field('C.name').focus()
  else $('#toggle-c').focus()
}

function fillBrief() {
  for (const key of briefFields) field(key).value = state.plan[key]
  for (const key of variantFields) field(`C.${key}`).value = ''
  linkRows('C').replaceChildren()
  numberLinks('C')
  showC(state.plan.variants.some(variant => variant.id === 'C'))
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
  const live = state.mode === 'live'
  const had = state.plan.variants.some(variant => variant.id === 'C')
  const keepC = !$('#variant-c').hidden
  const ids = live ? ['A', 'B', ...(keepC ? ['C'] : [])] : state.plan.variants.map(({id}) => id)
  patch.variants = ids.map(id => ({
    id, ...(id === 'A' ? {} : {name: value(`${id}.name`)}), description: value(`${id}.description`),
    image: value(`${id}.image`) || null, links: linksFor(id), ...(id === 'A' || live ? {} : {pr: value(`${id}.pr`) || null}),
  }))
  if (live && had && !keepC) patch.variants.push({id: 'C', remove: true})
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
  if (!state.canPrompt || !state.choices.length) return $('#shortcut').showModal()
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

// Live ages ("Last update 6 min ago") move with the clock, not with saves.
setInterval(() => {
  if (state?.mode !== 'live') return
  showAges(state)
  decision()
}, 30_000)

const updates = new EventSource('/events')
updates.onmessage = event => {
  $('#connection').hidden = true
  render(JSON.parse(event.data))
}
updates.onerror = () => {
  $('#connection').textContent = 'Reconnecting to Chemist. Reopen the canvas if this persists.'
  $('#connection').hidden = false
}
