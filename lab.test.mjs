import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {rehearse} from './engine.mjs'
import {openLab} from './lab.mjs'
import {startServer} from './server.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'chemist-test-'))
  const file = join(root, 'files/chemist/trial.json')
  const reopen = () => openLab(root, 'trial')
  const lab = reopen()
  t.after(() => {
    unlinkSync(file)
    rmSync(join(root, 'files/chemist/.appearance.json'), {force: true})
    rmdirSync(join(root, 'files/chemist'))
    rmdirSync(join(root, 'files'))
    rmdirSync(root)
  })
  return {lab, reopen, file}
}

function finishPreparation(t, lab) {
  for (let i = 0; i < 10 && lab.read().run.automatic; i++) t.mock.timers.tick(1000)
  const ready = lab.read()
  assert.equal(ready.run.stage, 'launch')
  assert.equal(ready.percent, 0)
  return ready
}

function prepare(t, lab) {
  t.mock.timers.enable({apis: ['setTimeout']})
  lab.apply({revision: lab.read().revision, action: 'build'}, 'Canvas')
  const ready = finishPreparation(t, lab)
  t.mock.timers.reset()
  return ready
}

test('one build prepares and verifies with no owner steps until launch, including after a restart', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab, reopen, file} = fixture(t)
  let halfway
  const stages = []
  lab.subscribe(next => {
    stages.push(next.run.stage)
    const count = next.run.changes.filter(item => item.status === 'deployed').length
    if (count === 2) halfway = readFileSync(file, 'utf8')
    if (!next.run.automatic) return
    assert.deepEqual(next.choices, [])
    assert.equal(next.percent, 0)
    assert.throws(() => lab.apply({revision: next.revision, action: 'start'}, 'Canvas'), {code: 'wrong_step'})
  })
  const result = lab.decide({revision: 0, action: 'build'})
  const ready = finishPreparation(t, lab)
  assert.deepEqual(await result, ready)
  assert.deepEqual([...new Set(stages)], ['build', 'verify', 'launch'])
  assert.equal(ready.choices[0].action, 'start')
  assert.ok(ready.rehearsal.checks.every(check => check.ok))
  assert.equal(ready.pilot, null)
  assert.ok(halfway)
  writeFileSync(file, halfway)
  const resumed = reopen()
  assert.equal(resumed.read().run.merged, true)
  assert.equal(resumed.read().run.deployed, false)
  const after = finishPreparation(t, resumed)
  assert.deepEqual(after.history.map(entry => entry.label), ready.history.map(entry => entry.label))
  assert.equal(after.comparison, null)
})

test('a legacy rehearsal is readable but cannot authorize a launch or change on open', t => {
  const {file, reopen} = fixture(t)
  const before = JSON.parse(readFileSync(file, 'utf8'))
  delete before.release
  before.rehearsal = rehearse()
  before.history.push({round: 1, label: 'A/A check passed', source: 'Chat', at: new Date().toISOString()})
  before.revision = 1
  const text = JSON.stringify(before)
  writeFileSync(file, text)
  const lab = reopen()
  assert.deepEqual(lab.read().previousRehearsal, before.rehearsal)
  assert.equal(lab.read().run.automatic, false)
  assert.equal(lab.read().choices[0].action, 'build')
  assert.throws(() => lab.apply({revision: 1, action: 'start'}, 'Chat'), {code: 'wrong_step'})
  assert.equal(readFileSync(file, 'utf8'), text)
  const ready = prepare(t, lab)
  assert.equal(ready.history[0].label, 'A/A check passed')
  assert.deepEqual(reopen().read().previousRehearsal, before.rehearsal)
  assert.notDeepEqual(ready.rehearsal, before.rehearsal)
})

test('preparation stops without overwriting a changed file or offering a launch', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab, file} = fixture(t)
  const pending = lab.decide({revision: 0, action: 'build'})
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.plan.label = 'Next page'
  writeFileSync(file, JSON.stringify(saved))
  t.mock.timers.tick(1000)
  const blocked = await pending
  assert.equal(blocked.revision, saved.revision)
  assert.equal(blocked.run.automatic, false)
  assert.match(blocked.run.issue, /saved experiment changed/)
  assert.equal(blocked.percent, 0)
  assert.throws(() => lab.apply({revision: saved.revision, action: 'build'}, 'Chat'), {code: 'stale'})
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), saved)
})

test('missing merge, mismatched deployment or failed check blocks launch instead of reusing a pass', t => {
  const {lab, file, reopen} = fixture(t)
  prepare(t, lab)
  const source = readFileSync(file, 'utf8')
  for (const damage of [
    state => state.release.reviews.pop(),
    state => { state.release.deployed.designs.C.button = 'Unexpected' },
    state => { state.rehearsal.checks[0].ok = false },
  ]) {
    const saved = JSON.parse(source)
    damage(saved)
    writeFileSync(file, JSON.stringify(saved))
    const blocked = reopen()
    assert.ok(blocked.read().run.issue)
    assert.equal(blocked.read().choices[0].action, 'build')
    assert.throws(() => blocked.apply({revision: saved.revision, action: 'start'}, 'Canvas'), {code: 'wrong_step'})
  }
})

test('editing mid-build cancels the old work, including the pending chat result', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab} = fixture(t)
  const running = lab.decide({revision: 0, action: 'build'})
  const edit = lab.apply({revision: lab.read().revision, action: 'edit', patch: {hint: 'One more page'}}, 'Canvas')
  t.mock.timers.tick(10000)
  assert.deepEqual(await running, edit)
  assert.deepEqual(lab.read(), edit)
  assert.equal(edit.run.automatic, false)
  assert.equal(edit.rehearsal, null)
  t.mock.timers.reset()
  assert.equal(prepare(t, lab).designs.C.hint, 'One more page')
})

test('appearance survives a new canvas port without changing the rehearsal or decision revision', async t => {
  const {lab, reopen} = fixture(t)
  const ready = prepare(t, lab)
  const first = await startServer(lab, null)
  t.after(() => first.close())
  const choose = prefs => fetch(first.url + 'appearance', {
    method: 'POST', headers: {Origin: new URL(first.url).origin, 'Content-Type': 'application/json'},
    body: JSON.stringify(prefs),
  })
  assert.deepEqual(lab.readAppearance(), {theme: 'system', motion: true})
  assert.equal((await choose({theme: 'dark', motion: false})).status, 200)
  assert.equal((await choose({theme: 'unknown', motion: true})).status, 400)
  assert.equal((await choose({theme: 'light', motion: 'false'})).status, 400)
  const second = await startServer(reopen(), null)
  t.after(() => second.close())
  assert.match(await (await fetch(second.url)).text(), /data-appearance="dark" data-motion="false"/)
  assert.deepEqual(reopen().read(), ready)
})

test('a change in chat invalidates earlier approval and a stale canvas cannot start the pilot', t => {
  const {lab, reopen} = fixture(t)
  assert.throws(() => lab.apply({revision: 0, action: 'start'}, 'Chat'), {code: 'wrong_step'})
  const ready = prepare(t, lab)
  lab.apply({revision: ready.revision, action: 'edit', patch: {label: 'See the next 50'}}, 'Chat')
  assert.throws(() => lab.apply({revision: ready.revision, action: 'start'}, 'Canvas'), {code: 'stale'})
  const saved = reopen().read()
  assert.equal(saved.plan.label, 'See the next 50')
  assert.equal(saved.rehearsal, null)
  assert.equal(saved.percent, 0)
  assert.throws(() => lab.apply({revision: saved.revision, action: 'start'}, 'Chat'), {code: 'wrong_step'})
})

test('declining a chat prompt does nothing; an old reply cannot overwrite a newer decision', async t => {
  const {lab} = fixture(t)
  const ready = prepare(t, lab)
  for (const reply of [null, 'Leave unchanged']) {
    const result = await lab.ask(ready.revision, () => reply)
    assert.equal(result.changed, false)
    assert.deepEqual(result.state, ready)
  }
  const late = lab.ask(ready.revision, (_, options) => options[1])
  lab.apply({revision: ready.revision, action: 'edit', patch: {hint: 'More results below'}}, 'Canvas')
  await assert.rejects(late, {code: 'stale'})
  assert.equal(lab.read().percent, 0)
})

test('chat, canvas and prompted decisions share one document, including the stop switch and old draft', async t => {
  const {lab, reopen} = fixture(t)
  const ready = prepare(t, lab)
  const {state: pilot} = await lab.ask(ready.revision, (_, options) => options[1])
  assert.equal(pilot.percent, 3)
  assert.equal(lab.participant(3).current, 'B')
  assert.equal(lab.participant(17).current, null)
  assert.throws(() => lab.apply({revision: pilot.revision, action: 'edit', patch: {label: 'More'}}, 'Chat'))
  const held = lab.apply({revision: pilot.revision, action: 'hold'}, 'Canvas')
  assert.equal(held.percent, 3)
  assert.equal(held.held, true)
  assert.deepEqual(held.comparison, pilot.comparison)
  assert.throws(() => lab.apply({revision: pilot.revision, action: 'expand'}, 'Chat'), {code: 'stale'})
  const wide = lab.apply({revision: held.revision, action: 'expand'}, 'Chat')
  assert.equal(wide.held, false)
  assert.equal(lab.participant(3).current, 'B')
  assert.equal(lab.participant(17).current, 'C')
  assert.equal(wide.comparison.reduce((sum, row) => sum + row.assigned, 0), 900)
  const kept = lab.apply({revision: wide.revision, action: 'hold'}, 'Chat')
  assert.equal(kept.percent, 30)
  assert.deepEqual(kept.choices.map(choice => choice.action), ['stop'])
  assert.deepEqual(reopen().read().comparison, wide.comparison)
  const stopped = lab.apply({revision: kept.revision, action: 'stop'}, 'Canvas')
  assert.equal(lab.participant(3).included, false)
  assert.equal(lab.participant(3).button, stopped.control)
  assert.deepEqual(stopped.comparison, wide.comparison)
  assert.match(stopped.draft, /900 of 3000 simulated staff/)
  assert.match(stopped.draft, /Inconclusive/)
  assert.equal(stopped.cleanup.length, 2)
  assert.match(stopped.cleanup[0].body, /Show more findings/)
  assert.deepEqual(reopen().read(), stopped)
  const next = lab.apply({revision: stopped.revision, action: 'repeat'}, 'Chat')
  assert.equal(next.comparison, null)
  assert.equal(next.rehearsal, null)
  assert.equal(next.history.at(-2).draft, stopped.draft)
  assert.deepEqual(next.history.at(-2).cleanup, stopped.cleanup)
  assert.equal(next.run.stage, 'build')
  assert.equal(next.cleanup.length, 0)
})

test('failed health checks prevent expansion but leave the stop switch available', t => {
  const {lab, file, reopen} = fixture(t)
  const ready = prepare(t, lab)
  lab.apply({action: 'start', revision: ready.revision}, 'Chat')
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.pilot.checks[0].ok = false
  data.pilot.healthy = false
  writeFileSync(file, JSON.stringify(data))
  const active = reopen()
  assert.deepEqual(active.read().choices.map(item => item.action), ['stop'])
  assert.throws(() => active.apply({revision: data.revision, action: 'expand'}, 'Chat'), {code: 'wrong_step'})
  const stopped = active.apply({revision: data.revision, action: 'stop'}, 'Canvas')
  assert.equal(stopped.percent, 0)
  assert.match(stopped.draft, /Hold:/)
})

test('two panels on different ports share the pilot, but preview events stay out of it', {timeout: 10000}, async t => {
  const {lab} = fixture(t)
  const a = await startServer(lab, null)
  const b = await startServer(lab, (_, options) => options[1])
  t.after(async () => Promise.all([a.close(), b.close()]))
  const post = (host, path, input) => fetch(host.url + path, {
    method: 'POST', headers: {Origin: new URL(host.url).origin, 'Content-Type': 'application/json'},
    body: JSON.stringify(input),
  })
  const verified = new Promise(resolve => {
    const unsubscribe = lab.subscribe(next => {
      if (next.run.automatic) return
      unsubscribe()
      resolve(next)
    })
  })
  const build = await (await post(a, 'apply', {action: 'build', revision: 0})).json()
  assert.equal(build.run.automatic, true)
  assert.equal((await post(b, 'apply', {action: 'start', revision: build.revision})).status, 400)
  const ready = await verified
  assert.equal(ready.run.stage, 'launch')
  const {state: pilot} = await (await post(b, 'prompt', {revision: ready.revision})).json()
  assert.equal((await post(a, 'apply', {action: 'start', revision: ready.revision})).status, 409)
  const preview = await post(a, 'preview', {arm: 'B', events: [
    [0, 'view', 'B'], [0, 'exposure', 'B'], [20, 'loaded', 51, 10], [100, 'open', 51], [100, 'outcome', 51, 'B'],
  ]})
  assert.equal((await preview.json()).opened, true)
  const other = await (await fetch(a.url + 'state')).json()
  assert.deepEqual(other.comparison, pilot.comparison)
  assert.equal(other.canPrompt, false)
  const early = await (await post(a, 'apply', {action: 'stop', revision: pilot.revision})).json()
  assert.equal(early.percent, 0)
  assert.match(early.draft, /90 of 3000 simulated staff/)
})
