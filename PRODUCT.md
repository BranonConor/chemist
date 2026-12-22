# Chemist

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Designers and product managers working with engineers in Copilot need to compare a UI change without losing the decisions or their rationale in a long chat.

## Product Purpose

Help a team run real A/B/C UI experiments and follow the work without managing every step. Keep the brief, designs, PRs, decisions, measurement and results together. Start the brief in chat; let a person use either chat or the canvas to make the next decision.

## Operating Context

An experiment belongs to one Copilot conversation, not a repository. The canvas and a short skill are installed for every session; the skill tells Copilot when to open Chemist, and the canvas hands Copilot the full playbook. Every brief has a title, experiment goal (stored as `hypothesis`), success metric, audience, where the UI lives and two or three variants. A variant is a name, a one-line description, an optional image and a short list of links: code references for A, design resources for B and C. A is always what's live today and is named Current; B and optionally C are Experimental. Every experiment except `findings` is live and works on the person's real repository. `findings` is a seeded demo that compares the current findings footer with a new label and a hint, and simulates every step.

## Capabilities and Constraints

Draft the brief from one chat message, with screenshots copied onto the design cards and prototype links on the variants. Keep titles, goals, metrics, names and PR titles to short plain-language templates. Copilot proposes a build plan before any code: the PRs in order, each with a size read. Flag a PR that is really a new feature and suggest a smaller test. Build only after the person approves, in the canvas or in chat; Copilot never approves its own plan. Then show each real PR's GitHub status, who it waits on and which one Copilot is building now, and say when Copilot hasn't reported in a while. Verify that every PR merged with green checks. Launch, Monitor and Conclude need a feature flag connection, so a live experiment stops at Verify with no one enrolled and no results. The demo shows the rest: verify the deployed build with enrollment off, distinguish merged from deployed changes, invite 3% and then 30% of a synthetic staff roster only on approval, keep assignment fixed when widening enrollment, keep the rehearsal and previews out of results, and produce Discussion and cleanup drafts without publishing them. The interface reads as the production tool in both modes, and a live experiment never shows simulated enrollment or results.

## Brand Commitments

Chemist pairs its geometric wordmark with a hand-drawn molecule in black and white. The six-sided head, cutout eyes and ring-shaped body carry through to the small icon. The canvas follows the system color scheme by default. Light, Dark and animation choices belong to this session, not the experiment.

Use the same inked carbon rings across designs, results and unlocked Experiment method steps. A pencil stroke marks the current tab and a hovered step, and a tiny ink blob in a sketched, breathing halo marks the live step. Keep the wordmark still. The larger character waves on opening and on request, with short, held poses between brief rests while idle. Keep all drawings still with reduced motion or animations off. On narrow panels, where the header buttons show only icons, the character steps aside so the brief gets the full width. While Copilot plans a build, a small NanoKid thinks under Build; a tiny one marks the PR being built.

## Product Principles

- Show the plan and the actual designs before asking for a decision.
- Order the page as brief, Experiment method, then Resources, with one shared section heading.
- Give every design the same card: a Control or Experimental badge, one picture and its links. Status belongs to the Experiment method.
- Expand the current checkpoint. Show evidence for earlier work and the reason later stages are locked.
- Let Copilot handle preparation. Never infer approval of a plan, or consent for enrollment, from successful checks or from Copilot itself.
- Make each step reversible or preserve its history.
- Use the same saved state for both ways of deciding.
- Never mistake a rehearsal or the demo for evidence of customer preference.
- Show what's locked and why, instead of simulating it.
