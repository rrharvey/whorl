#!/usr/bin/env bash
# Prepares ~/.claude after a dev container rebuild.
#
# ~/.claude is a named Docker volume (see devcontainer.json), so it outlives the
# container. A brand-new volume starts out empty and root-owned. This script
# fixes the ownership and seeds the two tracked config files.

set -euo pipefail

SEED_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/claude"
CLAUDE_DIR="$HOME/.claude"

[ -d "$CLAUDE_DIR" ] || sudo mkdir -p "$CLAUDE_DIR"

# Docker creates a fresh volume owned by root, so the node user cannot write it.
[ -w "$CLAUDE_DIR" ] || sudo chown "$(id -u):$(id -g)" "$CLAUDE_DIR"

# Seed the tracked files whenever the volume has no copy. This is what makes a
# fresh machine, or a deleted volume, come back with the right status line.
[ -f "$CLAUDE_DIR/settings.json" ] || cp "$SEED_DIR/settings.json" "$CLAUDE_DIR/settings.json"
[ -f "$CLAUDE_DIR/statusline-command.sh" ] || cp "$SEED_DIR/statusline-command.sh" "$CLAUDE_DIR/statusline-command.sh"
chmod +x "$CLAUDE_DIR/statusline-command.sh"
