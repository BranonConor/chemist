import assert from 'node:assert/strict'
import test from 'node:test'
import {build, footer, review, verify} from './preparation.mjs'

const plan = {title: 'Findings', hypothesis: 'Does a hint help?', label: 'Next 50', hint: 'More below'}
const control = 'Load more findings'
const deployed = () => JSON.parse(JSON.stringify(build(plan, control)))

test('serialized designs use the edited copy without mixing B and C', () => {
  const artifact = deployed()
  assert.deepEqual(footer(artifact, null), {button: control, hint: null})
  assert.deepEqual(footer(artifact, 'A'), footer(artifact, null))
  assert.deepEqual(footer(artifact, 'B'), {button: plan.label, hint: null})
  assert.deepEqual(footer(artifact, 'C'), {button: control, hint: plan.hint})
  assert.throws(() => footer(artifact, 'D'), RangeError)
  const pieces = review(artifact, plan, control)
  assert.deepEqual(pieces.map(piece => piece.id), ['designs', 'assignment', 'events'])
  assert.ok(pieces.every(piece => piece.ok))
  const result = verify(artifact, plan, control)
  assert.ok(result.ok && result.checks.every(check => check.ok))
  assert.ok(result.checks.some(check => check.label === 'Enrollment off'))
  assert.ok(result.checks.some(check => check.label === 'Identical designs'))
})

test('a prior pass cannot approve different copy, goals or control', () => {
  const artifact = deployed()
  const pass = verify(artifact, plan, control)
  assert.ok(pass.ok)
  for (const field of Object.keys(plan)) {
    assert.equal(verify(artifact, {...plan, [field]: 'Changed'}, control).ok, false)
  }
  assert.equal(verify(artifact, plan, 'Different control').ok, false)
  const duplicate = {...plan, label: control}
  assert.equal(verify(build(duplicate, control), duplicate, control).ok, false)
})

test('each missing or tampered piece blocks verification independently', () => {
  const edits = [
    ['designs', artifact => { artifact.designs.B.hint = plan.hint }],
    ['designs', artifact => { delete artifact.designs.C }],
    ['assignment', artifact => { artifact.assignment.percent = 3 }],
    ['assignment', artifact => { artifact.assignment.cOfRemainder = 33 }],
    ['assignment', artifact => { artifact.assignment.audience = 'everyone' }],
    ['events', artifact => { artifact.events.open = 'click' }],
    ['events', artifact => { artifact.events.windowMs = 60_000 }],
    ['events', artifact => { delete artifact.events.exposure }],
  ]
  for (const [id, edit] of edits) {
    const artifact = deployed()
    edit(artifact)
    const failures = review(artifact, plan, control).filter(piece => !piece.ok)
    assert.deepEqual(failures.map(piece => piece.id), [id])
    assert.equal(verify(artifact, plan, control).ok, false)
  }
  assert.equal(verify(null, plan, control).ok, false)
  assert.ok(verify(deployed(), plan, control).ok)
})
