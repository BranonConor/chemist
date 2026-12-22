import {CanvasError, createCanvas, joinSession} from '@microsoft/copilot-sdk/extension'
import {readFileSync} from 'node:fs'
import {LabError, openLab} from './lab.mjs'
import {ghView} from './live.mjs'
import manifest from './manifest.json' with {type: 'json'}
import {startServer} from './server.mjs'

const panels = new Map()
const experiments = new Map()
// Only the owning host can register skill directories. Share the guide on demand.
const skill = readFileSync(new URL('./skills/chemist/SKILL.md', import.meta.url), 'utf8')

const handlers = {
  get_state: lab => ({skill, ...lab.read()}),
  edit_brief: (lab, {revision, ...patch}) => lab.apply({revision, action: 'edit', patch}, 'Chat'),
  add_asset: (lab, input) => lab.addAsset(input),
  set_activity: (lab, input) => lab.setActivity(input),
  propose_plan: (lab, input) => lab.proposePlan(input),
  update_pr: (lab, input) => lab.updatePr(input),
  decide: (lab, input) => lab.decide(input),
  inspect_participant: (lab, {number}) => lab.participant(number),
}

function handler(run) {
  return async ({instanceId, input}) => {
    const panel = panels.get(instanceId)
    if (!panel) throw new CanvasError('closed', 'Reopen Chemist to access this experiment.')
    try {
      return await run(panel.lab, input ?? {})
    } catch (error) {
      if (error instanceof LabError) throw new CanvasError(error.code, error.message)
      throw error
    }
  }
}

// Approving a live plan in the canvas starts the agent with one message. Without
// session.send, the canvas shows the prompt to paste into chat instead.
const messenger = session => typeof session?.send === 'function' ? prompt => session.send({prompt}) : null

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
      const select = session.capabilities.ui?.elicitation
        ? (message, options) => session.ui.select(message, options)
        : null
      const host = await startServer(lab, select)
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
