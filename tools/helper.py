#!/usr/bin/env python3
"""Helper for the Quick Settings installer.

Subcommands:
  targets       Print the home-relative install targets from thirdparty.json.
  prepare       Download (if needed), SHA-256 verify, and extract one archive
                into a private staging directory; print "<staging_dir>".
  dconf-backup  Dump the pre-install values of keys in dconf-profile.json and
                record which install targets already exist.
  dconf-apply   Apply dconf-profile.json (enabled-extensions is merged, never
                replaced; personal keys are never written).
  restore       Restore the saved dconf snapshot and remove only the install
                targets that did not exist before install.sh ran.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

ALLOWED_TARGET_PREFIX = ".local/share/"
PERSONAL_KEY_PATTERNS = ("favorite-apps", "app-picker-layout", "history", "power-profile")
GENERATED_NAMES = {"gschemas.compiled"}


class Logger:
    def __init__(self, path=None):
        self.path = Path(path) if path else None

    def __call__(self, message):
        line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}"
        print(line, file=sys.stderr, flush=True)
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_target(rel):
    p = PurePosixPath(rel)
    if p.is_absolute() or ".." in p.parts or not str(p).startswith(ALLOWED_TARGET_PREFIX):
        raise RuntimeError(f"refusing unsafe install target: {rel}")
    return p


def dconf_user_file():
    """Return the user dconf database file that will be written."""
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return Path(base) / "dconf" / "user"


def dconf(args, input_bytes=None, must_write=False):
    if must_write and not Path(args[1]).exists():
        # The D-Bus writer silently falls back to the system DB (or memory) when
        # no user database exists; refuse instead of writing outside $HOME.
        raise RuntimeError(
            f"refusing to write {args[1]}: no user dconf database at {dconf_user_file()}")
    proc = subprocess.run(["dconf", *args], input=input_bytes,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(f"dconf {' '.join(args)} failed ({proc.returncode}): {err}")
    return proc.stdout


def dconf_read(key):
    return dconf(["read", key]).decode("utf-8", "replace").strip()


def dconf_write(key, value):
    dconf(["write", key, value], must_write=True)


def parse_string_array(text):
    if not text or text.strip() in ("@as []", "[]"):
        return []
    return [m.group(1) or m.group(2) for m in
            re.finditer(r"'((?:\\.|[^'\\])*)'|\"((?:\\.|[^\"\\])*)\"", text)]


def format_string_array(values):
    seen = []
    for v in values:
        if v not in seen:
            seen.append(v)
    if not seen:
        return "@as []"
    return "[" + ", ".join("'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"
                           for v in seen) + "]"


def cmd_targets(args):
    data = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    for art in data.get("artifacts", []):
        print(art["to"])


def cmd_prepare(args):
    data = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    art = next((a for a in data.get("artifacts", []) if a["id"] == args.id), None)
    if art is None:
        raise RuntimeError(f"unknown artifact id: {args.id}")
    log = Logger(args.log_file)
    cache_dir = Path(args.cache_dir).expanduser()
    cache_file = cache_dir / art["cache_name"]
    expected = art["sha256"]

    if cache_file.exists():
        actual = sha256_file(cache_file)
        if actual != expected:
            raise RuntimeError(
                f"{art['id']}: cached archive checksum mismatch ({actual} != {expected}); "
                f"delete {cache_file} and rerun to download again")
        log(f"Cache verified: {cache_file} sha256={expected}")
    else:
        cache_dir.mkdir(parents=True, exist_ok=True)
        part = cache_file.with_name(cache_file.name + ".part")
        part.unlink(missing_ok=True)
        log(f"Download {art['url']} -> {cache_file}")
        req = urllib.request.Request(art["url"], headers={"User-Agent": "quick-settings-installer/1"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(part, "wb") as out:
            shutil.copyfileobj(resp, out, length=1024 * 1024)
        actual = sha256_file(part)
        if actual != expected:
            part.unlink(missing_ok=True)
            raise RuntimeError(
                f"{art['id']}: downloaded archive checksum mismatch ({actual} != {expected}); aborting")
        part.replace(cache_file)
        log(f"Download verified: {cache_file} sha256={expected}")

    staging_root = Path(tempfile.mkdtemp(prefix=f"qs-{art['id']}-"))
    with zipfile.ZipFile(cache_file) as zf:
        for info in zf.infolist():
            name = info.filename
            if not name or name.startswith("/") or ".." in PurePosixPath(name).parts:
                raise RuntimeError(f"{art['id']}: unsafe zip member path {name!r}")
        zf.extractall(staging_root)
    # The staging directory is returned on the last stdout line; log lines go
    # to stderr when this subcommand is used with command substitution.
    print(staging_root, flush=True)


def _is_personal(key):
    low = key.lower()
    return any(pat in low for pat in PERSONAL_KEY_PATTERNS)


def cmd_dconf_backup(args):
    profile = json.loads(Path(args.profile).read_text(encoding="utf-8"))
    backup_dir = Path(args.backup_dir).expanduser()
    log = Logger(args.log_file)
    log(f"Snapshot pre-install dconf values into {backup_dir}")
    backup_dir.mkdir(parents=True, exist_ok=True)
    snapshot = {}
    for item in profile["keys"]:
        key = item["path"]
        if _is_personal(key):
            continue
        if item.get("kind") == "string-array-append":
            # Store the pre-install membership of the UUIDs we are about to add,
            # so restore() knows which of them the user already had enabled.
            current = parse_string_array(dconf_read(key))
            snapshot[key] = {
                "kind": "membership",
                "present": [v for v in item["value"] if v in current],
            }
        else:
            snapshot[key] = {"kind": "value", "value": dconf_read(key)}
    disabled_key = "/org/gnome/shell/disabled-extensions"
    disabled_uuids = profile.get("disabled_extensions_after_install", [])
    if disabled_uuids:
        current = parse_string_array(dconf_read(disabled_key))
        snapshot[disabled_key] = {
            "kind": "membership",
            "present": [u for u in disabled_uuids if u in current],
        }
    (backup_dir / "dconf-before.json").write_text(
        json.dumps(snapshot, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    log(f"Saved {len(snapshot)} key snapshots (contents not logged)")


def require_user_db(log, dry):
    db = dconf_user_file()
    if db.is_file():
        return
    if dry:
        log(f"WARN: no user dconf database at {db}; a real run would refuse to write")
        return
    raise RuntimeError(
        f"no user dconf database at {db}; refusing to write (would fall back to the system DB)")


def cmd_dconf_apply(args):
    profile = json.loads(Path(args.profile).read_text(encoding="utf-8"))
    log = Logger(args.log_file)
    dry = args.dry_run
    require_user_db(log, dry)
    if dry and not dconf_user_file().is_file():
        log("DRY-RUN: dconf database absent; would only read defaults")
        return
    for item in profile["keys"]:
        key = item["path"]
        if _is_personal(key):
            log(f"Skip personal key {key} (never written)")
            continue
        if item.get("kind") == "string-array-append":
            current = parse_string_array(dconf_read(key))
            desired = current + [v for v in item["value"] if v not in current]
            value = format_string_array(desired)
            if not desired:
                continue
            if dconf_read(key) == value:
                log(f"Unchanged {key}")
                continue
            if dry:
                log(f"[dry-run] would dconf write {key} = {value}")
            else:
                dconf_write(key, value)
                log(f"dconf write {key} (merged {len(item['value'])} UUIDs)")
            continue
        value = item["value"]
        if dconf_read(key) == value:
            log(f"Unchanged {key} = {value}")
            continue
        if dry:
            log(f"[dry-run] would dconf write {key} = {value}")
        else:
            dconf_write(key, value)
            log(f"dconf write {key} = {value}")

    disabled_uuids = profile.get("disabled_extensions_after_install", [])
    if disabled_uuids:
        key = "/org/gnome/shell/disabled-extensions"
        current = parse_string_array(dconf_read(key))
        if not current:
            # Fresh OS: the key is at its empty-array default. Leave it alone;
            # an explicit empty value would turn the default into a user value.
            log(f"Skip {key}: empty at default (nothing to disable)")
        else:
            desired = current + [u for u in disabled_uuids if u not in current]
            if desired != current:
                value = format_string_array(desired)
                if dry:
                    log(f"[dry-run] would dconf write {key} = {value}")
                else:
                    dconf_write(key, value)
                    log(f"dconf write {key} = {value}")
            else:
                log(f"Unchanged {key}")


def cmd_restore(args):
    log = Logger(args.log_file)
    backup_dir = Path(args.backup_dir).expanduser()
    dry = args.dry_run
    snapshot_file = backup_dir / "dconf-before.json"
    targets_file = backup_dir / "targets.tsv"
    if not snapshot_file.is_file() or not targets_file.is_file():
        raise RuntimeError(f"backup incomplete in {backup_dir}; run install.sh first")

    require_user_db(log, dry)
    if dry and not dconf_user_file().is_file():
        log("DRY-RUN: dconf database absent; nothing to restore")
        return
    profile = json.loads(Path(args.profile).read_text(encoding="utf-8"))
    managed = {"enabled": [], "disabled": []}
    for item in profile["keys"]:
        if item.get("kind") == "string-array-append":
            managed["enabled"].extend(item.get("value", []))
    managed["disabled"].extend(profile.get("disabled_extensions_after_install", []))
    managed_by_key = {
        "/org/gnome/shell/enabled-extensions": managed["enabled"],
        "/org/gnome/shell/disabled-extensions": managed["disabled"],
    }

    snapshot = json.loads(snapshot_file.read_text(encoding="utf-8"))
    for key, entry in snapshot.items():
        if _is_personal(key):
            continue
        if entry.get("kind") == "membership" and key not in managed_by_key:
            continue
        if entry.get("kind") == "membership":
            # Remove only the UUIDs install.sh added; keep whatever the user
            # enabled/disabled themselves before (or after) install.
            current = parse_string_array(dconf_read(key))
            managed_uuids = managed_by_key.get(key, [])
            present = entry.get("present", [])
            desired = [v for v in current if v not in managed_uuids or v in present]
            if not desired and not present:
                # Baseline was the default empty array: reset so no user value remains.
                if dconf_read(key) == "@as []":
                    log(f"Already at baseline: {key}")
                    continue
                if dry:
                    log(f"[dry-run] would dconf reset {key} (baseline was default empty)")
                else:
                    dconf(["reset", key], must_write=True)
                    log(f"Reset dconf {key} to default (baseline was empty)")
                continue
            if dconf_read(key) == format_string_array(desired):
                log(f"Already at baseline: {key}")
                continue
            if dry:
                log(f"[dry-run] would restore dconf {key} to pre-install membership")
            else:
                dconf_write(key, format_string_array(desired))
                log(f"Restored dconf {key} (managed UUIDs removed from pre-install set)")
            continue
        value = entry.get("value", "")
        current = dconf_read(key)
        if current == value:
            log(f"Already at baseline: {key}")
            continue
        if dry:
            log(f"[dry-run] would restore dconf {key} to pre-install value")
        else:
            if value == "":
                dconf(["reset", key])
            else:
                dconf_write(key, value)
            log(f"Restored dconf {key}")

    # targets.tsv lines: "1\t<rel>" if the target existed before install,
    # "0\t<rel>" if install.sh newly created it.
    for line in targets_file.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        existed, rel = line.split("\t", 1)
        validate_target(rel)
        dst = Path.home() / rel
        if existed == "0":
            if dry:
                log(f"[dry-run] would remove ~/{rel}")
            elif dst.exists() or dst.is_symlink():
                shutil.rmtree(dst, ignore_errors=True) if dst.is_dir() and not dst.is_symlink() else dst.unlink()
                log(f"Removed ~/{rel}")
        else:
            log(f"Keep pre-existing ~/{rel} (was present before install)")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("targets")
    p.add_argument("--manifest", required=True)
    p.set_defaults(func=cmd_targets)

    p = sub.add_parser("prepare")
    p.add_argument("--manifest", required=True)
    p.add_argument("--id", required=True)
    p.add_argument("--cache-dir", required=True)
    p.add_argument("--log-file")
    p.set_defaults(func=cmd_prepare)

    p = sub.add_parser("dconf-backup")
    p.add_argument("--profile", required=True)
    p.add_argument("--backup-dir", required=True)
    p.add_argument("--log-file")
    p.set_defaults(func=cmd_dconf_backup)

    p = sub.add_parser("dconf-apply")
    p.add_argument("--profile", required=True)
    p.add_argument("--log-file")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_dconf_apply)

    p = sub.add_parser("restore")
    p.add_argument("--profile", required=True)
    p.add_argument("--backup-dir", required=True)
    p.add_argument("--log-file")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_restore)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
