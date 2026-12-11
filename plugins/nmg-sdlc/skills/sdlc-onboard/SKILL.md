---
name: sdlc-onboard
description: >-
  Onboard a greenfield or brownfield repository to nmg-sdlc v6, or upgrade an
  existing nmg-sdlc (v3/v4/v5) repository by distilling useful steering into
  lean AGENTS.md and REVIEW.md and removing obsolete specs, manifests, CLAUDE.md,
  and CI gates.
---

# SDLC Onboard & Upgrade

Set up a repository with the minimal, high-leverage v6 layout (`AGENTS.md`,
`REVIEW.md`, optional `steering/test-selection.md`), or migrate an existing
v3/v4/v5 repository cleanly without losing active backlog context.

## Mode Detection

Inspect the repository root first:
- **Legacy `nmg-sdlc` detected** if any of `steering/manifest.json`, `specs/`,
  `CLAUDE.md`, `.nmg-sdlc/`, or `.github/workflows/nmg-sdlc-contribution-gate.yml`
  exist → follow **Upgrade Flow** and [upgrade-checklist.md](references/upgrade-checklist.md).
- **Fresh / greenfield / brownfield repo** → follow **Onboard Flow**.

## Onboard Flow (New to `nmg-sdlc`)

1. Inspect tech stack, package manifests, test runners, and CI workflows read-only.
2. Scaffold from packaged templates:
   - Root `AGENTS.md` ([AGENTS.md template](templates/AGENTS.md)) — keep **≤ 150 lines**;
     act as a thin routing manifest (commands, invariants, scoped subdir
     `AGENTS.md` pointers, `## Versioning` mirror table if `VERSION` exists, and
     the `/learn` routing rule). Never create `CLAUDE.md`.
   - `REVIEW.md` ([REVIEW.md template](templates/REVIEW.md)) — keep **≤ 120 lines / ≤ 30 rules**.
   - Optional `steering/test-selection.md` ([test-selection.md template](templates/test-selection.md))
     only for repos with heavy E2E/device/integration suites.
3. Verify the repo's existing tests pass, then report created/updated files.

## Upgrade Flow (`Distill → Preserve → Clean`)

Execute all steps in [upgrade-checklist.md](references/upgrade-checklist.md):

1. **Distill**: Extract non-obvious build/test commands, hard invariants, `## Versioning`
   mirrors, and recurring defect classes from legacy `CLAUDE.md`, `steering/manifest.json`,
   `steering/snippets/*`, and `steering/retrospective.md` into lean `AGENTS.md`
   (≤ 150 lines) and `REVIEW.md` (≤ 120 lines), applying the 3-bucket anti-bloat filter.
2. **Backfill open issues before deleting `specs/`**: Check open GitHub issues via
   REST `gh api`. If an open issue has material ACs/constraints present only in
   `specs/{N}-*/` and missing from the GitHub issue body, update the issue body
   via REST `PATCH` first. (Closed issues' specs remain in Git history.)
3. **Preserve non-SDLC skills**: Move any valuable project-specific skills from
   `.claude/skills/` to `.agents/skills/` before cleaning `.claude/`.
4. **Remove obsolete artifacts & CI gates**: Delete `CLAUDE.md`, `.claude/CLAUDE.md`
   (warn if `CLAUDE.local.md` exists), `specs/`, legacy `steering/*`, `.nmg-sdlc/`,
   obsolete SDLC meta-tests, `.github/workflows/nmg-sdlc-contribution-gate.yml`,
   embedded gate jobs, `.github/ISSUE_TEMPLATE/nmg-sdlc-ready-issue.yml`, and
   strip deleted `nmg-sdlc` required status checks from GitHub branch protection /
   rulesets via REST `gh api`.
5. **Verify**: Run the repo's fast Tier 1 build/lint/test suite to confirm the
   cleanup broke zero real tests.
