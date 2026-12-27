import { PngDecodeError, VisualParityInputError, decodePng, encodePng, resizeBilinear } from './png-codec.mjs';
import { compositeOverWhite, fitContain, renderCompositeDiffPng as renderCompositeFromComparison } from './png-composite.mjs';

export { PngDecodeError, VisualParityInputError, decodePng, encodePng, resizeBilinear };

const D65_X = 95.047;
const D65_Y = 100.0;
const D65_Z = 108.883;
const EPS = 216 / 24389;
const KAPPA = 24389 / 27;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const POW25_7 = 6_103_515_625;

function srgbToLinear(c) {
  const n = c / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function xyzF(t) {
  return t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116;
}

/**
 * Convert 8-bit sRGB (0..255) to CIE L*a*b* (D65 reference white).
 */
export function rgbToLab(r, g, b) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) * 100;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) * 100;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) * 100;
  const fx = xyzF(x / D65_X);
  const fy = xyzF(y / D65_Y);
  const fz = xyzF(z / D65_Z);
  return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/**
 * Compute CIEDE2000 perceptual color difference (Sharma, Wu, Dalal 2005).
 */
export function deltaE2000(lab1, lab2) {
  const [l1, a1, b1] = [lab1.l ?? lab1.L, lab1.a, lab1.b];
  const [l2, a2, b2] = [lab2.l ?? lab2.L, lab2.a, lab2.b];
  const cBar7 = ((Math.hypot(a1, b1) + Math.hypot(a2, b2)) * 0.5) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + POW25_7)));
  const a1p = a1 * (1 + g);
  const a2p = a2 * (1 + g);
  const c1p = Math.hypot(a1p, b1);
  const c2p = Math.hypot(a2p, b2);
  const h1p = c1p === 0 ? 0 : (Math.atan2(b1, a1p) * RAD_TO_DEG + 360) % 360;
  const h2p = c2p === 0 ? 0 : (Math.atan2(b2, a2p) * RAD_TO_DEG + 360) % 360;

  const dLp = l2 - l1;
  const dCp = c2p - c1p;
  let dhp = 0;
  if (c1p * c2p !== 0) {
    const diff = h2p - h1p;
    dhp = Math.abs(diff) <= 180 ? diff : diff > 180 ? diff - 360 : diff + 360;
  }
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(dhp * 0.5 * DEG_TO_RAD);

  const lpBar = (l1 + l2) * 0.5;
  const cpBar = (c1p + c2p) * 0.5;
  let hpBar = h1p + h2p;
  if (c1p * c2p !== 0) {
    hpBar = Math.abs(h1p - h2p) <= 180 ? hpBar * 0.5 : (hpBar + (hpBar < 360 ? 360 : -360)) * 0.5;
  }

  const t =
    1 -
    0.17 * Math.cos((hpBar - 30) * DEG_TO_RAD) +
    0.24 * Math.cos(2 * hpBar * DEG_TO_RAD) +
    0.32 * Math.cos((3 * hpBar + 6) * DEG_TO_RAD) -
    0.2 * Math.cos((4 * hpBar - 63) * DEG_TO_RAD);
  const dTheta = 30 * Math.exp(-(((hpBar - 275) / 25) ** 2));
  const cpBar7 = cpBar ** 7;
  const rc = 2 * Math.sqrt(cpBar7 / (cpBar7 + POW25_7));
  const lBar50Sq = (lpBar - 50) ** 2;
  const sl = 1 + (0.015 * lBar50Sq) / Math.sqrt(20 + lBar50Sq);
  const sc = 1 + 0.045 * cpBar;
  const sh = 1 + 0.015 * cpBar * t;
  const rt = -Math.sin(2 * dTheta * DEG_TO_RAD) * rc;

  const [dl, dc, dh] = [dLp / sl, dCp / sc, dHp / sh];
  return Math.sqrt(dl * dl + dc * dc + dh * dh + rt * dc * dh);
}

const roundNum = (val, decimals = 4) => Math.round(val * 10 ** decimals) / 10 ** decimals;
const normText = (val) => String(val ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Normalize ROI masks (normalized [0..1] auto-detected or explicit logical-viewport pixel coords) into image pixel rects.
 */
export function normalizeMasks(rawMasks, width, height, viewport = null) {
  const list = Array.isArray(rawMasks) ? rawMasks : Array.isArray(rawMasks?.masks) ? rawMasks.masks : [];
  const scaleX = viewport?.width > 0 && viewport?.height > 0 ? width / viewport.width : 1;
  const scaleY = viewport?.width > 0 && viewport?.height > 0 ? height / viewport.height : 1;
  return list.map((mask, index) => {
    if (!mask || typeof mask !== 'object') {
      throw new VisualParityInputError('invalid_mask', `Mask at index ${index} must be an object`);
    }
    const { x, y, width: mw, height: mh, normalized, reason = '' } = mask;
    if (![x, y, mw, mh].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) {
      throw new VisualParityInputError('invalid_mask', `Mask at index ${index} requires finite non-negative x, y, width, height`);
    }
    const isNorm = normalized === true || (normalized !== false && x <= 1 && y <= 1 && mw <= 1 && mh <= 1);
    const px = isNorm ? Math.floor(x * width) : Math.floor(x * scaleX);
    const py = isNorm ? Math.floor(y * height) : Math.floor(y * scaleY);
    const px1 = isNorm ? Math.ceil((x + mw) * width) : Math.ceil((x + mw) * scaleX);
    const py1 = isNorm ? Math.ceil((y + mh) * height) : Math.ceil((y + mh) * scaleY);
    return {
      x: roundNum(x, 4),
      y: roundNum(y, 4),
      width: roundNum(mw, 4),
      height: roundNum(mh, 4),
      normalized: isNorm,
      reason: String(reason),
      x0: Math.max(0, Math.min(width, px)),
      y0: Math.max(0, Math.min(height, py)),
      x1: Math.max(0, Math.min(width, px1)),
      y1: Math.max(0, Math.min(height, py1)),
    };
  });
}

function buildMaskBitmap(masks, width, height) {
  const bitmap = new Uint8Array(width * height);
  for (const m of masks) {
    for (let y = m.y0; y < m.y1; y += 1) {
      for (let x = m.x0; x < m.x1; x += 1) bitmap[y * width + x] = 1;
    }
  }
  return bitmap;
}

/**
 * Compute foreground edge bounding box over unmasked pixels using luminance gradients.
 */
export function computeEdgeBoundingBox(img, maskBitmap = null, gradientThreshold = 24) {
  const { width, height, data } = img;
  if (width < 2 || height < 2) return null;
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const [r, g, b] = compositeOverWhite(data, i * 4);
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  let [minX, minY, maxX, maxY] = [width, height, -1, -1];
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const idx = y * width + x;
      if (maskBitmap && (maskBitmap[idx] || maskBitmap[idx + 1] || maskBitmap[idx + width])) continue;
      if (Math.abs(lum[idx + 1] - lum[idx]) + Math.abs(lum[idx + width] - lum[idx]) >= gradientThreshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + 1 > maxX) maxX = x + 1;
        if (y + 1 > maxY) maxY = y + 1;
      }
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function readBox(item) {
  const src = item?.bbox ?? item?.box ?? item?.bounds ?? item;
  if (!src || ![src.x, src.y, src.width, src.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { x: src.x, y: src.y, width: src.width, height: src.height };
}

function isContained(inner, outer, tol = 2) {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.width <= outer.x + outer.width + tol &&
    inner.y + inner.height <= outer.y + outer.height + tol
  );
}

/**
 * Compare contract element boxes against live boxes for alignment deltas, overlaps, and clipping.
 */
export function compareElementBoxes(contractElements, liveBoxes, { viewport, maxAllowedDeltaDp = 4, liveScale = 1 } = {}) {
  const liveNorm = (Array.isArray(liveBoxes) ? liveBoxes : [])
    .map((item, idx) => {
      const raw = readBox(item);
      if (!raw) return null;
      return {
        idx,
        id: item.id ?? null,
        text: item.text ?? item.label ?? null,
        role: item.role ?? item.tag ?? null,
        parentId: item.parentId ?? null,
        allowOverlap: item.allowOverlap === true,
        clipped: item.clipped === true || item.overflows === true,
        box: { x: raw.x / liveScale, y: raw.y / liveScale, width: raw.width / liveScale, height: raw.height / liveScale },
      };
    })
    .filter(Boolean);

  const usedLive = new Set();
  const elementDeltas = [];
  for (const ce of Array.isArray(contractElements) ? contractElements : []) {
    const cBox = readBox(ce);
    if (!cBox) continue;
    const cText = normText(ce.text ?? ce.label);
    const cRole = normText(ce.role ?? ce.tag);
    let match = ce.id ? liveNorm.find((le) => !usedLive.has(le.idx) && le.id === ce.id) : null;
    let matchBy = match ? 'id' : null;
    if (!match && cText && cRole) {
      match = liveNorm.find((le) => !usedLive.has(le.idx) && normText(le.text) === cText && normText(le.role) === cRole) ?? null;
      if (match) matchBy = 'text+role';
    }
    if (!match && cText) {
      match = liveNorm.find((le) => !usedLive.has(le.idx) && normText(le.text) === cText) ?? null;
      if (match) matchBy = 'text';
    }
    if (!match) continue;
    usedLive.add(match.idx);
    const deltaXDp = roundNum(match.box.x - cBox.x, 2);
    const deltaYDp = roundNum(match.box.y - cBox.y, 2);
    const deltaWidthDp = roundNum(match.box.width - cBox.width, 2);
    const deltaHeightDp = roundNum(match.box.height - cBox.height, 2);
    const exceeded = Math.max(Math.abs(deltaXDp), Math.abs(deltaYDp), Math.abs(deltaWidthDp), Math.abs(deltaHeightDp)) > maxAllowedDeltaDp;
    elementDeltas.push({
      id: ce.id ?? match.id ?? null,
      text: ce.text ?? ce.label ?? match.text ?? null,
      role: ce.role ?? ce.tag ?? match.role ?? null,
      matchBy,
      deltaXDp,
      deltaYDp,
      deltaWidthDp,
      deltaHeightDp,
      exceeded,
    });
  }

  let overlapCount = 0;
  for (let i = 0; i < liveNorm.length; i += 1) {
    for (let j = i + 1; j < liveNorm.length; j += 1) {
      const [a, b] = [liveNorm[i], liveNorm[j]];
      if (a.allowOverlap || b.allowOverlap) continue;
      if ((a.id && b.parentId === a.id) || (b.id && a.parentId === b.id)) continue;
      if (isContained(a.box, b.box) || isContained(b.box, a.box)) continue;
      const ix = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - Math.max(a.box.x, b.box.x);
      const iy = Math.min(a.box.y + a.box.height, b.box.y + b.box.height) - Math.max(a.box.y, b.box.y);
      if (ix > 1 && iy > 1) overlapCount += 1;
    }
  }

  const clipCount = liveNorm.filter((le) =>
    le.clipped ||
    (viewport && (le.box.x < -1 || le.box.y < -1 || le.box.x + le.box.width > viewport.width + 1 || le.box.y + le.box.height > viewport.height + 1)),
  ).length;
  return { elementDeltas, overlapCount, clipCount };
}

/**
 * Shift an RGBA image vertically by `dy` pixels using edge-row clamping so
 * row `y` samples source row `clamp(y + dy, 0, height - 1)`.
 */
function buildVerticallyShiftedImage(img, dy) {
  if (dy === 0) return img;
  const { width, height, data: src } = img;
  const rowBytes = width * 4;
  const data = new Uint8Array(src.length);
  for (let y = 0; y < height; y += 1) {
    const srcY = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
    data.set(src.subarray(srcY * rowBytes, (srcY + 1) * rowBytes), y * rowBytes);
  }
  return { width, height, data };
}

function createDeltaEEvaluator(mockImg, liveImg) {
  const total = mockImg.width * mockImg.height;
  const mockRgb = new Float32Array(total * 3);
  const liveRgb = new Float32Array(total * 3);
  const mockLab = new Float32Array(total * 3);
  const liveLab = new Float32Array(total * 3);
  const mockHasLab = new Uint8Array(total);
  const liveHasLab = new Uint8Array(total);

  for (let i = 0; i < total; i += 1) {
    const p = i * 4;
    const t = i * 3;
    const [mr, mg, mb] = compositeOverWhite(mockImg.data, p);
    const [lr, lg, lb] = compositeOverWhite(liveImg.data, p);
    mockRgb[t] = mr;
    mockRgb[t + 1] = mg;
    mockRgb[t + 2] = mb;
    liveRgb[t] = lr;
    liveRgb[t + 1] = lg;
    liveRgb[t + 2] = lb;
  }

  const getLab = (rgb, lab, has, idx) => {
    if (!has[idx]) {
      const t = idx * 3;
      const converted = rgbToLab(rgb[t], rgb[t + 1], rgb[t + 2]);
      lab[t] = converted.l;
      lab[t + 1] = converted.a;
      lab[t + 2] = converted.b;
      has[idx] = 1;
    }
    const t = idx * 3;
    return { l: lab[t], a: lab[t + 1], b: lab[t + 2] };
  };

  return (mockIdx, liveIdx) => {
    const mt = mockIdx * 3;
    const lt = liveIdx * 3;
    if (
      mockRgb[mt] === liveRgb[lt] &&
      mockRgb[mt + 1] === liveRgb[lt + 1] &&
      mockRgb[mt + 2] === liveRgb[lt + 2]
    ) {
      return 0;
    }
    return deltaE2000(
      getLab(mockRgb, mockLab, mockHasLab, mockIdx),
      getLab(liveRgb, liveLab, liveHasLab, liveIdx),
    );
  };
}

function scoreVerticalOffset(width, height, maskBitmap, pixelDeltaE, dy, stride) {
  let sum = 0;
  let count = 0;
  for (let y = 0; y < height; y += stride) {
    const sy = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
    const mockRow = y * width;
    const liveRow = sy * width;
    for (let x = 0; x < width; x += stride) {
      const mi = mockRow + x;
      if (maskBitmap[mi]) continue;
      sum += pixelDeltaE(mi, liveRow + x);
      count += 1;
    }
  }
  return { score: count > 0 ? sum / count : 0, count };
}

function compareOffsetCandidates(a, b) {
  const qa = Math.round(a.score * 1e9);
  const qb = Math.round(b.score * 1e9);
  if (qa !== qb) return qa - qb;
  const absDiff = Math.abs(a.dy) - Math.abs(b.dy);
  return absDiff !== 0 ? absDiff : a.dy - b.dy;
}

/**
 * Search integer vertical shifts `dy ∈ [-maxShift, +maxShift]` minimizing
 * unmasked mean CIEDE2000 ΔE using a fast subsampled pass followed by exact
 * full-resolution refinement around top candidates (and `dy = 0`).
 */
function findBestVerticalOffset(mockImg, resizedLive, maskBitmap, maxShift) {
  const { width, height } = mockImg;
  const totalPixels = width * height;
  const effectiveMaxShift = Math.min(maxShift, height - 1);
  if (effectiveMaxShift <= 0 || width === 0 || height <= 1) return 0;

  let unmaskedCount = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    if (!maskBitmap[i]) unmaskedCount += 1;
  }
  if (unmaskedCount === 0) return 0;

  const pixelDeltaE = createDeltaEEvaluator(mockImg, resizedLive);
  let stride = totalPixels <= 25_000 ? 1 : Math.max(2, Math.floor(Math.sqrt(totalPixels / 6_000)));
  let coarse = [];
  for (let dy = -effectiveMaxShift; dy <= effectiveMaxShift; dy += 1) {
    coarse.push({ dy, ...scoreVerticalOffset(width, height, maskBitmap, pixelDeltaE, dy, stride) });
  }
  if (stride > 1 && coarse.every((entry) => entry.count === 0)) {
    stride = 1;
    coarse = [];
    for (let dy = -effectiveMaxShift; dy <= effectiveMaxShift; dy += 1) {
      coarse.push({ dy, ...scoreVerticalOffset(width, height, maskBitmap, pixelDeltaE, dy, 1) });
    }
  }
  coarse.sort(compareOffsetCandidates);

  if (stride === 1) {
    return coarse[0].dy === 0 ? 0 : coarse[0].dy;
  }

  const refineSet = new Set([0]);
  for (const entry of coarse.slice(0, 5)) refineSet.add(entry.dy);
  for (const entry of coarse.slice(0, 3)) {
    if (entry.dy - 1 >= -effectiveMaxShift) refineSet.add(entry.dy - 1);
    if (entry.dy + 1 <= effectiveMaxShift) refineSet.add(entry.dy + 1);
  }

  let best = null;
  for (const dy of refineSet) {
    const candidate = { dy, ...scoreVerticalOffset(width, height, maskBitmap, pixelDeltaE, dy, 1) };
    if (!best || compareOffsetCandidates(candidate, best) < 0) best = candidate;
  }
  return best.dy === 0 ? 0 : best.dy;
}

/**
 * Compare mock and live decoded RGBA images with CIEDE2000, ROI masking, aspect check, and alignment deltas.
 */
export function compareImages(mockImg, liveImg, options = {}) {
  const {
    masks: rawMasks = [],
    deltaEThreshold = 2.3,
    maxMeanDeltaE = 3.5,
    maxMismatchFraction = 0.05,
    maxAllowedDeltaDp = 4,
    aspectTolerance = 0.04,
    verticalOffsetSearchPx = 0,
    contract = null,
    viewport: explicitViewport = null,
    liveBoxes = null,
  } = options;

  if (typeof verticalOffsetSearchPx !== 'number' || !Number.isInteger(verticalOffsetSearchPx) || verticalOffsetSearchPx < 0) {
    throw new VisualParityInputError(
      'invalid_flag',
      `verticalOffsetSearchPx must be a non-negative integer (got "${verticalOffsetSearchPx}")`,
    );
  }

  const mockAspect = mockImg.width / mockImg.height;
  const liveAspect = liveImg.width / liveImg.height;
  const aspectRelDiff = Math.abs(liveAspect - mockAspect) / mockAspect;
  const aspectMismatch = aspectRelDiff > aspectTolerance;

  const viewport = explicitViewport?.width > 0 && explicitViewport?.height > 0
    ? { width: explicitViewport.width, height: explicitViewport.height }
    : contract?.viewport?.width > 0 && contract?.viewport?.height > 0
      ? { width: contract.viewport.width, height: contract.viewport.height }
      : { width: mockImg.width, height: mockImg.height };
  const liveSize = { width: liveImg.width, height: liveImg.height };
  const scaleFactor = roundNum(liveImg.width / mockImg.width, 4);
  const masks = normalizeMasks(rawMasks, mockImg.width, mockImg.height, viewport);
  const maskBitmap = buildMaskBitmap(masks, mockImg.width, mockImg.height);

  const violations = [];
  const warnings = [];
  const resizedLive = aspectMismatch ? null : resizeBilinear(liveImg, mockImg.width, mockImg.height);
  const totalPixels = mockImg.width * mockImg.height;
  const deltaEMap = new Float32Array(totalPixels);

  let [meanDeltaE, p95DeltaE, maxDeltaE, mismatchFraction, maskedCount] = [0, 0, 0, 0, 0];
  for (let i = 0; i < totalPixels; i += 1) if (maskBitmap[i]) maskedCount += 1;
  const maskedPixelFraction = totalPixels > 0 ? roundNum(maskedCount / totalPixels, 4) : 0;

  let mockEdgeBox = null;
  let liveEdgeBox = null;
  let appliedVerticalOffsetPx = 0;
  let alignedLive = resizedLive;
  if (aspectMismatch) {
    violations.push({
      code: 'aspect_ratio_mismatch',
      message: `Live aspect ratio ${roundNum(liveAspect, 4)} differs from mock ${roundNum(mockAspect, 4)} by ${roundNum(aspectRelDiff * 100, 2)}% (tolerance ${roundNum(aspectTolerance * 100, 2)}%)`,
    });
  } else {
    if (verticalOffsetSearchPx > 0) {
      appliedVerticalOffsetPx = findBestVerticalOffset(mockImg, resizedLive, maskBitmap, verticalOffsetSearchPx);
      alignedLive = buildVerticallyShiftedImage(resizedLive, appliedVerticalOffsetPx);
    }
    const samples = [];
    let [sum, mismatch] = [0, 0];
    for (let i = 0; i < totalPixels; i += 1) {
      if (maskBitmap[i]) continue;
      const p = i * 4;
      const [mr, mg, mb] = compositeOverWhite(mockImg.data, p);
      const [lr, lg, lb] = compositeOverWhite(alignedLive.data, p);
      const dE = mr === lr && mg === lg && mb === lb ? 0 : deltaE2000(rgbToLab(mr, mg, mb), rgbToLab(lr, lg, lb));
      deltaEMap[i] = dE;
      samples.push(dE);
      sum += dE;
      if (dE > maxDeltaE) maxDeltaE = dE;
      if (dE > deltaEThreshold) mismatch += 1;
    }
    if (samples.length === 0) {
      warnings.push({ code: 'all_pixels_masked', message: 'All pixels are covered by ROI masks; color diff skipped' });
    } else {
      samples.sort((a, b) => a - b);
      meanDeltaE = roundNum(sum / samples.length, 4);
      p95DeltaE = roundNum(samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))], 4);
      maxDeltaE = roundNum(maxDeltaE, 4);
      mismatchFraction = roundNum(mismatch / samples.length, 4);
    }
    if (meanDeltaE > maxMeanDeltaE) {
      violations.push({ code: 'color_mean_delta_e_exceeded', message: `Mean ΔE00 ${meanDeltaE} exceeds max ${maxMeanDeltaE}` });
    }
    if (mismatchFraction > maxMismatchFraction) {
      violations.push({
        code: 'color_mismatch_fraction_exceeded',
        message: `Mismatch fraction ${mismatchFraction} (ΔE00 > ${deltaEThreshold}) exceeds max ${maxMismatchFraction}`,
      });
    }
    mockEdgeBox = computeEdgeBoundingBox(mockImg, maskBitmap);
    liveEdgeBox = computeEdgeBoundingBox(alignedLive, maskBitmap);
  }

  const dpPerMockPxX = viewport.width / mockImg.width;
  const dpPerMockPxY = viewport.height / mockImg.height;
  let [deltaXDp, deltaYDp, deltaWidthDp, deltaHeightDp] = [0, 0, 0, 0];
  if (!aspectMismatch && mockEdgeBox && liveEdgeBox) {
    deltaXDp = roundNum((liveEdgeBox.x - mockEdgeBox.x) * dpPerMockPxX, 2);
    deltaYDp = roundNum((liveEdgeBox.y - mockEdgeBox.y) * dpPerMockPxY, 2);
    deltaWidthDp = roundNum((liveEdgeBox.width - mockEdgeBox.width) * dpPerMockPxX, 2);
    deltaHeightDp = roundNum((liveEdgeBox.height - mockEdgeBox.height) * dpPerMockPxY, 2);
  } else if (!aspectMismatch && mockEdgeBox !== liveEdgeBox) {
    deltaWidthDp = roundNum((liveEdgeBox?.width ?? mockEdgeBox?.width ?? 0) * dpPerMockPxX, 2);
    deltaHeightDp = roundNum((liveEdgeBox?.height ?? mockEdgeBox?.height ?? 0) * dpPerMockPxY, 2);
  }

  let [elementDeltas, overlapCount, clipCount] = [[], 0, 0];
  if (contract && liveBoxes) {
    const boxes = Array.isArray(liveBoxes) ? liveBoxes : liveBoxes.elements ?? liveBoxes.boxes ?? [];
    const liveScale = liveBoxes.scale ?? liveBoxes.dpr ?? (liveBoxes.viewport?.width ? liveBoxes.viewport.width / viewport.width : 1);
    ({ elementDeltas, overlapCount, clipCount } = compareElementBoxes(contract.elements ?? [], boxes, { viewport, maxAllowedDeltaDp, liveScale }));
    const maxMag = (vals) => vals.reduce((best, v) => (Math.abs(v) > Math.abs(best) ? v : best), 0);
    if (elementDeltas.length > 0) {
      deltaXDp = maxMag(elementDeltas.map((d) => d.deltaXDp));
      deltaYDp = maxMag(elementDeltas.map((d) => d.deltaYDp));
      deltaWidthDp = maxMag(elementDeltas.map((d) => d.deltaWidthDp));
      deltaHeightDp = maxMag(elementDeltas.map((d) => d.deltaHeightDp));
    }
    if (overlapCount > 0) violations.push({ code: 'element_overlap', message: `Detected ${overlapCount} unintended live element overlap(s)` });
    if (clipCount > 0) violations.push({ code: 'element_clipping', message: `Detected ${clipCount} clipped or out-of-bounds live element(s)` });
  }
  if (!aspectMismatch && Math.max(Math.abs(deltaXDp), Math.abs(deltaYDp), Math.abs(deltaWidthDp), Math.abs(deltaHeightDp)) > maxAllowedDeltaDp) {
    violations.push({
      code: 'alignment_delta_exceeded',
      message: `Alignment delta (${deltaXDp}, ${deltaYDp}, ${deltaWidthDp}, ${deltaHeightDp}) dp exceeds max ±${maxAllowedDeltaDp} dp`,
    });
  }

  return {
    ok: violations.length === 0,
    verdict: violations.length === 0 ? 'PASS' : 'FAIL',
    viewport,
    liveSize,
    scaleFactor,
    aspectMismatch,
    appliedVerticalOffsetPx,
    masks: masks.map(({ x, y, width, height, normalized, reason }) => ({ x, y, width, height, normalized, reason })),
    color: {
      meanDeltaE,
      p95DeltaE,
      maxDeltaE,
      mismatchFraction,
      maskedPixelFraction,
      thresholds: { deltaEThreshold, maxMeanDeltaE, maxMismatchFraction },
    },
    alignment: { deltaXDp, deltaYDp, deltaWidthDp, deltaHeightDp, overlapCount, clipCount, maxAllowedDeltaDp, elementDeltas },
    violations,
    warnings,
    _internal: {
      resizedLive: resizedLive ?? fitContain(liveImg, mockImg.width, mockImg.height),
      deltaEMap,
      maskBitmap,
      pixelMasks: masks,
      mockEdgeBox,
      liveEdgeBox,
      deltaEThreshold,
    },
  };
}

/**
 * Render a 3-up composite PNG (`[MOCK | LIVE | DIFF + GUIDES]`) with header labels, heatmap, guides, and hatched ROI masks.
 */
export function renderCompositeDiffPng(mockImg, liveImg, comparison = null) {
  const cmp = comparison?._internal ? comparison : compareImages(mockImg, liveImg, comparison ?? {});
  return renderCompositeFromComparison(mockImg, liveImg, cmp);
}
