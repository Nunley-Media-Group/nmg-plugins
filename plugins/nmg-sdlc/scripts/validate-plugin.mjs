#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isCliEntry } from './lib/github-rest.mjs';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ANTIGRAVITY_ALLOWED_FIELDS = new Set([
  'name',
  'displayName',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'logo',
  'suggestedPrompts',
  'disabled',
]);
const ALLOWED_LOGO_EXTS = new Set(['.png', '.svg', '.jpg', '.jpeg', '.webp']);
const MAX_RULES_BYTES = 24000;

function readJson(filePath, errors) {
  if (!existsSync(filePath)) {
    errors.push(`Missing file: ${filePath}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    errors.push(`Invalid JSON in ${filePath}: ${error.message}`);
    return null;
  }
}

function parseFrontmatter(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  const data = {};
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1];
    let value = kv[2].trim();
    if (value === '>-' || value === '>' || value === '|-' || value === '|') {
      const folded = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i += 1;
        folded.push(lines[i].trim());
      }
      value = folded.join(' ');
    } else {
      value = value.replace(/^['"]|['"]$/g, '');
    }
    data[key] = value;
  }
  return data;
}

function checkRelativeLinks(markdownPath, markdownText, errors) {
  const stripped = markdownText.replace(/```[\s\S]*?```/g, '');
  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;
  const dir = path.dirname(markdownPath);
  for (const match of stripped.matchAll(linkRe)) {
    const target = match[1].trim().split(/\s+/)[0].split('#')[0];
    if (!target || /^(?:https?:|mailto:|file:|customization:\/\/)/.test(target)) continue;
    const resolved = path.resolve(dir, target);
    if (!existsSync(resolved)) {
      errors.push(`Broken relative link in ${markdownPath}: ${target}`);
    }
  }
}

const ANTIGRAVITY_GROUPED_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const ANTIGRAVITY_FLAT_EVENTS = new Set(['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop']);

function checkHookScriptReference(root, label, command, errors) {
  const refs = [];
  for (const match of command.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`]+)/g)) {
    refs.push(match[1]);
  }
  for (const match of command.matchAll(/(?:^|\s)(\.\/[^\s"'`]+|scripts\/[^\s"'`]+)/g)) {
    refs.push(match[1]);
  }
  for (const rel of refs) {
    const resolved = path.resolve(root, rel);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      errors.push(`${label} hook script escapes plugin root: ${rel}`);
      continue;
    }
    if (!existsSync(resolved)) {
      errors.push(`${label} hook references missing script: ${rel}`);
    }
  }
}

function validateHookHandlers(root, label, handlers, errors) {
  if (!Array.isArray(handlers) || handlers.length === 0) {
    errors.push(`${label} hooks must be a non-empty array`);
    return;
  }
  for (const handler of handlers) {
    if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
      errors.push(`${label} hook handler must be an object`);
      continue;
    }
    if (typeof handler.command !== 'string' || !handler.command.trim()) {
      errors.push(`${label} hook handler requires a non-empty command`);
      continue;
    }
    checkHookScriptReference(root, label, handler.command, errors);
  }
}

function validateAntigravityHooks(root, hooksObj, errors) {
  if (!hooksObj || typeof hooksObj !== 'object' || Array.isArray(hooksObj)) {
    errors.push('hooks.json must be a JSON object');
    return;
  }
  for (const [hookName, spec] of Object.entries(hooksObj)) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      errors.push(`hooks.json["${hookName}"] must be an object`);
      continue;
    }
    for (const ev of ANTIGRAVITY_GROUPED_EVENTS) {
      if (spec[ev] === undefined) continue;
      if (!Array.isArray(spec[ev])) {
        errors.push(`hooks.json["${hookName}"].${ev} must be an array`);
        continue;
      }
      for (const group of spec[ev]) {
        if (!group || typeof group !== 'object' || typeof group.matcher !== 'string') {
          errors.push(`hooks.json["${hookName}"].${ev} entry requires a string matcher`);
          continue;
        }
        validateHookHandlers(root, `hooks.json["${hookName}"].${ev}`, group.hooks, errors);
      }
    }
    for (const ev of ANTIGRAVITY_FLAT_EVENTS) {
      if (spec[ev] !== undefined) {
        validateHookHandlers(root, `hooks.json["${hookName}"].${ev}`, spec[ev], errors);
      }
    }
  }
}

function validateClaudeHooks(root, claudeHooksObj, errors) {
  if (!claudeHooksObj || typeof claudeHooksObj !== 'object' || Array.isArray(claudeHooksObj)) {
    errors.push('hooks/hooks.json must be a JSON object');
    return;
  }
  if (!claudeHooksObj.hooks || typeof claudeHooksObj.hooks !== 'object' || Array.isArray(claudeHooksObj.hooks)) {
    errors.push('hooks/hooks.json must define a hooks object');
    return;
  }
  for (const [ev, groups] of Object.entries(claudeHooksObj.hooks)) {
    if (!Array.isArray(groups)) {
      errors.push(`hooks/hooks.json hooks.${ev} must be an array`);
      continue;
    }
    for (const group of groups) {
      if (!group || typeof group !== 'object') {
        errors.push(`hooks/hooks.json hooks.${ev} entry must be an object`);
        continue;
      }
      validateHookHandlers(root, `hooks/hooks.json.${ev}`, group.hooks, errors);
    }
  }
}

function readPyprojectVersion(pyprojectPath) {
  if (!existsSync(pyprojectPath)) return null;
  const text = readFileSync(pyprojectPath, 'utf8');
  const projectMatch = /\[project\][\s\S]*?^\s*version\s*=\s*["']([^"']+)["']/m.exec(text);
  return projectMatch ? projectMatch[1] : null;
}

/**
 * Validate a multi-harness plugin directory against Antigravity, Claude Code, and Codex schemas.
 */
export function validatePluginDirectory(rootDir) {
  const root = path.resolve(rootDir);
  const errors = [];

  const versionPath = path.join(root, 'VERSION');
  const version = existsSync(versionPath) ? readFileSync(versionPath, 'utf8').trim() : '';
  if (!SEMVER_RE.test(version)) {
    errors.push(`VERSION must contain valid semver (got "${version}")`);
  }

  const agyManifest = readJson(path.join(root, 'plugin.json'), errors);
  const claudeManifest = readJson(path.join(root, '.claude-plugin', 'plugin.json'), errors);
  const codexManifest = readJson(path.join(root, '.codex-plugin', 'plugin.json'), errors);

  const pluginName = agyManifest?.name || claudeManifest?.name || codexManifest?.name;
  if (!pluginName || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pluginName)) {
    errors.push(`Plugin name must be lowercase kebab-case (got "${pluginName ?? ''}")`);
  }

  if (agyManifest) {
    for (const key of Object.keys(agyManifest)) {
      if (!ANTIGRAVITY_ALLOWED_FIELDS.has(key)) {
        errors.push(`plugin.json contains non-allowlisted Antigravity field "${key}"`);
      }
    }
    if (agyManifest.version !== version) {
      errors.push(`plugin.json version (${agyManifest.version ?? 'missing'}) !== VERSION (${version})`);
    }
    if (!agyManifest.description || typeof agyManifest.description !== 'string') {
      errors.push('plugin.json requires a non-empty description');
    }
    if (agyManifest.logo) {
      const ext = path.extname(agyManifest.logo).toLowerCase();
      if (path.isAbsolute(agyManifest.logo) || !ALLOWED_LOGO_EXTS.has(ext)) {
        errors.push(`plugin.json logo must be a relative image path (.svg/.png/.jpg/.webp): ${agyManifest.logo}`);
      } else if (!existsSync(path.join(root, agyManifest.logo))) {
        errors.push(`plugin.json logo file does not exist: ${agyManifest.logo}`);
      }
    }
    if (agyManifest.suggestedPrompts !== undefined) {
      if (
        !Array.isArray(agyManifest.suggestedPrompts) ||
        agyManifest.suggestedPrompts.length > 3 ||
        agyManifest.suggestedPrompts.some((p) => typeof p !== 'string' || !p.trim())
      ) {
        errors.push('plugin.json suggestedPrompts must be an array of at most 3 non-empty strings');
      }
    }
  }

  for (const [label, manifest] of [
    ['.claude-plugin/plugin.json', claudeManifest],
    ['.codex-plugin/plugin.json', codexManifest],
  ]) {
    if (!manifest) continue;
    if (manifest.name !== pluginName) errors.push(`${label} name (${manifest.name}) !== ${pluginName}`);
    if (manifest.version !== version) errors.push(`${label} version (${manifest.version}) !== VERSION (${version})`);
  }

  if (codexManifest?.skills) {
    const skillsPath = path.resolve(root, codexManifest.skills);
    if (!existsSync(skillsPath) || !statSync(skillsPath).isDirectory()) {
      errors.push(`.codex-plugin/plugin.json skills path missing: ${codexManifest.skills}`);
    }
  }

  const pkgPath = path.join(root, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = readJson(pkgPath, errors);
    if (pkg && pkg.version !== version) errors.push(`package.json version (${pkg.version}) !== VERSION (${version})`);
  }

  const pyprojectVersion = readPyprojectVersion(path.join(root, 'pyproject.toml'));
  if (pyprojectVersion && pyprojectVersion !== version) {
    errors.push(`pyproject.toml version (${pyprojectVersion}) !== VERSION (${version})`);
  }

  const rulesPath = path.join(root, 'rules', 'AGENTS.md');
  if (existsSync(rulesPath)) {
    const size = Buffer.byteLength(readFileSync(rulesPath, 'utf8'), 'utf8');
    if (size > MAX_RULES_BYTES) {
      errors.push(`rules/AGENTS.md exceeds Antigravity 24KB cap (${size} bytes)`);
    }
  }

  const mcpPath = path.join(root, 'mcp_config.json');
  if (existsSync(mcpPath)) {
    const mcp = readJson(mcpPath, errors);
    if (mcp && (!mcp.mcpServers || typeof mcp.mcpServers !== 'object' || Array.isArray(mcp.mcpServers))) {
      errors.push('mcp_config.json must define an mcpServers object');
    }
  }

  const hooksPath = path.join(root, 'hooks.json');
  if (existsSync(hooksPath)) {
    const hooks = readJson(hooksPath, errors);
    if (hooks) validateAntigravityHooks(root, hooks, errors);
  }

  const claudeHooksPath = path.join(root, 'hooks', 'hooks.json');
  if (existsSync(claudeHooksPath)) {
    const claudeHooks = readJson(claudeHooksPath, errors);
    if (claudeHooks) validateClaudeHooks(root, claudeHooks, errors);
  }

  const skillsDir = path.join(root, 'skills');
  if (!existsSync(skillsDir) || !statSync(skillsDir).isDirectory()) {
    errors.push('Missing skills/ directory');
  } else {
    const entries = readdirSync(skillsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    if (entries.length === 0) errors.push('skills/ contains no skill directories');
    for (const entry of entries) {
      const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
      if (!existsSync(skillFile)) {
        errors.push(`Missing SKILL.md in skills/${entry.name}`);
        continue;
      }
      const content = readFileSync(skillFile, 'utf8');
      const fm = parseFrontmatter(content);
      if (!fm) {
        errors.push(`Missing YAML frontmatter in skills/${entry.name}/SKILL.md`);
      } else {
        if (fm.name !== entry.name) {
          errors.push(`Skill frontmatter name "${fm.name ?? ''}" must match directory "${entry.name}"`);
        }
        if (!fm.description || !fm.description.trim()) {
          errors.push(`Skill skills/${entry.name}/SKILL.md requires a non-empty description`);
        }
      }
      checkRelativeLinks(skillFile, content, errors);
    }
  }

  return { ok: errors.length === 0, name: pluginName ?? null, version, errors };
}

function usage() {
  return 'Usage: validate-plugin.mjs [--root <dir>]\n';
}

export function runCli(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        root: { type: 'string', default: '.' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  if (values.help) {
    stdout.write(usage());
    return 0;
  }

  const result = validatePluginDirectory(values.root);
  if (result.ok) {
    stdout.write(`Validated plugin ${result.name} (${result.version}).\n`);
    return 0;
  }
  for (const error of result.errors) {
    stderr.write(`ERROR: ${error}\n`);
  }
  return 1;
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
