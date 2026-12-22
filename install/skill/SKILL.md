---
name: chemist
description: Use when someone wants to run or plan a UI experiment, an A/B or A/B/C test, or ship a few versions of a UI to production and compare how people respond. Opens the Chemist canvas, which holds the brief, designs, build plan and PR progress.
---

# Run a UI experiment with Chemist

1. Open the `chemist` canvas with `{"experiment": "<slug>"}`. Derive the slug from the experiment's title in lowercase words joined by hyphens, such as `settings-save-bar`. Reuse an open panel for the same experiment.
2. Call `get_state` on it. Its `skill` field is the full playbook.
3. Follow that playbook for everything else: the brief, the screenshots and links, the build plan, approval and the PRs.
