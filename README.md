# Chemist

Chemist is a Copilot skill and interactive canvas for comparing two or three versions of a UI. Describe the experiment in chat, with screenshots or prototype links. Copilot does the work and updates the canvas as evidence arrives. **You approve each step before the next one starts.** A passing check, a merged PR or a deadline can make a step ready, but cannot approve it.

## What's real

**Start with `findings` for a rehearsal.** The bundled example compares the **Load more findings** button with a new label and a hint. Its builds, checks, participants, results, Discussion and cleanup PRs are simulated locally. Nothing is posted to GitHub.

**Every other experiment is live**, even in a test repository. The agent uses your available tools and permissions. Approving a build can create real disabled flags and PRs. Approving the follow-up to your decision authorizes a real GitHub Discussion in the repository you choose and cleanup PRs in the affected code repositories. You retain control of targeting, rollout, merges and flag retirement.

The canvas records progress and decisions, sends handoffs to Copilot and checks linked PRs with `gh pr view` while open. The agent, not the panel, makes external changes. If the agent lacks access, it reports the blocker rather than treating an unconfirmed write as success.

## The brief

Every experiment has a title, an experiment goal (the `hypothesis` field), a success metric, an audience, where the UI lives, and two or three variants. **A** is Control, always named **Current**: what's live today, so nothing is built for it. **B** and optionally **C** are Experimental. A variant is a name, a one-line description, an optional image and up to eight links: code references for A, design resources such as Figma, Storybook or a replica for B and C. The skill keeps the copy to short plain-language templates; **Edit details** is for tweaks and only enforces length limits. Once you approve a live plan, only the title and links can change, so the experiment still tests what you approved.

## Experiment method

The canvas shows the brief, **Experiment method**, then **Resources** with Designs and Results. The [experimentation skill](skills/chemist/SKILL.md) specifies what to show at the start of work, as results arrive, and when it's your turn.

1. **Build.** Approve the proposed PRs, disabled flags and stopping rule before work starts. Follow the current PR, flag links and GitHub status. When the changes have merged and the flags are ready, approve moving to Verify.
2. **Verify.** Review the flag and telemetry checks, then compare each shipped design with its reference. Choose **Looks right** or **Needs changes** for each. Approve Launch separately.
3. **Launch.** You set the audience and percentage in the flag tool. Copilot records what it observes. Confirm the rollout before monitoring begins.
4. **Monitor.** Results show rates, differences with 95% intervals, guardrails and the split. Copilot updates them on an agreed schedule or when you check in. When the stopping rule is met or you stop enrollment, approve moving to Conclude.
5. **Conclude.** Review the recommendation, results post and cleanup scope, and choose the Discussion repository and category. Then choose **Ship**, **Keep A** or **Iterate**, which also authorizes the post and cleanup PRs. Nothing is posted or opened before that choice, and Iterate never ships a variant.
6. **Cleanup.** Copilot publishes the results in the selected Discussion category and links the post in Chemist. It opens and tracks cleanup PRs for the decision you made. Review the work and sign off to finish.

## Your org's paved path

Chemist works with any flag tool and telemetry pipeline. Tell Copilot how yours work in `~/.copilot/chemist/paved-path.md` (or `$COPILOT_HOME/chemist/paved-path.md`). `get_state` passes the file to Copilot as `orgGuide`. Keep it outside any repository, and cover:

- the flag tool: how to create a flag off, link to it, and turn it on for specific accounts only;
- the telemetry events for exposure and success, and how to add the variant;
- the results query, and where to run it;
- the experiment learnings template for the Discussion.

Without the file, Copilot looks for the paved path your repository documents, and asks you if it can't find one.

## Install and test in a repository

1. From this directory, run `./install.sh`. It copies the runtime to `~/.copilot/extensions/chemist/` with an activation manifest, so the canvas is listed without starting, and adds a short skill at `~/.copilot/skills/chemist/SKILL.md` that tells Copilot when to open Chemist. It respects `COPILOT_HOME`, and you can rerun it to update.
2. Reload extensions or start a new session. Say “Open the Chemist findings rehearsal” to explore the checkpoints without external writes.
3. For a **live** run, make sure `gh auth status` succeeds for the repository's host and you have access to the flag tool and telemetry. Choose a results repository with Discussions enabled and a category appropriate for the audience.
4. In the code repository's session, describe the change, for example: “Compare two versions of the settings save bar. Here are today's version and the alternative. Post results to the Experiments category in my team's research repository.” Supply the actual owner/repository and screenshots. Review the proposal before approving any work.

The canvas returns the full playbook ([skills/chemist/SKILL.md](skills/chemist/SKILL.md)) with `get_state`, so the installed skill stays short. Each panel is served on a temporary loopback port. An experiment, its screenshots and the appearance preference live in the session's `files/chemist/` directory. Use the same experiment name to reopen it in that session.

## Development

Run the offline suite with a recent Node.js release:

```sh
node --test
```

`manifest.json` declares the canvas and its actions, and `extension.mjs` adds the handlers. `lab.mjs` owns decisions, persistence and both modes. `live.mjs` maps GitHub status, reads `gh`, and computes the 95% interval and the stopping rule. `preparation.mjs` and `engine.mjs` run the demo's build, assignment and synthetic visits. `server.mjs` serves the panel and sends it updates.
