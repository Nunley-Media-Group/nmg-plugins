# Fresh-Context Code Review Prompt

Run this audit in an independent read-only subagent/session over `git diff <base>...HEAD`
(plus any untracked/staged files). Pass the target issue's ACs, the repo's `REVIEW.md`,
and the diff summary.

---

Review the branch changes against the target issue Acceptance Criteria (`AC1..ACk`) and the
repository's `REVIEW.md` checklist.

## Audit Criteria

1. **Acceptance Criteria Completeness**: Does the diff actually satisfy every AC in the issue,
   and does an executable BDD scenario or behavioral test prove each one?
2. **Branch & Error-Path Coverage**: For every new or changed conditional branch, fallback, or
   error handler in the diff, verify a test assertion exercises both outcomes.
3. **Runtime Boundary Proof**: If HTTP contracts, DB queries/migrations, UI flows, or native
   integrations changed, confirm Tier 2 live verification (and visual/log inspection where
   applicable) was executed at the current HEAD.
4. **`REVIEW.md` & Security**: Flag any violation of `REVIEW.md` rules, injection/auth/secret
   leaks, swallowed errors, or unrelated edits.
5. **Versioning Hygiene**: If the repo uses root `VERSION`, verify `VERSION`, `CHANGELOG.md`,
   and all `AGENTS.md` `## Versioning` mirrors match and reflect the issue's bump kind.
6. **Stale Test Hygiene**: Confirm out-of-date assertions/robots were updated rather than
   skipped or weakened, and flag any orphaned BDD step files, unreferenced test helpers,
   skipped/dead tests, or tests for removed behavior left behind by the diff.

## Output Format

- **Important** (must fix before merge): `[file:line] <rule or AC broken> — <concrete issue & fix>`
- **Nit** (at most 5, clear fixes only): `[file:line] <suggestion>`
- **Verdict**: `PASS` (zero Important findings) or `CHANGES_REQUIRED`.
