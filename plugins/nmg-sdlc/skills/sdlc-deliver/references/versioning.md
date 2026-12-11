# Label-Driven Versioning & CHANGELOG Contract

When the target repository has a root `VERSION` file, `sdlc-deliver` manages versioning
automatically through `<plugin-root>/scripts/bump-version.mjs` (no manual guessing).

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
```

Supported field locators:
- **JSON** (`.json`): dot-separated property path (`version`, `tool.release.version`).
- **TOML / INI / CFG** (`.toml`, `.cfg`, `.ini`): `section.key` or `key` (`project.version`, `plugin.version`).
- **Other text**: unique line containing the field name and current version.

Every declared mirror must match `VERSION` before bumping and is updated atomically.

## CHANGELOG Rolling

- `bump-version.mjs` moves entries from `## [Unreleased]` under `## [X.Y.Z] - YYYY-MM-DD`.
- If a bullet already cites `(#N)`, it is preserved as-is; otherwise `- <issue title> (#N)` is added.
- If `origin/main` advances before merge and conflicts only on `VERSION`, `CHANGELOG.md`, or
  declared mirrors, merge/rebase `origin/main`, reset those files to `origin/main`, and rerun
  `bump-version.mjs` against the updated `VERSION`.
