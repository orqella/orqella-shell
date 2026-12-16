#!/usr/bin/env bash
# Fetch the daemon-owned sdk.js for local shell tests.
#
# The shell repository does not own sdk.js: the daemon injects it into module
# documents as a compatibility anchor. Use the same reviewed revision as CI.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
ref=$(node -p 'require("./tests/platform.json").core')
[[ $ref =~ ^[0-9a-f]{40}$ ]]
verify() {
  node -e 'const data = require("node:fs").readFileSync(process.argv[1]);
    const digest = require("node:crypto").createHash("sha256").update(data).digest("hex");
    if (digest !== require("./tests/platform.json").sdk_sha256) process.exit(1)' "$1" ||
    { echo "Wrong SDK; use --force to fetch $ref" >&2; exit 1; }
}

target="$root/sdk.js"
if [[ -f "$target" && "${1:-}" != "--force" ]]; then
  verify "$target"
  exit 0
fi

url="https://raw.githubusercontent.com/orqella/orqella/$ref/src/assets/sdk.js"
echo "fetching $url"
temp=$(mktemp "$root/.sdk.XXXXXXXX")
trap 'rm -f "$temp"' EXIT
curl -fsSL "$url" -o "$temp"
verify "$temp"
mv "$temp" "$target"
