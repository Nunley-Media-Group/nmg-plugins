import path from 'node:path';
import {
  DEFAULT_TOUCH_TARGET_BY_SURFACE,
  auditStitchHygiene,
  evaluateComplianceInvariants,
} from './stitch-compliance.mjs';
import { buildExtractionScript } from './stitch-extract-dom.mjs';
import { isValidStitchId, normalizeRelativePosix } from './stitch-parser.mjs';

export {
  DEFAULT_TOUCH_TARGET_BY_SURFACE,
  auditStitchHygiene,
  buildExtractionScript,
  evaluateComplianceInvariants,
};

export const STITCH_CONTRACT_SCHEMA_VERSION = 1;

export const VALID_SURFACES = new Set([
  'mobile',
  'ios',
  'android',
  'carplay',
  'android-auto',
  'web',
]);

const NON_DETERMINISTIC_KEYS = new Set([
  'extractedAt', 'timestamp', 'createdAt', 'updatedAt', 'generatedAt',
  'elapsedMs', 'durationMs', 'runId', 'port', 'tempPath',
]);

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COMMA_RE = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+%?))?\s*\)$/i;
const RGB_SPACE_RE = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i;

function round2(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

function round4(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 10000) / 10000 : 0;
}

function cmpStr(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Normalize a CSS hex color string to uppercase `#RRGGBB`, or return null if invalid.
 */
export function normalizeHexColor(input) {
  const match = HEX_COLOR_RE.exec(String(input ?? '').trim());
  if (!match) return null;
  const digits = match[1].toUpperCase();
  if (digits.length === 3) {
    return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
  }
  return `#${digits.slice(0, 6)}`;
}

/**
 * Parse a hex or rgb()/rgba() color string into `{ r, g, b, a }`.
 */
export function parseCssColorToRgba(input) {
  const raw = String(input ?? '').trim();
  if (!raw || raw.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hexMatch = HEX_COLOR_RE.exec(raw);
  if (hexMatch) {
    let digits = hexMatch[1].toUpperCase();
    if (digits.length === 3) digits = `${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}FF`;
    else if (digits.length === 6) digits = `${digits}FF`;
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
      a: round4(Number.parseInt(digits.slice(6, 8), 16) / 255),
    };
  }
  const rgbMatch = RGB_COMMA_RE.exec(raw) ?? RGB_SPACE_RE.exec(raw);
  if (rgbMatch) {
    const rawAlpha = rgbMatch[4];
    const alpha = rawAlpha === undefined
      ? 1
      : rawAlpha.endsWith('%')
        ? Number(rawAlpha.slice(0, -1)) / 100
        : Number(rawAlpha);
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
      a: Math.max(0, Math.min(1, alpha)),
    };
  }
  return null;
}

/**
 * Convert an sRGB `{ r, g, b }` object to WCAG 2.1 relative luminance.
 */
export function relativeLuminance({ r, g, b }) {
  const channel = (c) => {
    const s = Math.max(0, Math.min(255, Number(c))) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * Compute WCAG 2.1 contrast ratio between two hex or rgb()/rgba() color strings.
 */
export function contrastRatio(colorA, colorB) {
  const a = typeof colorA === 'string' ? parseCssColorToRgba(colorA) : colorA;
  const b = typeof colorB === 'string' ? parseCssColorToRgba(colorB) : colorB;
  if (!a || !b) return null;
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return round2((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
}

function isFinitePositive(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isValidBbox(bbox) {
  return (
    bbox && typeof bbox === 'object' &&
    typeof bbox.x === 'number' && Number.isFinite(bbox.x) &&
    typeof bbox.y === 'number' && Number.isFinite(bbox.y) &&
    typeof bbox.width === 'number' && Number.isFinite(bbox.width) && bbox.width >= 0 &&
    typeof bbox.height === 'number' && Number.isFinite(bbox.height) && bbox.height >= 0
  );
}

/**
 * Validate a Stitch screen contract object against schema version 1.
 */
export function validateContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
    return { valid: false, errors: ['Contract must be a JSON object.'] };
  }
  if (contract.schemaVersion !== STITCH_CONTRACT_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${STITCH_CONTRACT_SCHEMA_VERSION} (got ${JSON.stringify(contract.schemaVersion)}).`);
  }
  for (const forbidden of NON_DETERMINISTIC_KEYS) {
    if (Object.prototype.hasOwnProperty.call(contract, forbidden)) {
      errors.push(`Non-deterministic field "${forbidden}" is not allowed in a committed contract.`);
    }
  }
  if (typeof contract.screenId !== 'string' || !contract.screenId.trim()) {
    errors.push('screenId must be a non-empty string.');
  }
  if (!contract.viewport || typeof contract.viewport !== 'object') {
    errors.push('viewport must be an object with positive width and height.');
  } else {
    if (!isFinitePositive(contract.viewport.width)) errors.push('viewport.width must be a positive finite number.');
    if (!isFinitePositive(contract.viewport.height)) errors.push('viewport.height must be a positive finite number.');
  }
  if (contract.surface !== undefined && contract.surface !== null) {
    if (typeof contract.surface !== 'string' || !VALID_SURFACES.has(contract.surface)) {
      errors.push(`surface must be one of ${[...VALID_SURFACES].join(', ')}.`);
    }
  }
  if (!Array.isArray(contract.elements)) {
    errors.push('elements must be an array.');
  } else {
    contract.elements.forEach((el, idx) => {
      if (!el || typeof el !== 'object') errors.push(`elements[${idx}] must be an object.`);
      else if (!isValidBbox(el.bbox)) errors.push(`elements[${idx}].bbox must have finite x, y and non-negative width, height.`);
    });
  }
  if (!Array.isArray(contract.fonts)) errors.push('fonts must be an array.');
  if (!Array.isArray(contract.palette)) errors.push('palette must be an array.');
  if (!contract.compliance || typeof contract.compliance !== 'object') {
    errors.push('compliance must be an object with violations and warnings arrays.');
  } else {
    if (!Array.isArray(contract.compliance.violations)) errors.push('compliance.violations must be an array.');
    if (!Array.isArray(contract.compliance.warnings)) errors.push('compliance.warnings must be an array.');
  }
  return { valid: errors.length === 0, errors };
}

function validateMaskEntry(mask, viewport, prefix, errors) {
  if (!mask || typeof mask !== 'object' || Array.isArray(mask)) {
    errors.push(`${prefix} must be an object.`);
    return;
  }
  if (typeof mask.reason !== 'string' || !mask.reason.trim()) errors.push(`${prefix}.reason must be a non-empty string.`);
  for (const field of ['x', 'y', 'width', 'height']) {
    if (typeof mask[field] !== 'number' || !Number.isFinite(mask[field])) {
      errors.push(`${prefix}.${field} must be a finite number.`);
      return;
    }
  }
  if (mask.x < 0 || mask.y < 0 || mask.width <= 0 || mask.height <= 0) {
    errors.push(`${prefix} must have x >= 0, y >= 0, width > 0, height > 0.`);
    return;
  }
  const autoNormalized = mask.normalized !== false && mask.x <= 1 && mask.y <= 1 && mask.width <= 1 && mask.height <= 1;
  if (mask.normalized === true || autoNormalized) {
    if (mask.x + mask.width > 1.0001 || mask.y + mask.height > 1.0001) {
      errors.push(`${prefix} normalized bounds must stay within [0..1].`);
    }
  } else if (viewport && isFinitePositive(viewport.width) && isFinitePositive(viewport.height)) {
    if (mask.x + mask.width > viewport.width || mask.y + mask.height > viewport.height) {
      errors.push(`${prefix} pixel bounds exceed viewport (${viewport.width}x${viewport.height}).`);
    }
  }
}

/**
 * Validate a `.stitch/screen-registry.json` structure.
 */
export function validateScreenRegistry(registry) {
  const errors = [];
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
    return { valid: false, errors: ['Screen registry must be a JSON object with a screens array.'] };
  }
  if (registry.schemaVersion !== undefined && registry.schemaVersion !== STITCH_CONTRACT_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${STITCH_CONTRACT_SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(registry.screens)) {
    return { valid: false, errors: ['registry.screens must be an array.'] };
  }
  const seenScreenIds = new Set();
  const seenNodeIds = new Map();

  registry.screens.forEach((screen, idx) => {
    const prefix = `screens[${idx}]`;
    if (!screen || typeof screen !== 'object' || Array.isArray(screen)) {
      errors.push(`${prefix} must be an object.`);
      return;
    }
    const screenId = typeof screen.screenId === 'string' ? screen.screenId.trim() : '';
    if (!screenId) errors.push(`${prefix}.screenId must be a non-empty string.`);
    else if (seenScreenIds.has(screenId)) errors.push(`Duplicate screenId "${screenId}" in registry.`);
    else seenScreenIds.add(screenId);

    const nodeId = typeof screen.nodeId === 'string' ? screen.nodeId.trim() : '';
    if (!nodeId || !isValidStitchId(nodeId)) {
      errors.push(`${prefix}.nodeId must be a valid Stitch identifier (got ${JSON.stringify(screen.nodeId)}).`);
    } else if (seenNodeIds.has(nodeId)) {
      errors.push(`Duplicate nodeId "${nodeId}" used as competing candidate across "${seenNodeIds.get(nodeId)}" and "${screenId || prefix}".`);
    } else {
      seenNodeIds.set(nodeId, screenId || prefix);
    }

    if (Array.isArray(screen.candidateNodeIds) && screen.candidateNodeIds.length > 0) {
      errors.push(`${prefix} (${screenId || nodeId}) must not list competing candidateNodeIds.`);
    }
    const vp = screen.viewport;
    if (!vp || typeof vp !== 'object' || !isFinitePositive(vp.width) || !isFinitePositive(vp.height)) {
      errors.push(`${prefix}.viewport must have positive finite width and height.`);
    }
    const hasSourceUri = typeof screen.sourceUri === 'string' && screen.sourceUri.trim().length > 0;
    const hasSurface = typeof screen.surface === 'string' && screen.surface.trim().length > 0;
    if (!hasSourceUri && !hasSurface) errors.push(`${prefix} must specify sourceUri or surface.`);
    if (hasSurface && !VALID_SURFACES.has(screen.surface)) errors.push(`${prefix}.surface must be one of ${[...VALID_SURFACES].join(', ')}.`);
    if (hasSourceUri) {
      const norm = normalizeRelativePosix(screen.sourceUri);
      if (path.isAbsolute(norm) || norm.startsWith('..') || norm.includes('/../')) {
        errors.push(`${prefix}.sourceUri must be a safe relative path (got "${screen.sourceUri}").`);
      }
    }
    if (screen.masks !== undefined) {
      if (!Array.isArray(screen.masks)) errors.push(`${prefix}.masks must be an array.`);
      else screen.masks.forEach((mask, mIdx) => validateMaskEntry(mask, vp, `${prefix}.masks[${mIdx}]`, errors));
    }
  });

  return { valid: errors.length === 0, errors };
}

function stripNonDeterministic(value) {
  if (Array.isArray(value)) return value.map(stripNonDeterministic);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (!NON_DETERMINISTIC_KEYS.has(key)) out[key] = stripNonDeterministic(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Normalize and sort a contract object deterministically (stripping all timestamps
 * and non-deterministic runtime fields).
 */
export function sortContractDeterministically(raw) {
  const cleaned = stripNonDeterministic(raw && typeof raw === 'object' ? raw : {});
  const elements = (Array.isArray(cleaned.elements) ? cleaned.elements : [])
    .map((el) => {
      const bbox = el?.bbox ?? { x: 0, y: 0, width: 0, height: 0 };
      return {
        ...el,
        id: String(el?.id ?? ''),
        bbox: { x: round2(bbox.x), y: round2(bbox.y), width: round2(bbox.width), height: round2(bbox.height) },
        ...(el?.colorHex ? { colorHex: normalizeHexColor(el.colorHex) ?? el.colorHex } : {}),
        ...(el?.backgroundColorHex ? { backgroundColorHex: normalizeHexColor(el.backgroundColorHex) ?? el.backgroundColorHex } : {}),
      };
    })
    .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x || cmpStr(a.id, b.id) || cmpStr(a.tag, b.tag) || cmpStr(a.role, b.role) || cmpStr(a.text, b.text));

  const paletteMap = new Map();
  for (const entry of Array.isArray(cleaned.palette) ? cleaned.palette : []) {
    const hex = typeof entry === 'string' ? normalizeHexColor(entry) : entry?.hex ? normalizeHexColor(entry.hex) : null;
    if (hex) paletteMap.set(hex, (paletteMap.get(hex) ?? 0) + (typeof entry === 'object' ? Number(entry.count) || 1 : 1));
  }
  const palette = [...paletteMap.entries()].sort((a, b) => cmpStr(a[0], b[0])).map(([hex, count]) => ({ hex, count }));

  const fontSet = new Map();
  for (const f of Array.isArray(cleaned.fonts) ? cleaned.fonts : []) {
    const entry = {
      family: String(f?.family ?? '').replace(/^["']|["']$/g, '').trim(),
      weight: String(f?.weight ?? '400').trim(),
      style: String(f?.style ?? 'normal').trim(),
      status: String(f?.status ?? 'loaded').trim(),
    };
    const key = `${entry.family}|${entry.weight}|${entry.style}|${entry.status}`;
    if (!fontSet.has(key)) fontSet.set(key, entry);
  }
  const fonts = [...fontSet.values()].sort((a, b) => cmpStr(a.family, b.family) || cmpStr(a.weight, b.weight) || cmpStr(a.style, b.style) || cmpStr(a.status, b.status));
  const sortIssues = (list) => (Array.isArray(list) ? list : []).slice().sort((a, b) => cmpStr(a?.code, b?.code) || cmpStr(a?.elementId, b?.elementId) || cmpStr(a?.message, b?.message));
  const rawCompliance = cleaned.compliance ?? {};

  return {
    schemaVersion: STITCH_CONTRACT_SCHEMA_VERSION,
    screenId: String(cleaned.screenId ?? ''),
    ...(cleaned.nodeId ? { nodeId: String(cleaned.nodeId) } : {}),
    ...(cleaned.title ? { title: String(cleaned.title) } : {}),
    ...(cleaned.surface ? { surface: String(cleaned.surface) } : {}),
    ...(cleaned.sourceUri ? { sourceUri: normalizeRelativePosix(cleaned.sourceUri) } : {}),
    viewport: { width: round2(cleaned.viewport?.width ?? 0), height: round2(cleaned.viewport?.height ?? 0) },
    fonts,
    palette,
    elements,
    ...(cleaned.geometry ? { geometry: cleaned.geometry } : {}),
    ...(typeof cleaned.textContent === 'string' ? { textContent: cleaned.textContent } : {}),
    compliance: { violations: sortIssues(rawCompliance.violations), warnings: sortIssues(rawCompliance.warnings) },
  };
}
