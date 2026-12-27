#!/usr/bin/env bash
# Undo install.sh: restore pre-install dconf values and remove the extension
# and theme directories that install.sh newly created. Never runs sudo, never
# logs out / reboots / restarts GNOME Shell.
set -Eeuo pipefail

ROOT="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HELPER="$ROOT/tools/helper.py"
STATE_BASE="${XDG_STATE_HOME:-$HOME/.local/state}/quick-settings-installer"
BACKUP_DIR="$STATE_BASE/backup"
LOG_DIR="$STATE_BASE/logs"

DRY_RUN=0
usage() {
    cat <<'EOF'
Usage: ./uninstall.sh [--dry-run] [--help]

Restores the snapshot saved by install.sh in
~/.local/state/quick-settings-installer/backup:
  - dconf keys in config/dconf-profile.json return to their pre-install values
  - extension/theme directories newly created by install.sh are removed;
    directories that already existed before install.sh are left intact

Options:
  --dry-run   Show/log planned actions without changing anything.
  -h, --help  Show this help.
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

[ "$(id -u)" -eq 0 ] && { echo "ERROR: do not run uninstall.sh as root or with sudo." >&2; exit 1; }

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/uninstall-$STAMP-$$.log"
: > "$LOG_FILE"
log() { local line; line="[$(date '+%Y-%m-%d %H:%M:%S')] $*"; printf '%s\n' "$line"; printf '%s\n' "$line" >> "$LOG_FILE"; }
die() { log "ERROR: $*"; exit 1; }
trap 'rc=$?; log "FAILED (exit $rc) at line $LINENO: $BASH_COMMAND"' ERR

[ -f "$BACKUP_DIR/complete" ] || die "no install snapshot found in $BACKUP_DIR; nothing to undo"

log "quick-settings-installer uninstall"
log "Log file: $LOG_FILE"
log "Mode: $([ "$DRY_RUN" -eq 1 ] && echo 'DRY-RUN' || echo 'APPLY')"

RESTORE_ARGS=(restore --profile "$ROOT/config/dconf-profile.json" --backup-dir "$BACKUP_DIR" --log-file "$LOG_FILE")
[ "$DRY_RUN" -eq 1 ] && RESTORE_ARGS+=(--dry-run)
python3 "$HELPER" "${RESTORE_ARGS[@]}"

if [ "$DRY_RUN" -eq 0 ]; then
    rm -rf "$BACKUP_DIR"
    log "Removed snapshot $BACKUP_DIR (baseline consumed)"
fi
log "Uninstall complete. Log out and log back in manually to restore the stock Quick Settings."
