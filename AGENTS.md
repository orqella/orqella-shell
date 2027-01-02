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
- Platform demulsification is a major release: backward compatibility is not
  required (owner decision D002 in Core's program tracker). Version changed
  public contracts explicitly and coordinate Core/Kit/client consumers.
  Missing feature discovery is unknown support, never authorization.
- Update vendored `js/{kit,surfaces,origins,broker,recording,apps,workspace,admin,destinations,checkpoints,recovery-store}.js` and `kit.lock.json` together from a verified
  Shell Kit distribution. Make runtime changes in the core kit source.
- Run `node --check app.js && for f in js/*.js; do node --check "$f"; done`
  and `node --test tests/*.test.mjs` before committing.
- Playwright DOM tests need `scripts/fetch-sdk.sh` or `ORQELLA_SDK`.
- Keep official navigation, warnings, and presentation regressions here.
  Exercise the vendored kit and rendered UI; the daemon's fallback pin
  can be older and is not a source fixture for this checkout. Use
  `ORQELLA_TEST_DAEMON` to run integration tests with a local daemon build.

## Release

Tag `shell-v<package.json version>`. CI verifies the tag, packages the
deterministic archive, signs `ORQELLA_SHELL_V2.json`, and publishes.
