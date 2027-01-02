# Platform demulsification — Dashboard

Branch: `platform-demulsification` · PR target: `main`

[Shared tracker](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/README.md) ·
[Full plan](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/PLAN.md)

This is the long-running research, prototyping, development, integration and
completion branch for this repository. Status: active; the owner has authorized
the entire program. Major product choices are recorded in Core's decisions log.

## Responsibilities

- M0/P0: validate settings grouping, inventory every existing control and
  preserve device/hub/target-machine scope.
- M1: implement the settings router/sidebar, small pages, search aliases,
   lazy data loading and form retention. D002 removes the old compatibility
   requirement; preserve saved content and drafts deliberately.
- M2: consume the shared lifecycle contract; retain Build drafts and avoid
  unnecessary reloads while respecting authorization changes.
- M3: make Home/search/Browse/Build/settings the control center; launch
  independent apps and boards without retargeting existing work.
- M5: accessibility, narrow layouts, shared-board compatibility and integration.

Coordinate Kit changes in Core and update verified vendored assets together.
Integrate pending private-access settings into Access & devices when their
capability is available. Preserve module-owned settings editors.

## Implemented so far

- Sidebar and separately mounted General, Appearance, Computers, Access &
  devices, Backups, Browse apps, Interface updates, About and Advanced pages.
- Page-owned initial reads; General no longer starts the catalog, Direct and
  interface-update checks together.
- Stable settings URLs, Back/Forward, scoped reload and wrong-hub/identity
  handling. Ordinary settings-page drafts survive navigation and refreshes.
- Diagnostics and event logging moved out of General.

App settings now retain their iframe documents and generic drafts across page
and app changes, pausing host access while hidden. Build-agent and board drafts
survive settings navigation. Agents links to the one conversation settings
editor in Apps. Page-name/task-alias search loads only the selected result.

Phone navigation now uses a searchable index and full-width pages, with a Back
action and browser history. Layout checks cover 320/390/700/1280 px.

Settings now has a stationary owning root alongside the other control-center
views. Home, Build and module navigation preserve its forms and iframe documents.
Target changes ask before discarding drafts, preserve the settings page when
accepted, and clear old-machine content. Session end clears retained content.
Reload/close uses the browser's leave guard. Settings drafts stay memory-only;
Build's device-local checkpoint adoption is described below.

App detail keeps raw access metadata, source tools, troubleshooting and data
recovery behind named expandable sections. Activity opens the relevant section
without fetching a log automatically.

Grouped settings navigation, lazy Updates landing, independent retained Browse
apps routing, D010 startup preference and fresh-inventory route validation are
implemented. Settings drafts and app settings iframes survive view changes;
route restores are generation-fenced and cross-node target switches cannot
mutate a newer route.

Still required for M1: final task-based acceptance review. Physical-device,
assistive-technology and independent-host/runtime gates remain part of the
broader program.

Parent verification for this batch: syntax and whitespace checks passed; the
parent independently inspected the final route fixes and ran the full Dashboard
suite: **236 tests passed, 0 failed, 0 skipped**, including the isolated
real-daemon integration and the route-restore, fresh-inventory failure/retry,
stale-rejection and cross-node switch regressions
(`/tmp/opencode/platform-demulsification-integration/browse-dashboard-parent-final.log`).
Core's progress log records the remaining acceptance gates.

## Completion evidence

### Native remembered-module Dashboard UI (D013)

App details now offers an explicit **Remember on this device** action only for
local Desktop clients with `rememberedModuleViews === true`, on the local hub
when `views.approvals.local.v1` is advertised. Review shows the server-backed
permissions and confirmation timeout, then confirms exactly once; Cancel/Escape
retires the exact pending review, and uncertain outcomes switch to read-only
status reconciliation without replaying confirmation. Keychain and cleanup
failures report truthful non-rollback status copy. After remembering, ordinary
Home activation (and explicit Search selection) calls native open with
focus-before-grant delegated to the accepted Core runtime; embedded fallback
happens only on explicit `unsupported`/`not_remembered`. Ambiguous results open
an approval chooser; malformed responses and native failures stay visible and
never fall back into embedded duplicate work. **Open another view** on App
details passes `duplicate: true`.

Access & devices merges local remembered-module records with hub approvals by
exact action. D012 Forget requires explicit confirmation, shows separate local
cleanup and hub revocation flags, keeps offline pending states and Retry Forget
visible only while incomplete, and only reports completion when both halves are
verified; forwarded/server approvals retain the existing direct-revocation
path. Native Access & devices actions are available only on the local selected
computer; a remote selection shows a local-computer note and removes those
controls. List/status reads and modal review/chooser operations are
abort/generation fenced with exact view/module/profile context; Back or
programmatic navigation retires stale modals and cancels exact never-confirmed
pending reviews without replay or false rollback claims, while in-flight
accepted/uncertain mutations are never replayed or canceled. Dialog focus
restore matches the cancel-pending and equivalent native action controls after
row rerenders, exercised by keyboard tests.

Native launch interception is explicitly gated by `rememberedLaunch` at
`openModuleOnNode`. Only user-initiated Home tile activation (`js/ecosystem.js`)
and Search selection (`app.js` search context) pass it; startup/profile restore,
bookmarks, refresh, Back/Forward, dashboard cards and programmatic
`modules.open`/module-host paths keep existing embedded behavior and cannot
trigger native opens. Existing D010 startup preferences, settings drafts and
forwarded-app `openApp`/`focusApp` paths are unchanged. No
`views.destinations.v1` capability is advertised.

Local Kit refresh: all 11 vendored runtime files and `kit.lock.json` were
updated together from the canonical deterministic Core `3ddcf61` `shell-kit`
archive (version `0.1.13`, archive SHA-256
`b43b00de64b8f79805f2075a36b866efabae8b8363ce3b2bb82ded06df8d7c54`,
uncompressed tar SHA-256
`661deccbd70408a86387705d72439f7bf6ed2ecc9386d3c20ddc69fb03c21838`,
`js/kit.js` SHA-256
`de98a4271fe763563a3eda1962e0fda7bd18fc815f6101e3ecae04acde98858d`). The
refresh adds the parent-approved direct published-baseline migration note
`0.1.11-to-0.1.13.md` (reviewed contract digest
`56545978ee185195c78d0cb284850898fc3af0d5d52fb020126794486989845b`) without
changing runtime files; this is a **local source-derived development candidate,
not a signed release**. D011
signed public release verification remains deferred; `scripts/verify-kit.sh`
still requires signed release assets and was not bypassed or fabricated. For
provenance, the earlier published `0.1.11` baseline source is verified at
Dashboard commit `1a27461` with archive SHA-256
`3f016cd86645e1bbba3574a15779f88f12853ae1b855f8db8565fa9707f585d1`; the
`0.1.12` artifact used earlier is a local previously reviewed artifact
(`308a7159bc8ec77d8f54af5c80b385e1720ccdd73ba6028348f3539e277eb7ea`), not a
published signed release.

Verification: Dashboard syntax checks and `git diff --check` passed; focused
remembered-module UI cases **18 passed** plus static consumer-contract check
**1 passed**; full `node --test tests/*.test.mjs` with the local daemon fixture
passed **257 tests, 0 failed, 0 skipped** including the isolated real-daemon
journey. The official consumer boundary check now passes with explicit
adapter-member checks and the Core Kit conformance allowlisting the official
`OrqellaRemembered` host global; the local package is built and attested by
the exact clean check-candidate gate (final artefact hashes are recorded in the
Core integration result). No Core/Website/Mobile pin changes, push, release or
paid CI were made.

The Connect conformance report was regenerated against the provisional
Dashboard `0.10.3` package (runtime tree
`1c71d543da75232d8fb25d7bab3a034d3af82eb4c72d50984e24e5a9917fadeb`) using
the exact Core `a8dc18638b006bdbd87dcfffa85d4d21f4cf2dea` source Kit revision
(which permits the official Remembered host global) and Connect fixture
`9571c4cd7b19968eec626b5759d2c21d7be4a782`. Its `tests/platform.json` pins
that source Kit revision for the clean check-candidate gate; the later Core
embed commit references this Dashboard attestation commit rather than
creating a circular Dashboard->Core-embed pin. The local source-derived Kit
`0.1.13` remains unsigned; D011 signed release CI remains a genuine blocker
and no signed artifact is fabricated.

### Remembered access management

Access & devices now lists this sign-in's remembered app/board approvals when
the serving hub advertises `views.approvals.local.v1`. The panel stays scoped to
that hub independently of the selected computer. Device details and revoked
history are expandable. Revocation requires explicit confirmation and an exact
receipt; an uncertain result offers an explicit retry without claiming success.
Late reads cannot populate a replacement hub's panel.

Verification: 202 Dashboard tests passed; the initially skipped isolated-daemon
case then passed separately, covering all 203 cases. Syntax and whitespace checks
passed. The new browser cases cover uncertain revocation, receipt-only requests,
text-only labels, unknown support and changed-hub reads. Enrollment and standalone
connection-owner integration remain in progress.

Packaged follow-up: all 33 browser conformance scenarios passed against the
exact candidate, including the four shared-Connect checks. The saved Connect
attestation now matches this runtime tree.

### Build device-local recovery

Build uses the packaged Kit's trusted-host checkpoint manager, backed by the
same bounded transactional store as Surface Host. New/edit drafts, layout/review
choices, selected job and uncertain submissions stay on this device. Restoration
verifies principal and exact machine; matching module recovery identities survive
daemon restart. Repair and changed-installation drafts remain selectable copies
instead of recreating workshop objects or submitting against a replacement.

Uncertain delivery is saved before dispatch, and restoration never starts a
job. Explicit discard changes only the selected view's snapshot. Native
disconnect clears owner checkpoints before ending the connection; ordinary
expiry closes the manager while retaining its saved copy.

The Kit runtime and lock were updated together from the checksum-verified,
locally built development archive. It is not a signed release artifact.
The **Saved work from other windows** picker verifies the current owner and
machine before listing copies. Restoring one merges its work with this window;
conflicting drafts remain selectable under Retained copies. A closed source
is retired only after a complete save succeeds; an active source stays
independently writable. Physical-device acceptance remains open.

Verification: syntax and whitespace checks passed; the full Dashboard suite
passed **201 tests, 0 failed, 0 skipped**. A separate real-daemon journey
passed across hub stop/restart and fresh local proof, restoring an uncertain
build request without a second submission or any actual agent invocation.
The DOM recovery journey also covers repeated reloads, separate new/edit
drafts, replacement-installation copies and explicit owner clearing.

Closed-window follow-up: the expanded real-daemon journey passed recovery into
a fresh window with a conflicting draft, retaining both requests and making
no additional submission. The full 201-test suite and syntax checks passed
again after this change. The restart fixture now waits for confirmed local
authentication before closing its temporary unlock document.

Packaged integration follow-up: the official navigation driver now reaches
recovery through **Settings → Advanced**. The full 201-test suite passed again.
Website's packaged Connect journey passed with this Dashboard and Atlas; its
full 77-test suite passed with zero skips using the real rebuilt WASM runtime.

Use the full plan's settings, launch and independent-view acceptance journeys.
Record exact Core/Kit/client pins and distinguish simulated presentation checks
from real transport/authentication and physical-device evidence.

### Same-origin recovery store v2→v3 alignment

Core `e7d4f0d` updates the Shell Kit checkpoint store to IndexedDB schema v3.
The Dashboard's previously vendored v2 `recovery-store.js` could not open an
origin database after a Surface Host v3 page upgraded it (`VersionError`). The
vendored runtime was aligned from the exact locally built Core Kit archive for
`e7d4f0d` (version `0.1.11`, archive SHA-256
`a8d1d5154bad43d4cde2d2a45d4a735a3fa7d2e72c721fef874a2bb3545f455d`): all
vendored files listed by `kit.lock.json` — including `checkpoints.js` and
`recovery-store.js` — were replaced together and the lock file digests and
archive hash updated together. `scripts/verify-kit.sh` is unchanged and still
requires the signed public release; this local milestone candidate is verified
through the Core archive, package checks and candidate gates, not claimed as a
published or signed Kit release.

Packaging correction: Core `5c96051` excludes generated Python caches and known
build junk during Shell Kit staging and adds a deterministic archive regression
test comparing clean and artifact-injected source copies. The clean reproducible
archive is `a8d1d5154bad43d4cde2d2a45d4a735a3fa7d2e72c721fef874a2bb3545f455d`
(uncompressed `202e8987d109351c5dd97972938fc798a25cbd484e34137fdc9e0d7f67d13e32`);
this replaces the earlier locally contaminated `e68af23e...` archive hash
without changing any vendored runtime byte or the live Connect tree.

Browser regressions exercise the actual vendored store and rendered Build
recovery, not a version string:

- A Build-compatible draft is persisted in a v2 IndexedDB, an independent
  same-origin Surface Host document opens the authoritative v3 store (using its
  scoped epoch/purge APIs), and Dashboard Build restores the legacy draft,
  renders it, saves it into the v3 schema and retires the legacy row without
  losing the Surface Host row. The Settings/native-disconnect `clearSaved`
  caller also clears only the verified owner after migration.
- Opening Dashboard first or an independent Surface Host first preserves each
  consumer's existing draft across later opens, saves and reloads.

Verification: Dashboard syntax checks passed; the full Dashboard suite passed
**238 tests, 0 failed, 0 skipped**, including the new migration/order
regressions and the isolated real-daemon test. A fresh genuine Connect
attestation was generated for tree
`e7566ede9b55b9f03bdfeffb32e4293288bcc8ec11719bea1b69168679b2bfc5`.
Candidate/release verification and the signed public Kit release remain
separate gates.

## Preparation checks

Dashboard syntax checks passed. Existing tests: 49 passed, 142 skipped because
Playwright is unavailable in this new worktree, zero failures. This is baseline
evidence for the documentation seed, not a complete implementation validation.
