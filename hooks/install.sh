#!/usr/bin/env bash
# Install SCL git hooks into a repository
# Usage: ./install.sh /path/to/your/repo
#
# This creates symlinks so hooks stay up-to-date with the SCL repo.

set -e

HOOKS_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_REPO="${1:-.}"

if [ ! -d "$TARGET_REPO/.git" ]; then
  echo "Error: $TARGET_REPO is not a git repository"
  exit 1
fi

GIT_HOOKS_DIR="$TARGET_REPO/.git/hooks"

echo "Installing SCL hooks into $TARGET_REPO..."

for hook in post-commit prepare-commit-msg; do
  if [ -f "$GIT_HOOKS_DIR/$hook" ] && [ ! -L "$GIT_HOOKS_DIR/$hook" ]; then
    echo "  Backing up existing $hook to $hook.bak"
    mv "$GIT_HOOKS_DIR/$hook" "$GIT_HOOKS_DIR/$hook.bak"
  fi

  ln -sf "$HOOKS_DIR/$hook" "$GIT_HOOKS_DIR/$hook"
  echo "  Installed $hook"
done

echo ""
echo "Done. SCL hooks installed."
echo "Set SCL_URL to override server address (default: http://127.0.0.1:3100)"
echo "Set SCL_AUTHOR to override author name (default: git config user.name)"
echo "Set SCL_CAPTURE_MODE=all to capture every commit, smart to capture only higher-signal commits, or off to disable post-commit capture"
