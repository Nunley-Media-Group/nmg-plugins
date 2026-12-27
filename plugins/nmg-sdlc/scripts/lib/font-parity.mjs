import { existsSync } from 'node:fs';
import path from 'node:path';
import { normalizeRelativePosix } from './stitch-parser.mjs';
import {
  CSS_GENERIC_FAMILIES,
  parseDesignMd,
  parseWeightToken,
  scanRawHexColors,
  stripQuotes,
} from './token-hex-scanner.mjs';

export { parseDesignMd, scanRawHexColors };

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Parse `flutter.fonts` entries from a `pubspec.yaml` file and verify asset files exist on disk.
 */
export function parseFlutterFontManifest(pubspecText, projectRoot = null) {
  const lines = String(pubspecText ?? '').split(/\r?\n/);
  const families = [];
  const declaredWeightsByFamily = {};
  const missingAssets = [];

  let inFlutter = false;
  let flutterIndent = -1;
  let inFontsSection = false;
  let fontsIndent = -1;
  let currentFamily = null;
  let currentFamilyIndent = -1;
  let currentAsset = null;
  let currentAssetIndent = -1;

  const flushAsset = () => {
    if (currentFamily && currentAsset?.asset) {
      const exists = projectRoot ? existsSync(path.resolve(projectRoot, currentAsset.asset)) : null;
      const entry = {
        asset: normalizeRelativePosix(currentAsset.asset),
        weight: currentAsset.weight ?? 400,
        style: currentAsset.style ?? 'normal',
        exists,
      };
      currentFamily.assets.push(entry);
      if (!declaredWeightsByFamily[currentFamily.family]) declaredWeightsByFamily[currentFamily.family] = [];
      if (!declaredWeightsByFamily[currentFamily.family].includes(entry.weight)) {
        declaredWeightsByFamily[currentFamily.family].push(entry.weight);
      }
      if (exists === false) missingAssets.push({ family: currentFamily.family, asset: entry.asset, weight: entry.weight });
    }
    currentAsset = null;
    currentAssetIndent = -1;
  };

  const flushFamily = () => {
    flushAsset();
    if (currentFamily?.family) families.push(currentFamily);
    currentFamily = null;
    currentFamilyIndent = -1;
  };

  for (const rawLine of lines) {
    const clean = stripYamlComment(rawLine).replace(/\s+$/, '');
    if (!clean.trim()) continue;
    const indent = clean.search(/\S/);
    const content = clean.trim();

    if (!inFlutter) {
      if (indent === 0 && /^flutter\s*:/.test(content)) { inFlutter = true; flutterIndent = indent; }
      continue;
    }
    if (indent <= flutterIndent) { flushFamily(); inFlutter = false; inFontsSection = false; continue; }
    if (!inFontsSection) {
      if (/^fonts\s*:/.test(content)) { inFontsSection = true; fontsIndent = indent; }
      continue;
    }
    if (indent <= fontsIndent) { flushFamily(); inFontsSection = false; continue; }

    const familyMatch = /^-\s*family\s*:\s*(.+)$/.exec(content);
    if (familyMatch) {
      flushFamily();
      currentFamily = { family: stripQuotes(familyMatch[1]), assets: [] };
      currentFamilyIndent = indent;
      continue;
    }
    if (!currentFamily) continue;

    const assetItemMatch = /^-\s*asset\s*:\s*(.+)$/.exec(content);
    if (assetItemMatch) {
      flushAsset();
      currentAsset = { asset: stripQuotes(assetItemMatch[1]), weight: 400, style: 'normal' };
      currentAssetIndent = indent;
      continue;
    }
    if (currentAsset && indent > currentAssetIndent) {
      const weightMatch = /^weight\s*:\s*(.+)$/.exec(content);
      if (weightMatch) {
        const parsed = parseWeightToken(stripQuotes(weightMatch[1]));
        if (parsed !== null) currentAsset.weight = parsed;
        continue;
      }
      const styleMatch = /^style\s*:\s*(.+)$/.exec(content);
      if (styleMatch) { currentAsset.style = stripQuotes(styleMatch[1]).toLowerCase() || 'normal'; continue; }
      const assetMatch = /^asset\s*:\s*(.+)$/.exec(content);
      if (assetMatch) { currentAsset.asset = stripQuotes(assetMatch[1]); continue; }
    }
    if (indent <= currentFamilyIndent && !/^fonts\s*:/.test(content)) flushFamily();
  }

  flushFamily();
  for (const fam of Object.keys(declaredWeightsByFamily)) declaredWeightsByFamily[fam].sort((a, b) => a - b);
  return { families, declaredWeightsByFamily, missingAssets };
}

function expandCssWeightRange(rawWeight) {
  const parts = stripQuotes(rawWeight).toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 2) {
    const start = parseWeightToken(parts[0]);
    const end = parseWeightToken(parts[1]);
    if (start !== null && end !== null && end >= start) {
      const weights = [];
      for (let w = start; w <= end; w += 100) weights.push(w);
      return weights;
    }
  }
  const single = parseWeightToken(parts[0]);
  return single !== null ? [single] : [400];
}

/**
 * Parse CSS `@font-face` blocks from one or more CSS text inputs and check local file existence.
 */
export function parseCssFontManifest(cssTexts, projectRoot = null) {
  const inputs = Array.isArray(cssTexts) ? cssTexts : cssTexts != null ? [cssTexts] : [];
  const faces = [];
  const familyMap = new Map();
  const declaredWeightsByFamily = {};
  const missingAssets = [];

  for (const item of inputs) {
    const content = typeof item === 'string' ? item : String(item?.content ?? '');
    const filePath = typeof item === 'object' && item?.filePath ? item.filePath : null;
    const baseDir = filePath ? path.dirname(path.resolve(projectRoot || '.', filePath)) : projectRoot;

    for (const match of content.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const body = match[1];
      const famMatch = /font-family\s*:\s*([^;]+)/i.exec(body);
      if (!famMatch) continue;
      const family = stripQuotes(famMatch[1].split(',')[0]);
      const weightMatch = /font-weight\s*:\s*([^;]+)/i.exec(body);
      const weights = weightMatch ? expandCssWeightRange(weightMatch[1]) : [400];
      const styleMatch = /font-style\s*:\s*([^;]+)/i.exec(body);
      const style = styleMatch ? stripQuotes(styleMatch[1]).toLowerCase() : 'normal';
      const srcMatch = /src\s*:\s*([^;]+)/i.exec(body);
      const urls = [];
      if (srcMatch) {
        for (const u of srcMatch[1].matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
          const url = u[2].trim();
          const isExternal = /^(?:https?:|data:|\/\/)/i.test(url);
          let exists = null;
          let resolvedAsset = url;
          if (!isExternal && (baseDir || projectRoot)) {
            const cleanUrl = url.split(/[?#]/)[0];
            const absTarget = cleanUrl.startsWith('/') && projectRoot
              ? path.resolve(projectRoot, `.${cleanUrl}`)
              : path.resolve(baseDir || projectRoot, cleanUrl);
            exists = existsSync(absTarget);
            resolvedAsset = projectRoot ? normalizeRelativePosix(path.relative(projectRoot, absTarget)) : cleanUrl;
            if (!exists) missingAssets.push({ family, asset: resolvedAsset, weight: weights[0] });
          }
          urls.push({ url, asset: resolvedAsset, external: isExternal, exists });
        }
      }

      faces.push({ family, weights, style, src: urls });
      if (!familyMap.has(family)) familyMap.set(family, { family, assets: [] });
      if (!declaredWeightsByFamily[family]) declaredWeightsByFamily[family] = [];
      for (const w of weights) {
        if (!declaredWeightsByFamily[family].includes(w)) declaredWeightsByFamily[family].push(w);
      }
      for (const u of urls) familyMap.get(family).assets.push({ asset: u.asset, weight: weights[0], style, exists: u.exists });
    }
  }

  for (const fam of Object.keys(declaredWeightsByFamily)) declaredWeightsByFamily[fam].sort((a, b) => a - b);
  return { faces, families: [...familyMap.values()], declaredWeightsByFamily, missingAssets };
}

function stripDartComments(source) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = i + 1 < source.length ? source[i + 1] : '';
    if (inLineComment) {
      if (ch === '\n') { inLineComment = false; out += '\n'; }
      else out += ' ';
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; out += '  '; i += 1; }
      else out += ch === '\n' ? '\n' : ' ';
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === '\\' && next) { out += next; i += 1; }
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && next) { out += next; i += 1; }
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; out += '  '; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; out += '  '; i += 1; continue; }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    out += ch;
  }
  return out;
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (inSingle || inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (inSingle && ch === "'") inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '(') depth += 1;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

function scanDartFonts(filePath, content, references, weightsWithoutFamily) {
  const masked = stripDartComments(content);
  const coveredRanges = [];
  const isCovered = (idx) => coveredRanges.some(([s, e]) => idx >= s && idx < e);

  // Collect all TextStyle(...) / copyWith(...) calls and process innermost first
  // so outer ThemeData.copyWith(...) spans do not swallow nested TextStyle(...) tokens.
  const calls = [];
  for (const callMatch of masked.matchAll(/\b(?:TextStyle|copyWith)\s*\(/g)) {
    const openIdx = masked.indexOf('(', callMatch.index);
    const closeIdx = findMatchingParen(masked, openIdx);
    if (closeIdx !== -1) calls.push({ openIdx, closeIdx, len: closeIdx - openIdx });
  }
  calls.sort((a, b) => a.len - b.len || a.openIdx - b.openIdx);

  for (const { openIdx, closeIdx } of calls) {
    const bodyStart = openIdx + 1;
    const body = masked.slice(bodyStart, closeIdx);
    const famMatches = [...body.matchAll(/\bfontFamily\s*:\s*(['"])([^'"]+)\1/g)]
      .filter((m) => !isCovered(bodyStart + m.index));
    const weightMatches = [...body.matchAll(/\bFontWeight\.(w[1-9]00|bold|normal)\b/g)]
      .filter((m) => !isCovered(bodyStart + m.index));

    const activeFamily = famMatches.length > 0 ? famMatches[0][2].trim() : null;
    if (activeFamily) {
      if (weightMatches.length > 0) {
        for (const wm of weightMatches) {
          const wAbs = bodyStart + wm.index;
          const weight = parseWeightToken(wm[1]);
          references.push({ filePath, line: lineNumberAt(content, wAbs), family: activeFamily, weight, kind: 'dart', raw: `${famMatches[0][0]}; ${wm[0]}` });
          coveredRanges.push([wAbs, wAbs + wm[0].length]);
        }
      } else {
        const fAbs = bodyStart + famMatches[0].index;
        references.push({ filePath, line: lineNumberAt(content, fAbs), family: activeFamily, weight: null, kind: 'dart', raw: famMatches[0][0] });
      }
      for (const fm of famMatches) {
        const fAbs = bodyStart + fm.index;
        coveredRanges.push([fAbs, fAbs + fm[0].length]);
      }
    } else {
      for (const wm of weightMatches) {
        const wAbs = bodyStart + wm.index;
        const weight = parseWeightToken(wm[1]);
        if (weight !== null) {
          weightsWithoutFamily.push({ filePath, line: lineNumberAt(content, wAbs), weight, kind: 'dart', raw: wm[0] });
        }
        coveredRanges.push([wAbs, wAbs + wm[0].length]);
      }
    }
  }

  for (const match of masked.matchAll(/\bfontFamily\s*:\s*(['"])([^'"]+)\1/g)) {
    if (!isCovered(match.index)) {
      references.push({ filePath, line: lineNumberAt(content, match.index), family: match[2].trim(), weight: null, kind: 'dart', raw: match[0] });
    }
  }
  for (const match of masked.matchAll(/\bFontWeight\.(w[1-9]00|bold|normal)\b/g)) {
    if (!isCovered(match.index)) {
      const weight = parseWeightToken(match[1]);
      if (weight !== null) weightsWithoutFamily.push({ filePath, line: lineNumberAt(content, match.index), weight, kind: 'dart', raw: match[0] });
    }
  }
}

function scanCssOrHtmlFonts(filePath, content, references, weightsWithoutFamily) {
  const withoutFontFace = content.replace(/@font-face\s*\{[^}]*\}/gi, (block) => block.replace(/[^\n]/g, ' '));
  const scanBlock = (block, baseOffset) => {
    const famMatch = /font-family\s*:\s*([^;{}\n]+)/i.exec(block);
    const weightMatch = /font-weight\s*:\s*([A-Za-z0-9]+)/i.exec(block);
    const weight = weightMatch ? parseWeightToken(weightMatch[1]) : null;
    if (famMatch) {
      const value = famMatch[1].replace(/!important/i, '').trim();
      const candidates = value.split(',').map((c) => stripQuotes(c)).filter((c) => c && !CSS_GENERIC_FAMILIES.has(c.toLowerCase()) && !c.startsWith('var('));
      if (candidates.length > 0) {
        references.push({ filePath, line: lineNumberAt(content, baseOffset + famMatch.index), family: candidates[0], weight, kind: 'css', raw: famMatch[0].trim() });
      }
    } else if (weight !== null) {
      weightsWithoutFamily.push({ filePath, line: lineNumberAt(content, baseOffset + weightMatch.index), weight, kind: 'css', raw: weightMatch[0].trim() });
    }
  };
  let matchedAny = false;
  for (const blockMatch of withoutFontFace.matchAll(/\{([^{}]*)\}/g)) { matchedAny = true; scanBlock(blockMatch[1], blockMatch.index + 1); }
  for (const styleMatch of withoutFontFace.matchAll(/\bstyle\s*=\s*(["'])([^"']+)\1/gi)) { matchedAny = true; scanBlock(styleMatch[2], styleMatch.index); }
  if (!matchedAny) scanBlock(withoutFontFace, 0);
}

/**
 * Scan Dart, CSS, HTML, JS, and TS source files for `fontFamily` / `font-family`
 * and `FontWeight` / `font-weight` usage.
 */
export function scanSourceFontUsage(files = []) {
  const references = [];
  const weightsWithoutFamily = [];
  for (const file of files) {
    const filePath = String(file?.filePath ?? '');
    const content = String(file?.content ?? '');
    if (!content) continue;
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.dart') scanDartFonts(filePath, content, references, weightsWithoutFamily);
    else if (['.css', '.scss', '.html', '.htm', '.js', '.jsx', '.ts', '.tsx'].includes(ext)) {
      scanCssOrHtmlFonts(filePath, content, references, weightsWithoutFamily);
    }
  }
  const usedFamiliesSet = new Set();
  const usedWeightsByFamily = {};
  for (const ref of references) {
    usedFamiliesSet.add(ref.family);
    if (ref.weight !== null) {
      if (!usedWeightsByFamily[ref.family]) usedWeightsByFamily[ref.family] = [];
      if (!usedWeightsByFamily[ref.family].includes(ref.weight)) usedWeightsByFamily[ref.family].push(ref.weight);
    }
  }
  for (const fam of Object.keys(usedWeightsByFamily)) usedWeightsByFamily[fam].sort((a, b) => a - b);
  return { references, weightsWithoutFamily, usedFamilies: [...usedFamiliesSet].sort(), usedWeightsByFamily };
}
