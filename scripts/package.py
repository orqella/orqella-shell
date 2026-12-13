#!/usr/bin/env python3
"""Build a deterministic, signed shell bundle.

Layout of `dist/orqella-shell-<version>.tar.gz`:

    manifest.json
    web/index.html
    web/app.js
    web/js/*.js
    web/*.css
    web/themes/*.css
    web/logo.png

`tree_sha256` covers `web/` using the same algorithm as the daemon's
`orqella::modules::signing::digest_tree`, so the daemon can verify a bundle
without trusting the archive metadata.
"""

from __future__ import annotations

import hashlib
import json
import os
import stat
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
    "module.css",
    "logo.png",
    "styles.css",
    "theme.css",
]
RUNTIME_DIRS = ["js", "themes"]

API_MIN = "1.1"
API_MAX = "1.1"


def version() -> str:
    package = json.loads((ROOT / "package.json").read_text())
    return str(package["version"])


def runtime_files() -> list[Path]:
    files: list[Path] = []
    for name in RUNTIME_FILES:
        path = ROOT / name
        if not path.is_file():
            raise SystemExit(f"missing runtime file: {name}")
        files.append(path)
    for name in RUNTIME_DIRS:
        base = ROOT / name
        for path in sorted(base.rglob("*")):
            if path.is_symlink() or path.is_file():
                files.append(path)
    return files


def relative(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def tree_digest(files: list[Path]) -> str:
    """Mirror `orqella::modules::signing::digest_tree` over the web tree."""
    entries = sorted((relative(path), path) for path in files)
    digest = hashlib.sha256()
    for rel, path in entries:
        rel_bytes = rel.encode()
        digest.update(struct.pack("<Q", len(rel_bytes)))
        digest.update(rel_bytes)
        meta = os.lstat(path)
        if stat.S_ISLNK(meta.st_mode):
            target = os.readlink(path).encode()
            digest.update(b"L")
            digest.update(struct.pack("<Q", len(target)))
            digest.update(target)
            continue
        data = path.read_bytes()
        digest.update(b"F")
        digest.update(bytes([1 if meta.st_mode & 0o111 else 0]))
        digest.update(struct.pack("<Q", len(data)))
        digest.update(data)
    return digest.hexdigest()


def manifest(files: list[Path]) -> dict:
    built = os.environ.get("SOURCE_DATE_EPOCH")
    if built:
        stamp = datetime.fromtimestamp(int(built), tz=timezone.utc)
    else:
        stamp = datetime.now(tz=timezone.utc)
    return {
        "schema": 1,
        "version": version(),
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
            mode = 0o755 if os.stat(file).st_mode & 0o111 else 0o644
            add_bytes(archive, f"web/{relative(file)}", data, mode)
    with path.open("wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as compressed:
            compressed.write(buffer.getvalue())


def main() -> int:
    DIST.mkdir(exist_ok=True)
    files = runtime_files()
    payload = manifest(files)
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
    (DIST / "ORQELLA_SHELL_UPDATE.json").write_bytes(manifest_bytes)

    print(f"version     {version_tag}")
    print(f"tree        {payload['tree_sha256']}")
    print(f"archive     {archive}")
    print(f"sha256      {checksum}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
