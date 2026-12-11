# Legacy `nmg-sdlc` (v3/v4/v5) → v6 Upgrade Checklist

Follow `Distill → Preserve → Clean` in order so zero active requirements or
project-specific tooling are lost.

## 1. Distill Useful Steering (With Anti-Bloat Filter)

Read `CLAUDE.md`, `steering/manifest.json`, `steering/snippets/*`, and `steering/retrospective.md`:
- Keep only **non-discoverable commands**, **hard runtime invariants**, **`## Versioning` mirror rows**, and **recurring defect classes**.
- Drop generic coding advice (model patches) and facts obvious from `package.json` / `pubspec.yaml` / `pyproject.toml`.
- Write:
  - `AGENTS.md` (≤ 150 lines; create scoped `<area>/AGENTS.md` for large sub-packages).
  - `REVIEW.md` (≤ 120 lines / ≤ 30 rules).
  - `steering/test-selection.md` (only if the repo has selective E2E/device routing rules).

## 2. Backfill Open Issues Before Removing `specs/`

1. Fetch open issues via REST: `gh api repos/{owner}/{repo}/issues --method GET -f state=open -f per_page=100`.
2. For each open issue `#N` that has a matching `specs/{N}-*/` folder, compare `requirements.md` / `design.md` against the GitHub issue body.
3. If material Given/When/Then ACs or technical constraints exist only in `specs/{N}-*/`, append them to the GitHub issue via REST `gh api repos/{owner}/{repo}/issues/{N} --method PATCH -f body=...`.

## 3. Preserve Project-Specific Skills

- Inspect `.claude/skills/` and `.claude/agents/`. Move non-SDLC project skills (e.g., `deploy-prod`, `release`, `create-worktree`, domain helpers) to `.agents/skills/` and update any internal `CLAUDE.md` references to `AGENTS.md`.

## 4. Remove Obsolete Artifacts & Existing CI Gates

- **Delete legacy `nmg-sdlc` workflows & embedded gate jobs**:
  - Delete `.github/workflows/nmg-sdlc-contribution-gate.yml` and any other `nmg-sdlc`-only workflow.
  - Inspect remaining `.github/workflows/*.yml` files and remove any `nmg-sdlc`-specific gate jobs/steps (spec-archive checks, `nmg-sdlc/gate` commit-status jobs, `steering/manifest.json` / `sdlc-models` gate jobs) while preserving real build, lint, test, and deploy workflows.
- **Clean GitHub Branch Protection & Repository Rulesets**:
  - Resolve default branch via `gh api repos/{owner}/{repo} --jq .default_branch`.
  - Check rulesets (`gh api repos/{owner}/{repo}/rulesets`) and branch protection (`gh api repos/{owner}/{repo}/branches/{default}/protection/required_status_checks`).
  - Remove required status checks belonging to deleted `nmg-sdlc` gates (`nmg-sdlc/gate`, `Contribution Gate`, `nmg-sdlc-contribution-gate`, etc.) via REST `PUT`/`PATCH` so PRs never hang waiting on removed checks.
  - If the current token lacks repository admin permission, print the exact ruleset/protection names and status checks that must be removed in GitHub Settings.
- **Delete obsolete templates, scripts, and instruction shims**:
  - Delete `.github/ISSUE_TEMPLATE/nmg-sdlc-ready-issue.yml` and any repo-local `nmg-sdlc` gate/evidence scripts.
  - Delete `CLAUDE.md` and `.claude/CLAUDE.md` (Claude Code, Codex, and Antigravity all read `AGENTS.md`). **Warn the user** if an untracked `CLAUDE.local.md` exists, because it prevents Claude Code from falling back to `AGENTS.md`.
  - Delete `specs/` (and legacy `.codex/specs/`), `changes/` (if migrating back to `VERSION` + `CHANGELOG.md`), `.nmg-sdlc/`, and obsolete `steering/` files (`manifest.json`, `modules/`, `sdlc-models.json`, `test-layers.json`, `test-coverage.json`, `retrospective-state.json`, `retrospective.md`, `snippets/` — removing `steering/` completely if nothing like `test-selection.md` remains).
  - Remove obsolete SDLC meta-tests (tests that solely asserted on `steering/manifest.json` or `sdlc-models.json`) and stale references to `CLAUDE.md` / `specs/` / `/sdlc-write-spec` in `README.md`, `CONTRIBUTING.md`, and `.gitignore`.
