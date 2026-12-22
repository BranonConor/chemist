# Chemist

Chemist is a Copilot canvas and companion skill for running a UI experiment from brief to decision. Describe the experiment in chat; Copilot drafts the brief and the canvas shows it. One plan, shown as **Experiment method**, follows the work, whether you use chat, the canvas or both.

This MVP runs locally. The assignment, event replay, verification and reports run in code. The pull requests, reviews, checks, deployments, flags, staff and visits are produced by a local runner. It doesn't connect to a product repository, send telemetry, change live traffic or publish anything.

## The brief

Every experiment has a title, an experiment goal (the `hypothesis` field), a success metric, an audience, where the UI lives, and three variants. A variant is a name, a one-line description, an optional image and up to eight links. For A the links are code references for today's UI; for B and C they're design resources such as Figma, Storybook or sketches. An image is an https link or a screenshot copied into the experiment's `assets/` folder. A is always **Current**, what's live today, so it needs nothing built. Copilot turns B and C into code; Chemist tracks them. If someone already opened a PR for a variant, link it and Chemist reuses it. **Edit details** is for tweaks, not the main way in.

A new experiment name opens an empty canvas with an example prompt. `findings` opens a seeded example comparing the **Load more findings** button with a new label and a hint. Version 1 saves of that example load as the new model and are rewritten only on the next change.

## Experiment method

The canvas shows the brief first, then the Experiment method (the five steps below), then Resources: the Designs and Results tabs.


1. **Build.** Nothing is built until you approve the plan: one PR per experimental variant (A is what's live today and isn't built). Each variant PR also carries the experiment flag, assignment and tracking, and Verify checks them before launch. Each variant gets a size read from its description. Small and Medium are fine; Large (a new page, flow, feature or redesign) is flagged as too big for one experiment, with a smaller alternative. After approval each PR moves through Draft, In review, Checks running, Merged and Deployed, showing who it waits on. Each PR could run in its own Copilot session.
2. **Verify.** The runner checks the deployed copy against the current brief, keeps enrollment at zero and runs an identical-design rehearsal (A/A) to check that the measurements agree.
3. **Launch.** Approve a 3% pilot with 90 participants.
4. **Monitor.** Compare unique viewers and successes in Results. Hold at the current percentage, expand to 30% if healthy, or stop. The larger group includes the original pilot. Previews and rehearsal visits never enter results.
5. **Conclude.** Stopping turns enrollment off and prepares a Discussion draft and cleanup PR drafts. The experiment keeps them across rounds. Local outcomes are synthetic, not evidence that a design won.

Under Resources, the Designs tab shows one card per variant: a Control or Experimental badge, one image (or a sketched placeholder) and its links. Build and deploy status live in the Experiment method.

## Run in Copilot

Use a Copilot host with extension canvases enabled. Place this directory, including `skills/`, under a supported extension root as `chemist/`. For a project-local install the entrypoint is `.github/extensions/chemist/extension.mjs`. Reload extensions, then ask Copilot to **“Open Chemist”**. The host supplies the SDK; Chemist needs no additional packages or credentials.

The canvas returns the bundled [skill](skills/chemist/SKILL.md) with `get_state` so chat can follow the same Experiment method. It doesn't register a global skill or read unrelated prompts. For native skill discovery in a project, you can also copy `skills/chemist/SKILL.md` to `.github/skills/chemist/SKILL.md`.

The extension serves each panel on a temporary loopback port. The experiment and appearance preference live in the owning session's `files/chemist/` directory, not in the extension. Use the same experiment name to reopen a run in that session.

## Development

Run the offline suite from the repository root with a recent Node.js release:

```sh
node --test
```

`engine.mjs` handles assignment, attribution and synthetic visits. `preparation.mjs` proposes the build plan, sizes variants, moves the PRs and checks the local release. `lab.mjs` owns decisions and persistence, and `server.mjs` sends updates to the panels.
