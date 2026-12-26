---
name: sdlc-onboard
description: >-
  Onboard a greenfield or brownfield repository to nmg-sdlc v6, or upgrade an
  existing nmg-sdlc (v3/v4/v5) repository by distilling useful steering into
  lean AGENTS.md and REVIEW.md, scaffolding .agents/sdlc-hooks.json and
  .githooks/pre-push, and removing obsolete specs, manifests, CLAUDE.md, and CI gates.
---

# SDLC Onboard & Upgrade

Set up a repository with the minimal, high-leverage v6 layout (`AGENTS.md`,
`REVIEW.md`, `.agents/sdlc-hooks.json`, `.githooks/pre-push`, optional
`steering/test-selection.md`), or migrate an existing v3/v4/v5 repository cleanly
without losing active backlog context.

## Mode Detection

Inspect the repository root first:
- **Legacy `nmg-sdlc` or partial-migration drift detected** if ANY of the following exist:
  - Legacy v3–v5 markers: `steering/manifest.json`, `specs/`, `CLAUDE.md`, `.nmg-sdlc/`, or
    `.github/workflows/nmg-sdlc-contribution-gate.yml`
  - Partial-migration / conflict markers: `changes/`, `changelog.d/`, repo-local
    `scripts/bump-version.*`, `.agents/skills/deliver/`, or a root `VERSION` file without a
    `## Versioning` table in `AGENTS.md`, or missing `.agents/sdlc-hooks.json` / `.githooks/pre-push`
  → follow **Upgrade & Conflict Cleanup Flow** and [upgrade-checklist.md](references/upgrade-checklist.md).
- **Fresh / greenfield / brownfield repo** → follow **Onboard Flow**.

## Onboard Flow (New to `nmg-sdlc`)

1. Inspect tech stack, package manifests, linters/analyzers, test runners, and CI workflows read-only.
2. Scaffold from packaged templates:
   - Root `AGENTS.md` ([AGENTS.md template](templates/AGENTS.md)) — keep **≤ 150 lines**;
     act as a thin routing manifest (commands, invariants, `.agents/sdlc-hooks.json` usage context,
     `## Versioning` mirror table if `VERSION` exists, and the `/learn` routing rule). Never create `CLAUDE.md`.
   - `REVIEW.md` ([REVIEW.md template](templates/REVIEW.md)) — keep **≤ 120 lines / ≤ 30 rules**.
   - `.agents/sdlc-hooks.json` ([hooks template](templates/sdlc-hooks.json)) — auto-detect existing
     linters, static analyzers, and test/complexity scripts (e.g., `package.json` scripts, `ruff`,
     `dart analyze`, `golangci-lint`) and populate starter `before:verify:tier1` / `pre-push` hooks
     (adding `platforms` and `requires` where OS-specific), optional blocking `verify:tier2` hooks,
     and `tier2RequiredPaths` globs for user-facing/runtime paths where `NOT_APPLICABLE` must be blocked.
   - `.githooks/pre-push` ([pre-push template](templates/githooks-pre-push)) — copy executable hook
     (`chmod +x .githooks/pre-push`) and activate `git config core.hooksPath .githooks` (inherited
     automatically by git worktrees).
   - Optional `steering/test-selection.md` ([test-selection.md template](templates/test-selection.md))
     only for repos with heavy E2E/device/integration suites.
3. Verify `requires` binaries for the current OS (report any missing tools explicitly) and run the
   repo's Tier 1 tests + `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook verify:tier1`
   to confirm everything passes.

## Upgrade & Conflict Cleanup Flow (`Distill → Preserve → Clean`)

Execute all steps in [upgrade-checklist.md](references/upgrade-checklist.md):

1. **Distill**: Extract non-obvious build/test commands, hard invariants, `## Versioning`
   mirrors (for every manifest matching `VERSION`), and recurring defect classes from legacy
   `CLAUDE.md`, `steering/manifest.json`, `steering/snippets/*`, and `steering/retrospective.md`
   into lean `AGENTS.md` (≤ 150 lines) and `REVIEW.md` (≤ 120 lines), applying the 3-bucket
   anti-bloat filter and removing conflicting PR-bump bans.
2. **Scaffold deterministic hooks**: Create `.agents/sdlc-hooks.json` (preserving or auto-detecting
   repo linters/analyzers + `after:version` artifact generators) and `.githooks/pre-push`
   (`chmod +x`, `git config core.hooksPath .githooks`), verify `requires` binaries for the current OS,
   and add concise hook-usage context to `AGENTS.md`.
3. **Backfill open issues & fold queued changelog fragments**: Check open GitHub issues via
   REST `gh api` and append missing material ACs/constraints from `specs/{N}-*/` before
   deleting `specs/`. Before deleting `changes/` or `changelog.d/`, fold all non-empty
   queued fragment files into `CHANGELOG.md` (and sync `VERSION`/mirrors if appropriate).
4. **Preserve & audit project-specific skills**: Move valuable project-specific skills from
   `.claude/skills/` to `.agents/skills/`, and audit existing `.agents/skills/` to retire
   shadowing delivery skills (e.g. `.agents/skills/deliver/`) and strip stale fragment-bump
   steps from preserved skills (e.g. `release`).
5. **Remove obsolete artifacts, duplicate tooling & CI gates**: Check repo tests/guards
   referencing `specs/`, `changes/`, or `changelog.d/` before deleting those directories;
   remove duplicate repo-local `scripts/bump-version.*` scripts/tests; delete `CLAUDE.md`,
   `.claude/CLAUDE.md` (warn if `CLAUDE.local.md` exists), `specs/`, `changes/`,
   `changelog.d/`, legacy `steering/*`, `.nmg-sdlc/`, obsolete SDLC meta-tests,
   `.github/workflows/nmg-sdlc-contribution-gate.yml`, embedded gate jobs,
   `.github/ISSUE_TEMPLATE/nmg-sdlc-ready-issue.yml`, and strip deleted `nmg-sdlc` required
   status checks from GitHub branch protection / rulesets via REST `gh api`.
6. **Verify**: Run the repo's fast Tier 1 build/lint/test suite and
   `run-hooks.mjs --project . --hook verify:tier1` to confirm the cleanup broke zero real tests.
