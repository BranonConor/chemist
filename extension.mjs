import {CanvasError, createCanvas, joinSession} from '@microsoft/copilot-sdk/extension'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {LabError, openLab} from './lab.mjs'
import {ghView} from './live.mjs'
import manifest from './manifest.json' with {type: 'json'}
import {startServer} from './server.mjs'

const panels = new Map()
const experiments = new Map()
// Only the owning host can register skill directories. Share the guide on demand.
const skill = readFileSync(new URL('./skills/chemist/SKILL.md', import.meta.url), 'utf8')

// An org's paved path for flags, telemetry, assignment and results, kept outside
// this repo. Read on every call so edits apply without a reload.
function orgGuide() {
  try {
    return readFileSync(join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'chemist', 'paved-path.md'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

const handlers = {
  get_state: lab => ({skill, orgGuide: orgGuide(), ...lab.read()}),
  edit_brief: (lab, {revision, ...patch}) => lab.apply({revision, action: 'edit', patch}, 'Chat'),
  add_asset: (lab, input) => lab.addAsset(input),
  set_activity: (lab, input) => lab.setActivity(input),
  propose_plan: (lab, input) => lab.proposePlan(input),
  update_pr: (lab, input) => lab.updatePr(input),
  update_flag: (lab, input) => lab.updateFlag(input),
  report_check: (lab, input) => lab.reportCheck(input),
  record_rollout: (lab, input) => lab.recordRollout(input),
  record_results: (lab, input) => lab.recordResults(input),
  conclude: (lab, input) => lab.conclude(input),
  set_discussion: (lab, input) => lab.setDiscussion(input, 'Chat'),
  update_discussion: (lab, input) => lab.updateDiscussion(input),
  propose_cleanup: (lab, input) => lab.proposeCleanup(input),
  update_cleanup: (lab, input) => lab.updateCleanup(input),
  // A live gate asks the owner in Copilot's own dialog; the caller can't answer for them.
  decide: (lab, input, {session}) => lab.decide(input, asker(session)),
  inspect_participant: (lab, {number}) => lab.participant(number),
}

function handler(run) {
  return async ({instanceId, input, session}) => {
    const panel = panels.get(instanceId)
    if (!panel) throw new CanvasError('closed', 'Reopen Chemist to access this experiment.')
    try {
      return await run(panel.lab, input ?? {}, {session})
    } catch (error) {
      if (error instanceof LabError) throw new CanvasError(error.code, error.message)
      throw error
    }
  }
}

// Approving a live plan in the canvas starts the agent with one message. Without
// session.send, the canvas shows the prompt to paste into chat instead.
const messenger = session => typeof session?.send === 'function' ? prompt => session.send({prompt}) : null

// The host's native choice dialog, when it has one. It returns null when the owner dismisses it.
const asker = session => session?.capabilities?.ui?.elicitation && typeof session.ui?.select === 'function'
  ? (message, options) => session.ui.select(message, options)
  : null

const [declaration] = manifest.canvases

const canvas = createCanvas({
  ...declaration,
  actions: declaration.actions.map(action => ({...action, handler: handler(handlers[action.name])})),
  async open({session, instanceId, input}) {
    const id = input?.experiment ?? 'experiment'
    const existing = panels.get(instanceId)
    if (existing && existing.id !== id) throw new CanvasError('different_document', 'Use another panel for this experiment.')
    if (!existing) {
      if (!experiments.has(id)) experiments.set(id, openLab(session.workspacePath, id))
      const lab = experiments.get(id)
      lab.connect(messenger(session))
      const host = await startServer(lab, asker(session))
      panels.set(instanceId, {id, lab, host, unwatch: lab.watch(ghView)})
    }
    return {title: 'Chemist', url: panels.get(instanceId).host.url}
  },
  async onClose({instanceId}) {
    const panel = panels.get(instanceId)
    panels.delete(instanceId)
    panel?.unwatch()
    await panel?.host.close()
  },
})

await joinSession({canvases: {definitions: [canvas]}})
