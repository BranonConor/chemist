import {createHash} from 'node:crypto'

const arms = ['A', 'B', 'C']
const windowMs = 600_000

// Local fixtures, not live flags. Separate keys keep behavior independent
// of assignment, so the demo doesn't bake in a winning design.
function draw(actor, key) {
  return createHash('sha256').update(`findings-footer/${key}:${actor}`).digest().readUInt32BE(0) / 2 ** 32
}

// Widening enrollment admits more of the same shuffled roster, never a new draw.
const staff = Array.from({length: 3000}, (_, i) => `staff-${i + 1}`)
const ranks = new Map(staff
  .map(actor => [actor, draw(actor, 'enrollment')])
  .sort((a, b) => a[1] - b[1])
  .map(([actor], rank) => [actor, rank]))

// Only two explicit misses are control. Missing a required flag is not a miss.
export function decide({eligible, enrolled, b, c}) {
  if (eligible !== true || enrolled !== true) return null
  if (b === true) return 'B'
  if (b !== false) return null
  if (c === true) return 'C'
  return c === false ? 'A' : null
}

export function assign(actor, percent) {
  if (![0, 3, 30].includes(percent)) throw new RangeError('Expected rollout 0, 3 or 30')
  const rank = ranks.get(actor)
  const eligible = rank !== undefined
  const enrolled = eligible && rank < staff.length * percent / 100
  const b = enrolled && draw(actor, 'B') < 0.33
  const c = enrolled && !b && draw(actor, 'C') < 0.5
  return decide({eligible, enrolled, b, c})
}

// One viewer, one list. Compare observed UI events with independent synthetic
// receipts. An identical-design rehearsal changes the display, not the arm.
export function replay(arm, events, design = arm ?? 'A') {
  if (arm !== null && !arms.includes(arm)) throw new RangeError('Expected A, B, C or null')
  let firstView = null
  let exposed = false
  let failed = false
  let valid = true
  let previous = 0
  const loaded = new Set()
  const opened = new Set()
  const credited = new Set()
  const latencies = []

  for (const [ms, kind, value, extra] of events) {
    if (!Number.isFinite(ms) || ms < previous) throw new RangeError('Expected ordered event times')
    previous = ms
    if (kind === 'view') {
      if (value !== design) valid = false
      if (arm !== null) firstView ??= ms
    } else if (kind === 'exposure') {
      if (firstView === null || exposed || value !== arm) valid = false
      exposed = true
    } else if (kind === 'outcome') {
      if (!exposed || extra !== arm || !opened.has(value) || credited.has(value)) valid = false
      credited.add(value)
    } else if (firstView !== null && ms - firstView <= windowMs) {
      if (kind === 'loaded') {
        if (!Number.isFinite(extra) || extra < 0) throw new RangeError('Expected load time in ms')
        loaded.add(value)
        latencies.push(extra)
      } else if (kind === 'open' && loaded.has(value)) {
        opened.add(value)
      } else if (kind === 'error') {
        failed = true
      } else if (!['click', 'focus', 'retained', 'open'].includes(kind)) {
        throw new TypeError(`Unexpected event: ${kind}`)
      }
    }
  }
  const viewed = firstView !== null
  const ok = valid && viewed === exposed && opened.size === credited.size
  return {ok, viewed, opened: opened.size > 0, failed, latencies}
}

function check(label, ok, detail) {
  return {label, ok, detail}
}

function stability(pilot) {
  const kept = pilot.filter(actor => assign(actor, 3) === assign(actor, 30)).length
  return check('Stable groups', kept === pilot.length && kept > 0,
    `${kept} of ${pilot.length} pilot participants keep their design at 30%.`)
}

export function rehearse() {
  const checks = []
  const pilot = staff.filter(actor => assign(actor, 3) !== null)
  const overlap = pilot.filter(actor => draw(actor, 'B') < 0.33 && draw(actor, 'C') < 0.5)
  checks.push(check('One design', overlap.length > 0 && overlap.every(actor => assign(actor, 3) === 'B'),
    `${overlap.length} people match both flags. Only B should appear.`))
  checks.push(stability(pilot))

  const base = {eligible: true, enrolled: true, b: false, c: false}
  const excluded = [assign('visitor', 30), assign(pilot[0], 0), decide({...base, b: null}), decide({...base, c: null})]
  checks.push(check('Fallback is not control',
    excluded.every(arm => arm === null && !replay(arm, [[0, 'view', 'A']]).viewed) && decide(base) === 'A',
    'Outsiders, a stopped pilot and unavailable flags are excluded. Two misses count as A.'))

  // Paired fixtures should agree exactly. Real A/A traffic need not have equal rates.
  const paired = arms.map(id => {
    const actors = pilot.filter(person => assign(person, 3) === id)
    const view = [[0, 'view', 'A'], [1, 'exposure', id], [10, 'view', 'A']]
    const loaded = [...view, [20, 'click'], [220, 'loaded', 7, 200], [221, 'focus', 7]]
    return [
      [],
      view,
      [...loaded, [300, 'retained', 7], [400, 'open', 1], [600_001, 'open', 7]],
      [...loaded, [600_000, 'open', 7], [600_010, 'outcome', 7, id]],
    ].map((events, i) => replay(assign(actors[i], 3), events, 'A'))
  })
  checks.push(check('Identical designs',
    paired.every(rows => rows.every(row => row.ok) && rows.filter(row => row.viewed).length === 3 &&
      rows.filter(row => row.opened).length === 1),
    'A/A replay: each group should see the original button, with 3 viewers and 1 qualifying open.'))

  const view = [[0, 'view', 'A'], [1, 'exposure', 'A']]
  const open = [...view, [200, 'loaded', 7, 100], [250, 'open', 7]]
  const broken = [
    replay(null, view),
    replay('A', view.slice(0, 1)),
    replay('A', [...view, [2, 'exposure', 'A']]),
    replay('A', open),
    replay('A', [...open, [260, 'outcome', 7, 'B']]),
  ]
  checks.push(check('Attribution', broken.every(row => !row.ok),
    `${broken.filter(row => !row.ok).length} of ${broken.length} faulty event traces rejected.`))
  return {ok: checks.every(item => item.ok), checks}
}

function visit(actor, arm) {
  if (draw(actor, 'reach') >= 0.75) return []
  const events = [[0, 'view', arm], [1, 'exposure', arm], [500, 'view', arm]]
  if (draw(actor, 'click') >= 0.65) return events
  events.push([1000, 'click'])
  const latency = 150 + Math.floor(draw(actor, 'latency') * 800)
  if (draw(actor, 'error') < 0.02) {
    events.push([1000 + latency, 'error'])
    return events
  }
  events.push([1000 + latency, 'loaded', 7, latency], [2000, 'focus', 7])
  if (draw(actor, 'open') < 0.6) {
    const time = 3000 + Math.floor(draw(actor, 'delay') * 720_000)
    events.push([time, 'open', 7])
    if (time <= windowMs) events.push([time + 5, 'outcome', 7, arm])
  }
  return events
}

export function simulate(percent) {
  const groups = new Map(arms.map(id => [id, {id, assigned: 0, viewers: 0, opens: 0, failures: 0, latencies: []}]))
  let enrolled = 0
  let invalid = 0
  for (const actor of staff) {
    const id = assign(actor, percent)
    if (id === null) continue
    enrolled++
    const group = groups.get(id)
    group.assigned++
    const row = replay(id, visit(actor, id))
    if (!row.ok) {
      invalid++
      continue
    }
    if (row.viewed) group.viewers++
    if (row.opened) group.opens++
    if (row.failed) group.failures++
    group.latencies.push(...row.latencies)
  }
  const results = Array.from(groups.values(), ({latencies, ...group}) => {
    latencies.sort((a, b) => a - b)
    const p95Ms = latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null
    return {...group, p95Ms}
  })
  const checks = []
  if (percent !== 0) {
    // Illustrative screening limits for this local pilot, not significance tests.
    const splitOk = results.every(({id, assigned}) => {
      const share = id === 'B' ? 0.33 : 0.335
      return Math.abs(assigned - enrolled * share) <= 3 * Math.sqrt(enrolled * share * (1 - share))
    })
    checks.push(
      stability(staff.filter(actor => assign(actor, 3) !== null)),
      check('Group split', splitOk && enrolled > 0,
        `Assigned A / B / C: ${results.map(row => row.assigned).join(' / ')}. Target: roughly equal.`),
      check('Attribution', invalid === 0, `${invalid} visits with mismatched or missing events.`),
      check('Load errors', results.every(row => row.viewers > 0 && row.failures / row.viewers <= 0.05),
        'At most 5% of viewers in each group experience a load error.'),
      check('Load time', results.every(row => row.p95Ms !== null && row.p95Ms <= 1000),
        '95% of successful loads in each group finish within 1 second.'),
    )
  }
  return {eligible: staff.length, enrolled, arms: results, healthy: checks.length > 0 && checks.every(item => item.ok), checks}
}
