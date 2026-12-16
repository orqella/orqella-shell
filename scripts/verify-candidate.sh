#!/usr/bin/env bash
# Recheck the read-only job's output, including the detached manifest that
# the signing job will publish. Do not regenerate anything from the checkout.
set -euo pipefail
tag=$1
commit=$2
expected=$3
[[ $tag =~ ^shell-v[0-9]+\.[0-9]+\.[0-9]+$ && $expected =~ ^[0-9a-f]{64}$ ]]
test "$(git rev-parse HEAD)" = "$commit"
test "shell-v$(jq -er .version package.json)" = "$tag"
cd dist
archive="orqella-shell-${tag#shell-v}.tar.gz"
manifest=ORQELLA_SHELL_V2.json
printf '%s  %s\n' "$expected" "$archive" | cmp - "$archive.sha256"
sha256sum "$archive" | cmp - "$archive.sha256"
tar -xOzf "$archive" manifest.json | cmp - "$manifest"
jq -e --arg revision "$commit" --arg version "${tag#shell-v}" '
  .schema == 2 and .product.id == "io.orqella.shell" and
  .version == $version and .build.revision == $revision
' "$manifest" >/dev/null
