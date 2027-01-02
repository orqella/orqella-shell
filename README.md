# orqella-shell

This is the dashboard you see in Orqella Desktop, on your phone and in a
browser. Home opens apps, dashboards combine live cards, and Build lets you
describe a new app to a coding agent.

**Want to use Orqella?** [Install the complete app](https://orqella.io/getting-started/)
on the computer that will run your apps. Launch Desktop or run `orqella open`.
Choose **Feed**, **Files** or **System** to find a first app in the catalog,
or continue to **Home**. Coding agents and remote access are optional.
You don't need to clone this repository.

## Open in Focus

On a module page, **Open in Focus** opens that machine's module entry
without the dashboard navigation. The action appears on compatible hubs
with one approved [Orqella Focus](https://github.com/orqella/orqella-focus)
installation available to this client. Save edits first. Private paths and
app sign-ins are not transferred. The shortcut lasts for one visit; choose
**Use on this client** in **Shells and recovery** for a lasting change.

## Home

Select the Orqella logo to return to **Home**. **Pinned** shows a card for
each app and machine you’ve starred. Select a card to open it directly.

**All apps** lists each app once. If it’s installed on several machines,
select the app, then choose a machine to open it or star that machine’s
copy. Apps on just one machine open directly. Cached apps on sleeping
machines can wake them when a wake route is available.
**Add app** opens the catalog for the machine selected in the sidebar.

Use **History** to revisit recent destinations. **Clear recents** clears
the list for every device connected to this hub without changing your pins.
Search for apps, dashboards and builds with **Ctrl/⌘ K**.

Offline pin changes sync when you reconnect. If the same app’s pin changed
on the hub, Home keeps the hub choice. Choose **Pin instead** or **Unpin
instead** to apply your edit, or **Dismiss** to keep the hub choice.

During a temporary outage, open modules keep edits visible while access is
paused. If the hub confirms a machine was removed or denied access, its
views close. Choose **Open this hub** to continue. A returning machine
won't launch a module automatically.

The shell remembers a module's start page, but doesn't save private links
to conversations, files or other pages inside it. After a reload choose
**Reopen module** to start at the module's main page or **Home** to leave.

## Settings

Settings uses sidebar navigation with separately mounted pages. General holds
device preferences; Appearance, Computers, Access & devices, Backups, Browse
apps and Interface updates load their own controls when opened. About contains
version and technical information. Advanced owns event logging and activity;
reading activity still requires **Show changes**.

On phones, Settings opens a searchable index. Selecting a section opens a
full-width page; **← Settings** returns to the index. The index and pages
participate in browser Back/Forward, preserving drafts and search text.

Settings URLs retain the page, hub and selected computer. Back and Forward
restore the destination without reloading the document. A link naming a
different hub or changed computer identity shows an unavailable state rather
than substituting another computer. URLs contain destination identifiers, never
form values or credentials.

Theme, pairing, catalog, Build-agent and app forms remain mounted while visiting
Home, Build or an app on the same computer; board name and icon drafts survive
page changes too. App-owned settings documents stay in place, with host access
paused while hidden. Changed app installations or saved configuration
keep the local draft and require an explicit reload. Agents links to the single
Agent Harness editor in Apps rather than opening a second copy.

Find a setting searches page names and task aliases without loading those pages.
Unsaved values are document-local. Changing computers asks before discarding
drafts or closing app settings documents; cancelling keeps the current computer.
Reload/close requests the browser's leave confirmation when drafts or app
settings documents are present. Browsers may suppress that confirmation.
Session end clears retained Settings content. Drafts are not saved to disk.

Apps keeps preferences and access actions visible. Raw access details, source
tools, troubleshooting and data recovery expand on demand. Opening
Troubleshooting does not read logs until **Show log** is selected.

## Machine tabs

In a participating module such as Terminal, **＋** lets you choose a machine
without leaving your other tabs. With a single installation it opens a tab
directly. The machine in each tab is the one running that session. The
sidebar stays on the machine where you opened the page.

### Opting in as a module author

Declare `[instances] navigation = 1` on each installation. This Dashboard
advertises `context.instances.tabs === 1` on the primary page. Other hosts
can keep the module's own tab strip. The optional presentation protocol
does not give either module a list of machines, a peer RPC or a socket.

1. After SDK readiness, offer a fresh `MessageChannel` port to the parent
   at `context.origin` with `{type:"orqella:instance-tabs", nonce}` using
   the frame's `__orqella_frame` fragment. The Dashboard checks the frame,
   origin and nonce. Wait for `{type:"join", secondary:boolean}` on the port.
2. Secondary pages are mounted at `/?__orqella_pane=1` after a trusted
   machine choice and a fresh instance/grant check. This flag means **wait**:
   never auto-start, adopt existing tabs, or infer a request from a URL.
   Each secondary page has its own Kit mount and permission monitor.
3. Send `{type:"joined"}`, then `{type:"tabs", selected, tabs:[{id,title}]}`
   whenever local tabs change. IDs are opaque strings scoped to this document
   (128 characters max; 64 tabs max; 160 characters per title). The host
   supplies the machine labels. Send `{type:"choose"}` to request the picker.
4. Handle `new`, `menu`, `select` and `close` messages by `type`. The last
   two carry an `id` from your own list. Keep close confirmation inside the
   module, observe pauses, and never retry a creation or closure on reconnect.
   The host discards the presentation channel when the page is replaced.

For the two-daemon regression, set `ORQELLA_TEST_MODULES` to the parent of
reviewed Files and Terminal source trees, `ORQELLA_SHELL_KIT` to the Kit
directory and `ORQELLA_TEST_DAEMON` to a debug daemon build, then run
`node --test tests/integration/instance-tabs.test.mjs` with Playwright available.
Set `TEST_ISOLATED=1` to exercise isolated module origins as well.

## Dashboards

Choose **Edit** to search for cards by machine or module. Add a module once
per machine and arrange each copy independently. Switching machines changes
the module pages and settings, not the board. A disconnected card keeps its
place. Use **Wake** when offered. **Open** goes to that card's own machine.

**Settings → Dashboards** creates, renames, deletes, exports and imports
dashboards. **Sync** sends a snapshot with the original machine assignments
and both layout profiles. Every destination needs its own access to the
sources; missing cards remain in place. Update older hubs to use this mode.
**Use local modules** instead sends a template that keeps only installed
local copies, preferring any destination-specific layout. Both replace
matching dashboards. Review failures before retrying. Neither copies module
data or permissions. Portable recipes ask you to map anonymous machine slots.

Home Screen dashboards only include reviewed cards. Remote cards there
require a verified Tailscale fleet route; paired-only cards can still run in
the normal dashboard.
If another device rearranged your dashboard list while you were offline,
the hub's order stays in place. **Compare orders** previews the change.
Choose **Apply my order** to move the surviving dashboards, or **Dismiss**
to keep the current order. New dashboards keep their positions.

## Module indexes

Choose the destination machine, then **Settings → Browse apps**.
Use **Module index** to browse one source at a time. **Add another index**
accepts a Git clone URL over HTTPS (root `index.json` on the default branch)
or an HTTPS endpoint serving the same JSON. Sources are saved on that
machine. Removing an index keeps its installations. Older hubs show their
configured catalog.

**Local modules** lists installed local builds and edits on refresh. To
copy one, select the destination machine and pick the development machine
as the index. Check its fingerprint with `orqella module key` on the source
and trust its public key on the destination before installing. Review the
signed code and permissions there. Data, settings and grants stay behind.

## Build workspace

Choose **New module** or **Edit existing** on the selected machine. **Edit
with AI** on a module page or in Settings opens the same editor. Drafts are
kept in memory per machine and target. Build tracks progress and results;
**Open conversation** follows a job in the configured viewer.

Validated jobs install automatically unless **Review before install** is
selected for that request. Review, source comparison and agent-assisted fixes
require workshop support on both the hub and the selected machine. On older
API 1.1 machines the shell can still start normal builds and manage sessions.
See [Coding agents and Build](https://orqella.io/docs/#/guides/ai-builder).

## Developing the shell

The `orqella` daemon serves these static files alongside the API. Opening
`index.html` directly will not give you a working dashboard.

Orqella core pins this repository as a git submodule at `web/` (the embedded
fallback) and can additionally install signed shell bundles at runtime, so UI
changes ship without rebuilding the daemon.

Session bootstrap, JSON requests, module context, private channels and the module broker use
Shell Kit 0.1.13. `kit.lock.json` pins the local source-derived development
candidate built from Core `3ddcf61`; signed public release verification (D011)
remains deferred and `scripts/verify-kit.sh` still requires the signed release.
Release CI compares the vendored runtime with that distribution.
To upgrade, verify the
official Minisign 2 SLH-DSA signature on the kit's `.sha256` file using the pinned
Orqella update public key, then compare the exact versioned filename and
archive SHA-256 [before extraction](https://github.com/orqella/orqella/blob/main/shell-kit/README.md#verify-a-release).
Copy `kit.js`,
`surfaces.js`, `origins.js`, `broker.js`, `recording.js`, `apps.js`,
`workspace.js`, `admin.js`, `destinations.js`, `checkpoints.js` and
`recovery-store.js` into `js/`, then update the lock version, archive SHA-256
and file digests. Packaging checks the pin offline. The application signals
`orqella:shell-ready` once it has rendered navigation.

## What lives here

- `index.html`, `app.js`, `js/*.js` — the dashboard application.
- `styles.css`, `ecosystem.css` — dashboard layout and chrome.
- `tests/` — Node and Playwright tests for the shell.

## What does not live here

These are daemon-owned compatibility anchors and stay in the `orqella` core
repository:

- `sdk.js` — injected into every module document by the daemon.
- `module.css`, `theme.css`, `themes/*.css` and the shared `logo.png` —
  served by core from `src/assets/platform/`. The local copies are test
  fixtures and are excluded from the release bundle.
- `module-bootstrap.html`, `module-bootstrap.js`, `module-sw.js`,
  `module-bridge.js` — the isolated module-origin transport.

The shell tests load `sdk.js` from `ORQELLA_SDK` (or `../orqella/src/assets/sdk.js`
in a sibling checkout). Run `scripts/fetch-sdk.sh` to download it from the core
revision in `tests/platform.json`. The script checks the pinned SHA-256 of
both cached and downloaded copies. Use `--force` to replace a stale copy.

## Release contract

A shell bundle is a `.tar.gz` with this layout:

```
manifest.json
web/index.html
web/app.js
web/js/*.js
web/*.css
```

The schema 2 manifest names `io.orqella.shell`, its API range, profiles,
clients and protocols. It includes a sorted inventory of every public asset,
with byte length and SHA-256, plus a normalized tree digest. Review the file
list printed during packaging. Check the archive with `orqella shell verify`.

Tags use `shell-v<version>`. The release assets are:

- `orqella-shell-<version>.tar.gz`
- `orqella-shell-<version>.tar.gz.sha256`
- `ORQELLA_SHELL_V2.json` (the manifest, byte-identical to the archive entry)
- `ORQELLA_SHELL_V2.json.minisig`

`ORQELLA_SHELL_V2.json` must be signed with minisign. Approval binds a
product ID, public key and release source. Forks need their own approval.

## Build

```bash
python3 scripts/package.py
```

Outputs to `dist/`. The release workflow sets `SOURCE_DATE_EPOCH` and
`SOURCE_REVISION` to the timestamp and full commit hash of the checked-out
tag. Use the same inputs to reproduce `built_at` and `build.revision`.
The signed manifest also names the builder and pinned Shell Kit version.
Local builds default to epoch zero and omit the revision.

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

Use the public conformance runner from a verified Shell Kit extraction
with this repository's navigation file. Set `KIT` to the extracted directory,
`PLAYWRIGHT_MODULE` to the local Playwright `index.mjs` and `CHROMIUM_PATH`
to the Chromium executable. From this checkout after packaging:

```sh
node "$KIT/conformance/run.mjs" "$ORQELLA_TEST_DAEMON" \
  "dist/orqella-shell-$(node -p 'require("./package.json").version').tar.gz" \
  core,modules,overview,settings,remote,apps,workspace,build,administration,fleet tests/navigation.json
```

The same command accepts `--simulate=desktop`, `--simulate=android` or
`--simulate=ios` as its final argument. These exercise the adapter in
Chromium. Record actual native results separately using the kit's
`conformance/DEVICES.md`.

Before tagging, use a clean `orqella/orqella` checkout at the `connect_fixture`
commit in `tests/platform.json`. Set `ORQELLA_CONNECT_SITE` to its
`tests/fixtures/connect-v1` directory. Verify `SOURCE` against `connect`
and run `sha256sum --strict -c SHA256SUMS` there. Append `,connect-shared-origin` to the profile list in
the browser command above. After a successful run, save the emitted
`connect_report` object to `tests/connect-report.json` and run
`ORQELLA_CONNECT_REPORT=tests/connect-report.json python3 scripts/package.py`.
Verify the final archive with `orqella shell verify`. The release job checks
the committed report against the runtime tree, product, suite and version
before signing. Re-run after changing any of them.

### Rehearse the release offline

Use separate public core checkouts for `$CORE` (`core`) and `$SITE`
(`connect_fixture`) from `tests/platform.json`. The latter can be sparse.
Initialize core's own `web` submodule at its recorded commit. Do not replace
it with the dashboard under test. Cache the Rust dependencies, the specified
Playwright version and its Chromium binary. Place the three release files
for `kit.lock.json` (archive, checksum and checksum signature) in `$DOWNLOADS`.
On Linux with Node 22, Python 3, GNU tar, jq and minisign, export
`PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` as above. From a clean shell checkout:

```bash
cmp scripts/orqella-update.pub "$CORE/release/orqella-update.pub"
bash scripts/verify-kit.sh "$DOWNLOADS" scripts/orqella-update.pub "$KIT"
(cd "$CORE" && cargo build --locked --offline --release)
bash scripts/check-candidate.sh "$CORE" "$SITE" "$KIT"
```

Use a new directory for `$KIT`. Verification authenticates the exact checksum
line before extraction and compares all eight vendored modules. The candidate
check compares the platform contracts, rejects skipped tests, packages once
and runs the same archive on the browser (including Connect) and three native
simulations. CI transfers this archive to the signing job, which checks the
commit, SHA-256 and manifest and verifies its signature against the official
key. Existing releases cannot be overwritten. Advance core's embedded pin
after standalone verification. The packager sets gzip level 9 explicitly.
Use `bash tests/release.sh` to check that different host compression defaults
produce identical archives and to exercise rejection paths with disposable keys.

The `dashboard-signing` environment requires review and accepts only
`shell-v*` tags. Store `MINISIGN_SECRET_KEY` and `MINISIGN_PASSWORD` there.
For a manual release rerun, select the same tag as both the workflow ref
and the input. The signing job verifies that the tested commit matches
that workflow revision. Rehearse newer test harnesses locally.

## License

MIT. See `LICENSE`.
