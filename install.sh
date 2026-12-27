#!/usr/bin/env bash
# User-level installer for a macOS-style Quick Settings (Control Center) on
# Ubuntu 26.04 + GNOME Shell 50.1 (Wayland).
#
# Installs:
#   - macos-control-center@local  (from source/ -> ~/.local/share/gnome-shell/extensions/)
#   - MacQS shell theme           (from source/ -> ~/.local/share/themes/)
#   - blur-my-shell + user-theme  (pinned EGO releases, SHA-256 verified)
#   - dconf keys from config/dconf-profile.json (enabled-extensions merged)
#
# Never runs sudo. Never logs out / reboots / locks / suspends / restarts GNOME Shell.
# Works on a freshly installed OS (nothing to back up) and is idempotent.
set -Eeuo pipefail

ROOT="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HELPER="$ROOT/tools/helper.py"
PROFILE="$ROOT/config/dconf-profile.json"
MANIFEST="$ROOT/config/thirdparty.json"
SRC_DIR="$ROOT/source"

STATE_BASE="${XDG_STATE_HOME:-$HOME/.local/state}/quick-settings-installer"
BACKUP_DIR="$STATE_BASE/backup"
LOG_DIR="$STATE_BASE/logs"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/quick-settings-installer"

DRY_RUN=0
usage() {
    cat <<'EOF'
Usage: ./install.sh [--dry-run] [--help]

User-level installer for the macOS-style Quick Settings on Ubuntu 26.04 +
GNOME Shell 50.1 (fresh install or existing desktop).

Options:
  --dry-run   Show/log every planned action; change no files or dconf.
  -h, --help  Show this help.

No sudo is executed. After install completes, log out and log back in manually
(GNOME Shell 50.1 Wayland caches ESM modules; disable/enable is not enough).
There is NO prerequisite step for the core feature: everything is user-level.
Optional system packages are listed in config/bootstrap.json and installed by
system/install-deps.sh only if you choose to run it.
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

if [ "$(id -u)" -eq 0 ]; then
    echo "ERROR: do not run install.sh as root or with sudo; run it as the desktop user." >&2
    exit 1
fi

if [ -n "${XDG_DATA_HOME:-}" ] && [ "${XDG_DATA_HOME%/}" != "$HOME/.local/share" ]; then
    echo "ERROR: custom XDG_DATA_HOME (${XDG_DATA_HOME}) is unsupported; expected ~/.local/share." >&2
    exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/install-$STAMP-$$.log"
: > "$LOG_FILE"

log() {
    local line
    line="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
    printf '%s\n' "$line"
    printf '%s\n' "$line" >> "$LOG_FILE"
}
die() { log "ERROR: $*"; exit 1; }
trap 'rc=$?; log "FAILED (exit $rc) at line $LINENO: $BASH_COMMAND"' ERR

log "quick-settings-installer"
log "Repo: $ROOT"
log "Log file: $LOG_FILE"
log "Mode: $([ "$DRY_RUN" -eq 1 ] && echo 'DRY-RUN (no changes)' || echo 'APPLY')"
log "Sudo commands executed by installer: none"

# ---- prerequisites (checked only; nothing is installed) ---------------------
for cmd in python3 dconf glib-compile-schemas unzip; do
    command -v "$cmd" >/dev/null 2>&1 || die "missing command: $cmd"
done

for f in \
    "$HELPER" "$PROFILE" "$MANIFEST" \
    "$SRC_DIR/macos-control-center@local/extension.js" \
    "$SRC_DIR/macos-control-center@local/stylesheet.css" \
    "$SRC_DIR/macos-control-center@local/metadata.json" \
    "$SRC_DIR/MacQS/gnome-shell/gnome-shell.css"; do
    [ -f "$f" ] || die "required repo file missing: $f"
done

# ---- collect install targets -------------------------------------------------
THIRDPARTY_TARGETS=()
while IFS= read -r rel; do
    [ -n "$rel" ] && THIRDPARTY_TARGETS+=("$rel")
done < <(python3 "$HELPER" targets --manifest "$MANIFEST")

LOCAL_TARGETS=(
    ".local/share/gnome-shell/extensions/macos-control-center@local"
    ".local/share/themes/MacQS"
)
ALL_TARGETS=("${LOCAL_TARGETS[@]}" "${THIRDPARTY_TARGETS[@]}")
log "Managed install targets (${#ALL_TARGETS[@]}):"
for rel in "${ALL_TARGETS[@]}"; do log "  ~/$rel"; done

# ---- step 1: baseline snapshot (dconf values + target presence) --------------
log "== Step 1: Baseline snapshot =="
if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] would snapshot pre-install dconf values and target presence into $BACKUP_DIR"
    python3 "$HELPER" dconf-backup --profile "$PROFILE" --backup-dir "$BACKUP_DIR" --log-file "$LOG_FILE"
    if [ ! -f "$BACKUP_DIR/targets.tsv" ]; then
        log "[dry-run] would record target presence (all absent on a fresh OS)"
    fi
else
    if [ -f "$BACKUP_DIR/complete" ]; then
        log "Baseline already captured: $BACKUP_DIR (pre-install state reused)"
    else
        rm -rf "$BACKUP_DIR"
        mkdir -p "$BACKUP_DIR"
        : > "$BACKUP_DIR/targets.tsv"
        python3 "$HELPER" dconf-backup --profile "$PROFILE" --backup-dir "$BACKUP_DIR" --log-file "$LOG_FILE"
        for rel in "${ALL_TARGETS[@]}"; do
            if [ -e "$HOME/$rel" ] || [ -L "$HOME/$rel" ]; then
                printf '1\t%s\n' "$rel" >> "$BACKUP_DIR/targets.tsv"
                log "Noted pre-existing target: ~/$rel (will not be deleted by uninstall)"
            else
                printf '0\t%s\n' "$rel" >> "$BACKUP_DIR/targets.tsv"
                log "Noted absence before install: ~/$rel"
            fi
        done
        touch "$BACKUP_DIR/complete"
        log "Baseline snapshot complete: $BACKUP_DIR/complete"
    fi
fi

# ---- step 2: local source trees ---------------------------------------------
install_local_tree() {
    local rel="$1" src="$2" dst="$HOME/$1"
    [ -d "$src" ] || die "local source directory missing: $src"
    if [ "$DRY_RUN" -eq 1 ]; then
        log "[dry-run] would install $src -> ~/$rel (skip if identical)"
        return 0
    fi
    if [ -d "$dst" ] && diff -qr "$src" "$dst" >/dev/null 2>&1; then
        log "Unchanged: ~/$rel"
    else
        log "Install local source: ~/$rel"
        rm -rf "$dst"
        mkdir -p "$(dirname -- "$dst")"
        cp -a "$src" "$dst"
        log "Installed local source: ~/$rel"
    fi
}
log "== Step 2: Local Control Center extension + MacQS theme =="
install_local_tree ".local/share/gnome-shell/extensions/macos-control-center@local" "$SRC_DIR/macos-control-center@local"
install_local_tree ".local/share/themes/MacQS" "$SRC_DIR/MacQS"

# ---- step 3: third-party archives (pinned URL + SHA-256) ---------------------
log "== Step 3: Third-party artifacts (pinned URL + SHA-256) =="
install_thirdparty() {
    local id="$1" to="$2" staging
    if [ "$DRY_RUN" -eq 1 ]; then
        log "[dry-run] would download/verify/extract $id and install to ~/$to (skip if identical)"
        return 0
    fi
    # helper logs to stderr; stdout carries only the staging directory path
    staging="$(python3 "$HELPER" prepare --manifest "$MANIFEST" --id "$id" \
        --cache-dir "$CACHE_DIR" --log-file "$LOG_FILE" 2>&1 | tee -a "$LOG_FILE" | tail -n 1)"
    if [ -d "$HOME/$to" ] && diff -qr "$staging" "$HOME/$to" >/dev/null 2>&1; then
        log "Unchanged: ~/$to"
    else
        log "Install third-party artifact: ~/$to"
        rm -rf "$HOME/$to"
        mkdir -p "$(dirname -- "$HOME/$to")"
        cp -a "$staging" "$HOME/$to"
        log "Installed: ~/$to"
    fi
    rm -rf "$staging"
}
install_thirdparty "blur-my-shell" ".local/share/gnome-shell/extensions/blur-my-shell@aunetx"
install_thirdparty "user-theme" ".local/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com"

# ---- step 4: compile GSettings schemas where needed -------------------------
log "== Step 4: Compile extension GSettings schemas =="
for rel in "${ALL_TARGETS[@]}"; do
    case "$rel" in
        .local/share/gnome-shell/extensions/*)
            dir="$HOME/$rel/schemas"
            [ -d "$dir" ] || continue
            [ -n "$(find "$dir" -maxdepth 1 -name '*.gschema.xml' -print -quit)" ] || continue
            compiled="$dir/gschemas.compiled"
            if [ -f "$compiled" ] && \
               [ -z "$(find "$dir" -maxdepth 1 -name '*.gschema.xml' -newer "$compiled" -print -quit)" ]; then
                log "Schemas up to date: ~/$rel/schemas"
            elif [ "$DRY_RUN" -eq 1 ]; then
                log "[dry-run] would run glib-compile-schemas ~/$rel/schemas"
            else
                glib-compile-schemas "$dir"
                log "Compiled schemas: ~/$rel/schemas"
            fi
            ;;
    esac
done

# ---- step 5: apply dconf profile ---------------------------------------------
log "== Step 5: Apply dconf profile =="
APPLY_ARGS=(dconf-apply --profile "$PROFILE" --log-file "$LOG_FILE")
[ "$DRY_RUN" -eq 1 ] && APPLY_ARGS+=(--dry-run)
python3 "$HELPER" "${APPLY_ARGS[@]}"

log "======================================================================"
if [ "$DRY_RUN" -eq 1 ]; then
    log "DRY-RUN complete: no files or dconf settings were changed."
    log "Log file: $LOG_FILE"
    exit 0
fi
log "Install complete."
log "Log file: $LOG_FILE"
log "Restore point: $BACKUP_DIR (undone by ./uninstall.sh)"
log "NEXT STEP (manual): log out and log back in to load the new ESM JS/CSS."
log "This script did NOT log out, reboot, lock, suspend, or restart GNOME Shell."
log "======================================================================"
