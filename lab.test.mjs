import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs'
import {get} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {rehearse} from './engine.mjs'
import {limits, openLab, steps} from './lab.mjs'
import {GhError} from './live.mjs'
import manifest from './manifest.json' with {type: 'json'}
import {startServer} from './server.mjs'

function fixture(t, {id = 'findings', seed} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'chemist-test-'))
  const file = join(root, `files/chemist/${id}.json`)
  if (seed) {
    mkdirSync(join(root, 'files/chemist'), {recursive: true})
    writeFileSync(file, seed)
  }
  const reopen = () => openLab(root, id)
  const lab = reopen()
  t.after(() => {
    unlinkSync(file)
    rmSync(join(root, 'files/chemist/.appearance.json'), {force: true})
    rmSync(join(root, 'files/chemist/assets'), {recursive: true, force: true})
    rmdirSync(join(root, 'files/chemist'))
    rmdirSync(join(root, 'files'))
    rmdirSync(root)
  })
  return {lab, reopen, file}
}

function finishPreparation(t, lab) {
  for (let i = 0; i < 20 && lab.read().run.automatic; i++) t.mock.timers.tick(1000)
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

test('an approved plan opens, merges and deploys each PR with no owner steps until launch, including after a restart', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab, reopen, file} = fixture(t)
  let halfway
  const stages = []
  const statuses = new Set()
  lab.subscribe(next => {
    stages.push(next.run.stage)
    for (const change of next.run.changes) statuses.add(change.status)
    const count = next.run.changes.filter(item => item.status === 'deployed').length
    if (count && count < next.run.changes.length) halfway ??= readFileSync(file, 'utf8')
    if (!next.run.automatic) return
    assert.deepEqual(next.choices, [])
    assert.equal(next.percent, 0)
    assert.throws(() => lab.apply({revision: next.revision, action: 'start'}, 'Canvas'), {code: 'wrong_step'})
  })
  const result = lab.decide({revision: 0, action: 'build'})
  const ready = finishPreparation(t, lab)
  assert.deepEqual(await result, ready)
  assert.deepEqual([...new Set(stages)], ['build', 'verify', 'launch'])
  assert.deepEqual([...statuses].sort(), ['checks', 'deployed', 'draft', 'failed', 'merged', 'review'])
  assert.deepEqual(ready.run.changes.map(item => [item.id, item.fixed]), [['B', true], ['C', false]])
  assert.ok(ready.history.some(entry => entry.label.includes('Checks failed on the B PR')))
  assert.ok(ready.history.some(entry => entry.label.includes('Copilot pushed a fix to the B PR')))
  assert.deepEqual(ready.designs.map(design => design.stage), ['live', 'flag', 'flag'])
  assert.equal(ready.choices[0].action, 'start')
  assert.ok(ready.rehearsal.checks.every(check => check.ok))
  assert.equal(ready.pilot, null)
  assert.ok(halfway)
  writeFileSync(file, halfway)
  const resumed = reopen()
  assert.equal(resumed.read().run.automatic, true)
  assert.equal(resumed.read().run.deployed, false)
  const after = finishPreparation(t, resumed)
  assert.deepEqual(after.history.map(entry => entry.label), ready.history.map(entry => entry.label))
  assert.equal(after.comparison, null)
})

test('a version 1 run opens as A, B and C without rewriting the file until the next change', t => {
  const before = {
    version: 1, id: 'findings', revision: 1,
    history: [{round: 1, label: 'A/A check passed', source: 'Chat', at: new Date().toISOString()}],
    plan: {
      title: 'Beyond the first 50', label: 'Show more findings', hint: 'More findings available',
      hypothesis: 'Will a clearer button or a short hint help people open findings beyond the first page?',
    },
    round: 1, phase: 'draft', rehearsal: rehearse(), pilot: null, expanded: null,
  }
  const text = JSON.stringify(before, null, 2)
  const {lab, file, reopen} = fixture(t, {seed: text})
  const state = lab.read()
  assert.deepEqual(state.plan.variants, [
    {id: 'A', name: 'Current', description: 'Today’s footer with the Load more findings button.',
      preview: {button: 'Load more findings', hint: null}},
    {id: 'B', name: 'New label', description: 'Rename the button to “Show more findings”.',
      preview: {button: 'Show more findings', hint: null}},
    {id: 'C', name: 'Added hint', description: 'Add “More findings available” above the original button.',
      preview: {button: 'Load more findings', hint: 'More findings available'}},
  ])
  assert.equal(state.plan.surface, 'Unified Findings list footer')
  assert.equal(state.plan.audience, 'Staff')
  assert.match(state.plan.goal, /within 10 minutes/)
  assert.deepEqual(state.designs.map(design => design.stage), ['live', 'described', 'described'])
  assert.deepEqual(state.previousRehearsal, before.rehearsal)
  assert.equal(state.run.automatic, false)
  assert.equal(state.choices[0].action, 'build')
  assert.throws(() => lab.apply({revision: 1, action: 'start'}, 'Chat'), {code: 'wrong_step'})
  reopen().read()
  lab.participant(3)
  assert.equal(readFileSync(file, 'utf8'), text)
  const ready = prepare(t, lab)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.version, 2)
  assert.deepEqual(saved.plan, state.plan)
  assert.equal(ready.history[0].label, 'A/A check passed')
  assert.deepEqual(reopen().read().previousRehearsal, before.rehearsal)
  assert.notDeepEqual(ready.rehearsal, before.rehearsal)
})

test('preparation stops without overwriting a changed file or offering a launch', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab, file} = fixture(t)
  const pending = lab.decide({revision: 0, action: 'build'})
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.plan.variants[1].name = 'Next page'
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
    state => { state.release.reviews = null },
    state => state.release.prs.pop(),
    state => { state.release.deployed.designs.C.description = 'Unexpected' },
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
  const C = prepare(t, lab).designs.find(design => design.id === 'C')
  assert.deepEqual(C.preview, {button: 'Load more findings', hint: 'One more page'})
  assert.equal(C.description, 'Add “One more page” above the original button.')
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
  const variants = [{id: 'B', description: 'Rename the button to “See the next 50”.', preview: {button: 'See the next 50'}}]
  lab.apply({revision: ready.revision, action: 'edit', patch: {variants}}, 'Chat')
  assert.throws(() => lab.apply({revision: ready.revision, action: 'start'}, 'Canvas'), {code: 'stale'})
  const saved = reopen().read()
  assert.deepEqual(saved.plan.variants[1].preview, {button: 'See the next 50', hint: null})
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
  assert.equal(lab.participant(3).button, 'Load more findings')
  assert.deepEqual(stopped.comparison, wide.comparison)
  assert.match(stopped.draft, /900 of 3000 eligible people/)
  assert.match(stopped.draft, /Inconclusive/)
  assert.equal(stopped.cleanup.length, 2)
  assert.match(stopped.cleanup[0].body, /New label/)
  assert.doesNotMatch(JSON.stringify([stopped.draft, stopped.cleanup]), /simulat/i)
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

test('two panels on different ports share the pilot, but preview events stay out of it', {timeout: 20000}, async t => {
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
  assert.match(early.draft, /90 of 3000 eligible people/)
})

test('the plan gate shows the proposed PRs and size reads, and builds nothing before approval', t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {lab, reopen} = fixture(t)
  const draft = lab.read()
  assert.equal(draft.run.approved, false)
  assert.deepEqual(draft.run.changes.map(change => [change.title, change.status, change.size]), [
    ['Build B: New label', 'planned', 'Small'],
    ['Build C: Added hint', 'planned', 'Small'],
  ])
  assert.deepEqual(draft.choices.map(choice => choice.label), ['Approve plan'])
  t.mock.timers.tick(10000)
  assert.deepEqual(reopen().read(), draft)
  const variants = [
    {id: 'B', description: 'A new onboarding flow that walks people through triage.'},
    {id: 'C', pr: 'https://github.example/acme/app/pull/7'},
  ]
  const edited = lab.apply({revision: 0, action: 'edit', patch: {variants}}, 'Chat')
  const [big, linked] = edited.run.changes
  assert.equal(big.size, 'Large')
  assert.equal(big.flag, 'Too big for one experiment')
  assert.match(big.alternative, /^Test the smallest visible part first, e\.g\./)
  assert.equal(linked.title, 'Use linked PR for C: Added hint')
  assert.equal(linked.linked, variants[1].pr)
  const approved = lab.apply({revision: edited.revision, action: 'build'}, 'Canvas')
  assert.equal(approved.history.at(-1).label, 'Approved the build plan')
  assert.deepEqual(approved.run.changes.map(change => [change.status, change.waiting]), [
    ['draft', 'Waiting on Copilot'], ['review', 'Waiting on code owners'],
  ])
  assert.equal(finishPreparation(t, lab).designs.find(design => design.id === 'C').pr, variants[1].pr)
})

test('a new live experiment starts empty, is drafted from chat and only accepts http links and safe images', async t => {
  const {lab} = fixture(t, {id: 'checkout-copy'})
  const empty = lab.read()
  assert.equal(empty.plan, null)
  assert.deepEqual([empty.choices, empty.designs, empty.run.changes], [[], [], []])
  assert.throws(() => lab.apply({revision: 0, action: 'build'}, 'Chat'), {code: 'wrong_step'})
  assert.throws(() => lab.participant(1), /Describe the experiment in chat first/)
  await assert.rejects(lab.ask(0, () => null), /Describe the experiment in chat first/)
  assert.throws(() => lab.apply({revision: 0, action: 'edit', patch: {title: 'Checkout copy'}}, 'Chat'), /experiment goal/)
  const brief = {
    title: 'Checkout copy', hypothesis: 'Does a clearer total reduce drop-off?', goal: 'Complete checkout within a day.',
    surface: 'Checkout summary', variants: [
      {id: 'A', description: 'Today’s summary.', image: 'summary-today.png',
        links: [{label: 'Summary component', url: 'https://github.com/acme/shop/blob/main/summary.tsx'}]},
      {id: 'B', name: 'Total first', description: 'Show the total above the line items.'},
      {id: 'C', name: 'Savings', description: 'Add a savings line.', reference: 'https://example.com/c.png'},
    ],
  }
  const many = Array.from({length: 9}, (_, i) => ({url: `https://example.com/${i}`}))
  for (const [id, key, value] of [['C', 'reference', 'javascript:alert(1)'], ['B', 'pr', 'ftp://example.com/1'],
    ['A', 'pr', 'https://github.com/acme/shop/pull/1'], ['B', 'links', [{url: 'javascript:alert(1)'}]],
    ['B', 'links', [{url: 'https://example.com', note: 'x'}]], ['B', 'links', many], ['B', 'links', 'https://example.com'],
    ['A', 'image', 'http://example.com/a.png'], ['B', 'image', '../secret.png'], ['B', 'image', 'shots/b.png'],
    ['B', 'image', 'sketch.svg'], ['C', 'image', 'javascript:alert(1)']]) {
    const variants = brief.variants.map(item => item.id === id ? {...item, [key]: value} : item)
    assert.throws(() => lab.apply({revision: 0, action: 'edit', patch: {...brief, variants}}, 'Chat'))
  }
  const drafted = lab.apply({revision: 0, action: 'edit', patch: brief}, 'Chat')
  assert.equal(drafted.history.at(-1).label, 'Drafted the brief')
  assert.equal(drafted.plan.audience, 'Staff')
  assert.equal(drafted.plan.variants[0].name, 'Current')
  assert.deepEqual(drafted.designs.map(design => [design.image, design.links]), [
    ['summary-today.png', [{label: 'Summary component', url: 'https://github.com/acme/shop/blob/main/summary.tsx'}]],
    [null, []],
    ['https://example.com/c.png', [{url: 'https://example.com/c.png'}]],
  ])
  assert.equal(Object.hasOwn(drafted.plan.variants[2], 'reference'), false)
  // Live plans come from the agent, so nothing is waiting on approval yet.
  assert.equal(drafted.mode, 'live')
  assert.deepEqual(drafted.choices, [])
})

test('a saved reference reads as links and an image, keeps its build verified and is only rewritten on the next change', t => {
  const {lab, file, reopen} = fixture(t)
  lab.apply({revision: 0, action: 'edit', patch: {
    title: 'Checkout copy', hypothesis: 'Does a clearer total reduce drop-off?', goal: 'Complete checkout within a day.',
    surface: 'Checkout summary', variants: [
      {id: 'A', description: 'Today’s summary.'},
      {id: 'B', name: 'Total first', description: 'Show the total above the line items.', links: [{url: 'https://figma.com/file/b'}]},
      {id: 'C', name: 'Savings', description: 'Add a savings line.', image: 'https://example.com/c.png', links: [{url: 'https://example.com/c.png'}]},
    ],
  }}, 'Chat')
  prepare(t, lab)
  const old = JSON.parse(readFileSync(file, 'utf8'))
  for (const variant of old.plan.variants.slice(1)) {
    variant.reference = variant.links[0].url
    delete variant.links
    delete variant.image
  }
  const text = JSON.stringify(old, null, 2)
  writeFileSync(file, text)
  const reopened = reopen()
  const state = reopened.read()
  assert.deepEqual(state.designs.slice(1).map(design => [design.image, design.links]), [
    [null, [{url: 'https://figma.com/file/b'}]],
    ['https://example.com/c.png', [{url: 'https://example.com/c.png'}]],
  ])
  assert.equal(state.run.ready, true)
  assert.equal(state.choices[0].action, 'start')
  assert.equal(readFileSync(file, 'utf8'), text)
  reopened.apply({revision: state.revision, action: 'start'}, 'Canvas')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(saved.plan.variants.map(variant => Object.hasOwn(variant, 'reference')), [false, false, false])
  assert.deepEqual(saved.plan.variants[2].links, [{url: 'https://example.com/c.png'}])
})

test('the image route serves only bare raster files from this experiment’s assets folder', async t => {
  const {lab} = fixture(t, {id: 'checkout-copy'})
  const outside = join(lab.assetDirectory, '..', '..', 'secret.png')
  mkdirSync(lab.assetDirectory, {recursive: true})
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  writeFileSync(join(lab.assetDirectory, 'shot.png'), png)
  writeFileSync(join(lab.assetDirectory, 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(join(lab.assetDirectory, 'disguised.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  writeFileSync(outside, png)
  symlinkSync(outside, join(lab.assetDirectory, 'link.png'))
  const host = await startServer(lab, null)
  try {
    const {port} = new URL(host.url)
    const fetchRaw = path => new Promise((resolve, reject) => {
      get({host: '127.0.0.1', port, path}, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}))
      }).on('error', reject)
    })
    const ok = await fetchRaw('/assets/shot.png')
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['content-type'], 'image/png')
    assert.equal(ok.headers['x-content-type-options'], 'nosniff')
    assert.deepEqual(ok.body, png)
    for (const path of ['/assets/../../secret.png', '/assets/..%2F..%2Fsecret.png', '/assets/%2e%2e/secret.png',
      '/assets/..\\..\\secret.png', '/assets/checkout-copy/shot.png', '/assets/vector.svg', '/assets/link.png',
      '/assets/missing.png', '/assets/shot.png?x=1', '/assets/.png', '/assets/disguised.png']) {
      assert.equal((await fetchRaw(path)).status, 404, path)
    }
  } finally {
    await host.close()
    rmSync(join(lab.assetDirectory, '..'), {recursive: true})
    unlinkSync(outside)
  }
})

const liveBrief = {
  title: 'Findings footer: load more label', hypothesis: 'Learn whether a clearer label helps people open more findings.',
  goal: 'Share of people who open a new finding within 10 minutes.', surface: 'Findings list footer',
  variants: [{id: 'A', description: 'Shows today’s footer.'}, {id: 'B', name: 'Clear label', description: 'Names how many findings load.'}],
}
const livePrs = [
  {id: 'b-label', title: 'feat(findings): add the clear label behind the experiment flag', variant: 'B', summary: 'Adds the label.', size: 'Small', includes: ['ui', 'flag']},
  {id: 'tracking', title: 'feat(findings): record opens for the experiment', summary: 'Counts each viewer once.', size: 'Medium', smallerAlternative: 'x', includes: ['telemetry']},
]
const livePlan = {
  flags: [{id: 'enrollment', name: 'findings_footer_experiment', purpose: 'enrollment'}],
  stoppingRule: {minPerGroup: 900, maxDays: 14},
}

function liveLab(t, id = 'footer-label') {
  const {lab, reopen, file} = fixture(t, {id})
  const sent = []
  lab.connect(prompt => {
    sent.push(prompt)
    return Promise.resolve('message-id')
  })
  lab.apply({revision: 0, action: 'edit', patch: liveBrief}, 'Chat')
  return {lab, reopen, file, sent}
}

test('a live experiment takes two or three variants and an agent-proposed plan that only the person approves', async t => {
  const {lab, reopen, sent} = liveLab(t)
  let state = lab.read()
  assert.equal(state.mode, 'live')
  assert.deepEqual(state.plan.variants.map(variant => variant.id), ['A', 'B'])
  assert.deepEqual([state.choices, state.run.stage, state.percent], [[], 'build', 0])
  state = lab.apply({revision: 1, action: 'edit', patch: {variants: [{id: 'C', name: 'Count only', description: 'Shows only the count.'}]}}, 'Chat')
  assert.equal(state.plan.variants.length, 3)
  state = lab.apply({revision: 2, action: 'edit', patch: {variants: [{id: 'C', remove: true}]}}, 'Chat')
  assert.deepEqual(state.plan.variants.map(variant => variant.id), ['A', 'B'])

  for (const prs of [[], Array(9).fill(livePrs[0]), [livePrs[0], livePrs[0]], [{...livePrs[0], variant: 'C'}],
    [{...livePrs[0], size: 'Large'}], [{...livePrs[0], extra: true}], [{...livePrs[0], id: '../x'}]]) {
    assert.throws(() => lab.proposePlan({revision: 3, prs, ...livePlan}), prs.length ? undefined : /1 to 8/)
  }
  assert.throws(() => lab.proposePlan({revision: 3, prs: livePrs, stoppingRule: livePlan.stoppingRule}), /starting with enrollment/)
  assert.throws(() => lab.proposePlan({revision: 3, prs: livePrs, flags: livePlan.flags}), /stopping rule/)
  assert.throws(() => lab.proposePlan({revision: 3, prs: livePrs, ...livePlan, stoppingRule: {minPerGroup: 900, maxDays: 14, minDays: 21}}), /minimum days/)
  assert.throws(() => lab.setActivity({state: 'building', prId: 'b-label'}), {code: 'not_approved'})
  state = lab.setActivity({state: 'planning', note: 'Sizing the PRs'})
  assert.equal(state.revision, 3)
  assert.equal(state.run.activity.note, 'Sizing the PRs')
  state = lab.proposePlan({revision: 3, prs: livePrs, ...livePlan})
  assert.equal(state.history.at(-1).label, 'Copilot proposed 2 PRs')
  assert.equal(state.run.activity, null)
  assert.equal(state.run.changes[1].alternative, null)
  assert.deepEqual(state.run.changes.map(change => change.includes), [['ui', 'flag'], ['telemetry']])
  assert.deepEqual(state.run.flags.map(flag => [flag.name, flag.state]), [['findings_footer_experiment', 'planned']])
  assert.deepEqual(state.run.stoppingRule, {minPerGroup: 900, maxDays: 14, minDays: 7, guardrails: []})
  assert.deepEqual(state.choices.map(choice => choice.action), ['build'])
  assert.throws(() => lab.updatePr({prId: 'b-label', status: 'building'}), {code: 'not_approved'})
  for (const action of ['start', 'hold', 'expand', 'stop', 'repeat']) {
    assert.throws(() => lab.apply({revision: 4, action}, 'Chat'), {code: 'wrong_step', message: /your flag tool/})
  }
  assert.throws(() => lab.participant(1), {code: 'wrong_step'})

  // Approving in the canvas messages Copilot exactly once.
  state = lab.apply({revision: 4, action: 'build'}, 'Canvas')
  assert.equal(state.run.approved, true)
  assert.equal(state.run.handoff, null)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /“Findings footer: load more label” is approved \(revision 5\)/)
  assert.equal(reopen().read().run.handoff, null)
  assert.throws(() => lab.apply({revision: 5, action: 'build'}, 'Canvas'), {code: 'wrong_step'})

  // A revised plan needs approval again; approving it in chat sends nothing.
  state = lab.proposePlan({revision: 5, prs: livePrs.slice(0, 1), ...livePlan})
  assert.equal(state.history.at(-1).label, 'Copilot revised the build plan')
  assert.equal(state.run.approved, false)
  state = lab.decide({revision: 6, action: 'build'})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.equal(state.run.handoff, null)
})

test('a live PR is linked once, then GitHub owns its status until Build and Verify finish', async t => {
  const {lab} = liveLab(t)
  lab.proposePlan({revision: 1, prs: livePrs, ...livePlan})
  lab.decide({revision: 2, action: 'build'})
  assert.throws(() => lab.setActivity({state: 'planning'}), {code: 'wrong_step'})
  assert.throws(() => lab.setActivity({state: 'building', prId: 'nope'}))
  let state = lab.setActivity({state: 'building', prId: 'b-label', note: 'Writing the label'})
  assert.equal(state.revision, 3)
  assert.equal(state.run.changes[0].building, true)
  assert.throws(() => lab.updatePr({prId: 'b-label', url: 'https://example.com/o/r/issues/1'}))
  assert.throws(() => lab.updatePr({prId: 'b-label', url: 'https://github.com/o/r/pull/1', number: 2}))
  assert.throws(() => lab.updatePr({prId: 'b-label', number: 1}))
  assert.throws(() => lab.updatePr({prId: 'b-label', status: 'merged'}))
  state = lab.updatePr({prId: 'tracking', status: 'blocked', note: 'Needs a table name'})
  assert.equal(state.run.changes[1].status, 'blocked')

  const views = {
    'https://github.com/o/r/pull/1': {state: 'OPEN', statusCheckRollup: [{__typename: 'CheckRun', status: 'IN_PROGRESS'}]},
    'https://github.com/o/r/pull/2': {state: 'MERGED', mergedAt: 'x', statusCheckRollup: []},
  }
  let gh = url => Promise.resolve(views[url])
  const unwatch = lab.watch(url => gh(url))
  t.after(unwatch)
  state = lab.updatePr({prId: 'b-label', url: 'https://github.com/o/r/pull/1', number: 1})
  assert.equal(state.history.at(-1).label, 'Linked PR #1: feat(findings): add the clear label behind the experiment flag')
  assert.throws(() => lab.updatePr({prId: 'b-label', status: 'building'}), /GitHub reports/)
  await lab.refresh()
  assert.deepEqual([lab.read().run.changes[0].status, lab.read().run.changes[0].waiting], ['checks', 'Waiting on checks'])

  gh = () => Promise.reject(new GhError('missing', 'gh not found'))
  views['https://github.com/o/r/pull/1'] = {state: 'MERGED', mergedAt: 'x', statusCheckRollup: []}
  lab.updatePr({prId: 'tracking', url: 'https://github.com/o/r/pull/2'})
  await lab.refresh()
  assert.deepEqual(lab.read().github, {connected: false, message: 'Connect GitHub CLI to see live status'})
  assert.equal(lab.read().run.stage, 'build')

  gh = url => Promise.resolve(views[url])
  await lab.refresh()
  state = lab.read()
  assert.equal(state.github.connected, true)
  assert.deepEqual([state.run.merged, state.run.stage], [true, 'build'])
  assert.deepEqual(state.run.facts.map(item => item.detail), ['Merged · no checks reported', 'Merged · no checks reported'])
  assert.deepEqual(state.choices, [])
  assert.equal(state.designs.find(design => design.id === 'B').stage, 'merged')
})

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])

// Approves the plan in chat and reports both PRs merged on GitHub.
async function mergedLab(t) {
  const setup = liveLab(t)
  const {lab} = setup
  lab.proposePlan({revision: 1, prs: livePrs, ...livePlan})
  lab.decide({revision: 2, action: 'build'})
  const unwatch = lab.watch(() => Promise.resolve({state: 'MERGED', mergedAt: 'x', statusCheckRollup: []}))
  t.after(unwatch)
  lab.updatePr({prId: 'b-label', url: 'https://github.com/o/r/pull/1'})
  await lab.refresh()
  lab.updatePr({prId: 'tracking', url: 'https://github.com/o/r/pull/2'})
  await lab.refresh()
  assert.equal(lab.read().run.merged, true)
  const source = mkdtempSync(join(tmpdir(), 'chemist-shot-'))
  t.after(() => rmSync(source, {recursive: true, force: true}))
  const shot = (name, data = png) => {
    writeFileSync(join(source, name), data)
    return join(source, name)
  }
  return {...setup, shot}
}

async function verifiedLab(t) {
  const setup = await mergedLab(t)
  const {lab, shot} = setup
  lab.updateFlag({flagId: 'enrollment', state: 'created', url: 'https://flags.example.com/enrollment'})
  lab.reportCheck({id: 'exposure', label: 'Exposure fires once per viewer', status: 'pass'})
  lab.addAsset({revision: lab.read().revision, variant: 'B', path: shot('b.png'), kind: 'shipped'})
  const state = lab.review({revision: lab.read().revision, variant: 'B', verdict: 'right'})
  assert.equal(state.run.stage, 'launch')
  return setup
}

test('Build needs its flags created off; Verify needs every agent check and the person’s look at production', async t => {
  const {lab, reopen, sent, shot} = await mergedLab(t)
  assert.throws(() => lab.updateFlag({flagId: 'nope', state: 'created'}), /approved build plan/)
  assert.throws(() => lab.updateFlag({flagId: 'enrollment', state: 'on'}), /planned, created/)
  assert.throws(() => lab.updateFlag({flagId: 'enrollment', state: 'created', url: 'javascript:alert(1)'}))
  let state = lab.updateFlag({flagId: 'enrollment', state: 'created', url: 'https://flags.example.com/enrollment'})
  assert.equal(state.history.at(-1).label, 'Flag findings_footer_experiment: Created, off')
  assert.deepEqual([state.run.built, state.run.stage], [true, 'verify'])

  state = lab.reportCheck({id: 'exposure', label: 'Exposure fires once per viewer', status: 'fail', evidence: 'Fired twice on reload'})
  assert.match(state.run.issue, /Exposure fires once per viewer failed/)
  assert.throws(() => lab.review({revision: state.revision, variant: 'B', verdict: 'right'}), /capture B in production/)
  assert.throws(() => lab.addAsset({revision: state.revision, variant: 'B', path: shot('b.png'), url: 'https://example.com'}), /production link/)
  state = lab.addAsset({revision: state.revision, variant: 'B', path: shot('b.png'), kind: 'shipped', url: 'https://example.com/findings'})
  assert.deepEqual([state.designs[1].shipped !== null, state.designs[1].production], [true, 'https://example.com/findings'])
  state = lab.reportCheck({id: 'exposure', label: 'Exposure fires once per viewer', status: 'pass'})
  assert.deepEqual([state.run.issue, state.run.stage, state.run.verified], [null, 'verify', false])

  // Needs changes sends the build back and tells Copilot once.
  const stale = state.revision - 1
  assert.throws(() => lab.review({revision: stale, variant: 'B', verdict: 'right'}), {code: 'stale'})
  assert.throws(() => lab.review({revision: state.revision, variant: 'B', verdict: 'changes'}), /what needs to change/)
  state = lab.review({revision: state.revision, variant: 'B', verdict: 'changes', note: 'The label wraps on narrow screens'})
  assert.deepEqual([state.run.stage, state.run.built], ['build', false])
  assert.match(state.run.issue, /B needs changes/)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /B .*needs changes|wraps on narrow screens/)
  assert.equal(reopen().read().run.handoff, null)

  // A new capture clears the old verdict; Looks right finishes Verify without a message.
  state = lab.addAsset({revision: state.revision, variant: 'B', path: shot('b2.png', Buffer.concat([png, Buffer.from([1])])), kind: 'shipped'})
  assert.deepEqual([state.run.stage, state.designs[1].review.verdict], ['verify', null])
  state = lab.review({revision: state.revision, variant: 'B', verdict: 'right'})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([state.run.stage, state.run.verified, sent.length], ['launch', true, 1])
})

test('only a confirmed rollout opens Monitor, and Conclude waits for the stopping rule before the person decides once', async t => {
  const {lab, sent} = await verifiedLab(t)
  const now = new Date().toISOString()
  const groups = (a, b) => [{variant: 'A', participants: a, conversions: Math.round(a / 10)}, {variant: 'B', participants: b, conversions: Math.round(b / 8)}]
  assert.throws(() => lab.recordResults({at: now, groups: groups(1, 1)}), {code: 'wrong_step'})
  assert.throws(() => lab.recordRollout({percent: 0, confirmedAt: now}), /above 0%/)
  assert.throws(() => lab.recordRollout({percent: 3, confirmedAt: '2999-01-01T00:00:00Z'}), /future/)
  let state = lab.recordRollout({percent: 3, audience: 'staff', confirmedAt: now})
  assert.deepEqual([state.run.stage, state.run.launched, state.history.at(-1).label], ['monitor', true, 'Rollout confirmed at 3% of staff'])
  assert.throws(() => lab.updateFlag({flagId: 'enrollment', state: 'in_code'}), /running/)

  assert.throws(() => lab.recordResults({at: now, groups: groups(1, 1).slice(0, 1)}), /each of A, B/)
  assert.throws(() => lab.recordResults({at: now, groups: [{variant: 'A', participants: 1, conversions: 2}, groups(1, 1)[1]]}), /conversions/)
  state = lab.recordResults({at: now, groups: groups(412, 405), guardrails: [{metric: 'Error rate', value: '0.1%', ok: true}]})
  assert.deepEqual([state.run.monitor.smallest, state.run.monitor.ready, state.run.stage], [405, false, 'monitor'])
  assert.deepEqual(state.choices, [])
  const draft = {recommendation: 'ship B', summary: 'B helped.', discussionDraft: '# Learnings'}
  assert.throws(() => lab.conclude({revision: state.revision, ...draft}), /Too early to call/)

  state = lab.recordResults({at: now, groups: groups(420, 410), guardrails: [{metric: 'Error rate', value: '2%', ok: false}]})
  assert.match(state.run.issue, /Guardrail breached: Error rate/)
  state = lab.recordRollout({percent: 0, confirmedAt: new Date().toISOString()})
  assert.deepEqual([state.run.stopped, state.run.stage, state.run.monitor.reason], [true, 'conclude', 'stopped'])
  assert.throws(() => lab.conclude({revision: state.revision, ...draft, recommendation: 'ship C'}), /no C/)
  state = lab.conclude({revision: state.revision, ...draft})
  assert.deepEqual(state.choices.map(choice => choice.action), ['ship-B', 'keep', 'iterate'])

  state = lab.apply({revision: state.revision, action: 'ship-B'}, 'Canvas')
  assert.equal(state.run.decision.choice, 'ship B')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /chose to ship B/)
  assert.throws(() => lab.apply({revision: state.revision - 1, action: 'keep'}, 'Canvas'), {code: 'stale'})
  assert.deepEqual(state.choices, [])
})

test('an outcome chosen in chat is recorded without messaging Copilot', async t => {
  const {lab, sent} = await verifiedLab(t)
  lab.recordRollout({percent: 3, confirmedAt: new Date().toISOString()})
  let state = lab.recordRollout({percent: 0, confirmedAt: new Date().toISOString()})
  state = lab.conclude({revision: state.revision, recommendation: 'keep A', summary: 'No clear change.', discussionDraft: '# Learnings'})
  assert.equal(state.choices[0].action, 'keep')
  state = lab.decide({revision: state.revision, action: 'keep'})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([state.run.decision.choice, state.run.handoff, sent.length], ['keep A', null, 0])
})

test('a live run saved before flags and checks existed still opens, unchanged on disk', t => {
  const {lab, file, reopen} = liveLab(t)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.live = {
    prs: livePrs.map((pr, i) => ({...pr, url: `https://github.com/o/r/pull/${i + 1}`, number: i + 1, github: {status: 'merged', checks: 'passing', waiting: null}})),
    approved: {revision: 1, at: '2025-01-01T00:00:00Z'}, delivered: 1, activity: null,
  }
  const text = JSON.stringify(saved, null, 2)
  writeFileSync(file, text)
  const state = reopen().read()
  assert.deepEqual([state.run.stage, state.run.flags, state.run.verification, state.run.launched], ['verify', [], [], false])
  assert.equal(readFileSync(file, 'utf8'), text)
  assert.equal(lab.read().revision, 1)
})

test('add_asset copies only real images into the experiment’s assets folder', t => {
  const {lab} = liveLab(t)
  const source = mkdtempSync(join(tmpdir(), 'chemist-asset-'))
  t.after(() => rmSync(source, {recursive: true, force: true}))
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])
  const write = (name, data) => {
    writeFileSync(join(source, name), data)
    return join(source, name)
  }
  const shot = write('Prod shot.png', png)
  symlinkSync(shot, join(source, 'link.png'))
  for (const [path, message] of [
    ['relative.png', /absolute/], [join(source, 'missing.png'), /can’t find/], [join(source, 'link.png'), /link/],
    [write('fake.png', '<svg xmlns="http://www.w3.org/2000/svg"/>'), /PNG, JPEG, GIF or WebP/],
    [write('empty.png', ''), /isn’t empty/], [write('huge.png', Buffer.alloc(10 * 1024 * 1024 + 1)), /10 MB/], [source, /not a folder/],
  ]) assert.throws(() => lab.addAsset({revision: 1, variant: 'A', path}), message)
  assert.throws(() => lab.addAsset({revision: 1, variant: 'C', path: shot}), /Add C/)
  assert.throws(() => lab.addAsset({revision: 0, variant: 'A', path: shot}), {code: 'stale'})

  const state = lab.addAsset({revision: 1, variant: 'A', path: shot})
  const image = state.designs[0].image
  assert.match(image, /^a-prod-shot-[0-9a-f]{8}\.png$/)
  assert.deepEqual(readFileSync(join(lab.assetDirectory, image)), png)
  assert.equal(state.history.at(-1).label, 'Added an image for A')
  assert.equal(lab.addAsset({revision: 2, variant: 'A', path: shot}).revision, 2)
})

test('the activation manifest declares every action with lab’s limits', () => {
  const [canvas] = manifest.canvases
  assert.deepEqual(canvas.actions.map(action => action.name),
    ['get_state', 'edit_brief', 'add_asset', 'set_activity', 'propose_plan', 'update_pr', 'update_flag', 'report_check',
      'record_rollout', 'record_results', 'conclude', 'decide', 'inspect_participant'])
  const props = name => canvas.actions.find(action => action.name === name).inputSchema.properties
  assert.deepEqual(props('decide').action.enum, Object.keys(steps))
  assert.equal(props('edit_brief').title.maxLength, limits.title)
  assert.equal(props('propose_plan').prs.maxItems, limits.prs)
  assert.equal(props('propose_plan').prs.items.properties.title.maxLength, limits.prTitle)
  assert.equal(props('update_pr').note.maxLength, limits.note)
  assert.equal(props('propose_plan').flags.maxItems, limits.flags)
  assert.deepEqual(props('propose_plan').prs.items.properties.includes.items.enum, ['ui', 'telemetry', 'flag'])
  assert.equal(props('update_flag').state.enum.includes('created'), true)
  assert.equal(props('update_flag').percent, undefined)
  assert.equal(props('conclude').discussionDraft.maxLength, limits.discussion)
  assert.doesNotMatch(JSON.stringify(manifest), /:null[,}\]]/)
})
