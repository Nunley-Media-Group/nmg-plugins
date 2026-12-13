---
name: sdlc-deliver
description: >-
  Deliver GitHub issues or features end-to-end with harness-owned freeflow
  execution, multi-layer BDD/unit tests, live Tier 2 verification, inspected
  visual/log evidence, fresh-context code review, label-driven versioning, and
  auto-merge. Use for requests like "deliver all issues for feature X",
  "/sdlc-deliver #101", or shipping current branch changes.
---

# SDLC Deliver

Freeflow, outcome-driven delivery. Your host harness owns **how** you explore,
plan, branch/worktree, parallelize, and implement — no artificial phase walls.
This skill enforces **what must be proven** before code merges.

## 1. Resolve Scope & Project Rules

Resolve scripts relative to this plugin root (`<plugin-root>` = parent of `skills/sdlc-deliver/`).

- **Multi-issue / feature requests** (e.g. *"deliver all issues for feature X"* or `#574 #575`):
  Run `node "<plugin-root>/scripts/ready-set.mjs" --project . [--filter "<keyword-or-milestone>"]`
  (REST-only `gh api`, no `specs/` or `spec-created` needed). Respect GitHub's native
  `blockedBy` ordering and deliver **1 PR per issue** (`Closes #N`) by default unless
  the user explicitly asked for a single combined PR.
- **Single issue / current branch**: Fetch issue `#N` via `gh api repos/{owner}/{repo}/issues/<N>`
  (derive `owner/repo` from `git remote get-url origin`; avoid GraphQL/`gh issue view`).
- Read the repo's `AGENTS.md` (plus scoped subdir `AGENTS.md` in touched areas),
  `REVIEW.md`, and optional `steering/test-selection.md`.
- **Versioning & onboarding conflict preflight**: If a root `VERSION` file exists,
  check whether `AGENTS.md` lacks a `## Versioning` table, explicitly forbids PR
  version bumps (e.g. legacy `changes/*.md` fragment workflows), or a shadowing
  repo-local delivery skill (such as `.agents/skills/deliver/`) exists. If any
  conflict is detected, pause and ask the user whether to run `/sdlc-onboard` first
  or intentionally skip bumping for this PR — never silently skip `bump-version.mjs`.

## 2. Harness-Aware Orchestration & Cost Control

Follow [harness-adapters.md](references/harness-adapters.md) for your runtime:
- **Antigravity / Claude Projects 2.0**: Stay in the native orchestrator / thread model.
- **Standalone Claude Code CLI/Desktop**: Main Opus session orchestrates and delegates
  exploration (`haiku`), scoped implementation (`sonnet`), and fresh-context review (`sonnet`).
- **Standalone Codex**: Coordinate via `spawn_agent` / `--worktree` using `~/.codex/agents/*.toml`
  profiles when configured, and `codex review` / read-only subagent for review.

## 3. Build, Test & Verify (The Proof Bar)

See [verification-standards.md](references/verification-standards.md) for full details:

1. **Executable BDD + Multi-Layer Tests**: Map every issue Acceptance Criterion (`AC1..ACk`)
   to executable BDD scenarios (`*.feature` / behavioral tests) plus targeted unit/native
   tests across every touched runtime layer.
2. **Tiered, Diff-Scoped Checks**:
   - **Tier 1 (always)**: Fast static analysis/lint/typecheck + diff-scoped unit/BDD/native tests.
   - **Tier 2 (mandatory for runtime/UI/API/DB/native boundaries)**: Prove it **live**
     against the real running stack, simulator/emulator/head-unit, or browser. Never treat
     mocked unit tests alone as boundary proof.
   - **Tier 3 (only if requested or pre-release)**: Full multi-platform / full E2E suite.
3. **Stale Test Cleanup Sweep**: Sweep unit, widget, BDD, and E2E/integration tests,
   step definitions, helpers, and robots in touched and related areas — update out-of-date
   assertions or locators to match current behavior, and delete orphaned BDD step files,
   dead helpers, skipped/disabled tests, and tests for removed behavior.
4. **Capture & Self-Inspect Evidence**: For UI, mobile, web, or head-unit changes, capture
   real screenshots and/or screen recordings and **actively inspect the images, video frames,
   and runtime/crash logs** before claiming done.

## 4. Fresh-Context Code Review (Mandatory)

Never rely solely on the authoring context to audit its own diff. Dispatch an independent
read-only reviewer over `git diff <base>...HEAD` using [reviewer-prompt.md](references/reviewer-prompt.md)
against the issue's ACs and repo `REVIEW.md`. Fix valid findings and re-run affected checks.

## 5. Version, PR & Auto-Merge

1. **Label-driven version & CHANGELOG bump** (when the repo has a root `VERSION` file; see [versioning.md](references/versioning.md)):
   Run `node "<plugin-root>/scripts/bump-version.mjs" --project . --issue <N> --label <labels> --title "<title>"`.
   - `bug` → `patch`; `enhancement` or unmatched → `minor`; `major` only when explicitly authorized.
   - Fails closed if `BREAKING` appears without explicit major authorization.
   - Fails closed with `undeclared_mirrors` if `AGENTS.md` lacks `## Versioning` while standard manifests match `VERSION` (pass `--allow-no-mirrors` only when intentionally bumping `VERSION` alone).
2. **Open PR**: Use [pr-template.md](references/pr-template.md) (`Closes #N` + `AC → Concrete Evidence` table + Tier 1/2/3 results).
3. **CI & Merge Policy**:
   - **Always auto-merge** once Tier 1 + applicable Tier 2 + fresh-context review + required CI checks are green.
   - **Fail closed on missing Tier 2**: If required Tier 2 live/simulator proof could not run on this host (e.g. a cloud container), **do not auto-merge** — leave the PR open, list the unrunnable Tier 2 checks in the PR Evidence table, and prompt/card the user to run them locally.
   - If `origin/main` advances while open and conflicts in version/CHANGELOG files, merge/rebase `origin/main` and re-run `bump-version.mjs` cleanly.
