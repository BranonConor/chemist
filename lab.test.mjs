import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs'
import {get} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {rehearse} from './engine.mjs'
import {openLab} from './lab.mjs'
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
  assert.equal(ready.run.changes.find(item => item.id === 'events').fixed, true)
  assert.ok(ready.history.some(entry => entry.label.includes('Checks failed on the tracking PR')))
  assert.ok(ready.history.some(entry => entry.label.includes('Copilot pushed a fix to the tracking PR')))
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
    ['Flag and assignment', 'planned', null],
    ['Tracking: Open a newly loaded finding within 10 minutes…', 'planned', null],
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
    ['draft', 'Waiting on Copilot'], ['draft', 'Waiting on Copilot'],
  ])
  assert.equal(finishPreparation(t, lab).designs.find(design => design.id === 'C').pr, variants[1].pr)
})

test('a new experiment starts empty, is drafted from chat and only accepts http links and safe images', async t => {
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
  assert.deepEqual(drafted.choices.map(choice => choice.label), ['Approve plan'])
})

test('a saved reference reads as links and an image, keeps its build verified and is only rewritten on the next change', t => {
  const {lab, file, reopen} = fixture(t, {id: 'checkout-copy'})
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
      '/assets/missing.png', '/assets/shot.png?x=1', '/assets/.png']) {
      assert.equal((await fetchRaw(path)).status, 404, path)
    }
  } finally {
    await host.close()
    rmSync(join(lab.assetDirectory, '..'), {recursive: true})
    unlinkSync(outside)
  }
})
