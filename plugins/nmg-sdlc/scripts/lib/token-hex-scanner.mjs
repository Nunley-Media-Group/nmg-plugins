import path from 'node:path';
import { normalizeHexColor } from './stitch-contract.mjs';
import { normalizeRelativePosix } from './stitch-parser.mjs';

export const HEX_LITERAL_RE = /(?:^|[^A-Za-z0-9_&#])#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})(?![0-9A-Za-z_])/g;
export const DART_COLOR_RE = /\bColor\(\s*0x([0-9A-Fa-f]{8})\s*\)/g;
export const DESIGN_TOKEN_ALLOW_RE = /design-token-allow:/i;
const TABLE_SEPARATOR_RE = /^:?-{3,}:?$/;

export const WEIGHT_NAME_MAP = Object.freeze({
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  'extra-light': 200,
  light: 300,
  normal: 400,
  regular: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  'semi-bold': 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  'extra-bold': 800,
  black: 900,
  heavy: 900,
});

export const CSS_GENERIC_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math',
  'fangsong', 'inherit', 'initial', 'unset', 'revert', '-apple-system',
  'blinkmacsystemfont', 'segoe ui', 'helvetica', 'helvetica neue', 'arial',
  'roboto', 'sans', 'mono',
]);

export function stripQuotes(raw) {
  return String(raw ?? '').trim().replace(/^['"]|['"]$/g, '').trim();
}

export function parseWeightToken(raw) {
  const token = String(raw ?? '').trim().toLowerCase();
  if (!token) return null;
  if (/^[1-9]00$/.test(token)) return Number.parseInt(token, 10);
  if (token.startsWith('w') && /^[1-9]00$/.test(token.slice(1))) {
    return Number.parseInt(token.slice(1), 10);
  }
  return WEIGHT_NAME_MAP[token] ?? null;
}

function extractWeightsFromText(text) {
  const weights = new Set();
  const s = String(text ?? '');
  for (const m of s.matchAll(/\b([1-9]00)\b/g)) weights.add(Number.parseInt(m[1], 10));
  for (const m of s.matchAll(/\bw([1-9]00)\b/gi)) weights.add(Number.parseInt(m[1], 10));
  for (const [name, num] of Object.entries(WEIGHT_NAME_MAP)) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(s)) weights.add(num);
  }
  return [...weights].sort((a, b) => a - b);
}

function splitTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  const parts = trimmed.split('|');
  return parts.slice(1, trimmed.endsWith('|') ? -1 : undefined).map((c) => c.trim());
}

/**
 * Parse declared hex color tokens and font families/weights from a DESIGN.md document.
 */
export function parseDesignMd(markdown) {
  const text = String(markdown ?? '');
  const hexSet = new Set();
  const colorTokens = [];
  const fontsMap = new Map();

  const addFont = (familyRaw, weights = []) => {
    const family = stripQuotes(familyRaw).replace(/`/g, '').trim();
    if (!family || family.length > 64 || CSS_GENERIC_FAMILIES.has(family.toLowerCase())) return;
    if (!fontsMap.has(family)) fontsMap.set(family, new Set());
    const set = fontsMap.get(family);
    for (const w of weights) {
      if (Number.isInteger(w) && w >= 100 && w <= 900) set.add(w);
    }
  };

  const lines = text.split(/\r?\n/);
  let inTable = false;
  let headers = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitTableCells(lines[i]);
    if (!cells) {
      // Only treat 6/8-digit hex literals as colors in prose so GitHub issue refs like #922 aren't expanded.
      for (const m of lines[i].matchAll(HEX_LITERAL_RE)) {
        if (m[1].length >= 6) {
          const norm = normalizeHexColor(`#${m[1]}`);
          if (norm) hexSet.add(norm);
        }
      }
      inTable = false;
      headers = [];
      continue;
    }
    if (!inTable) {
      const next = i + 1 < lines.length ? splitTableCells(lines[i + 1]) : null;
      if (next && next.length > 0 && next.every((c) => TABLE_SEPARATOR_RE.test(c))) {
        inTable = true;
        headers = cells.map((h) => h.toLowerCase());
        i += 1;
      }
      continue;
    }

    const rowHexes = [];
    for (const cell of cells) {
      for (const m of cell.matchAll(HEX_LITERAL_RE)) {
        const norm = normalizeHexColor(`#${m[1]}`);
        if (norm) {
          rowHexes.push(norm);
          hexSet.add(norm);
        }
      }
    }
    if (rowHexes.length > 0) {
      const lightIdx = headers.findIndex((h) => h.includes('light'));
      const darkIdx = headers.findIndex((h) => h.includes('dark'));
      const nameIdx = headers.findIndex((h) => h.includes('token') || h.includes('name') || h.includes('role'));
      const name = (cells[nameIdx >= 0 ? nameIdx : 0] ?? '').replace(/[`*]/g, '').trim();
      const lightMatch = /#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})\b/.exec(lightIdx >= 0 ? cells[lightIdx] ?? '' : '');
      const darkMatch = /#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})\b/.exec(darkIdx >= 0 ? cells[darkIdx] ?? '' : '');
      colorTokens.push({
        name: name || rowHexes[0],
        lightHex: lightMatch ? normalizeHexColor(`#${lightMatch[1]}`) : rowHexes[0] ?? null,
        darkHex: darkMatch ? normalizeHexColor(`#${darkMatch[1]}`) : rowHexes[1] ?? null,
        hexes: [...new Set(rowHexes)],
      });
    }

    const familyIdx = headers.findIndex((h) => h.includes('font') || h.includes('family') || h.includes('typeface'));
    const weightIdx = headers.findIndex((h) => h.includes('weight'));
    if (familyIdx >= 0 && cells[familyIdx]) {
      const rawFam = cells[familyIdx].replace(/[`*]/g, '').trim();
      if (rawFam && !/^(?:none|n\/a|-|—)$/i.test(rawFam)) {
        const famName = rawFam.split(',')[0].split('(')[0].trim();
        const weights = extractWeightsFromText(`${cells[familyIdx]} ${weightIdx >= 0 ? cells[weightIdx] ?? '' : ''}`);
        if (famName && /^[A-Za-z][A-Za-z0-9\s-]*$/.test(famName)) addFont(famName, weights);
      }
    }
  }

  for (const line of lines) {
    if (line.trim().startsWith('|')) continue;
    const cssMatch = /font-family\s*:\s*([^;\n]+)/i.exec(line);
    if (cssMatch) {
      addFont(cssMatch[1].split(',')[0], extractWeightsFromText(line));
      continue;
    }
    const labelMatch = /(?:font(?:\s+family)?|typeface|primary\s+font|display\s+font|body\s+font|mono(?:space)?\s+font)(?:\*\*)?\s*[:=-]\s*`?([A-Za-z][A-Za-z0-9\s-]{1,40}?)`?(?=\s*(?:\(|,|;|$|—|–|\s+with\b|\s+weights?\b))/i.exec(line);
    if (labelMatch) addFont(labelMatch[1], extractWeightsFromText(line));
  }

  const fonts = [...fontsMap.entries()]
    .map(([family, weightSet]) => ({ family, weights: [...weightSet].sort((a, b) => a - b) }))
    .sort((a, b) => (a.family < b.family ? -1 : a.family > b.family ? 1 : 0));

  return { hexColors: [...hexSet].sort(), colorTokens, fonts };
}

function globToRegex(pattern) {
  const escaped = normalizeRelativePosix(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.*/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function isAllowlistedPath(filePath, allowlistPatterns) {
  const norm = normalizeRelativePosix(filePath);
  for (const pattern of allowlistPatterns) {
    if (!pattern) continue;
    if (typeof pattern === 'string') {
      const pNorm = normalizeRelativePosix(pattern);
      if (pNorm === norm || (pNorm.endsWith('/') && norm.startsWith(pNorm)) || globToRegex(pNorm).test(norm)) return true;
    } else if (pattern instanceof RegExp && pattern.test(norm)) {
      return true;
    }
  }
  return false;
}

/**
 * Scan source files for raw hex colors (`Color(0x...)` in Dart and `#RGB`/`#RRGGBB`/`#RRGGBBAA`
 * in CSS/HTML/JS/TS/Swift/Kotlin) outside allowlisted token files.
 * Supports `design-token-allow:` inline opt-out comments on the same or previous line.
 */
export function scanRawHexColors(files = [], allowlistPatterns = []) {
  const findings = [];
  const skippedAllowlistedFiles = [];

  for (const file of files) {
    const filePath = String(file?.filePath ?? '');
    const content = String(file?.content ?? '');
    if (isAllowlistedPath(filePath, allowlistPatterns)) {
      skippedAllowlistedFiles.push(filePath);
      continue;
    }
    const ext = path.extname(filePath).toLowerCase();
    const lines = content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      const prevLine = idx > 0 ? lines[idx - 1] : '';
      if (DESIGN_TOKEN_ALLOW_RE.test(line) || DESIGN_TOKEN_ALLOW_RE.test(prevLine)) continue;

      if (ext === '.dart') {
        for (const m of line.matchAll(DART_COLOR_RE)) {
          findings.push({ filePath, line: idx + 1, hex: `#${m[1].toUpperCase().slice(2, 8)}`, raw: m[0] });
        }
        continue;
      }

      for (const m of line.matchAll(HEX_LITERAL_RE)) {
        const rawHex = `#${m[1]}`;
        const matchStart = m.index + (m[0].length - rawHex.length);
        if (/https?:\/\/\S*$/i.test(line.slice(0, matchStart))) continue;
        const norm = normalizeHexColor(rawHex);
        if (norm) findings.push({ filePath, line: idx + 1, hex: norm, raw: rawHex });
      }
    }
  }

  return { findings, skippedAllowlistedFiles };
}
