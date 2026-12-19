---
name: sdlc-draft-issue
description: >-
  Interview the user after repo-grounded research and open-issue overlap checks,
  then create or update well-defined GitHub issues with Given/When/Then
  acceptance criteria, explicit scope, enhancement/bug labels, optional
  milestones, and official REST blocked-by dependencies.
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
3. **Scan open issues for overlaps**:
   - Run `node "<plugin-root>/scripts/find-overlapping-issues.mjs" --project . --query "<topic and key repo/module terms>"`
     (pass repeatable `--query` flags for synonyms or subsystem names; optional
     `--limit <n>` and `--exclude <issueNumber>`). Only open issues are scanned.
   - **Empty / no matches**: If `status === "no_matches"`, continue normally (if
     `totalOpenIssues > 0` and the topic uses domain synonyms, optionally run one
     broadened `--query` before proceeding).
   - **Unavailable fallback**: If the helper exits non-zero
     (`reasonCode: "overlap_check_unavailable"`, e.g. non-GitHub `origin` or
     offline/unauthenticated `gh`), surface a concise non-blocking warning and
     continue drafting normally.
   - **Semantic evaluation & resolution**: Semantically evaluate returned
     `candidates` against the requested scope (fetching full issue bodies via
     REST `gh api repos/{owner}/{repo}/issues/{number}` when needed). If any
     likely duplicate, partial overlap, or dependency candidate exists, present
     each relevant issue (`#N`, title, and concise overlap summary) before
     finalizing drafts and ask the user which path to take (never mutate GitHub
     without explicit approval):
     1. **Stop and reuse existing**: Make no GitHub mutations and point the user
        to existing issue `#N`.
     2. **Update / expand existing issue**: Read `#N` via REST `GET`, present the
        complete proposed diff / updated fields and body for explicit approval,
        update strictly via REST
        `gh api repos/{owner}/{repo}/issues/{number} --method PATCH` (plus
        `scripts/gh-issue-deps.mjs` if `blocked-by` edges change), and run
        `after:draft` hooks if configured.
     3. **Narrow new issue**: Refine scope and `Out of Scope` to avoid
        duplicating `#N`, publish the new issue via REST `POST`, and apply an
        official `blocked-by` edge via `scripts/gh-issue-deps.mjs` if dependent
        on `#N`.
     4. **Proceed separately**: Draft and publish a standalone new issue via
        REST `POST`.
4. **Classify & detect multi-issue splits**:
   - Classify strictly as **`enhancement`** or **`bug`** (required, because issue
     labels drive `sdlc-deliver` minor vs patch versioning; never epic or spike).
   - If the request spans independent deliverables, propose splitting per
     [multi-issue.md](references/multi-issue.md) and confirm the split.
5. **Optional milestone (when `VERSION` exists)**: Read root `VERSION` (`X.Y.Z`)
   and offer optional milestone `v{major} (current)` or `v{major+1} (next)` (or
   no milestone).
6. **Focused interview**: Ask only about undiscoverable product behavior, edge
   cases, and adjacent software scope (2–4 options per question, recommended
   option first). For UI/frontend issues, ask whether a Google Stitch Canvas
   project, target screen/node mockups, or `DESIGN.md` already exists.
7. **Draft & confirm**:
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
   - Present the complete draft issue(s) (or full proposed update diff when
     updating an existing issue) and proposed `blocked-by` edges for explicit
     user approval before mutating GitHub.
8. **Publish via REST API only & run `after:draft`**:
   - Derive `owner/repo` from `git remote get-url origin`.
   - Ensure milestone exists if selected (`gh api repos/{owner}/{repo}/milestones`).
   - Create new issues via `gh api repos/{owner}/{repo}/issues --method POST ...`
     or update approved existing issues via
     `gh api repos/{owner}/{repo}/issues/{number} --method PATCH ...`
     (never `gh issue create`, `gh issue edit`, or GraphQL so Projects 2.0 cloud
     sessions work).
   - Apply official `blocked-by` edges with
     `node "<plugin-root>/scripts/gh-issue-deps.mjs" apply --project . --plan '<json>'`.
   - Run `node "<plugin-root>/scripts/run-hooks.mjs" --project . --hook after:draft` if
     `.agents/sdlc-hooks.json` exists.
