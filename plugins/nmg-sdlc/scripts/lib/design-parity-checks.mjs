import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  parseCssFontManifest,
  parseFlutterFontManifest,
  scanSourceFontUsage,
} from './font-parity.mjs';
import { normalizeHexColor, validateContract, validateScreenRegistry } from './stitch-contract.mjs';
import { normalizeRelativePosix } from './stitch-parser.mjs';
import { DART_COLOR_RE, DESIGN_TOKEN_ALLOW_RE, HEX_LITERAL_RE, parseDesignMd } from './token-hex-scanner.mjs';

const SKIP_DIRS = new Set([
  '.git', '.baselines', 'node_modules', 'build', 'dist', '.dart_tool', '.worktrees', 'Pods', '.gradle', '__pycache__',
]);
const SCANNABLE_EXTENSIONS = new Set([
  '.dart', '.css', '.scss', '.html', '.htm', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.swift', '.kt', '.kts',
]);

export function parseCsvList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadConfigFile(projectRoot) {
  const configPath = path.join(projectRoot, '.stitch', 'design-parity.json');
  if (!existsSync(configPath)) return { config: {}, configPath: null };
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid .stitch/design-parity.json: expected a JSON object.');
  }
  return { config: parsed, configPath };
}

export function parseFutureNodesInput(raw, cwd = process.cwd()) {
  if (!raw) return [];
  if (Array.isArray(raw) || raw instanceof Set) {
    return [...new Set([...raw].map((s) => String(s ?? '').trim()).filter(Boolean))].sort();
  }
  const text = String(raw).trim();
  if (!text) return [];
  let sourceText = text;
  if (!text.startsWith('[') && !text.startsWith('{') && !text.includes('\n')) {
    const candidate = path.isAbsolute(text) ? text : path.resolve(cwd, text);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      sourceText = readFileSync(candidate, 'utf8').trim();
    }
  }
  if (sourceText.startsWith('[') || sourceText.startsWith('{')) {
    const parsed = JSON.parse(sourceText);
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.nodeIds)
        ? parsed.nodeIds
        : Array.isArray(parsed?.futureNodeIds)
          ? parsed.futureNodeIds
          : Array.isArray(parsed?.items)
            ? parsed.items
            : null;
    if (!rawList) {
      throw new Error('future-nodes JSON must be an array or an object with nodeIds/futureNodeIds/items array.');
    }
    const list = rawList.map((item) => (typeof item === 'string' ? item : item?.id ?? item?.nodeId));
    return [...new Set(list.map((s) => String(s ?? '').trim()).filter(Boolean))].sort();
  }
  return [...new Set(parseCsvList(sourceText))].sort();
}

export function extractNodesArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.nodes)) return parsed.nodes;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (parsed.data && Array.isArray(parsed.data.items)) return parsed.data.items;
    if (parsed.data && Array.isArray(parsed.data.nodes)) return parsed.data.nodes;
  }
  throw new Error('Nodes JSON must be an array or an object with items/nodes/data.items array.');
}

export function collectFilesRecursive(rootDir, projectRoot, allowedExts = SCANNABLE_EXTENSIONS) {
  const out = [];
  if (!existsSync(rootDir)) return out;
  const stat = statSync(rootDir);
  if (stat.isFile()) {
    out.push({ absPath: rootDir, filePath: normalizeRelativePosix(path.relative(projectRoot, rootDir)), content: readFileSync(rootDir, 'utf8') });
    return out;
  }
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && allowedExts.has(path.extname(entry.name).toLowerCase())) {
        out.push({ absPath: full, filePath: normalizeRelativePosix(path.relative(projectRoot, full)), content: readFileSync(full, 'utf8') });
      }
    }
  }
  return out;
}

export function checkDesignMdParity({ projectRoot, designMdPath, tokenFilesList, violations }) {
  if (!designMdPath) return 0;
  if (!existsSync(designMdPath)) {
    violations.push({
      code: 'missing_design_md',
      filePath: normalizeRelativePosix(path.relative(projectRoot, designMdPath)),
      message: `Configured DESIGN.md not found: ${designMdPath}`,
    });
    return 0;
  }
  if (tokenFilesList.length === 0) return 0;
  const parsedDesign = parseDesignMd(readFileSync(designMdPath, 'utf8'));
  const codeHexes = new Set();
  for (const rel of tokenFilesList) {
    const abs = path.resolve(projectRoot, rel);
    if (!existsSync(abs)) {
      violations.push({ code: 'missing_token_file', filePath: normalizeRelativePosix(rel), message: `Configured token file not found: ${rel}` });
      continue;
    }
    const content = readFileSync(abs, 'utf8');
    for (const m of content.matchAll(DART_COLOR_RE)) codeHexes.add(`#${m[1].toUpperCase().slice(2, 8)}`);
    for (const m of content.matchAll(HEX_LITERAL_RE)) {
      const norm = normalizeHexColor(`#${m[1]}`);
      if (norm) codeHexes.add(norm);
    }
  }
  for (const hex of parsedDesign.hexColors) {
    if (!codeHexes.has(hex)) {
      violations.push({
        code: 'missing_design_token',
        hex,
        message: `Color token ${hex} declared in DESIGN.md was not found in tokenFiles (${tokenFilesList.join(', ')}).`,
      });
    }
  }
  return parsedDesign.hexColors.length;
}

function buildTermRegex(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(/^[A-Za-z0-9_]+$/.test(term) ? `\\b${escaped}\\b` : escaped, 'i');
}

export function checkForbiddenColorsAndTerms({ sourceFiles, forbiddenColors, forbiddenTerms, violations }) {
  if (forbiddenColors.length === 0 && forbiddenTerms.length === 0) return;
  const forbiddenColorSet = new Set(forbiddenColors);
  const termMatchers = forbiddenTerms.map((term) => ({ term, re: buildTermRegex(term) }));
  for (const file of sourceFiles) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const prev = i > 0 ? lines[i - 1] : '';
      if (DESIGN_TOKEN_ALLOW_RE.test(line) || DESIGN_TOKEN_ALLOW_RE.test(prev)) continue;
      if (forbiddenColorSet.size > 0) {
        for (const m of line.matchAll(DART_COLOR_RE)) {
          const hex = `#${m[1].toUpperCase().slice(2, 8)}`;
          if (forbiddenColorSet.has(hex)) {
            violations.push({ code: 'forbidden_color', filePath: file.filePath, line: i + 1, hex, raw: m[0], message: `Forbidden stale color ${hex} found in ${file.filePath}:${i + 1}.` });
          }
        }
        for (const m of line.matchAll(HEX_LITERAL_RE)) {
          const hex = normalizeHexColor(`#${m[1]}`);
          if (hex && forbiddenColorSet.has(hex)) {
            violations.push({ code: 'forbidden_color', filePath: file.filePath, line: i + 1, hex, raw: `#${m[1]}`, message: `Forbidden stale color ${hex} found in ${file.filePath}:${i + 1}.` });
          }
        }
      }
      for (const { term, re } of termMatchers) {
        if (re.test(line)) {
          violations.push({ code: 'forbidden_term', filePath: file.filePath, line: i + 1, term, message: `Forbidden term "${term}" found in ${file.filePath}:${i + 1}.` });
        }
      }
    }
  }
}

export function checkFontParity({
  projectRoot, fontManifestPath, fontAssetsDir, cssFontFiles,
  requiredWeightsByFamily, ignoreDefaultFonts, defaultFontFamily,
  sourceFiles, violations,
}) {
  const registeredFamilies = new Map();
  const lowerToExactFamily = new Map();
  let hasFontManifest = false;

  const registerManifest = (manifest) => {
    for (const fam of manifest.families) {
      if (!registeredFamilies.has(fam.family)) registeredFamilies.set(fam.family, new Set());
      lowerToExactFamily.set(fam.family.toLowerCase(), fam.family);
      for (const w of manifest.declaredWeightsByFamily[fam.family] ?? []) {
        registeredFamilies.get(fam.family).add(w);
      }
    }
    for (const missing of manifest.missingAssets) {
      violations.push({
        code: 'missing_font_asset',
        family: missing.family,
        asset: missing.asset,
        weight: missing.weight,
        message: `Declared font asset "${missing.asset}" for family "${missing.family}" (weight ${missing.weight}) does not exist on disk.`,
      });
    }
  };

  if (fontManifestPath) {
    if (!existsSync(fontManifestPath)) {
      violations.push({
        code: 'missing_font_manifest',
        filePath: normalizeRelativePosix(path.relative(projectRoot, fontManifestPath)),
        message: `Configured font manifest not found: ${fontManifestPath}`,
      });
    } else {
      hasFontManifest = true;
      registerManifest(parseFlutterFontManifest(readFileSync(fontManifestPath, 'utf8'), fontAssetsDir ?? path.dirname(fontManifestPath)));
    }
  }

  if (cssFontFiles.length > 0) {
    const cssInputs = [];
    for (const rel of cssFontFiles) {
      const abs = path.resolve(projectRoot, rel);
      if (!existsSync(abs)) {
        violations.push({ code: 'missing_font_manifest', filePath: normalizeRelativePosix(rel), message: `Configured CSS font file not found: ${rel}` });
        continue;
      }
      hasFontManifest = true;
      cssInputs.push({ filePath: abs, content: readFileSync(abs, 'utf8') });
    }
    if (cssInputs.length > 0) registerManifest(parseCssFontManifest(cssInputs, projectRoot));
  }

  for (const [family, weights] of Object.entries(requiredWeightsByFamily)) {
    const declared = registeredFamilies.get(family);
    if (!declared) {
      violations.push({ code: 'unregistered_font_family', family, message: `Required font family "${family}" is not declared in any font manifest.` });
      continue;
    }
    for (const w of Array.isArray(weights) ? weights : []) {
      const numW = Number(w);
      if (!declared.has(numW)) {
        violations.push({ code: 'missing_font_weight', family, weight: numW, message: `Font family "${family}" is missing required bundled weight ${numW}.` });
      }
    }
  }

  if (hasFontManifest && sourceFiles.length > 0) {
    const usage = scanSourceFontUsage(sourceFiles);
    for (const ref of usage.references) {
      if (ignoreDefaultFonts.has(ref.family.toLowerCase())) continue;
      if (!registeredFamilies.has(ref.family)) {
        const similar = lowerToExactFamily.get(ref.family.toLowerCase())
          ?? [...registeredFamilies.keys()].find((f) => f.replace(/\s+/g, '').toLowerCase() === ref.family.replace(/\s+/g, '').toLowerCase());
        violations.push({
          code: 'unregistered_font_family',
          filePath: ref.filePath,
          line: ref.line,
          family: ref.family,
          suggestion: similar ?? null,
          message: `Unregistered font family "${ref.family}" referenced in ${ref.filePath}:${ref.line}${similar ? ` (did you mean "${similar}"?)` : ''}.`,
        });
        continue;
      }
      if (ref.weight !== null && !registeredFamilies.get(ref.family).has(ref.weight)) {
        const avail = [...registeredFamilies.get(ref.family)].sort((a, b) => a - b).join(', ') || 'none';
        violations.push({
          code: 'missing_font_weight',
          filePath: ref.filePath,
          line: ref.line,
          family: ref.family,
          weight: ref.weight,
          message: `Font weight ${ref.weight} referenced for "${ref.family}" in ${ref.filePath}:${ref.line} has no matching bundled asset (available: ${avail}).`,
        });
      }
    }

    const activeFamilies = defaultFontFamily && registeredFamilies.has(defaultFontFamily)
      ? [defaultFontFamily]
      : [...registeredFamilies.keys()];
    if (activeFamilies.length > 0) {
      const seenStandalone = new Set();
      for (const item of usage.weightsWithoutFamily) {
        if (activeFamilies.some((fam) => registeredFamilies.get(fam)?.has(item.weight))) continue;
        const key = `${item.filePath}:${item.line}:${item.weight}`;
        if (seenStandalone.has(key)) continue;
        seenStandalone.add(key);
        violations.push({
          code: 'missing_font_weight',
          filePath: item.filePath,
          line: item.line,
          family: activeFamilies.length === 1 ? activeFamilies[0] : null,
          weight: item.weight,
          message: `Font weight ${item.weight} used in ${item.filePath}:${item.line} has no matching bundled asset for active font family (${activeFamilies.join(', ')}).`,
        });
      }
    }
  }

  return [...registeredFamilies.keys()].sort();
}

export function checkRegistryAndContracts({ projectRoot, loadedRegistry, resolvedRegistryPath, contractsDir, violations }) {
  let registryValid = null;
  const registeredScreenIds = new Set();
  if (loadedRegistry !== null) {
    const regCheck = validateScreenRegistry(loadedRegistry);
    registryValid = regCheck.valid;
    if (!regCheck.valid) {
      for (const err of regCheck.errors) {
        violations.push({
          code: 'invalid_screen_registry',
          filePath: normalizeRelativePosix(path.relative(projectRoot, resolvedRegistryPath)),
          message: err,
        });
      }
    } else {
      for (const screen of loadedRegistry.screens) registeredScreenIds.add(screen.screenId);
    }
  }

  let contractsChecked = 0;
  if (contractsDir) {
    if (!existsSync(contractsDir)) {
      violations.push({
        code: 'missing_contracts_dir',
        filePath: normalizeRelativePosix(path.relative(projectRoot, contractsDir)),
        message: `Configured contracts directory does not exist: ${contractsDir}`,
      });
    } else {
      const contractScreenIds = new Set();
      const entries = readdirSync(contractsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.json'))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const abs = path.join(contractsDir, entry.name);
        const rel = normalizeRelativePosix(path.relative(projectRoot, abs));
        contractsChecked += 1;
        let parsed;
        try {
          parsed = JSON.parse(readFileSync(abs, 'utf8'));
        } catch (error) {
          violations.push({ code: 'invalid_contract', filePath: rel, message: `Failed to parse contract JSON "${rel}": ${error.message}` });
          continue;
        }
        const check = validateContract(parsed);
        if (!check.valid) {
          for (const err of check.errors) {
            violations.push({ code: 'invalid_contract', filePath: rel, message: `Contract "${rel}": ${err}` });
          }
        } else {
          contractScreenIds.add(parsed.screenId);
        }
      }
      if (registryValid === true) {
        for (const screenId of registeredScreenIds) {
          if (!contractScreenIds.has(screenId)) {
            violations.push({
              code: 'missing_contract',
              screenId,
              message: `Registered screen "${screenId}" is missing a matching contract JSON in ${normalizeRelativePosix(path.relative(projectRoot, contractsDir))}.`,
            });
          }
        }
      }
    }
  }
  return { registryValid, contractsChecked };
}
