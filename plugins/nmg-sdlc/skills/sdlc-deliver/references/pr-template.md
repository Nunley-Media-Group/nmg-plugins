# Pull Request Body Template

Use this structure when opening or updating a delivery PR via `gh api`:

```markdown
Closes #<N>

## Summary
- <1–3 concise bullets describing the delivered behavior>

## Acceptance Criteria → Verification Evidence

| AC | Criterion | Proof (Test / Live Run / Artifact) |
| --- | --- | --- |
| AC1 | <criterion summary> | `<exact command or scenario>` — passed at `<short-sha>` |

## Verification Summary
- **Tier 1 & Diff Hygiene**: `<commands>` + `run-hooks.mjs --hook verify:tier1` — passed
- **Anti-Slop Review Checks**: SOLID/architecture, resilience/timeouts/disposal, cold-start/upgrade, rollout safety — audited (`0` Important findings remaining)
- **Repo Hooks (`before:pr` / `pre-push`)**: `<passed | skipped (docs/assets only) | unrunnable on <platform>: <hook ids>>`
- **Fresh-Context Review Stamp**: `PASS` at `<short-sha>` (via `run-hooks.mjs --record-review --verdict PASS`)
- **Tier 2**: `<live stack / simulator / browser case, or "N/A — <reason>">` (note if unrunnable on cloud host; do not auto-merge)
- **Visual / Log Inspection**: `<screenshots/video reviewed + crash/error logs clean, or N/A>`
- **Version**: `<X.Y.Z>` (`<patch|minor|major>`) or `N/A (no VERSION file)`
```
