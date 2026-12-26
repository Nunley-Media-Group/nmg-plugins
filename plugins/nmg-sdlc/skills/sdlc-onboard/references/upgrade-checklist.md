# Legacy `nmg-sdlc` (v3/v4/v5) & Partial-Migration → v6 Upgrade Checklist

Follow `Distill → Preserve → Clean` in order so zero active requirements, queued
changelog entries, or project-specific tooling are lost.

## 1. Distill Useful Steering (With Anti-Bloat Filter)

Read `CLAUDE.md`, `steering/manifest.json`, `steering/snippets/*`, `steering/retrospective.md`, and any existing `AGENTS.md`:
- Keep only **non-discoverable commands**, **hard runtime invariants**, **`## Versioning` mirror rows** (populate `## Versioning` for every manifest matching `VERSION`), and **recurring defect classes**.
- Remove conflicting legacy versioning rules (such as "do not bump `VERSION` on PRs" or "`changes/*.md` fragment-only" instructions) so `sdlc-deliver` can manage `VERSION` and `CHANGELOG.md`.
- Drop generic coding advice (model patches) and facts obvious from `package.json` / `pubspec.yaml` / `pyproject.toml`.
- Write:
  - `AGENTS.md` (≤ 150 lines; include concise `.agents/sdlc-hooks.json` + `.githooks/pre-push` usage context and create scoped `<area>/AGENTS.md` for large sub-packages).
  - `REVIEW.md` (≤ 120 lines / ≤ 30 rules).
  - `.agents/sdlc-hooks.json` (scaffold from `templates/sdlc-hooks.json`, auto-detecting existing linters/analyzers/tests, optional blocking `verify:tier2` hooks, `tier2RequiredPaths` globs for runtime/UI paths, and any `after:version` artifact generators) + `.githooks/pre-push` (`chmod +x` from `templates/githooks-pre-push`, configured via `git config core.hooksPath .githooks`). Verify every `requires` binary on the current OS.
  - `steering/test-selection.md` (only if the repo has selective E2E/device routing rules).

## 2. Backfill Open Issues & Fold Queued Changelog Fragments

1. **Backfill open issues before removing `specs/`**:
   - Fetch open issues via REST: `gh api repos/{owner}/{repo}/issues --method GET -f state=open -f per_page=100`.
   - For each open issue `#N` that has a matching `specs/{N}-*/` folder, compare `requirements.md` / `design.md` against the GitHub issue body.
   - If material Given/When/Then ACs or technical constraints exist only in `specs/{N}-*/`, append them to the GitHub issue via REST `gh api repos/{owner}/{repo}/issues/{N} --method PATCH -f body=...`.
2. **Fold queued changelog fragments before removing `changes/` or `changelog.d/`**:
   - Inspect `changes/` and `changelog.d/` for any non-empty fragment files (e.g., `changes/*.md`, `changelog.d/*`).
   - Fold all queued entries into `CHANGELOG.md` (under `## [Unreleased]` or the matching release section, preserving issue citations like `(#N)`), and sync `VERSION` and declared mirrors if queued fragments represent unreleased bumps — **before** deleting `changes/` or `changelog.d/`.

## 3. Preserve & Audit Project-Specific Skills

- Inspect `.claude/skills/` and `.claude/agents/`. Move non-SDLC project skills (e.g., `deploy-prod`, `release`, `create-worktree`, domain helpers) to `.agents/skills/` and update any internal `CLAUDE.md` references to `AGENTS.md`.
- **Audit existing `.agents/skills/`**:
  - Retire shadowing repo-local delivery skills (such as `.agents/skills/deliver/`) that conflict with `nmg-sdlc`'s `sdlc-deliver`.
  - Inspect preserved skills (such as `release`) and remove stale `changes/` fragment assembly or repo-local `bump-version` script steps so they align with `VERSION` + `CHANGELOG.md`.

## 4. Remove Obsolete Artifacts, Duplicate Tooling & Existing CI Gates

- **Delete legacy `nmg-sdlc` workflows & embedded gate jobs**:
  - Delete `.github/workflows/nmg-sdlc-contribution-gate.yml` and any other `nmg-sdlc`-only workflow.
  - Inspect remaining `.github/workflows/*.yml` files and remove any `nmg-sdlc`-specific gate jobs/steps (spec-archive checks, `nmg-sdlc/gate` commit-status jobs, `steering/manifest.json` / `sdlc-models` gate jobs) while preserving real build, lint, test, and deploy workflows.
- **Clean GitHub Branch Protection & Repository Rulesets**:
  - Resolve default branch via `gh api repos/{owner}/{repo} --jq .default_branch`.
  - Check rulesets (`gh api repos/{owner}/{repo}/rulesets`) and branch protection (`gh api repos/{owner}/{repo}/branches/{default}/protection/required_status_checks`).
  - Remove required status checks belonging to deleted `nmg-sdlc` gates (`nmg-sdlc/gate`, `Contribution Gate`, `nmg-sdlc-contribution-gate`, etc.) via REST `PUT`/`PATCH` so PRs never hang waiting on removed checks.
  - If the current token lacks repository admin permission, print the exact ruleset/protection names and status checks that must be removed in GitHub Settings.
- **Delete obsolete templates, duplicate scripts, and instruction shims**:
  - Delete `.github/ISSUE_TEMPLATE/nmg-sdlc-ready-issue.yml` and any repo-local `nmg-sdlc` gate/evidence scripts.
  - Remove duplicate repo-local `scripts/bump-version.*` scripts and their unit tests once `AGENTS.md` `## Versioning` mirrors are verified against `nmg-sdlc`'s `bump-version.mjs`.
  - Delete `CLAUDE.md` and `.claude/CLAUDE.md` (Claude Code, Codex, and Antigravity all read `AGENTS.md`). **Warn the user** if an untracked `CLAUDE.local.md` exists, because it prevents Claude Code from falling back to `AGENTS.md`.
  - Before deleting `specs/`, `changes/`, or `changelog.d/`, search repo tests, lint scripts, and CI guards for references to `specs/`, `changes/`, or `changelog.d/` and update or remove obsolete path assertions so deletion does not break checks.
  - Delete `specs/` (and legacy `.codex/specs/`), `changes/` and `changelog.d/` (**only after** folding all queued fragments into `CHANGELOG.md` in Section 2), `.nmg-sdlc/`, and obsolete `steering/` files (`manifest.json`, `modules/`, `sdlc-models.json`, `test-layers.json`, `test-coverage.json`, `retrospective-state.json`, `retrospective.md`, `snippets/` — removing `steering/` completely if nothing like `test-selection.md` remains).
  - Remove obsolete SDLC meta-tests (tests that solely asserted on `steering/manifest.json` or `sdlc-models.json`) and stale references to `CLAUDE.md` / `specs/` / `changes/` / `/sdlc-write-spec` in `README.md`, `CONTRIBUTING.md`, and `.gitignore`.
