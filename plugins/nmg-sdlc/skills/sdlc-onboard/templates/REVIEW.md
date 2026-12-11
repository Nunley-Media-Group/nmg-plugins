# Review Instructions

Fresh-context review checklist. Keep concise (≤ 120 lines / ≤ 30 rules); graduate
mechanical rules to linters/tests when possible.

## What Important Means

Reserve **Important** for defects that break issue ACs, corrupt data, leak secrets/auth,
crash/hang on reachable paths, or let a verification gate pass on stale or mocked evidence.
Cap **Nits** at 5 per review with clear fixes.

## Always Check

- **AC & BDD coverage**: Every new/changed user-facing or API behavior has an executable
  BDD scenario or behavioral test matching the issue ACs.
- **Branch & error-path coverage**: Every new/changed conditional branch, fallback, or error
  handler has a test assertion exercising both outcomes.
- **Runtime boundary proof**: New/changed HTTP, DB, UI, or native boundaries were exercised
  live in Tier 2 (and screenshots/videos/crash logs inspected when visual).
- **Injected test dependencies**: Tests sandbox env, clock, filesystem, git, and external processes.
- **Evidence**: Cite exact `file:line` for every finding.
