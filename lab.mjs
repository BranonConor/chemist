import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync} from 'node:fs'
import {basename, isAbsolute, join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {assign, simulate} from './engine.mjs'
import {
  activities, agentStatuses, assetName, checkStatuses, connectGitHub, flagStates, handoff, liveProgress, maxAsset,
  notice, parts, pollMs, prompt, prStatus, pullRequestUrl, recommendations, sizes, sniffImage,
} from './live.mjs'
import {arms, briefFields, build, footer, opening, prepareNext, progress} from './preparation.mjs'

export const experimentPattern = '^[a-z][a-z0-9-]{0,39}$'
// The bundled findings experiment is a demo that simulates every step locally.
// Every other experiment is live: Copilot builds real PRs and GitHub reports on them.
export const demo = 'findings'
export const limits = {
  title: 64, hypothesis: 180, goal: 160, audience: 40, surface: 80,
  name: 32, description: 140, url: 300, button: 40, hint: 68, linkLabel: 60, links: 8,
  prId: 32, prTitle: 100, summary: 200, alternative: 160, note: 140, prs: 8,
  flags: 6, flagName: 80, purpose: 40, checks: 12, checkLabel: 80, evidence: 280, guardrails: 6, metric: 60,
  guardrailLimit: 60, minPerGroup: 10_000_000, maxDays: 90, rollouts: 20, results: 8, source: 140,
  conclusion: 400, discussion: 20_000, participants: 1_000_000_000,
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
  // Live only: the person's call once Copilot has written its conclusion.
  'ship-B': {label: 'Ship B', prompt: 'ship B and plan the cleanup'},
  'ship-C': {label: 'Ship C', prompt: 'ship C and plan the cleanup'},
  keep: {label: 'Keep A', prompt: 'keep A and plan the cleanup'},
  iterate: {label: 'Iterate', prompt: 'iterate on this experiment and plan the cleanup'},
}
const outcomes = {'ship-B': 'ship B', 'ship-C': 'ship C', keep: 'keep A', iterate: 'iterate'}

function available(state, run) {
  if (!state.plan) return []
  if (run.mode === 'live') {
    if (run.proposed && !run.approved) return ['build']
    if (run.stage !== 'conclude' || !run.conclusion || run.decision) return []
    const has = id => state.plan.variants.some(variant => variant.id === id)
    const choices = Object.keys(outcomes).filter(action => action !== 'ship-C' || has('C'))
    const recommended = choices.find(action => outcomes[action] === run.conclusion.recommendation)
    return recommended ? [recommended, ...choices.filter(action => action !== recommended)] : choices
  }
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
    let prompt = `Chemist, ${steps[action].prompt}.`
    if (run.mode === 'live' && action === 'build') prompt = 'Chemist, I approve the build plan. Create the flags off, build the PRs in order and report progress.'
    else if (action === 'build' && run.issue) label = 'Approve and rebuild'
    if (action === 'hold') label = `Hold at ${enrollment(state)}%`
    return {action, label, prompt}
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

// The demo always has A, B and C. A live experiment may leave C out.
function validatePlan(input, live = false) {
  if (!input || typeof input !== 'object') throw new LabError('Describe the experiment in chat first.')
  const plan = {}
  for (const key of briefFields) plan[key] = line(input[key], names[key], limits[key])
  const ids = live && input.variants?.length === 2 ? ['A', 'B'] : arms
  if (!Array.isArray(input.variants) || input.variants.length !== ids.length ||
      input.variants.some((variant, i) => variant?.id !== ids[i] || Object.keys(variant).some(key => !variantKeys.includes(key)))) {
    throw new LabError(live ? 'List variants A and B, and optionally C, in order.' : 'List variants A, B and C in order.')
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
  const count = plan.variants.length
  if (new Set(plan.variants.map(v => key(v.name))).size !== count) throw new LabError('Give each variant a different name.')
  if (new Set(plan.variants.map(v => key(v.description))).size !== count) {
    throw new LabError('Describe how each variant differs from the others.')
  }
  const [current, ...changed] = plan.variants
  if (changed.some(v => v.preview && current.preview && isDeepStrictEqual(v.preview, current.preview))) {
    throw new LabError(`Give ${changed.map(v => v.id).join(' and ')} a different preview from A.`)
  }
  return plan
}

const patchKeys = [...briefFields, 'variants', 'label', 'hint']

// Partial updates from chat or the dialog. An empty string or null removes an
// optional variant field; label and hint keep version 1 callers working. A live
// experiment adds C by sending it and drops it with {id: 'C', remove: true}.
function merge(plan, patch, live = false) {
  if (!patch || typeof patch !== 'object' || !Object.keys(patch).length ||
      Object.keys(patch).some(key => !patchKeys.includes(key))) {
    throw new LabError('Change the title, experiment goal, success metric, audience, where it lives or a variant.')
  }
  const next = plan ? structuredClone(plan) : {
    audience: 'Staff',
    variants: [{id: 'A', name: 'Current', description: 'What people see today.'}, {id: 'B'}, ...(live ? [] : [{id: 'C'}])],
  }
  for (const key of briefFields) if (Object.hasOwn(patch, key)) next[key] = patch[key]
  if (Object.hasOwn(patch, 'variants')) {
    if (!Array.isArray(patch.variants) || patch.variants.length > arms.length) throw new LabError('List up to three variants.')
    for (const change of patch.variants) {
      if (live && change?.id === 'C' && !next.variants.some(variant => variant.id === 'C')) next.variants.push({id: 'C'})
      const target = next.variants.find(variant => variant.id === change?.id)
      if (!target || Object.keys(change).some(key => ![...variantKeys, 'remove'].includes(key))) {
        throw new LabError('Update variants A, B or C by id.')
      }
      if (change.remove === true) {
        if (!live || change.id !== 'C') throw new LabError('Only C can be removed, and only from a live experiment.')
        next.variants = next.variants.filter(variant => variant.id !== 'C')
        continue
      }
      for (const [key, value] of Object.entries(change)) {
        if (key === 'remove') continue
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
    if (!hinted) throw new LabError('Add C before giving it a hint.')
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
  if (run.mode === 'live' && ['start', 'hold', 'expand', 'stop', 'repeat'].includes(action)) {
    throw new LabError('A live experiment enrolls people through your flag tool. The owner sets the percentage there, ' +
      'and Copilot confirms it with record_rollout.', 'wrong_step')
  }
  if (run.mode !== 'live' && Object.hasOwn(outcomes, action)) {
    throw new LabError('The findings demo ends with Stop & draft.', 'wrong_step')
  }
  if (!available(state, run).includes(action)) {
    throw new LabError('That step is not available. Check the current decision first.', 'wrong_step')
  }
  if (run.mode === 'live') {
    const at = new Date().toISOString()
    const revision = state.revision + 1
    if (action === 'build') {
      return [{live: {...liveOf(state), approved: {revision, at}, delivered: null, activity: null}}, 'Approved the build plan']
    }
    const choice = outcomes[action]
    const message = {kind: 'choice', choice, revision, delivered: false}
    return [{live: {...liveOf(state), decision: {choice, at, revision}, message}}, `Chose to ${choice}`]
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

function revise(state, patch, live = false) {
  if (state.phase !== 'draft') throw new LabError('Stop this run and start a new round before editing the details.')
  const plan = validatePlan(merge(state.plan, patch, live), live)
  if (isDeepStrictEqual(plan, state.plan)) throw new LabError('These details are unchanged.')
  const label = state.plan ? 'Edited the details' : 'Drafted the brief'
  if (!live) return [{plan, release: null, rehearsal: null}, label]
  // The agent's build plan stays; only a PR for a removed variant blocks the edit.
  const orphan = liveOf(state).prs.find(pr => pr.variant && !plan.variants.some(variant => variant.id === pr.variant))
  if (orphan) throw new LabError(`Ask Copilot to revise the build plan without ${orphan.variant} first.`)
  return [{plan}, label]
}

// Round 9 saves have only prs, approved, delivered and activity. The rest is filled
// in memory, never written back on read.
function liveOf(state) {
  return {
    prs: [], approved: null, delivered: null, activity: null, flags: [], stoppingRule: null, checks: [], parity: {},
    shipped: {}, rollouts: [], results: null, conclusion: null, decision: null, message: null, ...state.live,
  }
}

const prKeys = ['id', 'title', 'variant', 'summary', 'size', 'smallerAlternative', 'includes']
const prId = /^[A-Za-z0-9][\w-]{0,31}$/

function record(value, keys, what) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new LabError(what)
  }
  return value
}

function whole(value, what, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new LabError(`Set ${what} to a whole number from ${min} to ${max}.`)
  return value
}

function validateFlags(flags) {
  if (!Array.isArray(flags) || !flags.length || flags.length > limits.flags) {
    throw new LabError(`List 1 to ${limits.flags} feature flags the build creates, starting with enrollment.`)
  }
  const seen = new Set()
  return flags.map((flag, index) => {
    const which = `flag ${index + 1}`
    record(flag, ['id', 'name', 'purpose'], `Give ${which} an id, its name in your flag tool and a purpose.`)
    if (typeof flag.id !== 'string' || !prId.test(flag.id)) throw new LabError(`Give ${which} a short id of letters, numbers, - or _.`)
    if (seen.has(flag.id)) throw new LabError('Give each flag a different id.')
    seen.add(flag.id)
    return {id: flag.id, name: line(flag.name, `${which}’s name`, limits.flagName), purpose: line(flag.purpose, `${which}’s purpose`, limits.purpose)}
  })
}

// Decided with the plan, before anyone is enrolled, so no one stops on a peek.
function validateRule(rule) {
  record(rule, ['minPerGroup', 'maxDays', 'minDays', 'guardrails'],
    'Give the stopping rule minPerGroup, maxDays, an optional minDays and guardrails.')
  const minPerGroup = whole(rule.minPerGroup, 'people per group', 1, limits.minPerGroup)
  const maxDays = whole(rule.maxDays, 'the maximum days', 1, limits.maxDays)
  const minDays = rule.minDays === undefined ? Math.min(7, maxDays) : whole(rule.minDays, 'the minimum days', 1, maxDays)
  const guardrails = rule.guardrails ?? []
  if (!Array.isArray(guardrails) || guardrails.length > limits.guardrails) throw new LabError(`List up to ${limits.guardrails} guardrails.`)
  return {
    minPerGroup, maxDays, minDays,
    guardrails: guardrails.map((item, index) => {
      record(item, ['metric', 'limit'], `Give guardrail ${index + 1} a metric and a limit.`)
      return {metric: line(item.metric, `guardrail ${index + 1}’s metric`, limits.metric),
        limit: line(item.limit, `guardrail ${index + 1}’s limit`, limits.guardrailLimit)}
    }),
  }
}

function moment(value, what) {
  const time = typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN
  if (Number.isNaN(time)) throw new LabError(`Give ${what} as an ISO date and time.`)
  if (time > Date.now() + 5 * 60_000) throw new LabError(`${what[0].toUpperCase()}${what.slice(1)} can’t be in the future.`)
  return new Date(time).toISOString()
}

function validatePrs(prs, plan) {
  if (!Array.isArray(prs) || !prs.length || prs.length > limits.prs) throw new LabError(`Propose 1 to ${limits.prs} PRs.`)
  const seen = new Set()
  return prs.map((pr, index) => {
    const which = `PR ${index + 1}`
    if (!pr || typeof pr !== 'object' || Array.isArray(pr) || Object.keys(pr).some(key => !prKeys.includes(key))) {
      throw new LabError(`Give ${which} an id, title, summary, size and an optional variant.`)
    }
    if (typeof pr.id !== 'string' || !prId.test(pr.id)) throw new LabError(`Give ${which} a short id of letters, numbers, - or _.`)
    if (seen.has(pr.id)) throw new LabError('Give each PR a different id.')
    seen.add(pr.id)
    const result = {id: pr.id, title: line(pr.title, `${which}’s title`, limits.prTitle)}
    if (!blank(pr.variant)) {
      if (!['B', 'C'].includes(pr.variant) || !plan.variants.some(variant => variant.id === pr.variant)) {
        throw new LabError(`Set ${which}’s variant to ${plan.variants.length > 2 ? 'B or C' : 'B'}, or leave it out.`)
      }
      result.variant = pr.variant
    }
    result.summary = line(pr.summary, `${which}’s summary`, limits.summary)
    if (!sizes.includes(pr.size)) throw new LabError(`Size ${which} as Small, Medium or Large.`)
    result.size = pr.size
    if (pr.size === 'Large') {
      result.smallerAlternative = line(pr.smallerAlternative, `a smaller alternative for ${which}`, limits.alternative)
    }
    if (pr.includes !== undefined) {
      if (!Array.isArray(pr.includes) || !pr.includes.length || pr.includes.some(part => !parts.includes(part)) ||
          new Set(pr.includes).size !== pr.includes.length) {
        throw new LabError(`List what ${which} includes: any of ui, telemetry and flag, once each.`)
      }
      result.includes = parts.filter(part => pr.includes.includes(part))
    }
    return result
  })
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

// Reads a screenshot the person attached in chat. Links aren't followed, and
// only a regular file of up to 10 MB is read.
function readImage(path) {
  let handle
  try {
    if (!lstatSync(path).isFile()) throw new LabError('Give the path of an image file, not a folder or a link.')
    handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const info = fstatSync(handle)
    if (!info.isFile() || !info.size) throw new LabError('Give the path of an image file that isn’t empty.')
    if (info.size > maxAsset) throw new LabError('Use an image of 10 MB or less.')
    const data = Buffer.alloc(info.size)
    let offset = 0
    while (offset < data.length) {
      const count = readSync(handle, data, offset, data.length - offset, offset)
      if (!count) break
      offset += count
    }
    return data.subarray(0, offset)
  } catch (error) {
    if (error instanceof LabError) throw error
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new LabError('Chemist can’t find that image file.')
    if (error.code === 'ELOOP') throw new LabError('Chemist won’t follow a link to an image. Give the file’s real path.')
    if (['EACCES', 'EPERM'].includes(error.code)) throw new LabError('Chemist can’t read that image file.')
    throw error
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

// A version 1 file is upgraded in memory only. It's written as version 2 on the
// next real change, so opening an old run never rewrites it.
function load(file, id, live) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const initial = {version: 2, id, revision: 0, history: [], ...freshRound(live ? null : clone(seeded))}
    if (live) initial.live = liveOf(initial)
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
      (state.plan === null && (state.phase !== 'draft' || state.release)) ||
      (state.live !== undefined && (!state.live || typeof state.live !== 'object' || !Array.isArray(state.live.prs)))) {
    throw new LabError('Cannot read this saved experiment. The original file has not been changed.', 'invalid_experiment')
  }
  if (state.plan !== null) validatePlan(state.plan, live)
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
  // Created by add_asset when the agent saves a screenshot from chat.
  const assetDirectory = join(directory, 'assets', id)
  const live = id !== demo
  let {state, disk: persisted} = load(file, id, live)
  let run = runOf(state)
  const listeners = new Set()
  let awaitingAnswer = false
  let timer
  // Live only: pulse marks saved changes that don't add a revision (activity,
  // notes, GitHub waiting states) so open panels still redraw.
  let pulse = 0
  let sender = null
  let sending = false
  let undelivered = null
  let github = {connected: true, message: null}
  let reader = null
  let watchers = 0
  let poll = null
  let refreshing = null

  function runOf(next) {
    return live ? liveProgress({plan: next.plan, live: liveOf(next)}) : progress(next)
  }

  function read() {
    const {release, live: _, ...document} = state
    if (live) {
      run = runOf(state)
      const current = liveOf(state)
      return {
        ...document, mode: 'live', pulse, github, run: {...run, handoff: sending ? null : pending(current)},
        percent: run.rollout?.percent ?? 0, choices: options(state, run), designs: designs(), previousRehearsal: null,
        comparison: null, draft: current.conclusion?.discussionDraft ?? null, cleanup: [],
      }
    }
    const result = state.expanded ?? state.pilot
    const report = state.phase === 'stopped' ? state.history.at(-1) : null
    return {
      ...document, mode: 'demo', pulse, run, percent: enrollment(state), choices: options(state, run), designs: designs(),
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
      const linked = run.changes.filter(item => item.variant === variant.id)
      let stage = 'described'
      if (variant.id === 'A') stage = 'live'
      else if (live) {
        if (linked.length && linked.every(item => item.status === 'merged')) stage = 'merged'
        else if (linked.some(item => item.linked)) stage = 'building'
      } else if (!run.issue && change?.status === 'deployed') stage = 'flag'
      else if (!run.issue && ['review', 'checks', 'failed', 'merged'].includes(change?.status)) stage = 'preview'
      const shipped = live ? liveOf(state).shipped[variant.id] : null
      return {
        id: variant.id, name: variant.name, description: variant.description, image: variant.image ?? null,
        links: variant.links ?? [], pr: variant.pr ?? null, preview: variant.preview ?? null, stage,
        shipped: shipped?.image ?? null, production: shipped?.url ?? null,
        review: run.review?.find(item => item.variant === variant.id) ?? null,
      }
    })
  }

  // What the person can paste in chat when Copilot hasn't heard about their
  // approval or their last decision in the canvas.
  function pending(current) {
    const {approved, delivered, message} = current
    if (approved && delivered !== approved.revision) return {kind: 'approval', prompt: handoff, problem: undelivered}
    if (!message || message.delivered) return null
    if (message.kind === 'changes' && current.parity[message.variant]?.verdict !== 'changes') return null
    return {kind: message.kind, prompt: notice(message, state.plan).handoff, problem: undelivered}
  }

  // Marks the canvas's last message as heard once Copilot reports back.
  function heard(current) {
    return current.message && !current.message.delivered ? {...current, message: {...current.message, delivered: true}} : current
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
    const nextRun = runOf(next)
    save(file, next)
    persisted = clone(next)
    state = next
    run = nextRun
    schedule()
    return publish()
  }

  // Saves a live change that needs no decision or history entry: the revision
  // stays, so a decision the person is about to make isn't marked stale.
  function persist(next) {
    save(file, next)
    persisted = clone(next)
    state = next
    run = runOf(next)
    return touch()
  }

  function touch() {
    pulse += 1
    return publish()
  }

  function requireLive() {
    if (!live) throw new LabError('The findings demo simulates its build. Open a live experiment to report real work.', 'wrong_step')
  }

  function requireApproved(current) {
    if (!current.approved) throw new LabError('Wait for the person to approve the build plan.', 'not_approved')
  }

  // Saves a person's decision and tells the agent once, unless it came from chat.
  function decided(step, source, kind) {
    const notify = source !== 'Chat'
    if (notify) {
      sending = Boolean(sender)
      undelivered = null
    }
    const current = commit(step, source)
    if (notify && sender) deliver(kind, state.revision)
    return current
  }

  function apply({revision, action, patch}, source) {
    requireCurrent(revision)
    savedState()
    // Monitoring moves with the clock, so read the stage as of now.
    if (live) run = runOf(state)
    const step = action === 'edit' ? revise(state, patch, live) : advance(state, action, run)
    if (!live || action === 'edit') return commit(step, source)
    // The agent recording a decision in chat already knows about it.
    if (source === 'Chat') {
      if (action === 'build') step[0].live.delivered = step[0].live.approved.revision
      else step[0].live.message.delivered = true
    }
    return decided(step, source, action === 'build' ? 'approval' : 'message')
  }

  async function deliver(kind, revision) {
    try {
      const current = liveOf(state)
      await sender(kind === 'approval' ? prompt(state.plan.title, revision) : notice(current.message, state.plan).prompt)
      sending = false
      const latest = liveOf(state)
      const waiting = kind === 'approval'
        ? latest.approved?.revision === revision && latest.delivered !== revision
        : latest.message?.revision === revision && !latest.message.delivered
      if (!waiting) return touch()
      try {
        savedState()
      } catch (error) {
        console.error('Chemist could not record the message to Copilot:', error.message)
        return touch()
      }
      persist({...state, live: kind === 'approval' ? {...latest, delivered: revision} : heard(latest)})
    } catch (error) {
      sending = false
      console.error('Chemist could not message Copilot:', error.message)
      undelivered = 'Chemist couldn’t message Copilot. Tell it in chat.'
      touch()
    }
  }

  // Visual parity is the person's call, made in the canvas after Copilot captures
  // each experimental design in production with only the owner enrolled.
  function review({revision, variant, verdict, note}) {
    requireLive()
    requireCurrent(revision)
    savedState()
    if (run.stage !== 'verify') throw new LabError('Review the shipped designs during Verify.', 'wrong_step')
    if (!['B', 'C'].includes(variant) || !state.plan.variants.some(item => item.id === variant)) {
      throw new LabError('Review an experimental design: B or C.')
    }
    if (!['right', 'changes'].includes(verdict)) throw new LabError('Choose Looks right or Needs changes.')
    const current = liveOf(state)
    if (!current.shipped[variant]?.image) throw new LabError(`Wait for Copilot to capture ${variant} in production.`, 'wrong_step')
    const entry = {verdict, at: new Date().toISOString()}
    if (verdict === 'changes') entry.note = line(note, 'what needs to change', limits.note)
    else if (!blank(note)) throw new LabError('Only Needs changes takes a note.')
    const previous = current.parity[variant]
    if (previous?.verdict === verdict && previous.note === entry.note) return read()
    const next = {...current, parity: {...current.parity, [variant]: entry}}
    if (verdict === 'right') return commit([{live: next}, `${variant} looks right in production`], 'Canvas')
    next.message = {kind: 'changes', variant, note: entry.note, revision: state.revision + 1, delivered: false}
    return decided([{live: next}, `${variant} needs changes: ${entry.note}`], 'Canvas', 'message')
  }

  function store(name, data) {
    mkdirSync(assetDirectory, {recursive: true})
    const destination = join(assetDirectory, name)
    const temp = `${destination}.${process.pid}.tmp`
    writeFileSync(temp, data, {mode: 0o600})
    renameSync(temp, destination)
  }

  // A reference is the design to build; a shipped capture is what production shows
  // with only the owner enrolled, for the visual parity check in Verify.
  function addAsset({revision, variant, path, label, kind = 'reference', url}) {
    requireCurrent(revision)
    savedState()
    if (!['reference', 'shipped'].includes(kind)) throw new LabError('Set kind to reference or shipped.')
    if (kind === 'shipped') requireLive()
    if (!state.plan) throw new LabError('Draft the brief with edit_brief before adding images.')
    const target = state.plan.variants.find(item => item.id === variant)
    if (!target) throw new LabError(`Add ${variant} to the brief before giving it an image.`)
    if (kind === 'reference' && !blank(url)) throw new LabError('Only a shipped capture takes a production link.')
    const current = liveOf(state)
    if (kind === 'shipped') requireApproved(current)
    const production = blank(url) ? null : link(url, 'the production link')
    if (typeof path !== 'string' || !isAbsolute(path)) throw new LabError('Give the image as an absolute file path.')
    const name = blank(label) ? basename(path) : line(label, 'the image label', limits.linkLabel)
    const data = readImage(path)
    const type = sniffImage(data)
    if (!type) throw new LabError('Use a PNG, JPEG, GIF or WebP image. Chemist doesn’t store other files.')
    if (kind === 'reference') {
      const stored = assetName(variant, name, type, data)
      if (target.image === stored) return read()
      const step = revise(state, {variants: [{id: variant, image: stored}]}, live)
      store(stored, data)
      return commit([step[0], `Added an image for ${variant}`], 'Chat')
    }
    const stored = assetName(variant, `shipped ${name}`, type, data)
    const capture = {image: stored, at: new Date().toISOString()}
    if (production) capture.url = production
    const previous = current.shipped[variant]
    if (previous?.image === stored && (previous.url ?? null) === production) return read()
    // A new capture needs a new look, so any earlier verdict on it is cleared.
    const {[variant]: _, ...parity} = current.parity
    let next = {...current, shipped: {...current.shipped, [variant]: capture}, parity}
    if (current.message?.kind === 'changes' && current.message.variant === variant) next = heard(next)
    store(stored, data)
    return commit([{live: next}, `Captured ${variant} in production`], 'Chat')
  }

  function setActivity({state: kind, prId: id, note}) {
    requireLive()
    if (!activities.includes(kind)) throw new LabError('Set the activity to planning, building or idle.')
    savedState()
    if (!state.plan) throw new LabError('Draft the brief with edit_brief first.')
    const current = liveOf(state)
    if (kind === 'planning' && current.approved) {
      throw new LabError('The build plan is approved. Report building instead, or propose a revised plan.', 'wrong_step')
    }
    if (kind === 'building') {
      if (!current.approved) throw new LabError('Wait for the person to approve the build plan.', 'not_approved')
      if (!current.prs.some(pr => pr.id === id)) throw new LabError('Use a PR id from the approved build plan.')
    }
    const text = blank(note) ? null : line(note, 'the note', limits.note)
    const activity = kind === 'idle' ? null
      : {state: kind, prId: kind === 'building' ? id : null, note: text, at: new Date().toISOString()}
    const next = {...heard(current), activity}
    if (kind === 'building') next.delivered = current.approved.revision
    return persist({...state, live: next})
  }

  function proposePlan({revision, prs, flags, stoppingRule}) {
    requireLive()
    requireCurrent(revision)
    savedState()
    if (!state.plan) throw new LabError('Draft the brief with edit_brief before proposing a build plan.')
    if (run.launched) throw new LabError('The experiment is running. Plan cleanup PRs in chat instead.', 'wrong_step')
    const proposed = validatePrs(prs, state.plan)
    const planned = validateFlags(flags)
    const rule = validateRule(stoppingRule)
    const current = liveOf(state)
    const definition = list => list.map(pr => Object.fromEntries(Object.entries(pr).filter(([key]) => prKeys.includes(key))))
    const flagDefinition = list => list.map(({id, name, purpose}) => ({id, name, purpose}))
    if (current.prs.length && isDeepStrictEqual(definition(current.prs), proposed) &&
        isDeepStrictEqual(flagDefinition(current.flags), planned) && isDeepStrictEqual(current.stoppingRule, rule)) {
      throw new LabError('This build plan is unchanged.')
    }
    // A PR or flag that keeps its id keeps its link, so a revised plan doesn't lose real work.
    const kept = proposed.map(pr => {
      const old = current.prs.find(item => item.id === pr.id)
      return old?.url ? {...pr, url: old.url, number: old.number, ...(old.github ? {github: old.github} : {})} : pr
    })
    const keptFlags = planned.map(flag => {
      const {id: _, name: __, purpose: ___, ...progress} = current.flags.find(item => item.id === flag.id) ?? {state: 'planned'}
      return {...flag, ...progress}
    })
    const count = kept.length
    const label = current.prs.length ? 'Copilot revised the build plan' : `Copilot proposed ${count} PR${count === 1 ? '' : 's'}`
    // New code needs new checks and a fresh look in production.
    const next = {
      ...heard(current), prs: kept, flags: keptFlags, stoppingRule: rule, approved: null, delivered: null, activity: null,
      checks: [], parity: {}, shipped: {},
    }
    return commit([{live: next}, label], 'Chat')
  }

  const statusNames = {
    planned: 'Planned', building: 'Building', blocked: 'Blocked', draft: 'Draft', review: 'In review',
    checks: 'Checks running', failed: 'Checks failed', approved: 'Approved', merged: 'Merged', closed: 'Closed',
  }

  function updatePr({revision, prId: id, url, number, status, note}) {
    requireLive()
    if (revision !== undefined) requireCurrent(revision)
    savedState()
    const current = liveOf(state)
    if (!current.approved) throw new LabError('Wait for the person to approve the build plan.', 'not_approved')
    const index = current.prs.findIndex(pr => pr.id === id)
    if (index < 0) throw new LabError('Use a PR id from the approved build plan.')
    const pr = {...current.prs[index]}
    let label = null
    if (!blank(url)) {
      const parsed = pullRequestUrl(url)
      if (!parsed) throw new LabError('Link the PR with its https://<host>/<owner>/<repo>/pull/<number> URL.')
      if (number !== undefined && number !== parsed.number) throw new LabError('The PR number doesn’t match its URL.')
      if (pr.url !== parsed.url) {
        Object.assign(pr, parsed)
        delete pr.github
        delete pr.status
        label = `Linked PR #${parsed.number}: ${pr.title}`
      }
    } else if (number !== undefined) throw new LabError('Send the PR’s URL along with its number.')
    if (status !== undefined) {
      if (pr.url) throw new LabError('GitHub reports this PR’s status now. Leave status out.')
      if (!agentStatuses.includes(status)) throw new LabError('Set the status to planned, building or blocked.')
      if (pr.status !== status) {
        pr.status = status
        label ??= `${pr.title}: ${statusNames[status]}`
      }
    }
    if (note !== undefined) {
      if (blank(note)) delete pr.note
      else pr.note = line(note, 'the note', limits.note)
    }
    const next = {...current, prs: current.prs.with(index, pr), delivered: current.approved.revision}
    if (isDeepStrictEqual(next, current)) return read()
    if (!label) return persist({...state, live: next})
    const result = commit([{live: next}, label], 'Chat')
    if (pr.url) refresh()
    return result
  }

  const flagNames = {planned: 'Planned', created: 'Created, off', in_code: 'In code', error: 'Needs attention'}

  // The agent creates each flag off at 0% in your flag tool and links it here.
  // Only the owner ever sets a rollout percentage.
  function updateFlag({revision, flagId, name, url, state: status, note}) {
    requireLive()
    if (revision !== undefined) requireCurrent(revision)
    savedState()
    const current = liveOf(state)
    requireApproved(current)
    if (run.launched) throw new LabError('The experiment is running. Flags change in your flag tool now.', 'wrong_step')
    const index = current.flags.findIndex(flag => flag.id === flagId)
    if (index < 0) throw new LabError('Use a flag id from the approved build plan.')
    if (!flagStates.includes(status)) throw new LabError('Set the flag state to planned, created, in_code or error.')
    const flag = {...current.flags[index], state: status}
    if (!blank(name)) flag.name = line(name, 'the flag name', limits.flagName)
    if (!blank(url)) flag.url = link(url, 'the flag link')
    if (note !== undefined) {
      if (blank(note)) delete flag.note
      else flag.note = line(note, 'the note', limits.note)
    }
    const next = {...current, flags: current.flags.with(index, flag), delivered: current.approved.revision}
    if (isDeepStrictEqual(next, current)) return read()
    const before = current.flags[index]
    const label = before.state !== flag.state || before.name !== flag.name ? `Flag ${flag.name}: ${flagNames[flag.state]}` : null
    return label ? commit([{live: next}, label], 'Chat') : persist({...state, live: next})
  }

  // Verify's second pass: the agent's checks of flags and telemetry, each with evidence.
  function reportCheck({revision, id, label, status, evidence, url}) {
    requireLive()
    if (revision !== undefined) requireCurrent(revision)
    savedState()
    const current = liveOf(state)
    requireApproved(current)
    if (!run.merged) throw new LabError('Report checks once every PR has merged.', 'wrong_step')
    if (run.launched) throw new LabError('The experiment is running. Report what you see with record_results.', 'wrong_step')
    if (typeof id !== 'string' || !prId.test(id)) throw new LabError('Give the check a short id of letters, numbers, - or _.')
    if (!checkStatuses.includes(status)) throw new LabError('Set the check to pending, pass or fail.')
    const check = {id, label: line(label, 'the check label', limits.checkLabel), status}
    if (!blank(evidence)) check.evidence = line(evidence, 'the evidence', limits.evidence)
    if (!blank(url)) check.url = link(url, 'the evidence link')
    const index = current.checks.findIndex(item => item.id === id)
    if (index < 0 && current.checks.length >= limits.checks) throw new LabError(`Keep to ${limits.checks} checks.`)
    const before = current.checks[index]
    if (before && isDeepStrictEqual({...before, at: undefined}, {...check, at: undefined})) return read()
    check.at = new Date().toISOString()
    const checks = index < 0 ? [...current.checks, check] : current.checks.with(index, check)
    const next = {...current, checks}
    if (status === 'pending' || before?.status === status) return persist({...state, live: next})
    return commit([{live: next}, `${status === 'pass' ? 'Passed' : 'Failed'}: ${check.label}`], 'Chat')
  }

  // The owner sets the rollout in the flag tool; the agent records what it reads there.
  function recordRollout({revision, percent, audience, confirmedAt}) {
    requireLive()
    if (revision !== undefined) requireCurrent(revision)
    savedState()
    run = runOf(state)
    if (!run.verified && !run.launched) throw new LabError('Finish Verify before anyone is enrolled.', 'wrong_step')
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw new LabError('Set the percentage the flag tool shows, from 0 to 100.')
    }
    if (!run.launched && percent === 0) throw new LabError('Nothing is enrolled yet. Record the rollout once the owner sets it above 0%.')
    const current = liveOf(state)
    if (current.rollouts.length >= limits.rollouts) throw new LabError(`Chemist keeps up to ${limits.rollouts} rollout changes.`)
    const entry = {percent, confirmedAt: moment(confirmedAt, 'the confirmation time')}
    const group = blank(audience) ? state.plan.audience ?? null : line(audience, 'the audience', limits.audience)
    if (group) entry.audience = group
    const last = current.rollouts.at(-1)
    if (last && last.percent === entry.percent && last.audience === entry.audience) return read()
    const label = percent === 0 ? 'Rollout stopped at 0%' : `Rollout confirmed at ${percent}%${group ? ` of ${group}` : ''}`
    return commit([{live: {...current, rollouts: [...current.rollouts, entry], activity: null}}, label], 'Chat')
  }

  function recordResults({revision, at, groups, guardrails = [], srm, source}) {
    requireLive()
    if (revision !== undefined) requireCurrent(revision)
    savedState()
    run = runOf(state)
    if (!run.launched) throw new LabError('Record results once a rollout above 0% is confirmed.', 'wrong_step')
    if (run.decision) throw new LabError('The owner has decided. Results are final.', 'wrong_step')
    const ids = state.plan.variants.map(variant => variant.id)
    if (!Array.isArray(groups) || groups.length !== ids.length) throw new LabError(`Report one group for each of ${ids.join(', ')}.`)
    const counted = ids.map(id => {
      const group = groups.find(item => item?.variant === id)
      if (!group) throw new LabError(`Report one group for each of ${ids.join(', ')}.`)
      record(group, ['variant', 'participants', 'conversions'], `Give ${id} its participants and conversions.`)
      const participants = whole(group.participants, `${id}’s participants`, 0, limits.participants)
      const conversions = whole(group.conversions, `${id}’s conversions`, 0, participants)
      return {variant: id, participants, conversions}
    })
    if (!Array.isArray(guardrails) || guardrails.length > limits.results) throw new LabError(`Report up to ${limits.results} guardrails.`)
    const checked = guardrails.map((item, index) => {
      record(item, ['metric', 'value', 'ok'], `Give guardrail ${index + 1} a metric, its value and ok.`)
      if (typeof item.ok !== 'boolean') throw new LabError(`Set guardrail ${index + 1}’s ok to true or false.`)
      const value = typeof item.value === 'number' && Number.isFinite(item.value) ? item.value
        : line(item.value, `guardrail ${index + 1}’s value`, limits.guardrailLimit)
      return {metric: line(item.metric, `guardrail ${index + 1}’s metric`, limits.metric), value, ok: item.ok}
    })
    const results = {at: moment(at, 'the check time'), groups: counted, guardrails: checked}
    if (srm !== undefined) {
      record(srm, ['ok', 'note'], 'Give the split check ok and an optional note.')
      if (typeof srm.ok !== 'boolean') throw new LabError('Set the split check’s ok to true or false.')
      results.srm = {ok: srm.ok}
      if (!blank(srm.note)) results.srm.note = line(srm.note, 'the split note', limits.note)
    }
    if (!blank(source)) results.source = line(source, 'the source', limits.source)
    const current = liveOf(state)
    const {at: _, ...was} = current.results ?? {}
    const {at: __, ...now} = results
    const next = {...current, results, activity: null}
    if (isDeepStrictEqual(was, now)) return persist({...state, live: next})
    const breach = checked.filter(item => !item.ok).map(item => item.metric)
    const total = counted.reduce((sum, group) => sum + group.participants, 0)
    const label = breach.length ? `Guardrail breached: ${breach.join(', ')}` : `Results updated: ${total} people`
    return commit([{live: next}, label], 'Chat')
  }

  // The agent recommends once the stopping rule is met; the person decides in the canvas.
  function conclude({revision, recommendation, summary, discussionDraft}) {
    requireLive()
    requireCurrent(revision)
    savedState()
    run = runOf(state)
    if (run.decision) throw new LabError('The owner has already decided.', 'wrong_step')
    if (run.stage !== 'conclude') {
      throw new LabError('Too early to call. Keep monitoring until the stopping rule is met or the owner stops the rollout.', 'wrong_step')
    }
    if (!recommendations.includes(recommendation)) throw new LabError('Recommend ship B, ship C, keep A or iterate.')
    if (recommendation === 'ship C' && !state.plan.variants.some(variant => variant.id === 'C')) {
      throw new LabError('This experiment has no C to ship.')
    }
    const text = line(summary, 'the summary', limits.conclusion)
    if (typeof discussionDraft !== 'string' || !discussionDraft.trim() || discussionDraft.length > limits.discussion ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(discussionDraft)) {
      throw new LabError(`Write the Discussion draft in Markdown, up to ${limits.discussion} characters.`)
    }
    const conclusion = {recommendation, summary: text, discussionDraft: discussionDraft.trim(), at: new Date().toISOString()}
    const current = liveOf(state)
    const label = current.conclusion ? 'Copilot revised its conclusion' : `Copilot recommends: ${recommendation}`
    return commit([{live: {...current, conclusion, activity: null}}, label], 'Chat')
  }

  function settled(pr) {
    return pr.github?.status === 'closed' || (pr.github?.status === 'merged' && pr.github.checks !== 'pending')
  }

  // Reads every linked, unsettled PR from GitHub. Status changes go to History;
  // waiting and check changes are saved quietly.
  function refresh() {
    if (!live || !reader || refreshing) return refreshing ?? Promise.resolve()
    const targets = liveOf(state).approved ? liveOf(state).prs.filter(pr => pr.url && !settled(pr)) : []
    if (!targets.length) return Promise.resolve()
    refreshing = (async () => {
      const views = []
      let message = null
      for (const pr of targets) {
        try {
          const found = prStatus(await reader(pr.url))
          if (found) views.push([pr.id, pr.url, found])
        } catch (error) {
          if (['missing', 'auth'].includes(error.kind)) {
            github = {connected: false, message: connectGitHub}
            touch()
            return
          }
          console.error('Chemist could not read a PR:', error.message)
          message = error.kind ? error.message : 'GitHub status couldn’t be read. Retrying every minute.'
        }
      }
      const connection = {connected: true, message}
      const reconnected = !isDeepStrictEqual(connection, github)
      github = connection
      const current = liveOf(state)
      const changed = []
      const prs = current.prs.map(pr => {
        const found = views.find(([id, url]) => id === pr.id && url === pr.url)?.[2]
        if (!found || isDeepStrictEqual(pr.github, found)) return pr
        if (pr.github?.status !== found.status) changed.push(`${pr.title}: ${statusNames[found.status]}`)
        return {...pr, github: found}
      })
      if (prs.every((pr, i) => pr === current.prs[i])) {
        if (reconnected) touch()
        return
      }
      try {
        savedState()
      } catch (error) {
        console.error('Chemist skipped a GitHub update:', error.message)
        return
      }
      const next = {...current, prs}
      if (!changed.length) persist({...state, live: next})
      else commit([{live: next}, changed.length === 1 ? changed[0] : `GitHub updated ${changed.length} PRs`], 'GitHub')
    })().catch(error => {
      console.error('Chemist GitHub refresh failed:', error.message)
    }).finally(() => {
      refreshing = null
    })
    return refreshing
  }

  function watch(view) {
    if (!live) return () => {}
    reader = view
    watchers += 1
    if (watchers === 1) {
      refresh()
      poll = setInterval(refresh, pollMs)
      poll.unref?.()
    }
    let open = true
    return () => {
      if (!open) return
      open = false
      watchers -= 1
      if (!watchers) {
        clearInterval(poll)
        poll = null
      }
    }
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
    if (!choices.length) {
      throw new LabError(live ? 'Nothing needs a decision right now.' : 'Chemist is preparing the experiment. No decision is needed yet.')
    }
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
    if (live) throw new LabError('Participant previews are only in the findings demo. Check a real account in your flag tool.', 'wrong_step')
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
    read, apply, decide, ask, participant, assetDirectory, live,
    addAsset, setActivity, proposePlan, updatePr, updateFlag, reportCheck, recordRollout, recordResults, conclude,
    review, refresh, watch,
    // Tells the agent once when the person approves a live plan in the canvas.
    connect(send) {
      sender = typeof send === 'function' ? send : null
    },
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
