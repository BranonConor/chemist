import assert from 'node:assert/strict'
import test from 'node:test'
import {build, footer, opening, prepareNext, progress, propose, review, size, verify} from './preparation.mjs'

const plan = {
  title: 'Findings', hypothesis: 'Does a hint help?', goal: 'Open a new finding within 10 minutes.',
  audience: 'Staff', surface: 'Findings footer',
  variants: [
    {id: 'A', name: 'Current', description: 'Today’s footer.', preview: {button: 'Load more findings', hint: null}},
    {id: 'B', name: 'Next 50', description: 'Rename the button.', preview: {button: 'Next 50', hint: null}},
    {id: 'C', name: 'Hint', description: 'Add a hint.', preview: {button: 'Load more findings', hint: 'More below'}},
  ],
}
const deployed = (brief = plan) => JSON.parse(JSON.stringify(build(brief)))
const edit = (change, brief = plan) => ({...structuredClone(brief), ...change(structuredClone(brief))})

test('serialized designs keep each variant’s preview without mixing B and C', () => {
  const artifact = deployed()
  assert.deepEqual(footer(artifact, null), {button: 'Load more findings', hint: null})
  assert.deepEqual(footer(artifact, 'A'), footer(artifact, null))
  assert.deepEqual(footer(artifact, 'B'), {button: 'Next 50', hint: null})
  assert.deepEqual(footer(artifact, 'C'), {button: 'Load more findings', hint: 'More below'})
  assert.throws(() => footer(artifact, 'D'), RangeError)
  const plain = edit(brief => ({variants: brief.variants.map(({preview, ...rest}) => rest)}))
  assert.deepEqual(footer(deployed(plain), 'B'), {button: null, hint: null})
  assert.ok(verify(deployed(plain), plain).ok)
  const pieces = review(artifact, plan)
  assert.deepEqual(pieces.map(piece => piece.id), ['brief', 'A', 'B', 'C', 'assignment', 'events'])
  assert.ok(pieces.every(piece => piece.ok))
  const result = verify(artifact, plan)
  assert.ok(result.ok && result.checks.every(check => check.ok))
  assert.ok(result.checks.some(check => check.label === 'Enrollment off'))
  assert.ok(result.checks.some(check => check.label === 'Identical designs'))
})

test('a prior pass cannot approve a different brief or variant', () => {
  const artifact = deployed()
  assert.ok(verify(artifact, plan).ok)
  for (const field of ['title', 'hypothesis', 'goal', 'audience', 'surface']) {
    assert.equal(verify(artifact, {...plan, [field]: 'Changed'}).ok, false)
  }
  for (const index of [0, 1, 2]) {
    for (const change of [{description: 'Changed'}, {preview: {button: 'Changed', hint: null}}, {pr: 'https://example.com/pull/1'}]) {
      const other = edit(brief => { Object.assign(brief.variants[index], change); return brief })
      assert.equal(verify(artifact, other).ok, false)
    }
  }
  const duplicate = edit(brief => { brief.variants[1].description = 'today’s footer.'; return brief })
  assert.equal(verify(deployed(duplicate), duplicate).ok, false)
  const same = edit(brief => { brief.variants[2].preview = {...brief.variants[0].preview}; return brief })
  assert.equal(verify(deployed(same), same).ok, false)
})

test('each missing or tampered piece blocks verification independently', () => {
  const edits = [
    ['brief', artifact => { artifact.surface = 'Somewhere else' }],
    ['B', artifact => { artifact.designs.B.preview.hint = 'More below' }],
    ['C', artifact => { delete artifact.designs.C }],
    ['assignment', artifact => { artifact.assignment.percent = 3 }],
    ['assignment', artifact => { artifact.assignment.cOfRemainder = 33 }],
    ['assignment', artifact => { artifact.assignment.audience = 'everyone' }],
    ['events', artifact => { artifact.events.open = 'click' }],
    ['events', artifact => { artifact.events.windowMs = 60_000 }],
    ['events', artifact => { delete artifact.events.exposure }],
  ]
  for (const [id, change] of edits) {
    const artifact = deployed()
    change(artifact)
    const failures = review(artifact, plan).filter(piece => !piece.ok)
    assert.deepEqual(failures.map(piece => piece.id), [id])
    assert.equal(verify(artifact, plan).ok, false)
  }
  assert.equal(verify(null, plan).ok, false)
  assert.ok(verify(deployed(), plan).ok)
})

test('the size read flags variants too big for one experiment and ignores quoted copy', () => {
  assert.equal(size('Rename the button to “Open the new page”.').size, 'Small')
  assert.equal(size('Move the hint into a tooltip.').size, 'Medium')
  for (const text of ['A new onboarding flow for triage.', 'Redesign the findings list.', 'Add a new dashboard page.']) {
    const read = size(text)
    assert.equal(read.size, 'Large')
    assert.equal(read.flag, 'Too big for one experiment')
    assert.match(read.alternative, /^Test the smallest visible part first, e\.g\. .+\.$/)
  }
  assert.equal(size('Add a hint.').flag, null)
})

test('the plan proposes one PR per experimental variant and reuses a linked PR', () => {
  assert.deepEqual(propose(plan).map(change => change.title), ['Build B: Next 50', 'Build C: Hint'])
  const linked = edit(brief => { brief.variants[1].pr = 'https://example.com/pull/7'; return brief })
  const [first] = propose(linked)
  assert.equal(first.title, 'Use linked PR for B: Next 50')
  assert.equal(first.linked, 'https://example.com/pull/7')
  const run = progress({plan, round: 1, phase: 'draft', release: null, rehearsal: null})
  assert.equal(run.approved, false)
  assert.equal(run.automatic, false)
  assert.deepEqual(run.changes.map(change => change.status), ['planned', 'planned'])
  assert.deepEqual(progress({plan: null, round: 1, phase: 'draft', release: null}).changes, [])
})

test('the variant PRs carry the flag and tracking, so a broken setup blocks them and ships with them', () => {
  const start = {round: 2, candidate: build(plan), prs: opening(plan), reviews: null, deployed: {designs: {}}}
  const step = release => prepareNext({release, plan})[0].release
  const broken = step(step({...start, candidate: {...start.candidate, events: {...start.candidate.events, open: 'click'}}}))
  assert.deepEqual(broken.prs.map(pr => pr.status), ['blocked', 'blocked'])
  const run = progress({plan, round: 2, phase: 'draft', release: broken})
  assert.match(run.changes[0].detail, /tracking is missing/)
  let release = start
  while (!release.prs.every(pr => pr.status === 'deployed')) release = step(release)
  assert.deepEqual(release.deployed.assignment, start.candidate.assignment)
  assert.deepEqual(release.deployed.events, start.candidate.events)
})
