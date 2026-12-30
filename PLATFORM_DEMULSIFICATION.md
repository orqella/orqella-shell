# Platform demulsification — Dashboard

Branch: `platform-demulsification` · PR target: `main`

[Shared tracker](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/README.md) ·
[Full plan](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/PLAN.md)

This is the long-running research, prototyping, development, integration and
completion branch for this repository. Status: prepared; awaiting the owner's
implementation `/goal`.

## Responsibilities

- M0/P0: validate settings grouping, inventory every existing control and
  preserve device/hub/target-machine scope.
- M1: implement the settings router/sidebar, small pages, search aliases,
  lazy data loading, form retention and legacy-link migration.
- M2: consume the shared lifecycle contract; retain Build drafts and avoid
  unnecessary reloads while respecting authorization changes.
- M3: make Home/search/Browse/Build/settings the control center; launch
  independent apps and boards without retargeting existing work.
- M5: accessibility, narrow layouts, shared-board compatibility and integration.

Coordinate Kit changes in Core and update verified vendored assets together.
Integrate pending private-access settings into Access & devices when their
capability is available. Preserve module-owned settings editors.

## Completion evidence

Use the full plan's settings, launch and independent-view acceptance journeys.
Record exact Core/Kit/client pins and distinguish simulated presentation checks
from real transport/authentication and physical-device evidence.

## Preparation checks

Dashboard syntax checks passed. Existing tests: 49 passed, 142 skipped because
Playwright is unavailable in this new worktree, zero failures. This is baseline
evidence for the documentation seed, not a complete implementation validation.
