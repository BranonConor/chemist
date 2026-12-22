#!/bin/sh
# Installs Chemist for every Copilot session on this machine: the canvas as a user
# extension and a short skill that tells Copilot when to open it. Safe to rerun.
set -eu

source_dir=$(cd "$(dirname "$0")" && pwd)
copilot_home=${COPILOT_HOME:-"$HOME/.copilot"}
extension_dir="$copilot_home/extensions/chemist"
skill_dir="$copilot_home/skills/chemist"

runtime="extension.mjs manifest.json lab.mjs live.mjs preparation.mjs engine.mjs server.mjs
  index.html app.js run-plan.js appearance.js style.css
  figure.svg figure-reverse.svg figure-icon.svg figure-icon.png molecule.svg wave.svg idle.svg ring.svg
  skills/chemist/SKILL.md"

place() {
  if [ -f "$2" ] && cmp -s "$1" "$2"; then
    echo "  unchanged  $2"
  else
    mkdir -p "$(dirname "$2")"
    cp "$1" "$2.tmp.$$"
    mv "$2.tmp.$$" "$2"
    echo "  installed  $2"
  fi
}

echo "Chemist → $extension_dir"
for file in $runtime; do
  place "$source_dir/$file" "$extension_dir/$file"
done
# The activation manifest lets Copilot list the canvas without starting it.
place "$source_dir/manifest.json" "$extension_dir/extension.json"

echo "Skill → $skill_dir"
place "$source_dir/install/skill/SKILL.md" "$skill_dir/SKILL.md"

echo "Done. Reload extensions or start a new session, then ask Copilot to run a UI experiment."
