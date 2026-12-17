# Label-Driven Versioning & CHANGELOG Contract

When the target repository has a root `VERSION` file, `sdlc-deliver` manages versioning
automatically through `<plugin-root>/scripts/bump-version.mjs` (no manual guessing).

## Versioning & Onboarding Conflict Preflight

Before starting implementation on a repository with a root `VERSION` file, check for
onboarding drift or conflicting repo rules:
- `AGENTS.md` is missing a `## Versioning` mirror table;
- `AGENTS.md` explicitly forbids PR version bumps (e.g., an unmigrated `changes/*.md` fragment rule); or
- A shadowing repo-local delivery skill exists (such as `.agents/skills/deliver/`).

If any of these conditions hold, **pause and ask the user** whether to run `/sdlc-onboard`
first or intentionally skip bumping for this PR — never silently skip `bump-version.mjs`.

## Bump Matrix

| Issue Label | Bump | Notes |
| --- | --- | --- |
| `bug` (without `enhancement`) | `patch` | Bug fixes |
| `enhancement` or unmatched / no label | `minor` | Features & improvements |
| Explicit `--major` or `**Version bump**: major` | `major` | Never inferred automatically |

- **Fail closed on breaking changes**: If the issue title or body contains `BREAKING` without
  explicit user authorization or a `**Version bump**: major` line, `bump-version.mjs` exits `2`
  (`major_bump_required`). Stop and ask the user explicitly before performing a major bump.

## Declared Version Mirrors (`AGENTS.md`)

`VERSION` is the single source of truth. Stack-specific mirrors live in a `## Versioning`
Markdown table in the repository's root `AGENTS.md`:

```markdown
## Versioning

| File | Field |
| --- | --- |
| `package.json` | `version` |
| `pyproject.toml` | `project.version` |
| `mobile/pubspec.yaml` | `version` |
| `deploy/helm/app/Chart.yaml` | `appVersion` |
```

Supported field locators:
- **JSON** (`.json`): dot-separated property path (`version`, `tool.release.version`).
- **TOML / INI / CFG** (`.toml`, `.cfg`, `.ini`): `section.key` or `key` (`project.version`, `plugin.version`).
- **YAML** (`.yaml`, `.yml`): anchored `key:` line (`version`, `appVersion`), preserving quotes, optional Flutter `+<digits>` build numbers (e.g. `0.72.0+20`), and inline comments, with strict version-boundary checks.
- **Other text**: unique line containing the field name and current version.

Every declared mirror must match `VERSION` before bumping and is updated atomically.
If `AGENTS.md` has no `## Versioning` table and a bounded scan finds standard manifests
(`package.json`, `*/package.json`, `pubspec.yaml`, `*/pubspec.yaml`, `pyproject.toml`, or
`**/Chart.yaml`) matching `VERSION`, `bump-version.mjs` exits `1` with `undeclared_mirrors`
and modifies no files. Declare the mirrors in `AGENTS.md`, or pass `--allow-no-mirrors` only
when intentionally bumping `VERSION` and `CHANGELOG.md` alone.

## CHANGELOG Rolling

- `bump-version.mjs` rolls `## [Unreleased]` under `## [X.Y.Z] - YYYY-MM-DD` using canonical Keep a Changelog subsections: `### Features`, `### Bug Fixes`, and `### Internal` (in that order).
- Pass `--section <features|fixes|internal>` and, for `features`/`fixes`, `--entry "<plain-language user-facing summary>"` (or curate `### Features` / `### Bug Fixes` / `### Internal` under `## [Unreleased]` citing `(#N)`).
- **Safe-by-default fallback**: When `[Unreleased]` has no curated bullet citing `#N` and `--section` / `--entry` are omitted (or `--section internal` is passed), `- <title> (#N)` is placed under `### Internal` so raw engineering issue titles never leak to end users.
- **Plain-language guardrail**: Every bullet under `### Features` and `### Bug Fixes` is checked before writing any files and fails closed (`changelog_internal_leak`, exit `1`) if it contains backticks, file paths, code/test identifiers, CI/workflow terms, linters/static analysis, or infrastructure internals.
- **Traceability**: Existing `(#N)` citations are preserved without duplication across all subsections.
- If `origin/main` advances before merge and conflicts only on `VERSION`, `CHANGELOG.md`, or
  declared mirrors, merge/rebase `origin/main`, reset those files to `origin/main`, and rerun
  `bump-version.mjs` against the updated `VERSION`.
