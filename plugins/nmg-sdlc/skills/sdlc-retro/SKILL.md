---
name: sdlc-retro
description: >-
  Prune-first hygiene and retrospective skill: audits AGENTS.md and REVIEW.md to
  remove stale or redundant bloat, graduates mechanical rules to automated checks,
  and extracts 1–3 high-signal rules from recent merged PRs.
---

# SDLC Retro (Prune-First Hygiene)

Keep `AGENTS.md` (≤ 150 lines) and `REVIEW.md` (≤ 120 lines / ≤ 30 rules) sharp,
accurate, and free of context rot. No state files.

## Step 1: Prune First

Read root `AGENTS.md`, any scoped subdirectory `AGENTS.md`, and `REVIEW.md`:
1. **Dead references**: Remove bullets pointing to deleted files, symbols, or retired workflows.
2. **Graduated rules**: Remove prose bullets that CI, linters, typechecks, or unit tests already enforce.
3. **Model patches & discoverable facts**: Remove generic coding advice and facts obvious from manifests (`package.json`, `pyproject.toml`, `Makefile`).
4. **Consolidate**: Merge overlapping bullets into one crisp declarative rule (no ALL-CAPS emphasis).

## Step 2: Extract Selectively

1. Fetch recent merged PRs via REST:
   `gh api "repos/{owner}/{repo}/pulls?state=closed&sort=updated&direction=desc&per_page=20"`
   (keep merged PRs only; inspect PR descriptions/review comments for bug fixes or churn).
2. Propose **at most 1–3** additions that pass the **3-bucket admission gate**
   (only non-obvious repo decisions → `AGENTS.md`, or recurring defect classes → `REVIEW.md`).
3. **Sensors over guides**: If a recurring bug can be caught by a small linter rule,
   unit test, or scanner script, recommend automating it instead of adding prose.
4. Respect the size budget (**one-in, one-out** if near the cap) so net file size
   stays flat or shrinks, and confirm edits with the user before writing.
