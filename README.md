# orqella-shell

The Orqella dashboard shell. This repository contains only the static browser
application served by the `orqella` daemon at its canonical origin.

Orqella core pins this repository as a git submodule at `web/` (the embedded
fallback) and can additionally install signed shell bundles at runtime, so UI
changes ship without rebuilding the daemon.

## What lives here

- `index.html`, `app.js`, `js/*.js` — the dashboard application.
- `styles.css`, `ecosystem.css`, `module.css`, `theme.css`, `themes/*.css`.
- `logo.png`.
- `tests/` — Node and Playwright tests for the shell.

## What does not live here

These are daemon-owned compatibility anchors and stay in the `orqella` core
repository:

- `sdk.js` — injected into every module document by the daemon.
- `module-bootstrap.html`, `module-bootstrap.js`, `module-sw.js`,
  `module-bridge.js` — the isolated module-origin transport.

The shell tests load `sdk.js` from `ORQELLA_SDK` (or `../orqella/src/assets/sdk.js`
in a sibling checkout). Run `scripts/fetch-sdk.sh` to download it from the core
repository; it fetches `main` unless `ORQELLA_CORE_REF` or a local `core.ref`
file names a specific ref.

## Release contract

A shell bundle is a `.tar.gz` with this layout:

```
manifest.json
web/index.html
web/app.js
web/js/*.js
web/*.css
web/themes/*.css
web/logo.png
```

`manifest.json`:

```json
{
  "schema": 1,
  "version": "0.1.0",
  "api_min": "1.1",
  "api_max": "1.1",
  "built_at": "2026-01-01T00:00:00Z",
  "tree_sha256": "<sha256 over web/>"
}
```

The daemon verifies `tree_sha256` against the extracted `web/` tree using the
same algorithm as module packages, then activates the bundle atomically. It
refuses a bundle whose `[api_min, api_max]` does not cover its `api_version`
and falls back to the embedded shell.

Tags use `shell-v<version>`. The release assets are:

- `orqella-shell-<version>.tar.gz`
- `orqella-shell-<version>.tar.gz.sha256`
- `ORQELLA_SHELL_UPDATE.json` (the manifest, byte-identical to the archive)
- `ORQELLA_SHELL_UPDATE.json.minisig`

`ORQELLA_SHELL_UPDATE.json` must be signed with minisign. The trusted public
key is configured in the daemon as `[shell] public_key` (or
`[update] public_key`).

## Build

```bash
python3 scripts/package.py
```

Outputs to `dist/`. The build is deterministic; set `SOURCE_DATE_EPOCH` for
reproducible `built_at` values.

## Test

```bash
scripts/fetch-sdk.sh
node --test tests/*.test.mjs
```

Playwright tests need a browser; see `tests/dom.test.mjs`.
Set `ORQELLA_TEST_DAEMON` to a matching daemon executable to include the
two-browser integration test. It runs with a temporary portable home, a
loopback port and this checkout as the shell. Set `ORQELLA_TEST_EMBEDDED=1`
to check the daemon's embedded copy instead.

## License

MIT. See `LICENSE`.
