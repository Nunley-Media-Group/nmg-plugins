# NMG SDLC Rules

- **GitHub issues are the spec**: Define behavior with observable Given/When/Then acceptance criteria in GitHub issues and official `blocked-by` edges via REST API. Never commit a `specs/` directory.
- **Freeflow execution, high proof bar**: Use `sdlc-deliver` to ship issues or features. Let your harness plan, branch, and parallelize naturally; enforce multi-layer BDD/unit tests, stale-test cleanup sweeps, live Tier 2 proof for runtime/UI/API/native boundaries, inspected screenshots/videos/logs, fresh-context review against `REVIEW.md`, and label-driven versioning (`VERSION` + `CHANGELOG.md`).
- **Instruction hygiene & `/learn` routing**:
  - Recurring defect classes & review checks → repo `REVIEW.md` (≤ 30 rules / ≤ 120 lines).
  - Non-obvious repo workflow, build, or tooling invariants → repo `AGENTS.md` (≤ 150 lines) or scoped subdir `AGENTS.md`.
  - Cross-project personal preferences → user global rules.
  - **3-bucket filter**: Reject generic model patches and facts discoverable from config/files. Keep and condense only non-obvious repo decisions and recurring defect classes.
  - **Sensors over guides**: If a linter, typecheck, test, or small scanner script can enforce a rule deterministically, automate it instead of adding prose.
  - **One-in, one-out**: Adding a rule near a file's budget requires merging or retiring an older/weaker one.
