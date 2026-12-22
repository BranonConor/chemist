# Chemist

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Designers and product managers working with engineers in Copilot need to compare a UI change without losing the decisions or their rationale in a long chat.

## Product Purpose

Help a team run real A/B/C UI experiments and follow the work without managing every step. Keep the brief, designs, PRs, decisions, measurement and results together. Start the brief in chat; let a person use either chat or the canvas to make the next decision.

## Operating Context

An experiment belongs to one Copilot conversation, not a repository. The canvas and a short skill are installed for every session; the skill tells Copilot when to open Chemist, and the canvas hands Copilot the full playbook. Every brief has a title, experiment goal (stored as `hypothesis`), success metric, audience, where the UI lives and two or three variants. A variant is a name, a one-line description, an optional image and a short list of links: code references for A, design resources for B and C. A is always what's live today and is named Current; B and optionally C are Experimental. Every experiment except `findings` is live and works on the person's real repository, flag tool and telemetry. An optional local paved-path file tells Copilot how the person's org does flags, telemetry and results. `findings` is a seeded demo that compares the current findings footer with a new label and a hint, and simulates every step.

## Capabilities and Constraints

Draft the brief from one chat message, with screenshots on the design cards and prototype links on the variants. Keep titles, goals, metrics, names and PR titles short and plain. The skill tells Copilot when to signal work, record evidence and pause. Every method step stops for human approval, including final sign-off. Readiness never moves the experiment forward on its own.

Build starts with a separate plan approval. Show the size of each PR, a smaller alternative for large changes, disabled flags, the current PR and who it waits on. Verify shows flag and telemetry evidence, then the shipped designs beside their references for review. Launch recommends a first percentage; only the owner controls targeting and rollout. Monitor shows rates, differences with 95% intervals, guardrails, the split and progress against a stopping rule fixed before launch.

Conclude shows the evidence, recommendation, Discussion destination and what happens next. The person chooses Ship, Keep A or Iterate. Only after authorization does Copilot publish the results in the chosen repository and open cleanup PRs. Link the Discussion with Results. Track real cleanup work in a sixth method step, not a separate list of drafts. Leave merges and flag retirement to the owner.

The demo keeps every step local, including publication and cleanup. Use a synthetic roster, distinguish merge from deployment, and preserve assignments when widening the pilot. Keep rehearsal and preview visits out of results. Never mix simulated and live evidence.

## Brand Commitments

Chemist pairs its geometric wordmark with a hand-drawn molecule in black and white. The six-sided head, cutout eyes and ring-shaped body carry through to the small icon. The canvas follows the system color scheme by default. Light, Dark and animation choices belong to this session, not the experiment.

Use the same inked carbon rings across designs, results and unlocked Experiment method steps. A pencil stroke marks the current tab and a hovered step, and a tiny ink blob in a sketched, breathing halo marks the live step. Keep the wordmark still. The larger character waves on opening and on request, with short, held poses between brief rests while idle. Keep all drawings still with reduced motion or animations off. On narrow panels, where the header buttons show only icons, the character steps aside so the brief gets the full width. While Copilot plans a build, a small NanoKid thinks under Build; a tiny one marks the PR being built.

## Product Principles

- Show the plan and the actual designs before asking for a decision.
- Order the page as brief, Experiment method, then Resources, with one shared section heading.
- Give every design the same card: a Control or Experimental badge, one picture and its links. Status belongs to the Experiment method.
- Expand the current checkpoint. Show evidence for earlier work and the reason later stages are locked.
- Let Copilot do the work; keep every human gate human. Never infer approval from successful checks, elapsed time or Copilot itself.
- Make each step reversible or preserve its history.
- Use the same saved state for both ways of deciding.
- Never mistake a rehearsal or the demo for evidence of customer preference.
- Show what's locked and why, instead of simulating it.
- Decide when to stop before anyone is enrolled, and say "Too early to call" until then.
