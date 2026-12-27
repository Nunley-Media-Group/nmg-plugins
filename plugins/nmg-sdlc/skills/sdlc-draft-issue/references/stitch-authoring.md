# Proactive Google Stitch Canvas Authoring

Use this workflow during `/sdlc-draft-issue` **only for UI/frontend issues**. For non-UI issues, skip Stitch probing and prompting completely and omit `## Design Reference` from the draft.

## 1. Check Availability & Auth

Run `stitch status --json` (and never read credential files or print tokens):

- **`authenticated: true` and `canvas.present: true`** (or `experiments.canvas` enabled): Proceed with the Canvas authoring workflow below.
- **`authenticated: true` and `canvas.present: false`** (Canvas disabled): Offer to enable Canvas (`stitch enable canvas`) and re-check `stitch status --json`; if Canvas cannot be enabled or the target is an existing classic/non-Canvas project, note that explicitly before using classic-only commands (`stitch generate screen` / `stitch edit screen`) or emit a non-blocking warning and continue drafting with existing links / local `DESIGN.md`.
- **Missing `stitch` CLI, `authenticated: false`, or command/network failure**: Surface a concise non-blocking warning, preserve any user-provided Stitch links or committed local `DESIGN.md` fallback, and continue drafting the issue normally. Keep the repository working tree clean of temporary HTML or capture files.

## 2. Discover & Confirm the Target Project

1. Check existing bindings in order:
   - Repo docs and design files (`AGENTS.md`, `DESIGN.md`, `docs/DESIGN.md`, `.stitch/DESIGN.md`, or existing open issues with `## Design Reference`)
   - Stitch CLI state (`stitch status --flow=design --json` / configured project)
   - Available Stitch projects (`stitch find projects --limit 20 --json`)
2. **Confirm with the user before mutating Stitch**: Present the discovered project (title and ID) for confirmation, or propose creating a new Canvas project via `stitch create project --title "<Project Title>" --json` if none matches.

## 3. Generate or Update Screens in Stitch Canvas

Default strictly to Canvas workflows when `canvas.present: true` — do **not** call legacy `stitch generate screen` on Canvas projects:

- **Agent-driven design or state-variant updates**:
  - `stitch create message "<concise UI prompt grounded in UX impact, states, and DESIGN.md>" --wait --project <projectId> --json`
  - Inspect updated files and canvas nodes afterward (`stitch find files --project <projectId> --json`, `stitch find nodes --type screen --project <projectId> --json`).
- **Direct file updates (`DESIGN.md` or screen HTML)**:
  - Before overwriting an existing screen HTML, check for open issues sharing its `nodeId` via
    `node "<plugin-root>/scripts/find-overlapping-issues.mjs" --project . --stitch-node <nodeId> --stitch-project <projectId>`.
  - If another open issue `#A` references that `nodeId`, take a copy-on-write bounded off-canvas
    baseline first (zero files are created when non-colliding):
    `node "<plugin-root>/scripts/stitch-baseline.mjs" snapshot --project . --stitch-project <projectId> --issue <B> --node <nodeId> --source-uri <screens/X.html> --wire-deps --json`
    (`stitch v0.14.1` has no `stitch delete file`, so baselines live in bounded
    `.baselines/<sourceUri>` / `.baselines/slot-2/<sourceUri>` slots tracked by
    `.baselines/manifest.json` and are cleared after merge). Wire `#B blocked-by #A` whenever
    two issues share a screen.
  - For an **existing** file, read current content and `data.etag` first (`stitch get file <path> --out <scratch-path> --project <projectId> --json`), then save with optimistic concurrency (`stitch save file <path> --file <scratch-path> --etag "<etag>" --project <projectId> --json`); on `ETAG_CONFLICT`, re-fetch the latest `etag`, reconcile changes, and retry. Omit `--etag` when creating a **new** file with `stitch save file`.
  - Frame new files on the canvas with `stitch add node <path> --type screen --size <mobile|tablet|desktop|WxH> --after <node-id> --project <projectId> --json` (or `--at <X,Y>` when placing the first node on an empty canvas; pass `--at` or `--after`, never both).
- **Keep the repo clean**: Store any temporary downloaded HTML/assets in scratch storage outside the repository working tree (never leave temporary capture files in the repo).
- **Failure handling**: On `TIMEOUT`, `NETWORK_ERROR`, or auth/API errors during a Stitch mutation, stop retrying blindly (for `TIMEOUT`/`NETWORK_ERROR` on `create message --wait`, poll `stitch get conversation <conversation-id> --project <projectId> --json` and `stitch find messages --conversation <conversation-id> --project <projectId> --json` first so you do not start duplicate turns). If the mutation cannot complete, record a non-blocking warning and continue drafting with any existing links or local `DESIGN.md`.

## 4. Canvas Hygiene (Current & Intended Future State Only)

Stitch Canvas must **only ever reflect the current and intended future state**:

- Whenever a design selection is made (for example, a chosen candidate or v2 screen replaces older alternatives/variants), **automatically remove all superseded candidate nodes**, leaving only the decided-upon design on the Canvas.
- When an existing Canvas mock lags behind current product intent documented in `git log` or linked GitHub issue history, update the stale mock directly (`--etag`) rather than pausing to ask the user whether to keep a stale mock.
- Audit the live node list with:
  `node "<plugin-root>/scripts/design-token-parity.mjs" --check-stitch-hygiene <nodes-json> [--registry .stitch/screen-registry.json] [--open-issues-from-github] [--future-nodes <json-or-csv>] [--stitch-project <projectId>]`
  (open-issue future nodes are valid intended future state and `.baselines/` files are ignored)
  and resolve any flagged duplicate, untitled, orphaned, or superseded candidate nodes before finalizing the issue reference.

## 5. Resolve Links & Populate `## Design Reference`

Always resolve clickable URLs through the CLI (never construct Canvas URLs by hand):

- Project URL: `stitch url project <projectId>`
- Node/screen URL: `stitch url node <node-id> --project <projectId>`

Populate `## Design Reference` in the draft issue with the Stitch project link/ID, `DESIGN.md` reference, and a table of affected node/screen IDs, state variants (e.g., initial, loading, empty, error, dark mode), optional pinned `ETag` (`Revision / ETag`) captured from `stitch get file` / `stitch save file`, and clickable Canvas URLs **before** requesting final issue approval.
