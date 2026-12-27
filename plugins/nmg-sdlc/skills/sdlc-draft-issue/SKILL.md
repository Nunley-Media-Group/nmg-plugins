---
name: sdlc-draft-issue
description: >-
  Interview the user after repo-grounded impact analysis, stack/SOLID review,
  open-issue overlap checks, and proactive Stitch Canvas updates for UI changes,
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
2. **Investigate the repo read-only first**: Read `AGENTS.md`, `REVIEW.md`,
   stack manifests/configs (e.g., `package.json`, `pubspec.yaml`,
   `pyproject.toml`), relevant installed harness skills/docs, and impacted code
   paths before asking anything. Never ask the user questions the repo already
   answers. Trace:
   - **Code & Functionality Impact**: Affected files, modules, interfaces,
     callers/dependents, data/API/config boundaries, and impacted test suites.
   - **User Experience Impact**: Affected end-to-end user flows, initial,
     loading, empty, error, offline, and edge states, accessibility,
     compatibility, and regression risks.
   - **Stack & SOLID Constraints**: Repo-idiomatic technology best practices,
     responsibility boundaries, dependency-injection/test seams, and rollout or
     cold-start/upgrade constraints.
3. **Scan open issues for overlaps**:
   - Run `node "<plugin-root>/scripts/find-overlapping-issues.mjs" --project . --query "<topic and key repo/module terms>"`
     (pass repeatable `--query` flags for synonyms or subsystem names, `--stitch-node <nodeId>`
     and optional `--stitch-project <id>` when targeting existing Stitch Canvas nodes, and optional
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
6. **Focused interview & proactive Stitch authoring (UI issues only)**:
   - Ask only about undiscoverable product behavior, unresolved UX flows or
     states, adjacent software scope, and genuine architectural or SOLID
     trade-offs (2–4 options per question, recommended option first).
   - **UI/frontend issues only**: Follow
     [stitch-authoring.md](references/stitch-authoring.md) to probe
     `stitch status --json`, discover any associated Stitch project, confirm the
     target project (existing or newly created Canvas project) with the user,
     and proactively generate or update the affected screen(s)/state variants
     in Stitch Canvas using Canvas commands and `--etag` concurrency (never
     default to legacy `stitch generate screen` on Canvas projects). **Canvas hygiene
     (mandatory)**: Stitch Canvas must only ever reflect the current and intended future state —
     whenever a design selection is made (for example, a v2 or chosen candidate replaces
     older candidates/variants), automatically remove all superseded candidate nodes so
     only the decided-upon design remains, reconcile stale mocks contradicting `git log` or
     linked GitHub issue history autonomously (`--etag`), and audit with
     `design-token-parity.mjs --check-stitch-hygiene <nodes-json> --open-issues-from-github`.
     Before overwriting a shared screen HTML owned by another open issue `#A`, snapshot a bounded
     copy-on-write off-canvas baseline with `stitch-baseline.mjs snapshot` (creating zero files
     when non-colliding) and wire `#B blocked-by #A` via `gh-issue-deps.mjs` (or `--wire-deps`). If
     `stitch` CLI is missing, unauthenticated, or fails to mutate Stitch, emit a
     concise non-blocking warning, preserve any user-provided links or local
     `DESIGN.md` fallback, and keep the repo working tree clean.
   - **Non-UI issues**: Skip Stitch probing and prompting completely and omit
     `## Design Reference`.
7. **Draft & confirm**:
   - Fill [feature-template.md](references/feature-template.md) or
     [bug-template.md](references/bug-template.md) with `## Impact Analysis`
     (`### Code & Functionality Impact` and `### User Experience Impact`),
     `## Implementation Guidance` (`### Technology & Stack Best Practices` and
     `### SOLID & Architecture Blueprint`), observable Given/When/Then
     `AC1..ACk`, `FR1..FRn`, and `Out of Scope`.
   - Express `## Implementation Guidance` strictly as an architectural blueprint
     (impacted files/modules/boundaries, responsibility seams, DI/testability
     contracts, stack patterns, and trade-offs) — **never** paste implementation
     code dumps or manual `Depends on` text in issue bodies.
   - **Optional `## Design Reference` (UI/frontend issues only)**: Populate
     `## Design Reference` with the Stitch `projectId`, target screen/node IDs
     (and state variants/titles), optional pinned `ETag` (`Revision / ETag`) values
     captured from `stitch get file` / `stitch save file` for race-free verification,
     clickable Stitch Canvas URLs resolved via
     `stitch url project <id>` / `stitch url node <node-id> --project <id>`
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
