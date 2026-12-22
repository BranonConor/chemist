# Chemist

Chemist is a Copilot canvas and skill for shipping a few versions of a UI and comparing them, from brief to decision. Describe the experiment in chat, with screenshots or prototype links. Copilot drafts the brief and proposes the PRs, flags and stopping rule. Once you approve, it builds them, verifies them, watches the results and recommends what to do; the canvas shows the progress. One plan, shown as **Experiment method**, follows the work, whether you use chat, the canvas or both.

## What's real

Every experiment except `findings` is live:

- **Copilot does the work:** drafts the brief, plans and sizes the PRs, creates the flags off at 0%, builds the UI with telemetry, runs the verification checks, captures each design in production for your account only, confirms each rollout it reads in your flag tool, checks the results on a schedule and drafts the conclusion. Chemist reads each PR's status from GitHub through the GitHub CLI (`gh`) every minute while the canvas is open.
- **You make the calls:** approve the plan, judge whether each shipped design looks right, set every rollout percentage in your flag tool, hold or stop it, choose Ship, Keep A or Iterate, and publish the Discussion. Chemist never changes a flag, and Copilot never approves for you.

`findings` opens the bundled demo: a seeded experiment comparing the **Load more findings** button with a new label and a hint. Its PRs, checks, deployment, 3% and 30% pilot, synthetic staff roster and findings drafts are all simulated, so you can try every step.

## The brief

Every experiment has a title, an experiment goal (the `hypothesis` field), a success metric, an audience, where the UI lives, and two or three variants. **A** is Control, always named **Current**: what's live today, so nothing is built for it. **B** and optionally **C** are Experimental. A variant is a name, a one-line description, an optional image and up to eight links: code references for A, design resources such as Figma, Storybook or a replica for B and C. The skill keeps the copy to short plain-language templates; **Edit details** is for tweaks and only enforces length limits.

## Experiment method

The canvas shows the brief first, then the Experiment method (the five steps below), then Resources: the Designs, Results and History tabs.

1. **Build.** While Copilot plans, NanoKid thinks under Build. The plan lists each PR with a size read and what it includes (UI, telemetry, flag), the flags to create and the stopping rule, such as "Stops at 900 people per group or 14 days, whichever comes first; at least 7 days." Large PRs are flagged as too big for one experiment, with a smaller alternative. Nothing is built until you approve; approving in the canvas sends Copilot one message to start. Each PR then shows its GitHub status and who it waits on, the one in progress is marked **Building now**, and each flag shows Planned, Created, off or In code. Build is done when every PR is merged and every flag is created, off.
2. **Verify.** Copilot's checks: the flags match code, the exposure and success events fire correctly and carry the variant, and an owner-only smoke test lands in telemetry. Any failure blocks. Then Copilot captures each experimental design in production for your account only, and you choose **Looks right** or **Needs changes** on its card in Designs, next to the reference. Needs changes sends the build back with your note.
3. **Launch.** Chemist recommends starting at 3% and links the flags. You set it in your flag tool; Copilot confirms what it reads there.
4. **Monitor.** Copilot checks the numbers on a schedule. Results show each design's rate, its difference from A with a 95% interval, guardrails, the split and progress against the stopping rule. Chemist says "Too early to call" until the rule is met, and recommends holding if a guardrail is breached.
5. **Conclude.** Copilot recommends and drafts the Discussion from your org's template. You choose **Ship**, **Keep A** or **Iterate**, and Copilot plans the cleanup PRs.

In the demo, you approve a 3% pilot, compare unique viewers in Results, hold, expand to 30% or stop, and stopping drafts the findings and cleanup PRs.

## Your org's paved path

Chemist works with any flag tool and telemetry pipeline. Tell Copilot how yours work in `~/.copilot/chemist/paved-path.md` (or `$COPILOT_HOME/chemist/paved-path.md`). `get_state` passes the file to Copilot as `orgGuide`. Keep it outside any repository, and cover:

- the flag tool: how to create a flag off, link to it, and turn it on for specific accounts only;
- the telemetry events for exposure and success, and how to add the variant;
- the results query, and where to run it;
- the experiment learnings template for the Discussion.

Without the file, Copilot looks for the paved path your repository documents, and asks you if it can't find one.

## Install and test in a repository

1. From this directory, run `./install.sh`. It copies the runtime to `~/.copilot/extensions/chemist/` with an activation manifest, so the canvas is listed without starting, and adds a short skill at `~/.copilot/skills/chemist/SKILL.md` that tells Copilot when to open Chemist. It respects `COPILOT_HOME`, and you can rerun it to update.
2. Make sure `gh auth status` succeeds for the repository's host.
3. Open a Copilot session in a test repository and say something like: “I want to try two versions of the settings save bar in production. Here's today's version and both options,” with the screenshots attached.
4. Review the brief and the build plan in the canvas, approve the plan, and watch the PRs and flags move. Copilot stops at each of your calls.

The canvas returns the full playbook ([skills/chemist/SKILL.md](skills/chemist/SKILL.md)) with `get_state`, so the installed skill stays short. Each panel is served on a temporary loopback port. An experiment, its screenshots and the appearance preference live in the session's `files/chemist/` directory. Use the same experiment name to reopen it in that session.

## Development

Run the offline suite with a recent Node.js release:

```sh
node --test
```

`manifest.json` declares the canvas and its actions, and `extension.mjs` adds the handlers. `lab.mjs` owns decisions, persistence and both modes. `live.mjs` maps GitHub status, reads `gh`, and computes the 95% interval and the stopping rule. `preparation.mjs` and `engine.mjs` run the demo's build, assignment and synthetic visits. `server.mjs` serves the panel and sends it updates.
