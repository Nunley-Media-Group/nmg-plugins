# nmg-sdlc

Harness-agnostic freeflow software delivery for **Claude Code** (CLI, Desktop, and Projects 2.0), **Google Antigravity**, and **OpenAI Codex**:

**GitHub Issue (GWT Acceptance Criteria + `blocked-by`) → Harness-Owned Freeflow Delivery (`sdlc-deliver`) → Tiered Live Verification & Inspected Evidence → Fresh-Context Review → Label-Driven Version Bump → Auto-Merge**

## Prerequisites

- **Node.js 20+** (`node --version`)
- **Git** with an `origin` GitHub remote
- **Authenticated GitHub CLI (`gh`)** with repo write permissions (scripts use REST `gh api` only so Projects 2.0 cloud sessions work cleanly)

## Installation

### Claude Code
```bash
claude plugin marketplace add Nunley-Media-Group/nmg-plugins
claude plugin install nmg-sdlc@nmg-plugins
```

### Google Antigravity
```bash
agy plugin install https://github.com/Nunley-Media-Group/nmg-sdlc
```
Or clone [Nunley-Media-Group/nmg-plugins](https://github.com/Nunley-Media-Group/nmg-plugins) and install `./plugins/nmg-sdlc` (or inherit its `plugins.json`).

### OpenAI Codex
```bash
codex plugin marketplace add Nunley-Media-Group/nmg-plugins --ref main
codex plugin add nmg-sdlc@nmg-plugins
```

*(Optional Codex subagent cost control)* — add lightweight TOML profiles under `~/.codex/agents/` (`explorer.toml`, `worker.toml`, `reviewer.toml`) pointing to your preferred fast vs reasoning models; `sdlc-deliver` uses them when present.

## Skills

| Skill | Purpose |
| --- | --- |
| `sdlc-deliver` | Freeflow delivery for *"all issues for feature X"*, `#N #M`, `#N`, or current branch — enforces multi-layer BDD/unit tests, live Tier 2 proof, inspected visual/log evidence (including optional Google Stitch Canvas & `DESIGN.md` fidelity audits), fresh-context review against `REVIEW.md`, label-driven `bump-version.mjs`, auto-merge (failing closed if Tier 2 cannot run on the host), and fail-safe post-merge worktree cleanup (`scripts/cleanup-worktree.mjs`). |
| `sdlc-draft-issue` | Repo-grounded code/UX impact analysis, stack/SOLID architecture guidance, and open-issue overlap check (`scripts/find-overlapping-issues.mjs`) → reuse, update via REST `PATCH`, narrow, or create `enhancement`/`bug` GitHub issues with Given/When/Then ACs, proactive Google Stitch Canvas mockup updates and `## Design Reference` metadata for UI issues when available, and official REST `blocked-by` edges. |
| `sdlc-onboard` | Scaffolds minimal `AGENTS.md` + `REVIEW.md` on new repos, or upgrades existing repositories to v6 by distilling useful steering and cleaning up legacy artifacts. |
| `sdlc-retro` | Prune-first hygiene: trims stale/redundant rules from `AGENTS.md` and `REVIEW.md`, then extracts 1–3 high-signal rules from recent merged PRs. |

## Repository Conventions

Target repos use plain Markdown:
- **`AGENTS.md`** (≤ 150 lines): Thin routing manifest, verification tiers, `/learn` routing rule, and optional `## Versioning` mirror table. (Claude Code v2.1.277+, Antigravity, and Codex all read `AGENTS.md` natively when no `CLAUDE.md` exists.)
- **`REVIEW.md`** (≤ 120 lines / ≤ 30 rules): Defect-class checklist loaded on demand during fresh-context code review.
- **`VERSION` + `CHANGELOG.md`** (optional): Driven automatically by `scripts/bump-version.mjs` (`bug` → patch, `enhancement`/unmatched → minor, explicit-only major).
- **Google Stitch Canvas & `DESIGN.md`** (optional, UI issues only): Issues with `## Design Reference` or Stitch Canvas URLs use `scripts/stitch-design-ref.mjs` to fetch `DESIGN.md` and screen HTML into scratch storage for fresh-context design review and Tier 2 side-by-side visual parity (non-UI issues skip cleanly; missing/unauthenticated `stitch` CLI falls back to local `DESIGN.md` and warns in the PR summary without blocking auto-merge).
