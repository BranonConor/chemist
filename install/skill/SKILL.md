---
name: chemist
description: Use to plan, run or resume a UI experiment, A/B test or A/B/C test with Chemist. Also use for Chemist handoffs, experiment updates, results Discussions and cleanup PRs. The agent does the work and updates the canvas; a person approves each step.
---

# Run a UI experiment with Chemist

**Work one approved step at a time.** The canvas is where the person sees evidence and steers the experiment. Never treat readiness as approval.

1. Reuse the experiment's panel and original slug, even after a rename. For a new run open `chemist` with `{"experiment":"<slug>"}` (e.g. `settings-save-bar`). For a rehearsal use only `findings`. Every other slug is live, even in a test repository.
2. Call `get_state` first on every turn, including a `Chemist:` notification or scheduled check. Confirm the experiment and mode. Follow `skill` (the full playbook) and `orgGuide` (local conventions). In demo mode use only the simulation. Never create external resources for it.
3. Show work as it happens: publish the brief and designs, mark the current task, then update that same item with its result, link or blocker. Don't save updates for the end. Use the latest revision and reconcile stale state before continuing.
4. At each checkpoint, tell the person what is ready and what their approval will do. **Stop.** Resume only the step they explicitly authorize. A report, notification, timer or passing check is not permission. Never change targeting, rollout or merge on their behalf.
5. Only after the person approves the outcome and the stated follow-up, publish the results in their chosen GitHub Discussions destination and open the cleanup PRs. Link the actual results in Chemist. Check for existing work before retrying. Stop for final sign-off.
