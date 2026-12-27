#!/usr/bin/env bash
# OPTIONAL system dependency installer (the only script here that uses sudo).
# Reads config/bootstrap.json and installs the optional apt packages.
# Nothing in the core Quick Settings feature needs these on a stock Ubuntu
# Desktop install; they are listed for completeness / minimal installs.
set -Eeuo pipefail

ROOT="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/config/bootstrap.json"
DRY_RUN=0

usage() {
    cat <<'EOF'
Usage: ./system/install-deps.sh [--dry-run] [--help]

Installs optional apt packages from config/bootstrap.json (uses sudo).
Not required for the core Quick Settings feature on a stock Ubuntu Desktop.

Options:
  --dry-run   Print the apt command without running it.
  -h, --help  Show this help.
EOF
}

for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "ERROR: unknown argument: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

[ "$(id -u)" -eq 0 ] && { echo "ERROR: run as the desktop user; the script calls sudo itself." >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "ERROR: python3 is required." >&2; exit 1; }
[ -f "$MANIFEST" ] || { echo "ERROR: missing manifest: $MANIFEST" >&2; exit 1; }

mapfile -t PKGS < <(python3 - "$MANIFEST" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
for p in d.get("apt_packages", []):
    print(p["name"])
PY
)
[ "${#PKGS[@]}" -gt 0 ] || { echo "ERROR: manifest has no apt_packages." >&2; exit 1; }

MISSING=()
for pkg in "${PKGS[@]}"; do
    dpkg-query -W -f='${Status}\n' "$pkg" 2>/dev/null | grep -qx 'install ok installed' || MISSING+=("$pkg")
done

if [ "${#MISSING[@]}" -eq 0 ]; then
    echo "All optional packages are already installed."
    exit 0
fi

echo "Packages to install: ${MISSING[*]}"
if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] sudo apt-get update && sudo apt-get install -y ${MISSING[*]}"
    exit 0
fi
sudo apt-get update
sudo apt-get install -y "${MISSING[@]}"
echo "Optional system packages installed. Now run ./install.sh (user-level)."
