---
name: sdlc-draft-issue
description: >-
  Interview the user after repo-grounded research and create well-defined GitHub
  issues with Given/When/Then acceptance criteria, explicit scope, enhancement/bug
  labels, optional milestones, and official REST blocked-by dependencies.
---

# SDLC Draft Issue

Turn a rough need or bug report into implementation-ready GitHub issue(s) so
`sdlc-deliver` can execute cleanly without committed `specs/`.

## Flow

1. **Pre-draft hooks (`before:draft`)**: If `.agents/sdlc-hooks.json` exists, run
   `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook before:draft` and
   inject any emitted `instruction` context.
2. **Investigate the repo read-only first**: Read `AGENTS.md` and search relevant
   code paths before asking anything. Never ask the user questions the repo
   already answers.
3. **Classify & detect multi-issue splits**:
   - Classify strictly as **`enhancement`** or **`bug`** (required, because issue
     labels drive `sdlc-deliver` minor vs patch versioning; never epic or spike).
   - If the request spans independent deliverables, propose splitting per
     [multi-issue.md](references/multi-issue.md) and confirm the split.
4. **Optional milestone (when `VERSION` exists)**: Read root `VERSION` (`X.Y.Z`)
   and offer optional milestone `v{major} (current)` or `v{major+1} (next)` (or
   no milestone).
5. **Focused interview**: Ask only about undiscoverable product behavior, edge
   cases, and adjacent software scope (2–4 options per question, recommended
   option first). For UI/frontend issues, ask whether a Google Stitch Canvas
   project, target screen/node mockups, or `DESIGN.md` already exists.
6. **Draft & confirm**:
   - Fill [feature-template.md](references/feature-template.md) or
     [bug-template.md](references/bug-template.md) with observable
     Given/When/Then `AC1..ACk`, `FR1..FRn`, `Out of Scope`, and bounded
     `Technical Notes` (no code dumps, no manual `Depends on` text in bodies).
   - **Optional `## Design Reference` (UI/frontend issues only)**: When the issue
     has Stitch Canvas mockups, a linked Stitch project, or a `DESIGN.md`,
     populate `## Design Reference` with the Stitch `projectId`, target
     screen/node IDs (and state variants/titles), clickable Stitch Canvas URLs
     resolved via `stitch url project <id>` / `stitch url node <node-id> --project <id>`
     (never guess URLs), and optional `DESIGN.md` reference. Omit
     `## Design Reference` completely on non-UI issues.
   - Present the complete draft issue(s) and proposed `blocked-by` edges for
     user approval before mutating GitHub.
7. **Publish via REST API only & run `after:draft`**:
   - Derive `owner/repo` from `git remote get-url origin`.
   - Ensure milestone exists if selected (`gh api repos/{owner}/{repo}/milestones`).
   - Create issues via `gh api repos/{owner}/{repo}/issues --method POST ...`
     (never `gh issue create` or GraphQL so Projects 2.0 cloud sessions work).
   - Apply official `blocked-by` edges with
     `node "<plugin-root>/scripts/gh-issue-deps.mjs" apply --project . --plan '<json>'`.
   - Run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook after:draft` if
     `.agents/sdlc-hooks.json` exists.
