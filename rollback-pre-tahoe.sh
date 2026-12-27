#!/usr/bin/env bash
# Rollback the live machine to the PRE-TAHOE (macOS Sequoia-style 4x5) extension
# look. The snapshot was saved by hand before testing the Tahoe redesign:
#   ~/.local/state/quick-settings-installer/rollback-pre-tahoe/
#     extensions/extension.js, stylesheet.css, metadata.json, icons/  (git tag v1.0-pre-tahoe)
#     extensions/blur-my-shell@aunetx/, user-theme@..., themes/MacQS/  (as they were before)
#     enabled-extensions.txt
#
# Usage: ./rollback-pre-tahoe.sh [--dry-run]
# Never runs sudo, never logs out/reboots/restarts GNOME Shell.
set -Eeuo pipefail

RB="${XDG_STATE_HOME:-$HOME/.local/state}/quick-settings-installer/rollback-pre-tahoe"
EXT_LIVE="$HOME/.local/share/gnome-shell/extensions/macos-control-center@local"
DRY_RUN=0

[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

if [ "$(id -u)" -eq 0 ]; then
    echo "ERROR: do not run as root." >&2
    exit 1
fi

[ -d "$RB" ] || { echo "ERROR: rollback snapshot missing: $RB" >&2; exit 1; }
[ -f "$RB/extensions/extension.js" ] || { echo "ERROR: snapshot incomplete" >&2; exit 1; }

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

log "Rollback target: pre-Tahoe extension from git tag v1.0-pre-tahoe"
log "Snapshot: $RB"

if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] would replace ~/.local/share/gnome-shell/extensions/macos-control-center@local with pre-Tahoe files"
    log "[dry-run] would restore blur-my-shell@aunetx, user-theme, MacQS theme from snapshot"
    exit 0
fi

# 1. Replace the live control-center extension with the pre-Tahoe snapshot.
rm -rf "$EXT_LIVE"
mkdir -p "$EXT_LIVE"
cp -a "$RB/extensions/extension.js" "$EXT_LIVE/extension.js"
cp -a "$RB/extensions/stylesheet.css" "$EXT_LIVE/stylesheet.css"
cp -a "$RB/extensions/metadata.json" "$EXT_LIVE/metadata.json"
mkdir -p "$EXT_LIVE/icons"
cp -a "$RB/extensions/icons/." "$EXT_LIVE/icons/"
log "Restored pre-Tahoe macos-control-center@local ($(wc -l < "$EXT_LIVE/extension.js") lines extension.js, $(ls "$EXT_LIVE/icons" | wc -l) icons)"

# 2. Restore the supporting trees exactly as snapshotted before the install.
for name in blur-my-shell@aunetx user-theme@gnome-shell-extensions.gcampax.github.com; do
    dst="$HOME/.local/share/gnome-shell/extensions/$name"
    rm -rf "$dst"
    cp -a "$RB/extensions/$name" "$dst"
    log "Restored $name"
done
rm -rf "$HOME/.local/share/themes/MacQS"
cp -a "$RB/themes/MacQS" "$HOME/.local/share/themes/MacQS"
log "Restored theme MacQS"

# 3. Restore enabled-extensions exactly as snapshotted.
if [ -f "$RB/enabled-extensions.txt" ]; then
    val="$(cat "$RB/enabled-extensions.txt")"
    [ -n "$val" ] && dconf write /org/gnome/shell/enabled-extensions "$val" && log "Restored enabled-extensions"
fi

log "Rollback complete. Log out and log back in manually to reload the pre-Tahoe ESM/CSS."
