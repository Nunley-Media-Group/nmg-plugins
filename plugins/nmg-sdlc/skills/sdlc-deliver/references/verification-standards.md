# Verification Standards

verification must be **diff-scoped**, **multi-layer**, and **grounded in live execution**.

## Tier 1 — Always Run (Fast Diff-Scoped)

Run in parallel where independent across every touched area (`git diff --name-only <base>...HEAD`):
- Static analysis, typechecking, linting, and repo scanners (per `AGENTS.md`).
- Unit, widget, and BDD (`*.feature`) tests covering changed files, branches, and error handlers.
- Native unit tests when touching native code (e.g., Gradle `:app:testDebugUnitTest`, `xcodebuild test`).

## Tier 2 — Mandatory for Runtime / Boundary Changes

Required whenever the diff touches HTTP endpoints, DB migrations/queries, auth, native bridges,
UI/navigation flows, deployment manifests, or external integrations:
- Run the focused integration/API journey or named UI/device/browser test against the **real
  running backend stack, booted simulator/emulator, or browser** (per `AGENTS.md` / `steering/test-selection.md`).
- Do **not** run the full multi-hour suite on routine feature work unless `AGENTS.md` requires it.

### Fail-Closed Rule for Cloud / Headless Hosts
If a change requires Tier 2 proof that the current host cannot execute (e.g., a cloud container
lacking iOS Simulator, Android Emulator, Docker/k3d, or hardware):
1. Do **not** auto-merge the PR.
2. Leave the PR open with Tier 1 green and list the exact unrunnable Tier 2 commands in the PR Evidence table.
3. Ask the user (or raise a decision card in Projects 2.0) to run those exact checks locally before merging.

## Tier 3 — Pre-Release / Explicit Request Only

Run the full multi-platform / full E2E suite only when explicitly requested by the user or when
repo `AGENTS.md` / release policy calls for it.

## Visual, Video & Runtime Log Self-Inspection

Never blindly capture screenshots or recordings and move on:
- Store large video captures per workspace/user rules (e.g. external scratch storage if configured).
- Open and visually inspect every captured screenshot and video (`ffprobe` + frame/image inspection)
  to verify layout, animations/smoothness, state transitions, and absence of visual glitches.
- Check runtime crash buffers and server logs after live runs (e.g., `adb logcat -d -b crash`,
  API/container logs, debug-vs-release entitlement parity) and confirm zero silent errors.
- Record concrete evidence for every `AC1..ACk` tied to the current HEAD commit.

## Stale Test Cleanup Sweep

Before requesting review, sweep touched and adjacent test suites so tests stay aligned with
the current implementation:
- Update out-of-date unit/widget/BDD assertions and E2E robots/locators broken by behavior or
  UI changes rather than skipping or weakening checks.
- Delete orphaned BDD step files/definitions not invoked by any `.feature` scenario,
  unreferenced test helpers/fixtures, skipped/dead tests, and tests targeting removed behavior
  or deleted symbols.
- Run or extend any repository dead-test/orphan-step scanner alongside Tier 1 checks.
