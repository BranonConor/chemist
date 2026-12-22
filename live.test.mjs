import assert from 'node:assert/strict'
import test from 'node:test'
import {assetName, ghView, interval, liveProgress, monitorOf, prStatus, pullRequestUrl, sniffImage} from './live.mjs'

const run = (status, conclusion) => ({__typename: 'CheckRun', status, conclusion})
const context = state => ({__typename: 'StatusContext', state})

test('GitHub PR views map to the statuses Build shows', () => {
  const cases = [
    [{state: 'MERGED', mergedAt: '2025-01-01T00:00:00Z', statusCheckRollup: [run('COMPLETED', 'SUCCESS')]}, 'merged', 'passing', null],
    [{state: 'CLOSED', statusCheckRollup: []}, 'closed', 'none', null],
    [{state: 'OPEN', isDraft: true, statusCheckRollup: [run('IN_PROGRESS', '')]}, 'draft', 'pending', 'Waiting on Copilot'],
    [{state: 'OPEN', statusCheckRollup: [run('COMPLETED', 'SUCCESS'), context('FAILURE')]}, 'failed', 'failing', 'Waiting on a fix'],
    [{state: 'OPEN', statusCheckRollup: [run('COMPLETED', 'SKIPPED'), context('PENDING')]}, 'checks', 'pending', 'Waiting on checks'],
    [{state: 'OPEN', reviewDecision: 'APPROVED', statusCheckRollup: [run('COMPLETED', 'NEUTRAL'), context('SUCCESS')]}, 'approved', 'passing', 'Waiting on merge'],
    [{state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: null}, 'review', 'none', 'Waiting on review'],
  ]
  for (const [view, status, checks, waiting] of cases) assert.deepEqual(prStatus(view), {status, checks, waiting})
  assert.equal(prStatus(null), null)
})

test('only https GitHub pull request URLs are accepted', () => {
  assert.deepEqual(pullRequestUrl('https://github.com/octo/site/pull/12'), {url: 'https://github.com/octo/site/pull/12', number: 12})
  assert.deepEqual(pullRequestUrl('https://ghe.example.com/team/app/pull/7/'), {url: 'https://ghe.example.com/team/app/pull/7', number: 7})
  for (const bad of ['http://github.com/octo/site/pull/12', 'https://github.com/octo/site/issues/12', 'https://github.com/octo/site/pull/0',
    'https://me:pw@github.com/octo/site/pull/1', 'https://github.com:8443/octo/site/pull/1', 'github.com/octo/site/pull/1', 'nope']) {
    assert.equal(pullRequestUrl(bad), null, bad)
  }
})

test('images are recognized by their bytes and stored under a bare, content-hashed name', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
  assert.equal(sniffImage(png), 'png')
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg')
  assert.equal(sniffImage(Buffer.from('GIF89a..')), 'gif')
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'webp')
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null)
  const name = assetName('B', '../../Prod Shot (final).PNG', 'png', png)
  assert.match(name, /^b-prod-shot-final-[0-9a-f]{8}\.png$/)
  assert.match(assetName('C', '…', 'jpeg', png), /^c-screenshot-[0-9a-f]{8}\.jpg$/)
})

test('a missing or signed-out GitHub CLI reads as not connected, without a shell', async () => {
  const calls = []
  const fake = result => (file, args, options, done) => {
    calls.push({file, args, options})
    done(...result)
  }
  const missing = Object.assign(new Error('spawn gh ENOENT'), {code: 'ENOENT'})
  await assert.rejects(ghView('https://github.com/o/r/pull/1', fake([missing, '', ''])), {kind: 'missing'})
  await assert.rejects(ghView('https://github.com/o/r/pull/1', fake([new Error('exit 4'), '', 'To get started with GitHub CLI, please run:  gh auth login'])), {kind: 'auth'})
  assert.deepEqual(await ghView('https://github.com/o/r/pull/1', fake([null, '{"state":"OPEN"}', ''])), {state: 'OPEN'})
  assert.equal(calls[0].file, 'gh')
  assert.deepEqual(calls[0].args.slice(0, 3), ['pr', 'view', 'https://github.com/o/r/pull/1'])
  assert.equal(calls[0].options.shell, undefined)
  assert.ok(calls[0].options.timeout > 0)
  assert.match(calls[0].options.env.PATH, /\/opt\/homebrew\/bin/)
})

test('Build and Verify become ready on merged PRs and green checks but move only on approval; quiet agents read as stale', () => {
  const plan = {surface: 'Footer'}
  const at = '2025-01-01T00:00:00Z'
  const prs = [
    {id: 'b', title: 'feat: b', summary: 'Adds B.', size: 'Small', variant: 'B', url: 'https://github.com/o/r/pull/1', number: 1, github: {status: 'merged', checks: 'passing', waiting: null}},
    {id: 'c', title: 'feat: c', summary: 'Adds C.', size: 'Large', variant: 'C', smallerAlternative: 'Test the label only.'},
  ]
  const proposed = liveProgress({plan, live: {prs, approved: null, activity: {state: 'planning', at}}}, Date.parse(at) + 6 * 60_000)
  assert.equal(proposed.stage, 'build')
  assert.deepEqual(proposed.changes.map(change => change.status), ['planned', 'planned'])
  assert.equal(proposed.changes[1].flag, 'Too big for one experiment')
  assert.equal(proposed.activity.quiet, true)
  assert.equal(proposed.activity.silent, false)

  const approved = {revision: 3, at}
  const building = liveProgress({plan, live: {prs, approved, activity: {state: 'building', prId: 'c', at}}}, Date.parse(at) + 16 * 60_000)
  assert.equal(building.stage, 'build')
  assert.deepEqual(building.changes.map(change => [change.status, change.building]), [['merged', false], ['planned', true]])
  assert.equal(building.activity.silent, true)

  const merged = prs.map(pr => ({...pr, github: {status: 'merged', checks: pr.id === 'c' ? 'pending' : 'passing', waiting: null}}))
  // Merged PRs make Build ready; only the person's approval moves to Verify.
  const built = liveProgress({plan, live: {prs: merged, approved}})
  assert.deepEqual([built.stage, built.gate], ['build', {action: 'to-verify', ready: true}])
  const gates = {verify: {revision: 4, at, source: 'Canvas'}}
  const verifying = liveProgress({plan, live: {prs: merged, approved, gates}})
  assert.equal(verifying.stage, 'verify')
  assert.deepEqual(verifying.facts.map(item => item.detail), ['Merged · checks passed', 'Merged · checks still running'])
  const green = {
    plan: {...plan, variants: [{id: 'A'}, {id: 'B'}]},
    live: {prs: merged.map(pr => ({...pr, github: {...pr.github, checks: 'none'}})), approved,
      flags: [{id: 'enrollment', name: 'footer_experiment', purpose: 'enrollment', state: 'planned'}]},
  }
  assert.deepEqual([liveProgress(green).merged, liveProgress(green).stage, liveProgress(green).gate.ready], [true, 'build', false])
  green.live.flags[0].state = 'created'
  assert.deepEqual([liveProgress(green).stage, liveProgress(green).gate.ready], ['build', true])
  green.live.gates = gates
  assert.equal(liveProgress(green).stage, 'verify')
  green.live.checks = [{id: 'exposure', label: 'Exposure fires once', status: 'pass'}]
  green.live.shipped = {B: {image: 'b-shipped-12345678.png'}}
  assert.deepEqual(liveProgress(green).review, [{variant: 'B', shipped: true, verdict: null, note: null}])
  assert.deepEqual([liveProgress(green).stage, liveProgress(green).gate.ready], ['verify', false])
  green.live.parity = {B: {verdict: 'right'}}
  const verified = liveProgress(green)
  assert.deepEqual([verified.stage, verified.verified, verified.gate], ['verify', true, {action: 'to-launch', ready: true}])
  green.live.gates = {...gates, launch: {revision: 5, at, source: 'Canvas'}}
  const done = liveProgress(green)
  assert.deepEqual([done.stage, done.verified, done.launched, done.deployed], ['launch', true, false, false])
  assert.deepEqual(done.gate, {action: 'to-monitor', ready: false})
  assert.equal(done.launch.percent, 3)
})

test('the 95% interval compares each variant with A in percentage points', () => {
  assert.equal(interval({participants: 0, conversions: 0}, {participants: 10, conversions: 1}), null)
  const {diff, low, high} = interval({participants: 1000, conversions: 100}, {participants: 1000, conversions: 130})
  assert.equal(diff.toFixed(2), '3.00')
  assert.equal(low.toFixed(2), '0.21')
  assert.equal(high.toFixed(2), '5.79')
})

test('Monitor ends when the stopping rule is met, the maximum days pass or the owner stops, never on a peek', () => {
  const rule = {minPerGroup: 900, maxDays: 14, minDays: 7, guardrails: []}
  const launchedAt = '2025-01-01T00:00:00Z'
  const at = days => Date.parse(launchedAt) + days * 86_400_000
  const variants = ['A', 'B', 'C']
  const results = (n, guardrails = []) => ({
    at: new Date(at(4.5)).toISOString(), guardrails,
    groups: [{variant: 'A', participants: n, conversions: 40}, {variant: 'B', participants: n + 5, conversions: 60}, {variant: 'C', participants: n + 9, conversions: 41}],
  })
  const early = monitorOf({rule, results: results(412), launchedAt, variants}, at(4.5))
  assert.deepEqual([early.ready, early.reason, early.smallest, early.minPerGroup, early.day, early.maxDays], [false, null, 412, 900, 5, 14])
  assert.equal(early.groups[0].interval, null)
  assert.ok(early.groups[1].interval.diff > 0)
  assert.deepEqual(monitorOf({rule, results: results(950), launchedAt, variants}, at(6)).ready, false)
  assert.deepEqual(monitorOf({rule, results: results(950), launchedAt, variants}, at(7)).reason, 'met')
  const max = monitorOf({rule, results: results(100), launchedAt, variants}, at(20))
  assert.deepEqual([max.reason, max.day], ['max', 14])
  assert.equal(monitorOf({rule, results: results(100), launchedAt, stopped: true, variants}, at(2)).reason, 'stopped')
  const quiet = monitorOf({rule, results: results(100, [{metric: 'Error rate', value: '2%', ok: false}]), launchedAt, variants}, at(4.5) + 26 * 3_600_000)
  assert.deepEqual([quiet.stale, quiet.breach, quiet.ready], [true, ['Error rate'], false])
  assert.equal(monitorOf({rule, launchedAt: null, variants}), null)
})
