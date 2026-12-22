# Chemist

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Designers and product managers working with engineers in Copilot need to compare a UI change without losing the decisions or their rationale in a long chat.

## Product Purpose

Help a team run real A/B/C UI experiments and follow the work without managing every step. Keep the brief, designs, PRs, decisions, measurement and results together. Start the brief in chat; let a person use either chat or the canvas to make the next decision.

## Operating Context

An experiment belongs to one Copilot conversation, not a repository or a global installation. Every brief has a title, experiment goal (stored as `hypothesis`), success metric, audience, where the UI lives and three variants. A variant is a name, a one-line description, an optional image and a short list of links: code references for A, design resources for B and C. A is always what's live today; Copilot builds B and C, or reuses a PR someone already opened. The seeded example compares the current findings footer with a new label and a hint.

## Capabilities and Constraints

Propose a build plan before any code: one PR per new variant, one for flag and assignment, one for tracking, and a size read per variant. Flag a variant that is really a new feature and suggest a smaller test. Build only after approval, then show each PR's status and who it waits on. Verify the deployed build with enrollment off. Distinguish merged changes from deployed changes. Invite 3% and then 30% of a synthetic staff roster only on approval. Keep assignment fixed when widening enrollment. Separate the rehearsal, interactive previews and results. Produce Discussion and cleanup drafts, never publish them. The interface reads as the production tool. This runtime is still a local runner: no real users, feature flags, telemetry, repositories or deployment services are connected.

## Brand Commitments

Chemist pairs its geometric wordmark with a hand-drawn molecule in black and white. The six-sided head, cutout eyes and ring-shaped body carry through to the small icon. The canvas follows the system color scheme by default. Light, Dark and animation choices belong to this session, not the experiment.

Use the same inked carbon rings across designs, results and unlocked Experiment method steps. A pencil stroke marks the current tab and a hovered step, a tiny ink blob in a sketched, breathing halo marks the live step, and the preview arrow only hits its target on a qualifying open. Keep the wordmark still. The larger character waves on opening and on request, with short, held poses between brief rests while idle. Keep all drawings still with reduced motion or animations off. On narrow panels, where the header buttons show only icons, the character steps aside so the brief gets the full width.

## Product Principles

- Show the plan and the actual designs before asking for a decision.
- Order the page as brief, Experiment method, then Resources, with one shared section heading.
- Give every design the same card: a Control or Experimental badge, one picture and its links. Status belongs to the Experiment method.
- Expand the current checkpoint. Show evidence for earlier work and the reason later stages are locked.
- Let the runner handle preparation. Never infer consent for enrollment from successful checks.
- Make each step reversible or preserve its history.
- Use the same saved state for both ways of deciding.
- Never mistake a rehearsal for evidence of customer preference.
