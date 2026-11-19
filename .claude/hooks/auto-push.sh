#!/usr/bin/env bash
# Stop hook: after each Claude turn, commit any changes and push them to GitHub.
# Skips the commit if the changes look like they contain an API key.
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

if [ -n "$(git status --porcelain)" ]; then
  git add -A
  if git diff --cached | grep -qE '^\+.*(sk-ant-[a-z]{3}[0-9]{0,2}-[A-Za-z0-9_-]{20,}|sk_[a-f0-9]{32,}|(ELEVENLABS|ANTHROPIC)_API_KEY=[A-Za-z0-9_-]{20,})'; then
    git reset -q
    echo '{"systemMessage":"Auto-push skipped: the changes look like they contain an API key."}'
    exit 0
  fi
  git commit -q -m "Auto-update from Claude Code session" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" || exit 0
fi

# Push only when there are local commits GitHub doesn't have yet.
if [ -n "$(git log '@{u}..HEAD' --oneline 2>/dev/null)" ]; then
  if git push -q 2>/dev/null; then
    echo '{"systemMessage":"Changes pushed to GitHub."}'
  else
    echo '{"systemMessage":"Auto-push to GitHub failed; run git push to see why."}'
  fi
fi
exit 0
