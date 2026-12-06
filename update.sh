#!/usr/bin/env bash
# Regenerates trending.json from Netflix's latest weekly Top 10 and pushes it when it changed.
set -euo pipefail
cd "$(dirname "$0")"

git pull --ff-only --quiet
node update.mjs

if git diff --quiet -- trending.json && git ls-files --error-unmatch trending.json >/dev/null 2>&1; then
  echo "trending.json is unchanged; nothing to push."
  exit 0
fi

week=$(node -e 'console.log(require("./trending.json").week)')
git add trending.json
git commit --quiet -m "Update trending for the week of $week"
git push --quiet
echo "Pushed trending.json for the week of $week."
