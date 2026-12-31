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

## Preparation checks

Dashboard syntax checks passed. Existing tests: 49 passed, 142 skipped because
Playwright is unavailable in this new worktree, zero failures. This is baseline
evidence for the documentation seed, not a complete implementation validation.
