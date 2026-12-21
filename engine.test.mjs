import assert from 'node:assert/strict'
import test from 'node:test'
import {assign, decide, rehearse, replay, simulate} from './engine.mjs'

test('only two explicit misses count as control; B wins an overlap', () => {
  const flags = {eligible: true, enrolled: true, b: false, c: false}
  assert.equal(decide(flags), 'A')
  assert.equal(decide({...flags, c: true}), 'C')
  assert.equal(decide({...flags, b: true, c: true}), 'B')
  assert.equal(decide({...flags, b: true, c: null}), 'B')
  for (const change of [{eligible: false}, {enrolled: false}, {b: null, c: true}, {c: undefined}]) {
    assert.equal(decide({...flags, ...change}), null)
  }
  assert.equal(assign('visitor', 30), null)
  assert.throws(() => simulate(100), RangeError)
})

test('widening includes the whole pilot exactly once without reassigning anyone', () => {
  const staff = Array.from({length: 3000}, (_, i) => `staff-${i + 1}`)
  const pilot = staff.map(id => assign(id, 3))
  const wide = staff.map(id => assign(id, 30))
  assert.equal(pilot.filter(Boolean).length, 90)
  assert.equal(wide.filter(Boolean).length, 900)
  for (const [i, id] of staff.entries()) {
    assert.equal(assign(id, 0), null)
    if (pilot[i]) assert.equal(wide[i], pilot[i])
  }
  const off = simulate(0)
  assert.equal(off.enrolled, 0)
  assert.equal(off.healthy, false)
  assert.ok(off.arms.every(row => row.p95Ms === null && row.viewers === 0))
})

test('first visible footer anchors the window; focus, retry and old rows never convert', () => {
  const events = [
    [100, 'view', 'B'], [110, 'exposure', 'B'], [200, 'click'], [300, 'error'],
    [400, 'click'], [650, 'loaded', 7, 250], [670, 'focus', 7], [680, 'retained', 7],
    [730, 'open', 1], [900, 'view', 'B'],
  ]
  const late = replay('B', [...events, [600_101, 'open', 7]])
  assert.deepEqual(late, {ok: true, viewed: true, opened: false, failed: true, latencies: [250]})
  const boundary = replay('B', [...events, [600_100, 'open', 7], [600_101, 'outcome', 7, 'B']])
  assert.ok(boundary.ok && boundary.opened)
  const repeat = replay('B', [...events, [950, 'open', 7], [951, 'outcome', 7, 'B'], [960, 'open', 7]])
  assert.ok(repeat.ok && repeat.opened)
})

test('A/A keeps attribution separate from appearance and rejects faulty receipts', () => {
  const view = [[0, 'view', 'A'], [1, 'exposure', 'C']]
  assert.ok(replay('C', view, 'A').ok)
  assert.equal(replay('C', view).ok, false)
  assert.equal(replay(null, view).ok, false)
  assert.equal(replay('C', view.slice(0, 1), 'A').ok, false)
  assert.equal(replay('C', [...view, [2, 'exposure', 'C']], 'A').ok, false)
  const open = [...view, [500, 'loaded', 7, 200], [520, 'open', 7]]
  for (const receipt of [[], [[530, 'outcome', 7, 'B']], [[530, 'outcome', 8, 'C']]]) {
    assert.equal(replay('C', [...open, ...receipt], 'A').ok, false)
  }
})

test('rehearsal is isolated; each stage replays reproducibly and reports unique viewers', () => {
  const full = simulate(30)
  assert.equal(rehearse().ok, true)
  const pilot = simulate(3)
  assert.deepEqual(simulate(30), full)
  assert.deepEqual(simulate(3), pilot)
  for (const stage of [pilot, full]) {
    assert.equal(stage.healthy, true, JSON.stringify(stage.checks))
    assert.equal(stage.arms.reduce((sum, arm) => sum + arm.assigned, 0), stage.enrolled)
    for (const {assigned, viewers, opens, failures, p95Ms} of stage.arms) {
      assert.ok(0 < opens && opens < viewers && viewers < assigned)
      assert.ok(failures <= viewers && p95Ms > 0)
    }
  }
  for (const [index, small] of pilot.arms.entries()) {
    for (const count of ['assigned', 'viewers', 'opens', 'failures']) {
      assert.ok(full.arms[index][count] >= small[count])
    }
  }
})
