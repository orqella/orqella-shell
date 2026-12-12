# Agent notes — orqella-shell

This repository is the browser UI only. It is installed by the `orqella`
daemon and served from the daemon's origin.

## Rules

- Do not add `sdk.js` or the module-origin transport
  (`module-bootstrap.*`, `module-sw.js`, `module-bridge.js`). The daemon owns
  them and injects the SDK into module documents.
- Use theme tokens from `theme.css`; do not hard-code colors.
- Keep `/assets/...` URLs root-relative. The shell is always served at `/`.
- `package.json` `version` and `SHELL_VERSION` in `app.js` must match.
- Treat `/api/v1` as additive-only. Gate new daemon features on the
  `api` range reported by the daemon, not on the daemon version. (The shell does
  not rely on `state.info.capabilities`; it does not exist.)
- Run `node --check app.js && for f in js/*.js; do node --check "$f"; done`
  and `node --test tests/*.test.mjs` before committing.
- Playwright DOM tests need `scripts/fetch-sdk.sh` or `ORQELLA_SDK`.

## Release

Tag `shell-v<package.json version>`. CI verifies the tag, packages the
deterministic archive, signs `ORQELLA_SHELL_UPDATE.json`, and publishes.
