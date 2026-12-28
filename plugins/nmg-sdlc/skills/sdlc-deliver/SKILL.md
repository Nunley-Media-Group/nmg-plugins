---
name: sdlc-deliver
description: >-
  Deliver GitHub issues or features end-to-end with harness-owned freeflow
  execution, multi-layer BDD/unit tests, built-in diff hygiene & repo lifecycle
  hooks, fresh-context code review before Tier 2 with HEAD-bound stamping,
  live Tier 2 verification, label-driven versioning, and auto-merge. Use for
  requests like "deliver all issues for feature X", "/sdlc-deliver #101", or
  shipping current branch changes.
---

# SDLC Deliver

Freeflow, outcome-driven delivery. Your host harness owns **how** you explore,
plan, branch/worktree, parallelize, and implement — no artificial phase walls.
This skill enforces **what must be proven** before code merges.

## 1. Resolve Scope & Project Rules (`before:scope` / `after:scope`)

Resolve scripts relative to this plugin root (`<plugin-root>` = parent of `skills/sdlc-deliver/`).

- Run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook before:scope` if `.agents/sdlc-hooks.json` exists and inject any emitted `instruction` context.
- **Multi-issue / feature requests** (e.g. *"deliver all issues for feature X"* or `#574 #575`):
  Run `node "<plugin-root>/scripts/ready-set.mjs" --project . [--filter "<keyword-or-milestone>"]`
  (REST-only `gh api`, no `specs/` or `spec-created` needed). Respect GitHub's native
  `blockedBy` ordering and deliver **1 PR per issue** (`Closes #N`) by default unless
  the user explicitly asked for a single combined PR.
- **Single issue / current branch**: Fetch issue `#N` via `gh api repos/{owner}/{repo}/issues/<N>`
  (derive `owner/repo` from `git remote get-url origin`; avoid GraphQL/`gh issue view`).
- Read the repo's `AGENTS.md` (plus scoped subdir `AGENTS.md` in touched areas),
  `REVIEW.md`, `.agents/sdlc-hooks.json` (if present), and optional `steering/test-selection.md`.
- **Optional `## Impact Analysis` & `## Implementation Guidance`**: When the issue includes
  these sections, incorporate their impacted code/UX surfaces, stack best practices, and
  SOLID boundaries into your plan and review checklist (older issues that omit them remain
  fully supported; `Acceptance Criteria` remain authoritative).
- **Optional Stitch Design Reference**: If the issue body contains a `## Design Reference`
  section or Stitch Canvas URLs (`https://stitch.google.com/projects/...`), run
  `node "<plugin-root>/scripts/stitch-design-ref.mjs" --project . --issue <N>` (or `--issue-body <path>`)
  to fetch `DESIGN.md`, target screen HTML, and sibling assets into scratch storage outside the
  repo working tree. When extracting structured layout/token contracts or checking repo parity,
  use `stitch-extract-contract.mjs` and `design-token-parity.mjs` (including
  `--check-stitch-hygiene <nodes-json> --open-issues-from-github` to confirm Stitch Canvas will
  only ever reflect the current and intended future state — open-issue future nodes are valid and
  `.baselines/` files are ignored, while superseded candidate nodes and true orphans still fail). Check returned
  `baselineSource` / `divergedByFutureIssue` provenance when an issue pins an `ETag`. Issues without a Design Reference
  short-circuit immediately (`no_design_ref`).
  If `stitch` CLI is unavailable or unauthenticated (`unavailable` / `unauthenticated`), use any
  committed local `DESIGN.md` fallback and record a non-blocking warning in the PR Verification Summary.
- **Versioning & onboarding conflict preflight**: If a root `VERSION` file exists,
  check whether `AGENTS.md` lacks a `## Versioning` table, explicitly forbids PR
  version bumps (e.g. legacy `changes/*.md` fragment workflows), or a shadowing
  repo-local delivery skill (such as `.agents/skills/deliver/`) exists. If any
  conflict is detected, pause and ask the user whether to run `/sdlc-onboard` first
  or intentionally skip bumping for this PR — never silently skip `bump-version.mjs`.
- Run `after:scope` hooks if configured.

## 2. Harness-Aware Orchestration & Cost Control

Follow [harness-adapters.md](references/harness-adapters.md) for your runtime:
- **Antigravity / Claude Projects 2.0**: Stay in the native orchestrator / thread model.
- **Standalone Claude Code CLI/Desktop**: Main Opus session orchestrates and delegates
  exploration (`haiku`), scoped implementation (`sonnet`), and fresh-context review (`sonnet`).
- **Standalone Codex**: Coordinate via `spawn_agent` / `--worktree` using `~/.codex/agents/*.toml`
  profiles when configured, and `codex review` / read-only subagent for review.

## 3. Build, Tier 1 & Stale Test Sweep (`verify:tier1`)

See [verification-standards.md](references/verification-standards.md) for full details:

1. **Executable BDD + Multi-Layer Tests**: Map every issue Acceptance Criterion (`AC1..ACk`)
   to executable BDD scenarios (`*.feature` / behavioral tests) plus targeted unit/native
   tests across every touched runtime layer, adhering to SOLID/resilience/cold-start standards.
2. **Stale Test Cleanup Sweep**: Sweep unit, widget, BDD, native, and E2E/integration/robot tests,
   step definitions, helpers, and robots in touched and related areas — update out-of-date
   assertions or locators to match current behavior, and delete orphaned BDD step files,
   dead helpers, skipped/disabled tests, and tests for removed behavior. **Zero-waiver rule**:
   never waive an encountered failing test (including "pre-existing" failures) across unit,
   widget, BDD, native, or E2E/robot suites — inspect `git log` first to confirm latest product
   intent, then fix either the drifted test or the regressed implementation until 100% of
   encountered tests pass before declaring done or merging.
3. **Run Tier 1 + Built-in Diff Hygiene & Hooks**:
   Run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook verify:tier1` (runs
   built-in stack-agnostic diff hygiene first, then repo `before:verify:tier1` / `verify:tier1` /
   `after:verify:tier1` hooks) plus repo Tier 1 typecheck/lint/unit/BDD commands.

## 4. Fresh-Context Code Review (Mandatory — Before Tier 2)

Run fresh-context review **after Tier 1 and before expensive Tier 2 live verification** so
architectural, resilience, and rollout defects are fixed before running simulator/stack suites:

1. Run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook before:review` and inject
   any emitted `instruction` context into the reviewer prompt.
2. Dispatch an independent read-only reviewer over `git diff <base>...HEAD` using
   [reviewer-prompt.md](references/reviewer-prompt.md) against the issue's ACs,
   optional `## Impact Analysis` and `## Implementation Guidance` (when present, skipping
   cleanly on older issues), the universal anti-slop delivery bar, repo `REVIEW.md`, and
   (when present) the fetched Stitch `DESIGN.md` and target screen HTML from
   `stitch-design-ref.mjs` (or committed local fallback).
3. Fix any valid findings, re-run Tier 1, and re-run delta review until `Verdict: PASS`.
   Do not waive any encountered failing test as "pre-existing" across unit, widget, BDD,
   native, or E2E/robot suites — inspect `git log` first to confirm latest product intent, then
   fix either the drifted test or the regressed implementation until 100% of encountered tests
   pass before recording `PASS`, declaring done, or merging.
4. Commit clean reviewed code (if dirty) and record the `HEAD`-bound review stamp:
   `node "<plugin-root>/scripts/run-hooks.mjs" --project . --record-review --verdict PASS`
   (`--record-review` fails closed with `working_tree_dirty` if disallowed uncommitted or untracked files exist.)
5. Run `after:review` hooks if configured.
6. **Stamp invalidation rule**: Any post-review code edit invalidates the `HEAD` review stamp and
   requires a delta re-review and re-verification. Clean non-overlapping rebases/merges onto a
   descendant `origin/main` (identical non-version PR diff fingerprint and zero non-version
   file overlap) preserve valid `review` and `tier2` stamps; `before:pr` and CI must still run
   on the rebased `HEAD`.

## 5. Tier 2 Live Verification (`before:verify:tier2` / `after:verify:tier2`)

1. Run `before:verify:tier2` hooks if configured (injecting any `instruction` context).
2. **Tier 2 (mandatory for runtime/UI/API/DB/native boundaries)**: Prove the reviewed `HEAD`
   **live** against the real running stack, simulator/emulator/head-unit, or browser. Never
   treat mocked unit tests alone as boundary proof.
   - **Positive-path live proof & split-PR activation**: Fail-soft/hidden UI or HTTP `200`
     empty responses never satisfy a positive AC. When a feature is split across PRs (UI
     dark-launch + data/backend activation), the activation PR cannot mark UI/app Tier 2 `N/A`
     and must prove the live visible end-to-end flow.
   - **Producer-to-consumer contract proof**: Integration tests crossing producer → consumer
     boundaries must feed real producer output into the consumer rather than hand-crafted
     synthetic payloads that can diverge in encoding, units, or precision.
3. **Capture & Self-Inspect Evidence**: For UI, mobile, web, or head-unit changes, capture
   real screenshots and/or screen recordings and **actively inspect the images, video frames,
   and runtime/crash logs** before claiming done. When the issue includes a `## Design Reference`
   and Stitch artifacts are available, compare live captures against the referenced
   Stitch mockup(s) (render Canvas HTML locally via `stitch serve` / headless capture, falling
   back to `DESIGN.md` + screen HTML/CSS layout inspection if CDN/render fails, or use downloaded
   classic PNGs) across placement, spacing, contrast, expanded/collapsed states, and light/dark
   parity: run `visual-parity-check.mjs` to produce a passing quantitative report + 3-up composite
   diff PNG (`[Mock | Live | Heatmap + Alignment Guides]`), visually inspect every 3-up composite
   PNG, confirm Canvas hygiene (only current and intended future state; superseded candidate nodes
   removed via `design-token-parity.mjs --check-stitch-hygiene --open-issues-from-github`), and
   record explicit visual-parity evidence in the PR `AC → Verification Evidence` table. When
   parity fails, **never pause to ask whether to update a stale mock**: check `git log` and
   linked GitHub issue history first to confirm current product intent, then run
   `stitch-baseline.mjs check-writeback --project . --stitch-project <projectId> --issue <N> --node <nodeId> --source-uri <screens/X.html> [--pinned-etag <etag>] [--diverged]`
   before any live `stitch save file --etag`: if another open issue `#B` owns that node or
   `divergedByFutureIssue === true`, do **not** overwrite live `screens/X.html` — update only
   this issue's baseline slot or local `.stitch/contracts/`. Otherwise autonomously update stale
   Stitch mocks (`--etag`), re-extract contracts/PNGs, and re-run `visual-parity-check.mjs` (or
   fix live code if it regressed); fail closed means fix findings before moving forward rather
   than halting at a failing Draft PR.
4. **Tier 3 (only if requested or pre-release)**: Full multi-platform / full E2E suite.
5. **Record the `HEAD`-bound Tier 2 stamp**:
   - If `.agents/sdlc-hooks.json` defines applicable blocking `before:verify:tier2` /
     `verify:tier2` / `after:verify:tier2` command hooks, run
     `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook verify:tier2` first (both
     `--record-tier2 --verdict PASS` and `gh pr merge` enforce a fresh passing stamp).
   - Ensure the working tree is clean (`--record-tier2` fails closed with `working_tree_dirty`
     outside active `versionBump` allowlists) and record concrete evidence:
     `node "<plugin-root>/scripts/run-hooks.mjs" --project . --record-tier2 --verdict PASS --evidence "<concrete proof>"`
     (on UI PRs with `## Design Reference` or when `requireVisualParity` /
     `visualParityRequiredPaths` applies, also pass `--visual-parity-report <json>` for each
     passing report and `--visual-parity-inspected` after visually inspecting every 3-up composite
     diff PNG; or `--verdict NOT_APPLICABLE --evidence "<reason>"` for pure refactors/helpers with
     no runtime boundary — blocked with `tier2_not_applicable_disallowed` when any changed file
     matches `tier2RequiredPaths`, and blocked with `visual_parity_required` /
     `visual_parity_uninspected` / `visual_parity_failed` / `visual_parity_missing_artifact` /
     `visual_parity_threshold_relaxed` when visual parity gates fail). Empty or missing `--evidence`
     fails closed.
   - **Tier 2 proof guardrails** (enforced deterministically by `--record-tier2` and
     `pretool-guard.mjs` when configured in `.agents/sdlc-hooks.json`):
     - **No silent threshold relaxation**: `visual-parity-check.mjs` flags `thresholdRelaxed: true`
       and `thresholdOverrides` whenever any CLI flag exceeds the configured surface/default
       threshold budget; `--record-tier2` and merge fail closed with
       `visual_parity_threshold_relaxed` unless explicitly justified with
       `--allow-threshold-override-reason "<reason>"` (recorded in the stamp for audit).
     - **Motion clip proof (`motionVideoRequiredPaths`)**: For map, overlay, camera, or animation
       changes matching `motionVideoRequiredPaths`, capture and inspect a 5–10s 30fps motion clip
       (`.mp4`/`.mov`/`.webm`) and pass `--motion-clip <path> --motion-clip-inspected` (otherwise
       fails closed with `motion_clip_required` / `motion_clip_uninspected`).
     - **Live surface / head-unit capture (`requiredLiveSurfaces`)**: Whenever changed files match
       a configured surface (e.g. `android-auto`, `carplay`), capture a live screenshot/video on
       that real surface and pass repeatable `--live-capture <surface>=<path>` for every triggered
       surface (otherwise fails closed with `live_surface_capture_required`).
     - **Unscripted adversarial check (`requireUnscriptedCheck`)**: When `true` and the diff
       matches `tier2RequiredPaths`, `visualParityRequiredPaths`, `motionVideoRequiredPaths`, or
       `requiredLiveSurfaces`, perform one unscripted adversarial check per Tier 2 pass and record
       it via `--unscripted-check "<summary>"` (otherwise fails closed with
       `unscripted_check_required`).
6. Run `after:verify:tier2` hooks if configured. If Tier 2 required any code fix, both the
   `review` and `tier2` stamps are invalidated — re-run Tier 1, delta fresh-context review
   (`--record-review --verdict PASS`), Tier 2, and `--record-tier2`.

## 6. Version, Pre-Push, PR & Auto-Merge

1. **Label-driven version & CHANGELOG bump** (when the repo has a root `VERSION` file; see [versioning.md](references/versioning.md)):
   Run `node "<plugin-root>/scripts/bump-version.mjs" --project . --issue <N> --label <labels> --title "<title>" --section <features|fixes|internal> [--entry "<plain-language user-facing note>"]`.
   - Use `--section features` or `--section fixes` with a plain-language, non-technical `--entry` (or pre-author curated `### Features` / `### Bug Fixes` bullets under `## [Unreleased]`) for end-user changes; route CI, infra, refactor, test, and tooling changes to `--section internal` (`### Internal`).
   - User-facing bullets fail closed (`changelog_internal_leak`) if they mention internal tooling, code identifiers, file paths, or infrastructure; uncurated fallbacks default safely to `### Internal`.
   - Automatically runs `before:version` hooks before file mutation and `after:version` hooks
     immediately after writing `VERSION`/`CHANGELOG.md`/mirrors.
   - Preserves valid prior `HEAD` `review` and `tier2` stamps when only `VERSION`, `CHANGELOG.md`,
     declared mirrors, and `after:version` hook outputs changed.
   - `bug` → `patch`; `enhancement` or unmatched → `minor`; `major` only when explicitly authorized.
   - Fails closed if `BREAKING` appears without explicit major authorization or on `undeclared_mirrors`.
2. **Pre-PR / Pre-Push Gates (`before:pr`, `pre-push`)**:
   Commit final changes, run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook before:pr`,
   and push (`git push` triggers `.githooks/pre-push` if installed).
   - **Docs/assets-only & Draft PRs**: Docs/static-asset diffs bypass heavy code/version gates;
     Draft PRs (`draft: true`) may be opened before final review/`VERSION` stamps.
3. **Open PR (`after:pr`)**: Use [pr-template.md](references/pr-template.md) (`Closes #N` +
   `AC → Concrete Evidence` table + Anti-Slop/Hook checks + `HEAD` review stamp + Tier 1/2/3 results),
   then run `after:pr` hooks if configured.
4. **CI & Merge Policy (`before:merge`, `after:merge`)**:
   - Run `before:merge` hooks if configured, ensure required CI checks are green, and **auto-merge**
     once Tier 1 + applicable Tier 2 + fresh-context review stamp + Tier 2 stamp + hooks + CI are
     green (`pretool-guard.mjs` deterministically enforces hooks, `VERSION` bump, `HEAD` `review`
     stamp, and `HEAD` `tier2` stamp before merge).
   - **Fail closed on missing Tier 2 or `unrunnable` hooks (exit `3`)**: If required Tier 2 proof
     or platform-mismatched hooks could not run on this host, **do not auto-merge** — leave the PR
     open, list the unrunnable items in the PR Evidence table, and prompt the user to run them on
     a supported host. (By contrast, if only live `stitch` CLI access is unavailable/unauthenticated,
     record a clear warning in the PR `Verification Summary` and evidence notes without fabricating
     visual parity; auto-merge remains allowed when Tier 1, review, and applicable non-Stitch Tier 2
     checks pass.)
   - If `origin/main` advances while open and conflicts in version/CHANGELOG files, merge/rebase `origin/main`, re-run `bump-version.mjs` cleanly, re-stamp `before:pr`, push, and merge.
   - Run `after:merge` hooks if configured (while still inside the delivery worktree).
   - If the merged issue owned a Stitch off-canvas baseline slot, run
     `node "<plugin-root>/scripts/stitch-baseline.mjs" clear --project . --stitch-project <projectId> --issue <N>`
     to mark its slot `cleared` and overwrite the slot file with `<!-- cleared -->`.
   - **Post-merge worktree cleanup**: Once the PR is confirmed merged to the remote default branch, move/target from the primary repository root (`cd <primary-repo-root>` in persistent-cwd shells) and run:
     `node "<plugin-root>/scripts/cleanup-worktree.mjs" --project "<primary-repo-root>" --worktree "<worktree-path>" --pr <N>`
     (primary checkouts no-op cleanly with `primary_worktree`; dirty, locked, unmerged, or unverifiable worktrees are preserved with a warning and manual cleanup command — never force-delete or report a merged PR as failed).
