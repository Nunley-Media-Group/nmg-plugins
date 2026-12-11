# Review Checklist

1. `catalog.json` must stay in exact sync with `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, and `plugins.json` (run `node scripts/validate-marketplace.mjs`).
2. `.claude-plugin/marketplace.json` entries must never set `version`, must use `source: "url"` + `ref: "main"` + 40-char `sha` when pinned, and must retain all `claude` plugins.
3. `.agents/plugins/marketplace.json` and `plugins.json` must exclude `pointer` / Claude-only plugins (`nmg-router`).
4. Snapshot directories under `plugins/<name>/` must never contain `node_modules`, `.venv`, `__pycache__`, `.pytest_cache`, `.DS_Store`, `.nmg-sdlc`, or `scripts/__tests__`.
5. `record-plugin-release.yml` must preserve the `NMG_PLUGINS_PUSH_TOKEN` squash-merged PR mechanism for `claude.ai` auto-sync.
