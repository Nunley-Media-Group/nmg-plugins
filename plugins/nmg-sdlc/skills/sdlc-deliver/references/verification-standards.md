# Verification Standards

Verification must be **diff-scoped**, **multi-layer**, **hook-enforced**, and **grounded in live execution**.

## Pipeline Order (`Tier 1 → Fresh-Context Review (HEAD Stamp) → Tier 2 → Bump & PR`)

1. **Tier 1 + Diff Hygiene (`verify:tier1`)**: Always run fast static analysis, unit/BDD tests,
   built-in stack-agnostic diff hygiene, and repo `.agents/sdlc-hooks.json` hooks first.
2. **Fresh-Context Review (`before:review` → Review → `--record-review --verdict PASS` → `after:review`)**:
   Run independent read-only review *before* expensive Tier 2 live verification so review defects
   are caught before spending simulator/stack time. Record the `HEAD`-bound stamp via
   `run-hooks.mjs --project . --record-review --verdict PASS`.
   - If Tier 2 passes with zero code edits, the `HEAD` review stamp stays valid.
   - Any post-review code edit invalidates the review stamp and requires a delta re-review and
     re-verification.
3. **Tier 2 (`verify:tier2`)**: Run mandatory live runtime/boundary checks after review passes.

## Tier 1 — Always Run (Fast Diff-Scoped)

Run in parallel where independent across every touched area (`git diff --name-only <base>...HEAD`):
- Built-in stack-agnostic diff hygiene (`run-hooks.mjs --hook verify:tier1`): fails on newly
  added skipped tests, unjustified lint/type/analyzer suppressions, extreme production file
  bloat, and high-confidence hardcoded secrets (unless explicitly opted out in `.agents/sdlc-hooks.json`).
- Repo `before:verify:tier1` / `verify:tier1` / `after:verify:tier1` commands from `.agents/sdlc-hooks.json`.
- Static analysis, typechecking, linting, unit, widget, BDD (`*.feature`), and native unit tests
  covering changed files, branches, and error handlers.

## Tier 2 — Mandatory for Runtime / Boundary Changes

Required whenever the diff touches HTTP endpoints, DB migrations/queries, auth, native bridges,
UI/navigation flows, deployment manifests, or external integrations:
- Run the focused integration/API journey or named UI/device/browser test against the **real
  running backend stack, booted simulator/emulator, or browser** (per `AGENTS.md` / `steering/test-selection.md`).
- Exercise cold-start empty-cache paths, upgrade state preservation, and outbound timeout/disposal
  behavior when those layers are touched.
- Do **not** run the full multi-hour suite on routine feature work unless `AGENTS.md` requires it.

### Fail-Closed Rule for Platform-Mismatched Hooks & Cloud / Headless Hosts
If a change requires Tier 2 proof or a platform-specific repo hook (exit `3` `unrunnable` from
`run-hooks.mjs`) that the current host cannot execute (e.g., `darwin` hook or iOS Simulator on
a Linux cloud container):
1. Do **not** auto-merge the PR (`pretool-guard.mjs` blocks merge on `unrunnable` stamps).
2. Draft or ready-for-review PR creation may still proceed with Tier 1 green; list the exact
   unrunnable Tier 2 checks / hooks in the PR Evidence table.
3. Ask the user (or raise a decision card in Projects 2.0) to run those exact checks on a
   supported host before merging.

### Docs-and-Assets-Only & Draft PR Guardrails
- Diffs touching only docs/static assets (`README*.md`, `docs/**`, images/PDFs — excluding
  `CHANGELOG.md`, `VERSION`, `whats_new*`, and config/code files) bypass heavy code/version gates
  unless a repo hook explicitly matches their path.
- Draft PRs (`draft: true`) may be opened without final review or `VERSION` stamps; ready-for-review
  PR creation and merge remain gated.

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
