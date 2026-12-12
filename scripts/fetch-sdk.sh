#!/usr/bin/env bash
# Fetch the daemon-owned sdk.js for local shell tests.
#
# The shell repository does not own sdk.js: the daemon injects it into module
# documents as a compatibility anchor. Shell tests need it locally. The ref
# defaults to main; set ORQELLA_CORE_REF or add a core.ref file to pin one.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ref_file="$root/core.ref"
ref="${ORQELLA_CORE_REF:-}"
if [[ -z "$ref" && -f "$ref_file" ]]; then
  ref="$(tr -d '[:space:]' < "$ref_file")"
fi
ref="${ref:-main}"

target="$root/sdk.js"
if [[ -f "$target" && "${1:-}" != "--force" ]]; then
  echo "sdk.js already present (use --force to refresh)"
  exit 0
fi

url="https://raw.githubusercontent.com/orqella/orqella/$ref/src/assets/sdk.js"
echo "fetching $url"
curl -fsSL "$url" -o "$target"
