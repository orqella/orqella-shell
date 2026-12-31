#!/usr/bin/env bash
# Rehearse the trust boundary between download, test and signing jobs offline.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/scripts" "$tmp/kit" "$tmp/downloads"
cp scripts/verify-kit.sh "$tmp/scripts/"
cp -R js "$tmp/"
cp js/{kit,surfaces,origins,broker,recording,apps,workspace,admin,destinations,checkpoints,recovery-store}.js "$tmp/kit/"
version=$(jq -er .version kit.lock.json)
archive="orqella-shell-kit-$version.tar.gz"
cd "$tmp"
printf '{"version":"%s"}\n' "$version" > kit/package.json
tar -czf "downloads/$archive" -C kit .
(cd downloads && sha256sum "$archive" > "$archive.sha256")
digest=$(cut -d ' ' -f1 "downloads/$archive.sha256")
jq --arg digest "$digest" '.archive_sha256=$digest' "$root/kit.lock.json" > kit.lock.json
minisign -G -W -s test.key -p test.pub >/dev/null
verify() { bash scripts/verify-kit.sh downloads "$1" "$tmp/extracted"; }
reject() {
  if "$@" >"$tmp/rejection" 2>&1; then
    echo "Release check unexpectedly succeeded: $*" >&2
    exit 1
  fi
}
reject verify test.pub
minisign -S -s test.key -m "downloads/$archive.sha256" -x "downloads/$archive.sha256.minisig" -t "Orqella Shell Kit $version"
reject verify "$root/scripts/orqella-update.pub"
cp "downloads/$archive" original
printf 'changed' >> "downloads/$archive"
reject verify test.pub
test ! -e extracted
mv original "downloads/$archive"
verify test.pub
mv extracted good
printf 'changed' >> js/kit.js
reject verify test.pub
test -s extracted/kit.js

# Use the real packager without touching the working tree's dist/ directory.
mkdir -p shell/scripts
cd shell
cp -R "$root"/{js,app.js,index.html,styles.css,ecosystem.css,package.json,kit.lock.json} .
cp "$root"/scripts/{package.py,verify-candidate.sh} scripts/
export GIT_DIR
GIT_DIR=$(git -C "$root" rev-parse --absolute-git-dir)
commit=$(git rev-parse HEAD)
SOURCE_REVISION="$commit" python3 scripts/package.py >/dev/null
version=$(jq -er .version package.json)
archive="dist/orqella-shell-$version.tar.gz"
digest=$(cut -d ' ' -f1 "$archive.sha256")
check() { bash scripts/verify-candidate.sh "shell-v$version" "$commit" "$digest"; }
check
# A host default of level 6 produced a different archive on the iOS runner.
# Rebuild with both defaults and require the same reviewed bytes.
for level in 6 9; do
  SOURCE_REVISION="$commit" python3 - "$level" <<'PY' >/dev/null
import functools, gzip, runpy, sys
gzip.GzipFile = functools.partial(gzip.GzipFile, compresslevel=int(sys.argv[1]))
runpy.run_path("scripts/package.py", run_name="__main__")
PY
  check
done
reject bash scripts/verify-candidate.sh "shell-v$version" "${commit}0" "$digest"
cp dist/ORQELLA_SHELL_V2.json ../manifest
printf '\n' >> dist/ORQELLA_SHELL_V2.json
reject check
mv ../manifest dist/ORQELLA_SHELL_V2.json
printf 'substitution' >> "$archive"
(cd dist && sha256sum "${archive#dist/}" > "${archive#dist/}.sha256")
reject check
echo "Release input and candidate checks passed"
