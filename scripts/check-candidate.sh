#!/usr/bin/env bash
# Run from the shell checkout after authenticating the kit. No network fetches.
set -euo pipefail
core=$(realpath "$1")
ORQELLA_CONNECT_SITE=$(realpath "$2")
export ORQELLA_CONNECT_SITE
kit=$(realpath "$3")
export ORQELLA_SDK="$core/src/assets/sdk.js"
export ORQELLA_TEST_DAEMON="${ORQELLA_TEST_DAEMON:-$core/target/release/orqella}"
unset ORQELLA_TEST_EMBEDDED
test -x "$ORQELLA_TEST_DAEMON"
test -s "$PLAYWRIGHT_MODULE"
test -x "$CHROMIUM_PATH"
test "$(git -C "$core" rev-parse HEAD)" = "$(node -p 'require("./tests/platform.json").core')"
test "$(git -C "$ORQELLA_CONNECT_SITE" rev-parse HEAD)" = "$(node -p 'require("./tests/platform.json").connect')"
git -C "$core" diff --quiet HEAD
git -C "$ORQELLA_CONNECT_SITE" diff --quiet HEAD
cmp scripts/orqella-update.pub "$core/release/orqella-update.pub"
test "$(sha256sum "$ORQELLA_SDK" | cut -d ' ' -f1)" = "$(node -p 'require("./tests/platform.json").sdk_sha256')"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sh "$core/shell-kit/archive.sh" "$tmp"
mkdir "$tmp/platform"
tar -xzf "$tmp"/*.tar.gz -C "$tmp/platform"
node "$kit/conformance/compare.mjs" "$kit" "$tmp/platform"
for file in app.js js/*.js; do node --check "$file"; done
node --test --test-reporter=tap tests/*.test.mjs | tee "$tmp/tests.tap"
grep -qx '# skipped 0' "$tmp/tests.tap"
grep -qx '# todo 0' "$tmp/tests.tap"
grep -Eq '^# pass [1-9][0-9]*$' "$tmp/tests.tap"
SOURCE_REVISION=$(git rev-parse HEAD)
SOURCE_DATE_EPOCH=$(git show -s --format=%ct HEAD)
export SOURCE_REVISION SOURCE_DATE_EPOCH
ORQELLA_CONNECT_REPORT=tests/connect-report.json python3 scripts/package.py
archive="dist/orqella-shell-$(node -p 'require("./package.json").version').tar.gz"
"$ORQELLA_TEST_DAEMON" shell verify "$archive" > "$tmp/manifest.json"
tar -xOzf "$archive" manifest.json | cmp - dist/ORQELLA_SHELL_V2.json
mkdir "$tmp/static"
tar -xzf "$archive" -C "$tmp/static" --no-same-owner
node "$kit/conformance/boundaries.mjs" official "$tmp/static/web"
digest=$(sha256sum "$archive" | cut -d ' ' -f1)
profiles=core,modules,overview,settings,remote,apps,workspace,build,administration,fleet
for client in browser desktop android ios; do
  options=()
  requested=$profiles
  if [[ $client == browser ]]; then requested+=,connect-shared-origin
  else options+=("--simulate=$client"); fi
  node "$kit/conformance/run.mjs" "$ORQELLA_TEST_DAEMON" "$archive" \
    "$requested" tests/navigation.json "${options[@]}" | tee "$tmp/$client.json"
  jq -e --arg client "$client" --arg digest "$digest" --slurpfile report tests/connect-report.json '
    .status == "passed" and .client == $client and .archive == $digest and
    (.scenarios | length > 0) and all(.scenarios[]; .status == "passed") and
    (if $client == "browser" then .unassessed == [] and .connect_report == $report[0]
     else .simulated and .unassessed == ["connect-shared-origin"] end)' "$tmp/$client.json" >/dev/null
done
cat "$tmp"/{browser,desktop,android,ios}.json > "$tmp/results.jsonl"
node "$kit/conformance/matrix.mjs" "$ORQELLA_TEST_DAEMON" "$archive" "$tmp/results.jsonl" > "$tmp/matrix.json"
jq -e '.connectEvidenceInArchive and (.runs | length == 4)' "$tmp/matrix.json" >/dev/null
bash scripts/verify-candidate.sh "shell-v$(jq -er .version package.json)" "$SOURCE_REVISION" "$digest"
if [[ -n ${GITHUB_OUTPUT:-} ]]; then
  echo "digest=$digest" >> "$GITHUB_OUTPUT"
  echo "commit=$SOURCE_REVISION" >> "$GITHUB_OUTPUT"
fi
