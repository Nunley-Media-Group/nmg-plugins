# Review Instructions

Fresh-context review checklist. Keep concise (≤ 120 lines / ≤ 30 rules); graduate
mechanical rules to `.agents/sdlc-hooks.json` or linters/tests when possible.

## What Important Means

Reserve **Important** for defects that break issue ACs, violate SOLID/architecture boundaries,
introduce resilience/lifecycle or cold-start/upgrade bugs, corrupt data, leak secrets/auth,
break rollout compatibility, or let a gate pass on stale or mocked evidence.
Cap **Nits** at 5 per review with clear fixes.

## Always Check

- **AC & BDD coverage**: Every new/changed user-facing or API behavior has an executable
  BDD scenario or behavioral test matching the issue ACs.
- **Branch & error-path coverage**: Every new/changed conditional branch, fallback, or error
  handler has a test assertion exercising both outcomes.
- **SOLID & architecture**: Flag God-file/complexity creep, missing dependency injection,
  layer/import-cycle violations, duplicated logic clones, unjustified lint/type suppressions,
  and (when present on the issue) unaddressed `## Impact Analysis` code/UX surfaces or drift
  from `## Implementation Guidance` stack/SOLID boundaries.
- **Resilience & lifecycle**: Flag outbound HTTP/network calls missing wall-clock timeouts or
  cancellation, unguarded async callbacks after disposal/unmount, and blocking startup paths.
- **Cold-start & upgrade safety**: Verify cold-start empty-cache behavior and fresh-install vs.
  upgrade state/schema preservation (no silent data loss or stale in-memory-only assumptions).
- **Rollout & cutover safety**: Flag breaking IaC, secret/env, schema, or store-metadata changes
  that fail on staggered or unmigrated rollouts.
- **Runtime boundary proof**: New/changed HTTP, DB, UI, or native boundaries are scheduled/verified
  live in Tier 2 (and screenshots/videos/crash logs inspected when visual).
- **Design reference parity (when present)**: When an issue includes `## Design Reference` or Stitch
  Canvas URLs, audit tokens, layout hierarchy, component states, and light/dark parity against
  `DESIGN.md` and referenced screen HTML.
- **Injected test dependencies**: Tests sandbox env, clock, filesystem, git, and external processes.
- **Evidence**: Cite exact `file:line` for every finding.
