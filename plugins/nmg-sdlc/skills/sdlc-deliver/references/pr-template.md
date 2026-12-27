# Pull Request Body Template

Use this structure when opening or updating a delivery PR via `gh api`:

```markdown
Closes #<N>

## Summary
- <1–3 concise bullets describing the delivered behavior>

## Acceptance Criteria → Verification Evidence

| AC | Criterion | Proof (Test / Live Run / Artifact) |
| --- | --- | --- |
| AC1 | <criterion summary> | `<exact command or scenario; include Stitch mockup visual-parity check when applicable>` — passed at `<short-sha>` |

## Verification Summary
- **Tier 1 & Diff Hygiene**: `<commands>` + `run-hooks.mjs --hook verify:tier1` — passed
- **Anti-Slop Review Checks**: SOLID/architecture, resilience/timeouts/disposal, cold-start/upgrade, rollout & deploy/secret-plumbing parity — audited (`0` Important findings remaining)
- **Repo Hooks (`before:pr` / `pre-push`)**: `<passed | skipped (docs/assets only) | unrunnable on <platform>: <hook ids>>`
- **Fresh-Context Review Stamp**: `PASS` at `<short-sha>` (via `run-hooks.mjs --record-review --verdict PASS`)
- **Tier 2**: `<PASS | NOT_APPLICABLE>` at `<short-sha>` (via `run-hooks.mjs --record-tier2`) — `<live stack / simulator / browser / positive-path & contract proof, or reason>` (note if unrunnable on cloud host; do not auto-merge)
- **Visual / Log Inspection**: `<screenshots/video reviewed + crash/error logs clean, or N/A>`
- **Design Reference / Stitch Parity**: `<verified against Stitch project <id> (nodes: <ids>) & DESIGN.md; visual-parity-check.mjs PASS + 3-up composite PNG ([Mock | Live | Heatmap + Alignment Guides]) inspected; design-token-parity.mjs & --check-stitch-hygiene clean; warning: stitch CLI unavailable/unauthenticated (<local fallback used | skipped>); or N/A (non-UI issue)>`
- **Version**: `<X.Y.Z>` (`<patch|minor|major>`) or `N/A (no VERSION file)`
```
