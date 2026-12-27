import { isBaselinePath, normalizeRelativePosix } from './stitch-parser.mjs';

export const DEFAULT_TOUCH_TARGET_BY_SURFACE = Object.freeze({
  mobile: 44,
  ios: 44,
  android: 48,
  carplay: 44,
  'android-auto': 48,
  web: 0,
});

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'tab', 'checkbox', 'radio', 'switch', 'slider',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'textbox', 'combobox',
  'searchbox', 'option',
]);
const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

const CANDIDATE_KEYWORDS = new Set([
  'candidate', 'alt', 'alternative', 'draft', 'old', 'superseded',
  'deprecated', 'backup', 'bak', 'tmp', 'temp', 'wip',
  'archive', 'archived', 'obsolete', 'previous', 'prev', 'legacy',
]);

const VARIANT_CANDIDATE_RE = /\bvariant(?:[\s_-]+(?:\d+|[a-z])|\d+)(?=$|[\s_.:—–)-])/i;
const COPY_TITLE_CANDIDATE_RE = /\bcopy\s+of\b|\bcopy(?:\s*\d+)?\s*$/i;
const COPY_PATH_CANDIDATE_RE = /(?:^|[/_\s-])copy[-_ ]of(?:[/_\s-]|$)|[-_ ]copy(?:[-_ ]?\d+)?$/i;

const UNTITLED_TITLE_RE = /^(?:untitled(?:\s+screen|\s+node|\s+frame)?|new\s+screen|screen|node)$/i;
const VERSION_TOKEN_RE = /(?:^|[\s_(-])v(\d+)(?=$|[\s_.:—–)-])/i;
const GLOBAL_VERSION_TOKEN_RE = /(?:^|[\s_(-])v(\d+)(?=$|[\s_.:—–)-])/gi;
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

function isFinitePositive(n) {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isValidBbox(bbox) {
  return (
    bbox &&
    typeof bbox === 'object' &&
    typeof bbox.x === 'number' && Number.isFinite(bbox.x) &&
    typeof bbox.y === 'number' && Number.isFinite(bbox.y) &&
    typeof bbox.width === 'number' && Number.isFinite(bbox.width) && bbox.width >= 0 &&
    typeof bbox.height === 'number' && Number.isFinite(bbox.height) && bbox.height >= 0
  );
}

function parseColorRgba(input) {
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

function calcContrastRatio(colorA, colorB) {
  const a = typeof colorA === 'string' ? parseColorRgba(colorA) : colorA;
  const b = typeof colorB === 'string' ? parseColorRgba(colorB) : colorB;
  if (!a || !b) return null;
  const lum = ({ r, g, b: bl }) => {
    const ch = (c) => {
      const s = Math.max(0, Math.min(255, Number(c))) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(bl);
  };
  const l1 = lum(a);
  const l2 = lum(b);
  return round2((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
}

function isScreenLikeNode(node) {
  if (!node || typeof node !== 'object') return false;
  const type = String(node.type ?? '').trim().toLowerCase();
  const sourceType = String(node.sourceType ?? '').trim().toUpperCase();
  const sourceUri = normalizeRelativePosix(node.sourceUri ?? node.path ?? '');
  if (sourceUri && isBaselinePath(sourceUri)) return false;
  if (type === 'screen' || type === 'html' || sourceType === 'SCREEN') return true;
  if (sourceUri && /\.html?$/i.test(sourceUri)) return true;
  return !type && !sourceType;
}

function tokenizeWords(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function parseVersionedName(rawText) {
  const cleaned = String(rawText ?? '').trim();
  if (!cleaned) return null;
  const withoutExt = cleaned.replace(/\.html?$/i, '');
  const match = VERSION_TOKEN_RE.exec(withoutExt);
  if (!match) return null;
  return {
    version: Number.parseInt(match[1], 10),
    fullBase: withoutExt.replace(GLOBAL_VERSION_TOKEN_RE, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
    prefix: withoutExt.slice(0, match.index).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
  };
}

/**
 * Audit Stitch Canvas nodes (and optional screen registry + open-issue future node IDs)
 * for hygiene violations: untitled nodes, duplicate screen titles, candidate/superseded
 * variants, and true unregistered orphans. Off-canvas `.baselines/` entries are ignored.
 */
export function auditStitchHygiene({ nodes = [], registry = null, futureNodeIds = [] } = {}) {
  const violations = [];
  const warnings = [];
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const screenNodes = nodeList.filter(isScreenLikeNode);
  const futureIdSet = new Set();
  if (futureNodeIds && typeof futureNodeIds[Symbol.iterator] === 'function' && typeof futureNodeIds !== 'string') {
    for (const rawId of futureNodeIds) {
      const cleaned = String(rawId ?? '').trim();
      if (cleaned) futureIdSet.add(cleaned);
    }
  }
  const titleBuckets = new Map();
  const versionEntriesByTitle = [];
  const versionEntriesByPath = [];

  for (const node of screenNodes) {
    const id = String(node.id ?? '').trim();
    const title = String(node.title ?? node.label ?? '').trim();
    const sourceUri = normalizeRelativePosix(node.sourceUri ?? node.path ?? '');

    if (!title || UNTITLED_TITLE_RE.test(title) || (id && title.toLowerCase() === id.toLowerCase())) {
      violations.push({
        code: 'untitled_node',
        nodeId: id || null,
        title: title || null,
        message: `Stitch node "${id || '(unknown)'}" is untitled or uses a placeholder title.`,
      });
    } else {
      const normTitle = title.toLowerCase().replace(/\s+/g, ' ');
      if (!titleBuckets.has(normTitle)) titleBuckets.set(normTitle, []);
      titleBuckets.get(normTitle).push({ id, title });
    }

    const pathStem = sourceUri.replace(/\.html?$/i, '');
    const hitTitleKw = tokenizeWords(title).find((t) => CANDIDATE_KEYWORDS.has(t));
    const hitPathKw = tokenizeWords(pathStem).find((t) => CANDIDATE_KEYWORDS.has(t));
    const hitTitleVariant = !hitTitleKw && VARIANT_CANDIDATE_RE.test(title) ? 'variant' : null;
    const hitPathVariant = !hitPathKw && VARIANT_CANDIDATE_RE.test(pathStem) ? 'variant' : null;
    const hitTitleCopy = !hitTitleKw && !hitTitleVariant && COPY_TITLE_CANDIDATE_RE.test(title.replace(/\([^)]*\)/g, (m) => ` ${m.slice(1, -1)} `).trim()) ? 'copy' : null;
    const hitPathCopy = !hitPathKw && !hitPathVariant && COPY_PATH_CANDIDATE_RE.test(pathStem) ? 'copy' : null;
    const titleHit = hitTitleKw || hitTitleVariant || hitTitleCopy;
    const pathHit = hitPathKw || hitPathVariant || hitPathCopy;
    if (titleHit || pathHit) {
      const kw = titleHit || pathHit;
      const where = titleHit ? `title "${title}"` : `path "${sourceUri}"`;
      violations.push({
        code: 'candidate_variant',
        nodeId: id || null,
        title: title || null,
        sourceUri: sourceUri || null,
        keyword: kw,
        message: `Stitch node "${id || title}" appears to be a candidate/superseded variant (${where} contains "${kw}").`,
      });
    }

    const titleVer = parseVersionedName(title);
    if (titleVer) versionEntriesByTitle.push({ id, title, sourceUri, ...titleVer });
    if (sourceUri) {
      const pathVer = parseVersionedName(sourceUri);
      if (pathVer) versionEntriesByPath.push({ id, title, sourceUri, ...pathVer });
    }
  }

  for (const [normTitle, entries] of titleBuckets.entries()) {
    if (entries.length > 1) {
      violations.push({
        code: 'duplicate_screen_title',
        title: entries[0].title,
        normalizedTitle: normTitle,
        nodeIds: entries.map((e) => e.id),
        message: `Duplicate Stitch screen title "${entries[0].title}" across nodes: ${entries.map((e) => e.id).join(', ')}.`,
      });
    }
  }

  const flaggedSuperseded = new Set();
  const checkVersionPairs = (entries, kind) => {
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = 0; j < entries.length; j += 1) {
        if (i === j) continue;
        const lower = entries[i];
        const higher = entries[j];
        if (lower.version >= higher.version) continue;
        const sameFull = lower.fullBase && lower.fullBase === higher.fullBase;
        const samePrefix = lower.prefix && lower.prefix === higher.prefix && (lower.prefix.split(' ').length >= 2 || kind === 'path');
        if (!sameFull && !samePrefix) continue;
        const key = lower.id || `${kind}:${lower.title}:${lower.sourceUri}`;
        if (flaggedSuperseded.has(key)) continue;
        flaggedSuperseded.add(key);
        violations.push({
          code: 'superseded_version',
          nodeId: lower.id || null,
          supersededBy: higher.id || null,
          title: lower.title || null,
          sourceUri: lower.sourceUri || null,
          message: `Stitch node "${lower.id || lower.title}" (v${lower.version}) is superseded by "${higher.id || higher.title}" (v${higher.version}).`,
        });
      }
    }
  };
  checkVersionPairs(versionEntriesByTitle, 'title');
  checkVersionPairs(versionEntriesByPath, 'path');

  const futureMatchedNodeIds = [];
  if (registry && typeof registry === 'object' && Array.isArray(registry.screens)) {
    const registeredIds = new Set(registry.screens.map((s) => String(s?.nodeId ?? '').trim()).filter(Boolean));
    const presentIds = new Set(screenNodes.map((n) => String(n?.id ?? '').trim()).filter(Boolean));
    for (const node of screenNodes) {
      const id = String(node.id ?? '').trim();
      if (id && !registeredIds.has(id) && futureIdSet.has(id)) {
        if (!futureMatchedNodeIds.includes(id)) futureMatchedNodeIds.push(id);
        continue;
      }
      if (!id || !registeredIds.has(id)) {
        const suffix = futureIdSet.size > 0
          ? ' or referenced by an open GitHub issue Design Reference.'
          : '.';
        violations.push({
          code: 'orphaned_node',
          nodeId: id || null,
          title: String(node.title ?? node.label ?? '').trim() || null,
          sourceUri: normalizeRelativePosix(node.sourceUri ?? node.path ?? '') || null,
          message: `Stitch node "${id || '(unknown)'}" is not registered in screen-registry.json${suffix}`,
        });
      }
    }
    for (const screen of registry.screens) {
      const regNodeId = String(screen?.nodeId ?? '').trim();
      if (regNodeId && !presentIds.has(regNodeId)) {
        warnings.push({
          code: 'registry_node_missing',
          screenId: screen.screenId ?? null,
          nodeId: regNodeId,
          message: `Registered screen "${screen.screenId ?? regNodeId}" references nodeId "${regNodeId}" which was not found in the provided nodes list.`,
        });
      }
    }
  }
  futureMatchedNodeIds.sort(cmpStr);

  const byCode = {};
  for (const v of violations) byCode[v.code] = (byCode[v.code] ?? 0) + 1;
  return {
    ok: violations.length === 0,
    violations,
    warnings,
    summary: {
      totalNodes: nodeList.length,
      screenNodes: screenNodes.length,
      futureNodeIds: futureIdSet.size,
      futureMatchedNodeIds,
      violations: violations.length,
      warnings: warnings.length,
      byCode,
    },
  };
}

function isInteractiveElement(el) {
  if (el.interactive === true) return true;
  const role = String(el.role ?? '').trim().toLowerCase();
  const tag = String(el.tag ?? '').trim().toLowerCase();
  return INTERACTIVE_ROLES.has(role) || INTERACTIVE_TAGS.has(tag);
}

function parseNumericFontWeight(weight) {
  if (typeof weight === 'number' && Number.isFinite(weight)) return weight;
  const raw = String(weight ?? '').trim().toLowerCase();
  if (raw === 'bold' || raw === 'bolder') return 700;
  if (raw === 'normal' || raw === 'regular') return 400;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : 400;
}

function isSameOrDescendant(a, b) {
  return Boolean(
    (a.id && b.parentId && a.id === b.parentId) ||
    (b.id && a.parentId && b.id === a.parentId) ||
    (Array.isArray(a.ancestorIds) && b.id && a.ancestorIds.includes(b.id)) ||
    (Array.isArray(b.ancestorIds) && a.id && b.ancestorIds.includes(a.id)),
  );
}

function bboxContains(outer, inner, tol = 1) {
  return (
    outer.x <= inner.x + tol &&
    outer.y <= inner.y + tol &&
    outer.x + outer.width >= inner.x + inner.width - tol &&
    outer.y + outer.height >= inner.y + inner.height - tol
  );
}

function generateGeometry(elements, viewport) {
  const vw = isFinitePositive(viewport?.width) ? viewport.width : 1;
  const vh = isFinitePositive(viewport?.height) ? viewport.height : 1;
  const valid = elements.filter((el) => el && isValidBbox(el.bbox) && el.bbox.width > 0 && el.bbox.height > 0);
  const anchors = valid
    .map((el) => {
      const hFrac = (el.bbox.x + el.bbox.width / 2) / vw;
      const vFrac = (el.bbox.y + el.bbox.height / 2) / vh;
      return {
        id: String(el.id ?? ''),
        xFrac: round4(el.bbox.x / vw),
        yFrac: round4(el.bbox.y / vh),
        wFrac: round4(el.bbox.width / vw),
        hFrac: round4(el.bbox.height / vh),
        hAlign: hFrac < 0.33 ? 'left' : hFrac > 0.67 ? 'right' : 'center',
        vAlign: vFrac < 0.33 ? 'top' : vFrac > 0.67 ? 'bottom' : 'center',
      };
    })
    .sort((a, b) => a.yFrac - b.yFrac || a.xFrac - b.xFrac || cmpStr(a.id, b.id));

  const byY = [...valid].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x || cmpStr(a.id, b.id));
  const verticalStacks = [];
  for (let i = 0; i < byY.length; i += 1) {
    const a = byY[i];
    for (let j = i + 1; j < byY.length; j += 1) {
      const b = byY[j];
      if (isSameOrDescendant(a, b) || bboxContains(a.bbox, b.bbox) || bboxContains(b.bbox, a.bbox)) continue;
      const gap = b.bbox.y - (a.bbox.y + a.bbox.height);
      const horizOverlap = Math.min(a.bbox.x + a.bbox.width, b.bbox.x + b.bbox.width) - Math.max(a.bbox.x, b.bbox.x);
      if (gap >= -1 && horizOverlap > 4) {
        verticalStacks.push({ fromId: String(a.id ?? ''), toId: String(b.id ?? ''), gapPx: round2(gap), deltaLeftPx: round2(b.bbox.x - a.bbox.x) });
        break;
      }
    }
  }

  const byX = [...valid].sort((a, b) => a.bbox.x - b.bbox.x || a.bbox.y - b.bbox.y || cmpStr(a.id, b.id));
  const horizontalStacks = [];
  for (let i = 0; i < byX.length; i += 1) {
    const a = byX[i];
    for (let j = i + 1; j < byX.length; j += 1) {
      const b = byX[j];
      if (isSameOrDescendant(a, b) || bboxContains(a.bbox, b.bbox) || bboxContains(b.bbox, a.bbox)) continue;
      const gap = b.bbox.x - (a.bbox.x + a.bbox.width);
      const vertOverlap = Math.min(a.bbox.y + a.bbox.height, b.bbox.y + b.bbox.height) - Math.max(a.bbox.y, b.bbox.y);
      if (gap >= -1 && vertOverlap > 4) {
        const deltaCenterYPx = round2((b.bbox.y + b.bbox.height / 2) - (a.bbox.y + a.bbox.height / 2));
        horizontalStacks.push({ fromId: String(a.id ?? ''), toId: String(b.id ?? ''), gapPx: round2(gap), deltaCenterYPx });
        break;
      }
    }
  }
  return { anchors, verticalStacks, horizontalStacks };
}

function buildTermRegex(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(/^[A-Za-z0-9_]+$/.test(term) ? `\\b${escaped}\\b` : escaped, 'i');
}

/**
 * Evaluate WCAG AA contrast, touch target minimums, copy invariants, overlap, clipping,
 * and relative stack geometry for extracted screen elements.
 */
export function evaluateComplianceInvariants({ elements = [], surface = 'mobile', textContent = '', options = {} } = {}) {
  const violations = [];
  const warnings = [];
  const list = Array.isArray(elements) ? elements : [];
  const normSurface = typeof surface === 'string' && surface.trim() ? surface.trim().toLowerCase() : 'mobile';
  const minContrastNormal = Number.isFinite(options.minContrastNormal) ? options.minContrastNormal : 4.5;
  const minContrastLarge = Number.isFinite(options.minContrastLarge) ? options.minContrastLarge : 3.0;
  const minTouchTarget = options.minTouchTarget !== undefined
    ? Number(options.minTouchTarget)
    : DEFAULT_TOUCH_TARGET_BY_SURFACE[normSurface] ?? 0;
  const overlapTolerancePx = Number.isFinite(options.overlapTolerancePx) ? options.overlapTolerancePx : 2;

  for (const el of list) {
    if (!el || typeof el !== 'object') continue;
    const id = String(el.id ?? '');
    const text = String(el.text ?? '').trim();

    if (text) {
      const fgHex = el.colorHex ?? el.fgHex ?? null;
      const bgHex = el.backgroundColorHex ?? el.bgHex ?? null;
      const ratio = typeof el.contrastRatio === 'number' && Number.isFinite(el.contrastRatio)
        ? round2(el.contrastRatio)
        : fgHex && bgHex ? calcContrastRatio(fgHex, bgHex) : null;
      if (ratio !== null) {
        const fontSizePx = Number(el.fontSizePx ?? 16);
        const numericWeight = parseNumericFontWeight(el.fontWeight);
        const required = fontSizePx >= 24 || (fontSizePx >= 18.67 && numericWeight >= 700) ? minContrastLarge : minContrastNormal;
        if (ratio < required) {
          violations.push({
            code: 'wcag_contrast',
            elementId: id || null,
            text: text.slice(0, 80),
            contrastRatio: ratio,
            requiredRatio: required,
            fgHex,
            bgHex,
            fontSizePx: round2(fontSizePx),
            fontWeight: numericWeight,
            message: `Element "${id || text.slice(0, 32)}" contrast ${ratio}:1 is below WCAG AA ${required}:1 (${fgHex ?? '?'} on ${bgHex ?? '?'}).`,
          });
        }
      }
    }

    if (!options.skipTouchTargets && minTouchTarget > 0 && isInteractiveElement(el) && isValidBbox(el.bbox)) {
      if (el.bbox.width < minTouchTarget || el.bbox.height < minTouchTarget) {
        const unit = normSurface === 'android' || normSurface === 'android-auto' ? 'dp' : 'pt';
        violations.push({
          code: 'touch_target_size',
          elementId: id || null,
          surface: normSurface,
          width: round2(el.bbox.width),
          height: round2(el.bbox.height),
          minRequired: minTouchTarget,
          message: `Interactive element "${id || el.tag || 'control'}" (${round2(el.bbox.width)}x${round2(el.bbox.height)}) is below ${minTouchTarget}${unit} minimum for ${normSurface}.`,
        });
      }
    }

    const clippedX = (el.overflowX === 'hidden' || el.overflowX === 'clip') && Number.isFinite(el.scrollWidth) && Number.isFinite(el.clientWidth) && el.scrollWidth > el.clientWidth + 1;
    const clippedY = (el.overflowY === 'hidden' || el.overflowY === 'clip') && Number.isFinite(el.scrollHeight) && Number.isFinite(el.clientHeight) && el.scrollHeight > el.clientHeight + 1;
    if (el.clipped === true || el.overflowClipped === true || clippedX || clippedY) {
      violations.push({ code: 'element_clipping', elementId: id || null, message: `Element "${id || el.tag || 'node'}" clips its content.` });
    }
  }

  const boxElements = list.filter((el) => el && isValidBbox(el.bbox) && el.bbox.width > 0 && el.bbox.height > 0 && el.allowOverlap !== true);
  for (let i = 0; i < boxElements.length; i += 1) {
    for (let j = i + 1; j < boxElements.length; j += 1) {
      const a = boxElements[i];
      const b = boxElements[j];
      if (isSameOrDescendant(a, b) || bboxContains(a.bbox, b.bbox) || bboxContains(b.bbox, a.bbox)) continue;
      const interW = Math.min(a.bbox.x + a.bbox.width, b.bbox.x + b.bbox.width) - Math.max(a.bbox.x, b.bbox.x);
      const interH = Math.min(a.bbox.y + a.bbox.height, b.bbox.y + b.bbox.height) - Math.max(a.bbox.y, b.bbox.y);
      if (interW > overlapTolerancePx && interH > overlapTolerancePx) {
        violations.push({
          code: 'element_overlap',
          elementId: String(a.id ?? '') || null,
          otherElementId: String(b.id ?? '') || null,
          overlapWidthPx: round2(interW),
          overlapHeightPx: round2(interH),
          message: `Elements "${a.id || '?'}" and "${b.id || '?'}" overlap by ${round2(interW)}x${round2(interH)}px.`,
        });
      }
    }
  }

  const combinedText = [String(textContent ?? ''), ...list.map((el) => String(el?.text ?? ''))].filter(Boolean).join('\n');
  if (normSurface === 'carplay' && options.allowCarplayPhoneCopy !== true && /\bphones?\b/i.test(combinedText)) {
    violations.push({ code: 'carplay_phone_copy', elementId: null, term: 'phone', message: 'CarPlay screen copy must not reference "phone" / "phones".' });
  }
  for (const rawTerm of Array.isArray(options.bannedTerms) ? options.bannedTerms : []) {
    const term = String(rawTerm ?? '').trim();
    if (term && buildTermRegex(term).test(combinedText)) {
      violations.push({ code: 'banned_term', elementId: null, term, message: `Screen copy contains banned term "${term}".` });
    }
  }

  return { violations, warnings, geometry: generateGeometry(list, options.viewport ?? null) };
}
