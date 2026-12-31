#!/usr/bin/env bash
# Inputs: directory containing release downloads, trusted key, new destination.
set -euo pipefail
downloads=$(realpath "$1")
key=$(realpath "$2")
[[ $(sed -n '2p' "$key") =~ ^U0[wxyz][A-Za-z0-9+/]{53}$ ]] || { echo "expected a Minisign 2 SLH-DSA key" >&2; exit 1; }
destination=$3
cd "$(dirname "$0")/.."
version=$(node -p 'require("./kit.lock.json").version')
expected=$(node -p 'require("./kit.lock.json").archive_sha256')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $expected =~ ^[a-f0-9]{64}$ ]]
archive="orqella-shell-kit-$version.tar.gz"
(
  cd "$downloads"
  test "$(minisign -VHQ -m "$archive.sha256" -x "$archive.sha256.minisig" -p "$key")" = "Orqella Shell Kit $version"
  printf '%s  %s\n' "$expected" "$archive" | cmp - "$archive.sha256"
  sha256sum "$archive" | cmp - "$archive.sha256"
)
mkdir "$destination"
tar -xzf "$downloads/$archive" -C "$destination" --no-same-owner
test "$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).version' "$destination/package.json")" = "$version"
for file in kit surfaces origins broker recording apps workspace admin destinations checkpoints recovery-store; do
  cmp "js/$file.js" "$destination/$file.js"
done
