# NMG SDLC Rules

- **GitHub issues are the spec**: Define behavior with observable Given/When/Then acceptance criteria in GitHub issues and official `blocked-by` edges via REST API. Never commit a `specs/` directory.
- **Anti-slop delivery bar & proof sequence**: Use `sdlc-deliver` (`Tier 1 + Diff Hygiene → Fresh-Context Review (HEAD stamp) → Tier 2 Live Proof (HEAD stamp) → Label-Driven Version Bump → Pre-Push/PR → Auto-Merge`). Enforce multi-layer BDD/unit tests, stale-test cleanup sweeps, **zero-waiver handling of encountered failing tests** (never waive a pre-existing failure — inspect `git log` first to confirm latest product intent, then fix either the drifted test or the regressed implementation so every encountered test passes before merging), SOLID/architecture modularity, resilience (wall-clock timeouts, cancellation, disposal guards), cold-start/upgrade safety, rollout compatibility, and inspected screenshots/videos/logs.
- **Deterministic hooks & guards**: Built-in diff hygiene (`verify:tier1`, `before:pr`, `pre-push`) plus repo-level `before`/`after` hooks in `.agents/sdlc-hooks.json` run via `scripts/run-hooks.mjs` (automatically chained inside `bump-version.mjs`), `.githooks/pre-push`, and plugin `PreToolUse` guards (`scripts/pretool-guard.mjs`). Never pass `--no-verify` or set `NMG_SDLC_BYPASS=1`.
- **Instruction hygiene & `/learn` routing**:
  - Recurring defect classes & review checks → repo `REVIEW.md` (≤ 30 rules / ≤ 120 lines).
  - Non-obvious repo workflow, build, or tooling invariants → repo `AGENTS.md` (≤ 150 lines) or scoped subdir `AGENTS.md`.
  - Cross-project personal preferences → user global rules.
  - **3-bucket filter**: Reject generic model patches and facts discoverable from config/files. Keep and condense only non-obvious repo decisions and recurring defect classes.
  - **Sensors over guides**: If a linter, typecheck, test, or small scanner script can enforce a rule deterministically, automate it in `.agents/sdlc-hooks.json` instead of adding prose.
  - **One-in, one-out**: Adding a rule near a file's budget requires merging or retiring an older/weaker one.
