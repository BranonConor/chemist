import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {assign, simulate} from './engine.mjs'
import {arms, briefFields, build, footer, opening, prepareNext, progress} from './preparation.mjs'

export const experimentPattern = '^[a-z][a-z0-9-]{0,39}$'
export const limits = {
  title: 64, hypothesis: 180, goal: 160, audience: 40, surface: 80,
  name: 32, description: 140, url: 300, button: 40, hint: 68, linkLabel: 60, links: 8,
}
// Local screenshots live in assets/<experiment>/ next to the saved run. Only
// bare raster file names are allowed so a path can never leave that folder.
export const imageFile = /^[a-z0-9][\w-]*(?:\.[\w-]+)*\.(png|jpe?g|gif|webp)$/i
const imageLink = /^https:\/\/[^?#]+\.(?:png|jpe?g|gif|webp)(?:[?#].*)?$/i
const names = {
  title: 'the title', hypothesis: 'the experiment goal', goal: 'the success metric',
  audience: 'the audience', surface: 'where it lives',
}
// Version 1 stored only B's label and C's hint; everything else was fixed.
const legacy = {
  control: 'Load more findings',
  goal: 'Open a newly loaded finding within 10 minutes of first seeing the footer.',
  surface: 'Unified Findings list footer',
}

function legacyVariants(label, hint, control = legacy.control) {
  return [
    {id: 'A', name: 'Current', description: `Today’s footer with the ${control} button.`,
      preview: {button: control, hint: null}},
    {id: 'B', name: 'New label', description: `Rename the button to “${label}”.`,
      preview: {button: label, hint: null}},
    {id: 'C', name: 'Added hint', description: `Add “${hint}” above the original button.`,
      preview: {button: control, hint}},
  ]
}

// Only the bundled findings experiment starts with a brief. Others start in chat.
const seeded = {
  title: 'Beyond the first 50',
  hypothesis: 'Will a clearer button or a short hint help people open findings beyond the first page?',
  goal: legacy.goal, audience: 'Staff', surface: legacy.surface,
  variants: legacyVariants('Show more findings', 'More findings available'),
}

export class LabError extends Error {
  constructor(message, code = 'invalid_request') {
    super(message)
    this.code = code
  }
}

export const steps = {
  build: {label: 'Approve plan', prompt: 'approve the build plan and build the experiment, then wait for me'},
  start: {label: 'Start 3% pilot', prompt: 'start the 3% pilot'},
  hold: {label: 'Hold', prompt: 'hold enrollment at its current percentage'},
  expand: {label: 'Expand to 30%', prompt: 'expand the pilot to 30%'},
  stop: {label: 'Stop & draft', prompt: 'stop the experiment and prepare the drafts'},
  repeat: {label: 'New round', prompt: 'start a fresh round with the same brief'},
}

function available(state, run) {
  if (!state.plan) return []
  if (state.phase === 'stopped') return ['repeat']
  if (state.phase === 'draft') {
    if (run.automatic) return []
    return run.ready ? ['start'] : ['build']
  }
  const snapshot = state.expanded ?? state.pilot
  if (!run.ready || !snapshot.healthy || !snapshot.checks.length || snapshot.checks.some(check => !check.ok)) {
    return ['stop']
  }
  const choices = state.phase === 'pilot' ? ['expand', 'stop'] : ['stop']
  if (!state.held) choices.push('hold')
  return choices
}

function options(state, run) {
  return available(state, run).map(action => {
    let label = steps[action].label
    if (action === 'build' && run.issue) label = 'Approve and rebuild'
    if (action === 'hold') label = `Hold at ${enrollment(state)}%`
    return {action, label, prompt: `Chemist, ${steps[action].prompt}.`}
  })
}

function enrollment(state) {
  return state.phase === 'expanded' ? 30 : state.phase === 'pilot' ? 3 : 0
}

function line(value, what, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new LabError(`Enter ${what} as a single line of 1 to ${max} characters.`)
  }
  return value.trim()
}

function blank(value) {
  return value === undefined || value === null || value === ''
}

function link(value, what) {
  const text = line(value, what, limits.url)
  let url = null
  try {
    url = new URL(text)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
  }
  if (!['http:', 'https:'].includes(url?.protocol)) throw new LabError(`Enter ${what} as an http or https link.`)
  return text
}

function sample(value, id) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LabError(`Give ${id}’s preview a button label.`)
  const preview = {button: line(value.button, `${id}’s preview button`, limits.button), hint: null}
  if (!blank(value.hint)) preview.hint = line(value.hint, `${id}’s preview hint`, limits.hint)
  return preview
}

function picture(value, id) {
  const text = line(value, `${id}’s image`, limits.url)
  if (imageFile.test(text)) return text
  let url = null
  try {
    url = new URL(text)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
  }
  if (url?.protocol !== 'https:') {
    throw new LabError(`Enter ${id}’s image as an https link or a .png, .jpg, .gif or .webp file in the assets folder.`)
  }
  return text
}

function linkList(value, id) {
  if (!Array.isArray(value) || value.length > limits.links) throw new LabError(`List up to ${limits.links} links for ${id}.`)
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['label', 'url'].includes(key))) {
      throw new LabError(`Give each of ${id}’s links a URL and an optional label.`)
    }
    const result = {}
    if (!blank(item.label)) result.label = line(item.label, `${id}’s link label`, limits.linkLabel)
    result.url = link(item.url, `${id}’s link`)
    return result
  })
}

// Briefs used to hold one reference link. It becomes the first link, and the
// image too when it points at a picture. Callers that still send it keep working.
function migrated(variant) {
  if (!variant || typeof variant !== 'object' || blank(variant.reference)) return variant
  const {reference, ...rest} = variant
  const links = Array.isArray(rest.links) ? rest.links : []
  rest.links = links.some(item => item?.url === reference) ? links : [{url: reference}, ...links]
  if (blank(rest.image) && typeof reference === 'string' && imageLink.test(reference)) rest.image = reference
  return rest
}

const variantKeys = ['id', 'name', 'description', 'image', 'links', 'reference', 'pr', 'preview']
const optional = ['image', 'links', 'reference', 'pr', 'preview']

function validatePlan(input) {
  if (!input || typeof input !== 'object') throw new LabError('Describe the experiment in chat first.')
  const plan = {}
  for (const key of briefFields) plan[key] = line(input[key], names[key], limits[key])
  if (!Array.isArray(input.variants) || input.variants.length !== arms.length ||
      input.variants.some((variant, i) => variant?.id !== arms[i] || Object.keys(variant).some(key => !variantKeys.includes(key)))) {
    throw new LabError('List variants A, B and C in order.')
  }
  plan.variants = input.variants.map(original => {
    const variant = migrated(original)
    const {id} = variant
    if (id === 'A' && ((!blank(variant.name) && variant.name !== 'Current') || !blank(variant.pr))) {
      throw new LabError('A is what’s live today. Keep its name and leave its PR empty.')
    }
    const result = {
      id, name: id === 'A' ? 'Current' : line(variant.name, `${id}’s name`, limits.name),
      description: line(variant.description, `${id}’s description`, limits.description),
    }
    if (!blank(variant.image)) result.image = picture(variant.image, id)
    if (!blank(variant.links)) {
      const links = linkList(variant.links, id)
      if (links.length) result.links = links
    }
    if (!blank(variant.pr)) result.pr = link(variant.pr, `${id}’s PR`)
    if (!blank(variant.preview)) result.preview = sample(variant.preview, id)
    return result
  })
  const key = text => text.toLowerCase()
  if (new Set(plan.variants.map(v => key(v.name))).size !== arms.length) throw new LabError('Give each variant a different name.')
  if (new Set(plan.variants.map(v => key(v.description))).size !== arms.length) {
    throw new LabError('Describe how each variant differs from the others.')
  }
  const [current, ...changed] = plan.variants
  if (changed.some(v => v.preview && current.preview && isDeepStrictEqual(v.preview, current.preview))) {
    throw new LabError('Give B and C a different preview from A.')
  }
  return plan
}

const patchKeys = [...briefFields, 'variants', 'label', 'hint']

// Partial updates from chat or the dialog. An empty string or null removes an
// optional variant field; label and hint keep version 1 callers working.
function merge(plan, patch) {
  if (!patch || typeof patch !== 'object' || !Object.keys(patch).length ||
      Object.keys(patch).some(key => !patchKeys.includes(key))) {
    throw new LabError('Change the title, experiment goal, success metric, audience, where it lives or a variant.')
  }
  const next = plan ? structuredClone(plan) : {
    audience: 'Staff',
    variants: [{id: 'A', name: 'Current', description: 'What people see today.'}, {id: 'B'}, {id: 'C'}],
  }
  for (const key of briefFields) if (Object.hasOwn(patch, key)) next[key] = patch[key]
  if (Object.hasOwn(patch, 'variants')) {
    if (!Array.isArray(patch.variants) || patch.variants.length > arms.length) throw new LabError('List up to three variants.')
    for (const change of patch.variants) {
      const target = next.variants.find(variant => variant.id === change?.id)
      if (!target || Object.keys(change).some(key => !variantKeys.includes(key))) {
        throw new LabError('Update variants A, B or C by id.')
      }
      for (const [key, value] of Object.entries(change)) {
        if (optional.includes(key) && (blank(value) || (key === 'links' && Array.isArray(value) && !value.length))) {
          delete target[key]
        } else target[key] = value
      }
    }
  }
  const [current, labelled, hinted] = next.variants
  if (Object.hasOwn(patch, 'label')) {
    labelled.preview = {button: patch.label, hint: null}
    if (typeof patch.label === 'string') labelled.description = `Rename the button to “${patch.label.trim()}”.`
  }
  if (Object.hasOwn(patch, 'hint')) {
    hinted.preview = {button: current.preview?.button ?? legacy.control, hint: patch.hint}
    if (typeof patch.hint === 'string') hinted.description = `Add “${patch.hint.trim()}” above the original button.`
  }
  return next
}

function upgrade({control = legacy.control, goal = legacy.goal, plan, ...document}) {
  return {
    ...document, version: 2,
    plan: plan && {
      title: plan.title, hypothesis: plan.hypothesis, goal, audience: 'Staff', surface: legacy.surface,
      variants: legacyVariants(plan.label, plan.hint, control),
    },
  }
}

function freshRound(plan, round = 1) {
  return {plan, round, phase: 'draft', release: null, rehearsal: null, pilot: null, expanded: null, held: false}
}

function markdown(value) {
  return value.replace(/[\\`*_[\]<>|#~]/g, '\\$&')
}

export function compare(rows) {
  const current = rows.find(row => row.id === 'A')
  const baseline = current?.viewers ? current.opens / current.viewers : null
  return rows.map(row => {
    const rate = row.viewers ? row.opens / row.viewers : null
    const delta = rate !== null && baseline !== null ? (rate - baseline) * 100 : null
    return {
      ...row,
      rate: rate === null ? '—' : `${(100 * rate).toFixed(1)}%`,
      difference: row.id === 'A' ? 'Control' : delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} pp`,
    }
  })
}

function discussion(state) {
  const {plan, expanded, pilot} = state
  const result = expanded ?? pilot
  const rows = compare(result.arms).map(row =>
    `| ${row.id} | ${row.assigned} | ${row.viewers} | ${row.opens} | ${row.rate} | ${row.difference} |`)
  const failed = result.checks.filter(check => !check.ok).map(check => check.label)
  return [
    `# ${markdown(plan.title)} — round ${state.round}`,
    '',
    '**Inconclusive.** Not enough evidence yet to call a winner.',
    '',
    markdown(plan.hypothesis),
    '',
    ...plan.variants.map(v => `- ${v.id}, ${markdown(v.name)}: ${markdown(v.description)}`),
    '',
    `**Where it lives:** ${markdown(plan.surface)}`,
    '',
    `**Success metric:** ${markdown(plan.goal)} Count each viewer once, including those who never click.`,
    '',
    `**Audience:** ${markdown(plan.audience)}. ${result.enrolled} of ${result.eligible} eligible people at ` +
      `${expanded ? 30 : 3}% enrollment. Only the last cumulative snapshot is shown. ` +
      'The A/A check and previews are separate.',
    '',
    '| Design | Assigned | Viewers | Successes | Rate | vs. A |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    'Differences are in percentage points.',
    '',
    failed.length ? `**Hold:** ${failed.join(', ')}. Investigate before proceeding.` : '**Health:** All rollout checks passed.',
    '',
    '**Recommendation:** Keep the current design (A) until a test shows a clear winner.',
  ].join('\n')
}

function cleanup({plan, round}) {
  const changed = plan.variants.filter(v => v.id !== 'A')
  const listed = changed.map(v => `${v.id} (“${markdown(v.name)}”)`).join(' and ')
  const linked = changed.filter(v => v.pr).map(v => ` Revert or close the linked PR for ${v.id}: ${v.pr}`)
  return [
    {
      title: 'Restore the current design',
      body: `Round ${round} was inconclusive. Keep the current design (A) in the ${markdown(plan.surface)}. ` +
        `Remove ${listed} and the experiment-only tracking events.${linked.join('.')}${linked.length ? '.' : ''} ` +
        'Verify that it still works for people without an assignment.',
    },
    {
      title: 'Retire the experiment flags',
      body: 'After the cleanup deploys, confirm no code reads the enrollment or B/C assignment flags. ' +
        'Remove their definitions and experiment-only checks. Leave shared audience access and normal product metrics intact.',
    },
  ]
}

function advance(state, action, run) {
  if (!available(state, run).includes(action)) {
    throw new LabError('That step is not available. Check the current decision first.', 'wrong_step')
  }
  switch (action) {
    case 'build': {
      const candidate = build(state.plan)
      const brief = Object.fromEntries(briefFields.map(key => [key, candidate[key]]))
      const release = {
        round: state.round, candidate, prs: opening(state.plan), reviews: null,
        deployed: {...brief, designs: {A: candidate.designs.A}},
      }
      return [{release, rehearsal: null}, 'Approved the build plan']
    }
    case 'start':
      return [{phase: 'pilot', pilot: simulate(state.release.deployed.assignment.pilot)}, 'Started the 3% pilot']
    case 'hold':
      return [{held: true}, `Held enrollment at ${enrollment(state)}%`]
    case 'expand':
      return [{phase: 'expanded', expanded: simulate(state.release.deployed.assignment.expanded), held: false},
        'Expanded enrollment to 30%']
    case 'stop':
      return [{phase: 'stopped', held: false}, 'Stopped enrollment and drafted the Discussion and cleanup PRs']
    case 'repeat':
      return [freshRound(state.plan, state.round + 1), 'Started a new round']
  }
}

function revise(state, patch) {
  if (state.phase !== 'draft') throw new LabError('Stop this run and start a new round before editing the details.')
  const plan = validatePlan(merge(state.plan, patch))
  if (isDeepStrictEqual(plan, state.plan)) throw new LabError('These details are unchanged.')
  return [{plan, release: null, rehearsal: null}, state.plan ? 'Edited the details' : 'Drafted the brief']
}

function save(file, state) {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2), {mode: 0o600})
  renameSync(temp, file)
}

function appearance(value) {
  if (!['light', 'dark', 'system'].includes(value?.theme) || typeof value.motion !== 'boolean') {
    throw new LabError('Choose Light, Dark or System and turn animations on or off.')
  }
  return {theme: value.theme, motion: value.motion}
}

function loadAppearance(file) {
  try {
    return appearance(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return {theme: 'system', motion: true}
    if (!(error instanceof SyntaxError || error instanceof LabError || error.syscall)) throw error
    console.error('Could not load Chemist appearance:', error.message)
    return {theme: 'system', motion: false, warning: 'Could not load appearance. Choose a setting to save it again.'}
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

// A version 1 file is upgraded in memory only. It's written as version 2 on the
// next real change, so opening an old run never rewrites it.
function load(file, id) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const initial = {version: 2, id, revision: 0, history: [], ...freshRound(id === 'findings' ? clone(seeded) : null)}
    save(file, initial)
    return {state: initial, disk: clone(initial)}
  }
  const disk = JSON.parse(text)
  let state = disk?.version === 1 && disk.plan ? upgrade(disk) : disk
  // Like the version upgrade, moving old references into links stays in memory.
  if (Array.isArray(state?.plan?.variants) && state.plan.variants.some(variant => !blank(variant?.reference))) {
    state = {...state, plan: {...state.plan, variants: state.plan.variants.map(migrated)}}
  }
  if (state?.version !== 2 || state.id !== id || !Array.isArray(state.history) ||
      state.revision !== state.history.length || !['draft', 'pilot', 'expanded', 'stopped'].includes(state.phase) ||
      (state.release && (!state.release.deployed ||
        (state.release.reviews !== null && !Array.isArray(state.release.reviews)) ||
        (state.release.prs !== undefined && !Array.isArray(state.release.prs)))) ||
      (state.phase !== 'draft' && !state.pilot) || (state.phase === 'expanded' && !state.expanded) ||
      (state.plan === null && (state.phase !== 'draft' || state.release))) {
    throw new LabError('Cannot read this saved experiment. The original file has not been changed.', 'invalid_experiment')
  }
  if (state.plan !== null) validatePlan(state.plan)
  return {state, disk}
}

// Pace of the automatic build steps, slow enough to read each PR status change.
const beat = 1000

// One document backs every open panel and chat action. Only the write is synchronous:
// the revision is checked again after any human prompt has finished.
export function openLab(workspace, id) {
  if (!workspace) throw new LabError('Chemist requires a session workspace to save the experiment.')
  if (typeof id !== 'string' || !new RegExp(experimentPattern).test(id)) throw new LabError('Invalid experiment name.')
  const directory = join(workspace, 'files', 'chemist')
  mkdirSync(directory, {recursive: true})
  const file = join(directory, `${id}.json`)
  // Ports change on reopen. Keep the session preference outside experiment history.
  const preferences = join(directory, '.appearance.json')
  // Created by the agent when it saves a supplied screenshot; never created here.
  const assetDirectory = join(directory, 'assets', id)
  let {state, disk: persisted} = load(file, id)
  let run = progress(state)
  const listeners = new Set()
  let awaitingAnswer = false
  let timer

  function read() {
    const {release, ...document} = state
    const result = state.expanded ?? state.pilot
    const report = state.phase === 'stopped' ? state.history.at(-1) : null
    return {
      ...document, run, percent: enrollment(state), choices: options(state, run), designs: designs(),
      previousRehearsal: state.previousRehearsal ?? (release ? null : state.rehearsal),
      comparison: result ? compare(result.arms) : null,
      draft: report?.draft ?? null, cleanup: report?.cleanup ?? [],
    }
  }

  // Stage still tracks each variant's PR for the agent; the cards only show A as
  // the control and B and C as experiments.
  function designs() {
    if (!state.plan) return []
    return state.plan.variants.map(variant => {
      const change = run.changes.find(item => item.id === variant.id)
      let stage = 'described'
      if (variant.id === 'A') stage = 'live'
      else if (!run.issue && change?.status === 'deployed') stage = 'flag'
      else if (!run.issue && ['review', 'checks', 'failed', 'merged'].includes(change?.status)) stage = 'preview'
      return {
        id: variant.id, name: variant.name, description: variant.description, image: variant.image ?? null,
        links: variant.links ?? [], pr: variant.pr ?? null, preview: variant.preview ?? null, stage,
      }
    })
  }

  function requireCurrent(revision) {
    if (state.revision !== revision) {
      throw new LabError('The experiment changed. Review the latest step before deciding.', 'stale')
    }
  }

  function savedState() {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (!isDeepStrictEqual(saved, persisted)) {
      throw new LabError('The saved experiment changed. Reload Chemist before continuing.', 'stale')
    }
    return state
  }

  function publish() {
    const current = read()
    for (const notify of listeners) notify(current)
    return current
  }

  // Only preparation resumes automatically. No timer, reload, or completed
  // check can launch the pilot or change its enrollment.
  function schedule() {
    clearTimeout(timer)
    if (!run.automatic) return
    const revision = state.revision
    timer = setTimeout(() => {
      if (revision !== state.revision) return
      try {
        commit(prepareNext(savedState()), 'Chemist')
      } catch (error) {
        console.error('Chemist preparation stopped:', error.message)
        const issue = error instanceof LabError ? error.message : 'Could not finish the build. Check the saved experiment before rebuilding.'
        run = {...run, automatic: false, ready: false, issue}
        publish()
      }
    }, beat)
  }

  function commit([changes, label], source) {
    const entry = {round: changes.round ?? state.round, label, source, at: new Date().toISOString()}
    if (changes.phase === 'stopped') {
      entry.draft = discussion(state)
      entry.cleanup = cleanup(state)
    }
    const next = {...state, ...changes, revision: state.revision + 1, history: [...state.history, entry]}
    // Keep pre-build checks in History without treating them as release evidence.
    if (!state.release && state.rehearsal && !next.rehearsal) next.previousRehearsal = state.rehearsal
    const nextRun = progress(next)
    save(file, next)
    persisted = clone(next)
    state = next
    run = nextRun
    schedule()
    return publish()
  }

  function apply({revision, action, patch}, source) {
    requireCurrent(revision)
    savedState()
    const step = action === 'edit' ? revise(state, patch) : advance(state, action, run)
    return commit(step, source)
  }

  function decide(input) {
    const current = apply(input, 'Chat')
    if (!current.run.automatic) return current
    return new Promise(resolve => {
      const onChange = next => {
        if (next.run.automatic) return
        listeners.delete(onChange)
        resolve(next)
      }
      listeners.add(onChange)
    })
  }

  async function ask(revision, select) {
    requireCurrent(revision)
    if (!select) throw new LabError('This host does not support decision dialogs. Use the chat text or the canvas.')
    if (awaitingAnswer) throw new LabError('A decision is already open in Copilot.')
    if (!state.plan) throw new LabError('Describe the experiment in chat first.')
    const {choices} = read()
    if (!choices.length) throw new LabError('Chemist is preparing the experiment. No decision is needed yet.')
    awaitingAnswer = true
    try {
      const reply = await select(
        `Chemist · ${state.plan.title} · Round ${state.round}`,
        ['Leave unchanged', ...choices.map(choice => choice.label)],
      )
      if (reply === null || reply === 'Leave unchanged') return {changed: false, state: read()}
      const choice = choices.find(option => option.label === reply)
      if (!choice) throw new LabError('Unrecognized choice. No decision was recorded.')
      return {changed: true, state: apply({revision, action: choice.action}, 'Chat prompt')}
    } finally {
      awaitingAnswer = false
    }
  }

  function participant(number) {
    if (!Number.isInteger(number) || number < 1 || number > 3000) {
      throw new LabError('Choose a participant number from 1 to 3000.')
    }
    if (!state.plan) throw new LabError('Describe the experiment in chat first.')
    const actor = `staff-${number}`
    const current = assign(actor, enrollment(state))
    const artifact = run.ready ? state.release.deployed : build(state.plan)
    return {
      actor, current, pilot: assign(actor, 3), expanded: assign(actor, 30),
      name: artifact.designs[current ?? 'A'].name, ...footer(artifact, current),
      included: current !== null,
    }
  }

  schedule()
  return {
    read, apply, decide, ask, participant, assetDirectory,
    readAppearance: () => loadAppearance(preferences),
    saveAppearance(input) {
      const value = appearance(input)
      save(preferences, value)
      return value
    },
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
}
