#!/usr/bin/env python3
"""Build a deterministic, signed shell bundle.

Layout of `dist/orqella-shell-<version>.tar.gz`:

    manifest.json
    web/index.html
    web/app.js
    web/js/*.js
    web/*.css

`tree_sha256` covers the sorted static files with normalized modes, as in
`orqella::shells::package::digest`.
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import sys
import tarfile
import gzip
import io
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

RUNTIME_FILES = [
    "index.html",
    "app.js",
    "ecosystem.css",
    "styles.css",
]
RUNTIME_DIRS = ["js"]

API_MIN = "1.1"
API_MAX = "1.1"


def version() -> str:
    package = json.loads((ROOT / "package.json").read_text())
    return str(package["version"])


def runtime_files() -> list[Path]:
    kit = json.loads((ROOT / "kit.lock.json").read_text())
    for name, expected in kit["files"].items():
        if hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != expected:
            raise SystemExit(f"Shell Kit {kit['version']} checksum mismatch: {name}")
    files: list[Path] = []
    for name in RUNTIME_FILES:
        path = ROOT / name
        if not path.is_file():
            raise SystemExit(f"missing runtime file: {name}")
        files.append(path)
    for name in RUNTIME_DIRS:
        base = ROOT / name
        for path in sorted(base.rglob("*")):
            if path.is_symlink():
                raise SystemExit(f"symlink in runtime: {path}")
            if path.is_file():
                files.append(path)
    if any(path.is_symlink() for path in files):
        raise SystemExit("static files must not be symlinks")
    return sorted(files, key=relative)


def relative(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def tree_digest(files: list[Path]) -> str:
    """Match the schema 2 static tree, including non-executable mode."""
    entries = sorted((relative(path), path) for path in files)
    digest = hashlib.sha256()
    for rel, path in entries:
        rel_bytes = rel.encode()
        digest.update(struct.pack("<Q", len(rel_bytes)))
        digest.update(rel_bytes)
        data = path.read_bytes()
        digest.update(b"F\0")
        digest.update(struct.pack("<Q", len(data)))
        digest.update(data)
    return digest.hexdigest()


def manifest(files: list[Path]) -> dict:
    stamp = datetime.fromtimestamp(int(os.environ.get("SOURCE_DATE_EPOCH", "0")), tz=timezone.utc)
    build = {"builder": "orqella-shell/scripts/package.py",
             "kit": json.loads((ROOT / "kit.lock.json").read_text())["version"]}
    if revision := os.environ.get("SOURCE_REVISION"):
        if len(revision) not in (40, 64) or any(c not in "0123456789abcdef" for c in revision):
            raise SystemExit("SOURCE_REVISION must be a full lowercase commit hash")
        build["revision"] = revision
    return {
        "schema": 2,
        "entry": "index.html",
        "product": json.loads((ROOT / "package.json").read_text())["orqella"],
        "assets": [
            {"path": relative(path), "size": path.stat().st_size,
             "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
            for path in files
        ],
        "version": version(),
        "build": build,
        "api_min": API_MIN,
        "api_max": API_MAX,
        "built_at": stamp.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "tree_sha256": tree_digest(files),
    }


def add_bytes(archive: tarfile.TarFile, name: str, data: bytes, mode: int = 0o644) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = mode
    info.mtime = 0
    info.uid = 0
    info.gid = 0
    info.uname = ""
    info.gname = ""
    archive.addfile(info, io.BytesIO(data))


def write_archive(path: Path, files: list[Path], manifest_bytes: bytes) -> None:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        add_bytes(archive, "manifest.json", manifest_bytes)
        for file in files:
            data = file.read_bytes()
            add_bytes(archive, f"web/{relative(file)}", data)
    with path.open("wb") as raw:
        # The archive digest is reviewed across builders. Python's default
        # compression level varies; keep the level used for release builds.
        with gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=9, mtime=0) as compressed:
            compressed.write(buffer.getvalue())


def main() -> int:
    DIST.mkdir(exist_ok=True)
    files = runtime_files()
    payload = manifest(files)
    if source := os.environ.get("ORQELLA_CONNECT_REPORT"):
        report = json.loads(Path(source).read_text())
        if report != {
            "suite": 1, "product_id": payload["product"]["id"], "version": payload["version"],
            "tree_sha256": payload["tree_sha256"], "status": "passed",
            "checks": ["startup", "tab-binding", "recovery", "reconnect"],
        } or type(report["suite"]) is not int:
            raise SystemExit("Run the Connect suite against this exact candidate before signing.")
        payload["connect_report"] = report
    manifest_bytes = (
        json.dumps(payload, indent=2, sort_keys=False) + "\n"
    ).encode()

    version_tag = payload["version"]
    archive = DIST / f"orqella-shell-{version_tag}.tar.gz"
    write_archive(archive, files, manifest_bytes)

    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    (DIST / f"{archive.name}.sha256").write_text(
        f"{checksum}  {archive.name}\n"
    )
    (DIST / "ORQELLA_SHELL_V2.json").write_bytes(manifest_bytes)
    for asset in payload["assets"]:
        print(f"{asset['sha256']}  {asset['size']:>8}  {asset['path']}")

    print(f"version     {version_tag}")
    print(f"tree        {payload['tree_sha256']}")
    print(f"archive     {archive}")
    print(f"sha256      {checksum}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
