# Chemist

Chemist is a Copilot canvas and companion skill for trying a UI experiment from brief to decision. Ask Copilot to **“Build the Chemist experiment”** or choose **Build experiment** in the canvas. One run plan follows the work, whether you use chat, the canvas or both.

This MVP runs locally. The footer variants are interactive, and the assignment, event replay, verification and reports run in code. The pull requests, deployments, flags, staff and visits are simulated. It doesn't connect to a product repository, send telemetry, change live traffic or publish anything.

## Try the example

Compare an existing **Load more findings** button with a new label and a hint. Success means opening a newly loaded finding within ten minutes of first seeing the footer, not merely clicking the button.

1. **Build.** Edit the brief or use the example. Chemist prepares three changes with enrollment off: designs, assignment and events.
2. **Verify.** The local runner checks each change, simulates merging and deploying it, and tests the deployed copy. An identical-design rehearsal (A/A) checks that the measurements agree. The runner stops before enrollment.
3. **Launch.** Approve a 3% pilot with 90 simulated participants.
4. **Monitor.** Compare unique viewers and qualifying opens in Results. Hold at the current percentage, expand to 30% if healthy, or stop. The larger group includes the original pilot. Previews and rehearsal visits never enter results.
5. **Conclude.** Stopping turns enrollment off and prepares a Discussion draft and two cleanup PR drafts. History keeps them across rounds. Outcomes are synthetic, not evidence that a design won.

## Run in Copilot

Use a Copilot host with extension canvases enabled. Place this directory, including `skills/`, under a supported extension root as `chemist/`. For a project-local install the entrypoint is `.github/extensions/chemist/extension.mjs`. Reload extensions, then ask Copilot to **“Open Chemist”**. The host supplies the SDK; Chemist needs no additional packages or credentials.

The canvas returns the bundled [skill](skills/chemist/SKILL.md) with `get_state` so chat can follow the same run plan. It doesn't register a global skill or read unrelated prompts. For native skill discovery in a project, you can also copy `skills/chemist/SKILL.md` to `.github/skills/chemist/SKILL.md`.

The extension serves each panel on a temporary loopback port. The experiment and appearance preference live in the owning session's `files/chemist/` directory, not in the extension. Use the same experiment name to reopen a run in that session.

## Development

Run the offline suite from the repository root with a recent Node.js release:

```sh
node --test
```

`engine.mjs` handles assignment, attribution and synthetic visits. `preparation.mjs` builds and checks the local release. `lab.mjs` owns decisions and persistence, and `server.mjs` sends updates to the panels.
