import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {assign, simulate} from './engine.mjs'
import {build, footer, prepareNext, progress} from './preparation.mjs'

export const experimentPattern = '^[a-z][a-z0-9-]{0,39}$'
export const limits = {title: 64, hypothesis: 180, label: 40, hint: 68}
export const control = 'Load more findings'
export const goal = 'Open a newly loaded finding within 10 minutes of first seeing the footer.'
const initialPlan = {
  title: 'Beyond the first 50',
  hypothesis: 'Will a clearer button or a short hint help people open findings beyond the first page?',
  label: 'Show more findings',
  hint: 'More findings available',
}

export class LabError extends Error {
  constructor(message, code = 'invalid_request') {
    super(message)
    this.code = code
  }
}

export const steps = {
  build: {label: 'Build experiment', prompt: 'build and verify the local experiment, then wait for me'},
  start: {label: 'Start 3% pilot', prompt: 'start the local 3% pilot'},
  hold: {label: 'Hold', prompt: 'hold enrollment at its current percentage'},
  expand: {label: 'Expand to 30%', prompt: 'expand the local pilot to 30%'},
  stop: {label: 'Stop & draft', prompt: 'stop the local experiment and prepare the drafts'},
  repeat: {label: 'New round', prompt: 'start a fresh local round with the same brief'},
}

function available(state, run) {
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
    if (action === 'build' && run.issue) label = 'Rebuild experiment'
    if (action === 'hold') label = `Hold at ${enrollment(state)}%`
    return {action, label, prompt: `Chemist, ${steps[action].prompt}.`}
  })
}

function enrollment(state) {
  return state.phase === 'expanded' ? 30 : state.phase === 'pilot' ? 3 : 0
}

function validatePlan(input) {
  const result = {}
  for (const [key, max] of Object.entries(limits)) {
    const value = input[key]
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
      throw new LabError(`Enter ${key} as a single line of 1 to ${max} characters.`)
    }
    result[key] = value.trim()
  }
  if (result.label === control) throw new LabError('Give B a different button label from A.')
  return result
}

function freshRound(plan, round = 1) {
  return {plan, round, phase: 'draft', release: null, rehearsal: null, pilot: null, expanded: null, held: false}
}

function markdown(value) {
  return value.replace(/[\\`*_[\]<>|#~]/g, '\\$&')
}

export function compare(arms) {
  const controlArm = arms.find(arm => arm.id === 'A')
  const baseline = controlArm?.viewers ? controlArm.opens / controlArm.viewers : null
  return arms.map(arm => {
    const rate = arm.viewers ? arm.opens / arm.viewers : null
    const delta = rate !== null && baseline !== null ? (rate - baseline) * 100 : null
    return {
      ...arm,
      rate: rate === null ? '—' : `${(100 * rate).toFixed(1)}%`,
      difference: arm.id === 'A' ? 'Control' : delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} pp`,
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
    `# ${markdown(plan.title)} — local simulation, round ${state.round}`,
    '',
    '**Inconclusive.** These are synthetic visits, not evidence of a user preference. No live flags changed.',
    '',
    markdown(plan.hypothesis),
    '',
    `- A: “${control}”`,
    `- B: “${markdown(plan.label)}”`,
    `- C: “${markdown(plan.hint)}” above the original button`,
    '',
    `**Goal:** ${goal} Count each viewer once, including those who never click.`,
    '',
    `**Audience:** ${result.enrolled} of ${result.eligible} simulated staff at ${expanded ? 30 : 3}% enrollment. ` +
      'Only the last cumulative snapshot is shown. The A/A check and previews are separate.',
    '',
    '| Design | Assigned | Viewers | Openers | Rate | vs. A |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    'Differences are in percentage points. The simulator uses the same behavior model for every design.',
    '',
    failed.length ? `**Hold:** ${failed.join(', ')}. Investigate before proceeding.` : '**Health:** All local checks passed.',
    '',
    '**Recommendation:** Keep the original button. A product review and measured live traffic would be needed to choose a design.',
  ].join('\n')
}

function cleanup({plan, round}) {
  return [
    {
      title: 'Restore the original footer',
      body: `Round ${round} was inconclusive. Keep “${control}”. Remove the “${markdown(plan.label)}” variant, ` +
        `the “${markdown(plan.hint)}” hint and experiment-only view and open events. ` +
        'Verify that loading the next page and opening a finding still work without assignment.',
    },
    {
      title: 'Retire the experiment flags',
      body: 'After the footer cleanup deploys, confirm no code reads the enrollment or B/C assignment flags. ' +
        'Remove their definitions and experiment-only checks. Leave shared staff access and normal product metrics intact.',
    },
  ]
}

function advance(state, action, run) {
  if (!available(state, run).includes(action)) {
    throw new LabError('That step is not available. Check the current decision first.', 'wrong_step')
  }
  switch (action) {
    case 'build': {
      const candidate = build(state.plan, control)
      const {title, hypothesis} = state.plan
      const release = {round: state.round, candidate, reviews: null, deployed: {title, hypothesis}}
      return [{release, rehearsal: null}, 'Built three local changes with enrollment off']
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
  if (state.phase !== 'draft') throw new LabError('Stop this run and start a new round before editing the brief.')
  if (!patch || !Object.keys(patch).length || Object.keys(patch).some(key => !Object.hasOwn(limits, key))) {
    throw new LabError('Change the title, hypothesis, label or hint.')
  }
  const plan = validatePlan({...state.plan, ...patch})
  if (Object.keys(limits).every(key => state.plan[key] === plan[key])) {
    throw new LabError('The brief is unchanged.')
  }
  return [{plan, release: null, rehearsal: null}, 'Edited the brief']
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

function load(file, id) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const initial = {version: 1, id, revision: 0, history: [], ...freshRound(initialPlan)}
    save(file, initial)
    return initial
  }
  const state = JSON.parse(text)
  if (state?.version !== 1 || state.id !== id || !Array.isArray(state.history) ||
      state.revision !== state.history.length || !['draft', 'pilot', 'expanded', 'stopped'].includes(state.phase) ||
      (state.release && (!state.release.deployed ||
        (state.release.reviews !== null && !Array.isArray(state.release.reviews)))) ||
      (state.phase !== 'draft' && !state.pilot) || (state.phase === 'expanded' && !state.expanded)) {
    throw new LabError('Cannot read this saved experiment. The original file has not been changed.', 'invalid_experiment')
  }
  validatePlan(state.plan)
  return state
}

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
  let state = load(file, id)
  let run = progress(state, control)
  const listeners = new Set()
  let awaitingAnswer = false
  let timer

  function read() {
    const {release, ...document} = state
    const result = state.expanded ?? state.pilot
    const report = state.phase === 'stopped' ? state.history.at(-1) : null
    const samples = run.ready ? release.deployed : build(state.plan, control)
    return {
      ...document, control, goal, run, percent: enrollment(state), choices: options(state, run),
      designs: samples.designs,
      previousRehearsal: state.previousRehearsal ?? (release ? null : state.rehearsal),
      comparison: result ? compare(result.arms) : null,
      draft: report?.draft ?? null, cleanup: report?.cleanup ?? [],
    }
  }

  function requireCurrent(revision) {
    if (state.revision !== revision) {
      throw new LabError('The experiment changed. Review the latest step before deciding.', 'stale')
    }
  }

  function savedState() {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (!isDeepStrictEqual(saved, state)) {
      throw new LabError('The saved experiment changed. Reload Chemist before continuing.', 'stale')
    }
    return saved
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
        commit(prepareNext(savedState(), control), 'Chemist')
      } catch (error) {
        console.error('Chemist preparation stopped:', error.message)
        const issue = error instanceof LabError ? error.message : 'Could not finish the local build. Check the saved experiment before rebuilding.'
        run = {...run, automatic: false, ready: false, issue}
        publish()
      }
    }, 500)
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
    const nextRun = progress(next, control)
    save(file, next)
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
    const {choices} = read()
    if (!choices.length) throw new LabError('Chemist is preparing the experiment. No decision is needed yet.')
    awaitingAnswer = true
    try {
      const reply = await select(
        `Chemist · ${state.plan.title} · Round ${state.round}\nLocal simulation only. No live flags, traffic or posts.`,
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
      throw new LabError('Choose a simulated staff number from 1 to 3000.')
    }
    const actor = `staff-${number}`
    const current = assign(actor, enrollment(state))
    const artifact = run.ready ? state.release.deployed : build(state.plan, control)
    return {
      actor, current, pilot: assign(actor, 3), expanded: assign(actor, 30),
      ...footer(artifact, current),
      included: current !== null,
    }
  }

  schedule()
  return {
    read, apply, decide, ask, participant,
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
