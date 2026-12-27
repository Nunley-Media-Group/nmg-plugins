# Fresh-Context Code Review Prompt

Run this audit in an independent read-only subagent/session over `git diff <base>...HEAD`
(plus any untracked/staged files). Before starting, run `before:review` via `run-hooks.mjs`
and inject any emitted `instruction` hook context alongside the target issue's ACs, the
repo's `REVIEW.md`, and the diff summary.

---

Review the branch changes against the target issue Acceptance Criteria (`AC1..ACk`),
the universal anti-slop delivery bar below, and the repository's `REVIEW.md` checklist.

## Audit Criteria (Report Violations as `Important`)

1. **Acceptance Criteria & BDD Completeness**: Does the diff actually satisfy every AC in the
   issue, and does an executable BDD scenario or behavioral test prove each one?
2. **Branch & Error-Path Coverage**: For every new or changed conditional branch, fallback, or
   error handler in the diff, verify a test assertion exercises both outcomes.
3. **SOLID & Architecture Regressions**: Flag God-file/complexity creep, missing dependency
   injection/test seams, layer or circular-import violations, non-trivial duplicated logic
   clones, and unjustified lint/type/analyzer suppressions. When the issue includes
   `## Impact Analysis` and/or `## Implementation Guidance`, also verify that listed code and
   UX surfaces (including edge/error states and regression risks) were addressed and that the
   diff follows the issue's stack best practices and SOLID boundaries; skip cleanly on older
   issues that omit those sections, keeping `Acceptance Criteria` authoritative.
4. **Resilience & Lifecycle Defects**: Flag outbound HTTP/network/subprocess calls missing
   wall-clock timeouts or cancellation, unguarded async callbacks after widget/component
   disposal or unmount, and blocking/serial startup or post-auth waterfalls.
5. **Cold-Start & Upgrade Compatibility**: Verify cold-start empty-cache behavior (no
   RAM-only assumptions breaking cold start) and fresh-install vs. upgrade state/schema
   preservation.
6. **Rollout & Cutover Safety**: Flag breaking IaC, secret/env, DB schema/migration, API
   contract, or store-metadata changes that fail during staggered rollouts or missing config.
   **Deploy & secret-plumbing parity**: Audit any new env var or secret added to app code, Helm
   charts, or secret-sync scripts end-to-end through CI/CD deployment workflows and startup/error
   telemetry.
7. **Runtime Boundary Readiness & Proof**: Identify all changed HTTP, DB, UI, or native
   boundaries; confirm Tier 1 + diff hygiene passed and either list the exact Tier 2 live
   checks required next (when reviewing pre-Tier-2) or confirm Tier 2 + visual/log inspection
   passed at the current `HEAD` with a fresh `--record-tier2` stamp before merge.
   - **Positive-path live proof**: Reject fail-open/hidden UI or HTTP `200` empty responses as
     proof for a positive AC; split-PR activation PRs cannot mark UI/app Tier 2 `N/A`.
   - **Producer-to-consumer contract proof**: Reject hand-crafted synthetic payloads that can
     diverge in encoding, units, or precision — require real producer output fed to the consumer.
8. **`REVIEW.md` & Security**: Flag any violation of `REVIEW.md` rules, injection/auth/secret
   leaks, swallowed errors, or unrelated edits.
9. **Versioning Hygiene**: If the repo uses root `VERSION`, verify `VERSION`, `CHANGELOG.md`,
   and all `AGENTS.md` `## Versioning` mirrors match and reflect the issue's bump kind (or
   will be rolled via `bump-version.mjs` cleanly). When `CHANGELOG.md` entries exist under
   `### Features` or `### Bug Fixes`, verify they use plain, non-technical end-user language
   with zero internal implementation, CI, or infrastructure leaks, and that internal-only
   changes live under `### Internal`.
10. **Stale Test Hygiene**: Confirm out-of-date assertions/robots were updated rather than
    skipped or weakened, and flag any orphaned BDD step files, unreferenced test helpers,
    skipped/dead tests, or tests for removed behavior left behind by the diff. Flag as
    `Important` (`Verdict: CHANGES_REQUIRED`) any PR or verification report that dismisses or
    waives an encountered failing test (unit, widget, BDD, native, or E2E/robot) as
    "pre-existing" without inspecting `git log` for latest product intent and fixing either
    the drifted test or the regressed implementation so it passes.
11. **Design Reference & Token Fidelity (Stitch / `DESIGN.md`, when present)**: When the
    issue includes `## Design Reference` or Stitch Canvas URLs, inspect the fetched `DESIGN.md`
    and target screen HTML (`stitch-design-ref.mjs` scratch outputs, `stitch-extract-contract.mjs`
    contract, `design-token-parity.mjs` parity check, or committed local fallback) against the
    diff. Report mismatches in layout hierarchy, color/spacing/typography tokens, component
    structure, expanded/collapsed state variants, or light/dark parity as `Important`. Confirm
    Stitch Canvas hygiene (Canvas must **only ever reflect the current and intended future state**;
    superseded candidate nodes must be removed after a design selection, auditable via
    `design-token-parity.mjs --check-stitch-hygiene --open-issues-from-github`, and stale mocks
    contradicting `git log` / linked GitHub issue intent must be updated autonomously (`--etag`,
    respecting `stitch-baseline.mjs check-writeback` when another open issue owns the node or
    `divergedByFutureIssue === true`) rather than left stale, deferred to the user, or halted at
    a failing Draft PR). On UI PRs with `## Design Reference`,
    confirm a passing `visual-parity-check.mjs` report, visual inspection of every 3-up
    composite diff PNG (`[Mock | Live | Heatmap + Alignment Guides]`), and
    `--visual-parity-report` + `--visual-parity-inspected` on `--record-tier2`.
    Skip cleanly when the issue has no design reference; note explicitly if `stitch` CLI was
    unavailable/unauthenticated and only local fallback or code review was possible.

## Output Format

- **Important** (must fix before merge): `[file:line] <rule or AC broken> — <concrete issue & fix>`
- **Nit** (at most 5, clear fixes only): `[file:line] <suggestion>`
- **Verdict**: `PASS` (zero Important findings) or `CHANGES_REQUIRED`.
