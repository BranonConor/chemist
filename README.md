# Chemist

Chemist is a Copilot canvas and skill for shipping a few versions of a UI and comparing them, from brief to decision. Describe the experiment in chat, with screenshots or prototype links. Copilot drafts the brief, proposes the PRs, builds them once you approve and reports their progress in the canvas. One plan, shown as **Experiment method**, follows the work, whether you use chat, the canvas or both.

## What's real

Every experiment except `findings` is live:

- **Real:** the brief comes from chat, and attached screenshots are copied onto the design cards. Copilot proposes and sizes the build plan, and you approve it in the canvas or in chat. Copilot then opens real PRs in your repository, and Chemist reads each one's status from GitHub through the GitHub CLI (`gh`) every minute while the canvas is open. Verify checks that every PR merged with green checks.
- **Locked:** Launch, Monitor and Conclude show **Needs a feature flag connection**. Chemist doesn't enroll anyone, read telemetry or produce results for a live experiment yet.

`findings` opens the bundled demo: a seeded experiment comparing the **Load more findings** button with a new label and a hint. Its PRs, checks, deployment, 3% and 30% pilot, synthetic staff roster and findings drafts are all simulated, so you can try every step.

## The brief

Every experiment has a title, an experiment goal (the `hypothesis` field), a success metric, an audience, where the UI lives, and two or three variants. **A** is Control, always named **Current**: what's live today, so nothing is built for it. **B** and optionally **C** are Experimental. A variant is a name, a one-line description, an optional image and up to eight links: code references for A, design resources such as Figma, Storybook or a replica for B and C. The skill keeps the copy to short plain-language templates; **Edit details** is for tweaks and only enforces length limits.

## Experiment method

The canvas shows the brief first, then the Experiment method (the five steps below), then Resources: the Designs, Results and History tabs.

1. **Build.** While Copilot plans, NanoKid thinks under Build. The plan lists each PR with a size read. Small and Medium are fine; Large is flagged as too big for one experiment, with a smaller alternative. Nothing is built until you approve. Approving in the canvas sends Copilot one message to start. Each PR then shows its GitHub status and who it waits on, and the one Copilot is working on is marked **Building now**.
2. **Verify.** Every PR merged and its checks passed, listed PR by PR.
3. **Launch**, 4. **Monitor** and 5. **Conclude** need a feature flag connection in a live experiment. In the demo, you approve a 3% pilot, compare unique viewers in Results, hold, expand to 30% or stop, and stopping drafts the findings and cleanup PRs.

## Install and test in a repository

1. From this directory, run `./install.sh`. It copies the runtime to `~/.copilot/extensions/chemist/` with an activation manifest, so the canvas is listed without starting, and adds a short skill at `~/.copilot/skills/chemist/SKILL.md` that tells Copilot when to open Chemist. It respects `COPILOT_HOME`, and you can rerun it to update.
2. Make sure `gh auth status` succeeds for the repository's host.
3. Open a Copilot session in a test repository and say something like: “I want to try two versions of the settings save bar in production. Here's today's version and both options,” with the screenshots attached.
4. Review the brief and the build plan in the canvas, approve the plan, and watch the PRs move.

The canvas returns the full playbook ([skills/chemist/SKILL.md](skills/chemist/SKILL.md)) with `get_state`, so the installed skill stays short. Each panel is served on a temporary loopback port. An experiment, its screenshots and the appearance preference live in the session's `files/chemist/` directory. Use the same experiment name to reopen it in that session.

## Development

Run the offline suite with a recent Node.js release:

```sh
node --test
```

`manifest.json` declares the canvas and its actions, and `extension.mjs` adds the handlers. `lab.mjs` owns decisions, persistence and both modes. `live.mjs` maps GitHub status and reads `gh`. `preparation.mjs` and `engine.mjs` run the demo's build, assignment and synthetic visits. `server.mjs` serves the panel and sends it updates.
