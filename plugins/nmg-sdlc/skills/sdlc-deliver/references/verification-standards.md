# Verification Standards

Verification must be **diff-scoped**, **multi-layer**, **hook-enforced**, and **grounded in live execution**.

## Pipeline Order (`Tier 1 → Fresh-Context Review (HEAD Stamp) → Tier 2 (--record-tier2 HEAD Stamp) → Bump & PR`)

1. **Tier 1 + Diff Hygiene (`verify:tier1`)**: Always run fast static analysis, unit/BDD tests,
   built-in stack-agnostic diff hygiene, and repo `.agents/sdlc-hooks.json` hooks first.
2. **Fresh-Context Review (`before:review` → Review → `--record-review --verdict PASS` → `after:review`)**:
   Run independent read-only review *before* expensive Tier 2 live verification so review defects
   are caught before spending simulator/stack time. Record the `HEAD`-bound stamp via
   `run-hooks.mjs --project . --record-review --verdict PASS`.
   - If Tier 2 passes with zero code edits, the `HEAD` review stamp stays valid.
   - Any post-review or post-Tier-2 code edit invalidates both the `review` and `tier2` stamps
     and requires delta re-review, re-verification, and fresh `--record-review` / `--record-tier2`
     stamps.
3. **Tier 2 (`verify:tier2` → `--record-tier2 --verdict <PASS|NOT_APPLICABLE> --evidence "<proof>"`)**:
   Run mandatory live runtime/boundary checks after review passes and record the `HEAD`-bound
   `tier2` stamp before merging.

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
- **Positive-path live proof & split-PR activation**: Fail-soft/hidden UI states or HTTP `200`
  empty responses never satisfy a positive AC. If a feature is split across PRs (UI dark-launch +
  data/backend activation), the activation PR cannot mark UI/app Tier 2 `N/A` — it must prove the
  live visible end-to-end flow.
- **Producer-to-consumer contract proof**: Integration tests crossing producer → consumer
  boundaries must feed real producer output into the consumer rather than hand-crafting synthetic
  payloads that can diverge in encoding, units, or precision.
- **`HEAD`-bound Tier 2 stamp (`--record-tier2`)**: After live checks pass (and after running
  `run-hooks.mjs --hook verify:tier2` whenever `.agents/sdlc-hooks.json` defines applicable
  blocking `before:verify:tier2` / `verify:tier2` / `after:verify:tier2` command hooks), persist
  concrete evidence from a clean working tree via
  `node "<plugin-root>/scripts/run-hooks.mjs" --project . --record-tier2 --verdict PASS --evidence "<concrete proof>"`
  (or `--verdict NOT_APPLICABLE --evidence "<reason>"`). Empty `--evidence` and disallowed dirty
  files (`working_tree_dirty`) fail closed; `tier2RequiredPaths` blocks `NOT_APPLICABLE`
  (`tier2_not_applicable_disallowed`) at both recording and merge time; `bump-version.mjs` and
  clean non-overlapping `origin/main` rebases/merges preserve valid `review`/`tier2` stamps
  (while `before:pr` and CI must still run on the rebased `HEAD`); and `pretool-guard.mjs`
  blocks `gh pr merge` on missing, stale, dirty, or non-compliant `tier2` stamps for non-docs diffs.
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

### Stitch Canvas & `DESIGN.md` Visual Parity (When Issue Has `## Design Reference`)

Only applies when the target issue includes a `## Design Reference` section or Stitch Canvas URLs
(`https://stitch.google.com/projects/...`); non-UI issues bypass this check completely:
- **Fetch into scratch storage**: Run `node "<plugin-root>/scripts/stitch-design-ref.mjs" --project . --issue <N>`
  (writes `DESIGN.md`, target screen HTML, and sibling assets into a scratch directory outside the
  repo working tree; never leave downloaded `.html` files in the repo root).
- **Dual-path mockup comparison**:
  - **Canvas (`DESIGN_V2`) screens** (which store HTML via `sourceUri` rather than pre-rendered PNGs):
    render the fetched screen HTML locally (`stitch serve -p <projectId>` or headless browser render
    against the scratch directory with fetched sibling assets) and visually inspect the rendered
    mockup side-by-side against live iOS, Android, or browser screenshots/video frames. If external
    CDN or headless rendering times out once, do not retry in a loop — fall back cleanly to
    comparing live screenshots against `DESIGN.md` tokens and the screen HTML/CSS layout structure,
    and note the render fallback in the PR evidence.
  - **Classic Stitch screens**: compare live captures against the downloaded PNG screenshot
    (`stitch download screen --html --image --output <scratch>`) and HTML.
- **Automated contract, token & Canvas hygiene tools**:
  - Extract deterministic screen contracts via `node "<plugin-root>/scripts/stitch-extract-contract.mjs"`.
  - Check `DESIGN.md` token, font family/weight, raw hex, registry, and contract parity via
    `node "<plugin-root>/scripts/design-token-parity.mjs" --project .` (repos with
    `.stitch/design-parity.json` setting `"enforce": true` run this automatically during
    `verify:tier1` and `pre-push`).
  - **Mandatory Stitch Canvas hygiene & autonomous stale-mock reconciliation**: Stitch Canvas must
    **only ever reflect the current and intended future state**. Whenever a design selection is made
    (replacing older candidates/variants), **automatically remove all superseded candidate nodes**,
    leaving only the decided-upon design, and audit with
    `node "<plugin-root>/scripts/design-token-parity.mjs" --check-stitch-hygiene <nodes-json> --open-issues-from-github`.
    Before updating a stale mock on live Canvas, run
    `node "<plugin-root>/scripts/stitch-baseline.mjs" check-writeback` — when another open issue
    owns the node or `divergedByFutureIssue === true`, update only this issue's baseline slot or
    local `.stitch/contracts/` instead of overwriting live Canvas.
    When `visual-parity-check.mjs` or contract checks fail, **never pause to ask whether to update
    a stale mock**: inspect `git log` and linked GitHub issue history first to verify current
    product intent, then autonomously update stale Stitch mocks (`--etag`, when writeback guard
    allows), re-extract contracts/PNGs, and re-run `visual-parity-check.mjs` (or fix the live code
    if it regressed). Fail closed means remediate findings before moving forward — never halt at a
    failing Draft PR.
- **Quantitative visual-parity check & 3-up composite inspection**:
  - Run `node "<plugin-root>/scripts/visual-parity-check.mjs" --mock <mock.png> --live <live.png> --out <3up.png> --report <report.json>`
    (with optional `--contract`, `--masks`, `--registry`/`--screen`, and `--live-boxes`) and
    require a `PASS` JSON report.
  - Visually inspect every generated **3-up composite diff PNG**
    (`[Mock | Live | Heatmap + Alignment Guides]`) before recording Tier 2.
  - On `--record-tier2`, pass `--visual-parity-report <report.json>` (repeatable) and
    `--visual-parity-inspected`; when `requireVisualParity` or `visualParityRequiredPaths` is
    configured in `.agents/sdlc-hooks.json`, both `--record-tier2` and `pretool-guard.mjs`
    merge checks fail closed on missing, failed, uninspected, or deleted composite artifacts.
- **What to verify**: placement, spacing, contrast, typography/color tokens, expanded/collapsed
  interactive states, and light/dark mode parity. Record concrete visual-parity evidence per AC in
  the PR's `Acceptance Criteria → Verification Evidence` table.
- **When `stitch` CLI is unavailable or unauthenticated**: Fall back to any committed local
  `DESIGN.md` or mockup snapshots in the repo, never fabricate visual parity, record a clear
  warning in the PR `Verification Summary` and evidence notes, and allow auto-merge when Tier 1,
  fresh-context review, and applicable non-Stitch Tier 2 live checks pass.

## Stale Test Cleanup Sweep

Before requesting review, sweep touched and adjacent test suites so tests stay aligned with
the current implementation:
- Update out-of-date unit/widget/BDD/native assertions and E2E robots/locators broken by behavior or
  UI changes rather than skipping or weakening checks.
- **Zero-waiver rule for encountered failing tests**: Across every suite (unit, widget, BDD,
  native, and E2E/robot), **never** waive a failing test as "pre-existing", skip/disable it, or
  weaken its assertions to get green. When any test fails:
  1. Inspect `git log` for the affected test and implementation files first to confirm the latest
     intentional product behavior.
  2. Fix the **drifted test** if the implementation reflects the latest intent, or fix the
     **regressed implementation** if the test reflects the latest intent.
  3. Re-run until 100% of encountered tests pass before requesting review, declaring done, or
     merging.
- Delete orphaned BDD step files/definitions not invoked by any `.feature` scenario,
  unreferenced test helpers/fixtures, skipped/dead tests, and tests targeting removed behavior
  or deleted symbols.
- Run or extend any repository dead-test/orphan-step scanner alongside Tier 1 checks.
