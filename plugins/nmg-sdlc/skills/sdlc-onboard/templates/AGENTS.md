# <Project Name> — Agent Workspace Rules

<1–2 line summary of the project architecture and primary sub-packages.>

## Delivery & Verification

- **Freeflow delivery**: Use `sdlc-deliver` (`Plan → Build → Tiered Verify → Fresh Review → Bump & Merge`).
- **Tier 1 (always)**: `<fast typecheck, lint, and affected unit/BDD test commands>`
- **Tier 2 (runtime/boundary changes)**: `<focused integration/E2E command against local stack/device>`
- **Tier 3 (pre-release / explicit only)**: `<full suite command>`
- **Review**: Run an independent read-only review against `REVIEW.md` and issue ACs before opening/merging a PR.

## Hard Invariants

- <Non-obvious environment paths, launchers, or forbidden patterns that agents cannot infer from config files.>

## Instruction Hygiene (`/learn` Routing)

- Recurring defect classes & review blind spots → `REVIEW.md` (≤ 120 lines / ≤ 30 rules).
- Non-obvious repo workflow/tooling invariants → `AGENTS.md` (≤ 150 lines) or scoped subdir `AGENTS.md`.
- Personal habits → user global rules. Reject generic model patches and file-discoverable facts; prefer automated checks over prose.

## Versioning

| File | Field |
| --- | --- |
| `package.json` | `version` |
