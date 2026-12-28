import { statSync } from 'node:fs';
import path from 'node:path';
import {
  isExistingFile,
  parseNonEmptyStringArray,
  resolveSafeArtifactPath,
} from './visual-parity-gate.mjs';

export const MOTION_CLIP_EXTENSIONS = new Set(['.mp4', '.mov', '.webm']);

function makeConfigError(ErrorCtor, reasonCode, message) {
  if (typeof ErrorCtor === 'function' && ErrorCtor !== Error) {
    return new ErrorCtor(reasonCode, message);
  }
  const err = new Error(message);
  err.reasonCode = reasonCode;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkNonEmptyFile(filePath, stat = statSync) {
  try {
    if (!filePath) return { ok: false, sizeBytes: 0 };
    const info = stat(filePath);
    if (!info || !info.isFile() || info.size <= 0) {
      return { ok: false, sizeBytes: 0 };
    }
    return { ok: true, sizeBytes: info.size };
  } catch {
    return { ok: false, sizeBytes: 0 };
  }
}

/**
 * Parse and validate optional Tier 2 proof guardrail fields from `.agents/sdlc-hooks.json`:
 * - `motionVideoRequiredPaths`: string[] of non-empty glob patterns
 * - `requiredLiveSurfaces`: Record<string, string[]> mapping surface name to glob patterns
 * - `requireUnscriptedCheck`: boolean (default false)
 */
export function parseTier2ProofConfig(parsed, ErrorCtor = Error) {
  const motionVideoRequiredPaths = parseNonEmptyStringArray(
    parsed,
    'motionVideoRequiredPaths',
    ErrorCtor,
  );

  const requiredLiveSurfaces = {};
  if (parsed?.requiredLiveSurfaces !== undefined) {
    if (!isPlainObject(parsed.requiredLiveSurfaces)) {
      throw makeConfigError(
        ErrorCtor,
        'invalid_hooks_config',
        '.agents/sdlc-hooks.json requiredLiveSurfaces must be a JSON object mapping surface names to glob arrays.',
      );
    }
    for (const [rawSurface, rawGlobs] of Object.entries(parsed.requiredLiveSurfaces)) {
      const surface = rawSurface.trim();
      if (!surface) {
        throw makeConfigError(
          ErrorCtor,
          'invalid_hooks_config',
          '.agents/sdlc-hooks.json requiredLiveSurfaces keys must be non-empty strings.',
        );
      }
      if (surface in requiredLiveSurfaces) {
        throw makeConfigError(
          ErrorCtor,
          'invalid_hooks_config',
          `.agents/sdlc-hooks.json requiredLiveSurfaces contains duplicate surface "${surface}" after trimming.`,
        );
      }
      if (!Array.isArray(rawGlobs) || rawGlobs.some((g) => typeof g !== 'string' || !g.trim())) {
        throw makeConfigError(
          ErrorCtor,
          'invalid_hooks_config',
          `.agents/sdlc-hooks.json requiredLiveSurfaces["${surface}"] must be an array of non-empty strings.`,
        );
      }
      requiredLiveSurfaces[surface] = rawGlobs.map((g) => g.trim());
    }
  }

  let requireUnscriptedCheck = false;
  if (parsed?.requireUnscriptedCheck !== undefined) {
    if (typeof parsed.requireUnscriptedCheck !== 'boolean') {
      throw makeConfigError(
        ErrorCtor,
        'invalid_hooks_config',
        '.agents/sdlc-hooks.json requireUnscriptedCheck must be a boolean.',
      );
    }
    requireUnscriptedCheck = parsed.requireUnscriptedCheck;
  }

  return {
    motionVideoRequiredPaths,
    requiredLiveSurfaces,
    requireUnscriptedCheck,
  };
}

export function getMatchedMotionVideoPaths(hooksConfig, changedFiles = [], docsOnly = false, fileMatchesPatternsFn = null) {
  if (docsOnly) return [];
  const patterns = hooksConfig?.motionVideoRequiredPaths;
  if (!Array.isArray(patterns) || patterns.length === 0 || typeof fileMatchesPatternsFn !== 'function') {
    return [];
  }
  return [...new Set(changedFiles.filter((f) => f && fileMatchesPatternsFn(f, patterns)))].sort();
}

export function getMatchedRequiredLiveSurfaces(hooksConfig, changedFiles = [], docsOnly = false, matchesAnyPathFn = null) {
  if (docsOnly) return [];
  const surfaces = hooksConfig?.requiredLiveSurfaces;
  if (!isPlainObject(surfaces) || typeof matchesAnyPathFn !== 'function') {
    return [];
  }
  const matched = [];
  for (const [surface, globs] of Object.entries(surfaces)) {
    if (!Array.isArray(globs) || globs.length === 0) continue;
    if (matchesAnyPathFn(changedFiles, globs)) matched.push(surface);
  }
  return matched.sort();
}

export function isUnscriptedCheckRequired(hooksConfig, changedFiles = [], docsOnly = false, matchesAnyPathFn = null) {
  if (docsOnly || hooksConfig?.requireUnscriptedCheck !== true || typeof matchesAnyPathFn !== 'function') {
    return false;
  }
  for (const field of ['tier2RequiredPaths', 'visualParityRequiredPaths', 'motionVideoRequiredPaths']) {
    const patterns = hooksConfig?.[field];
    if (Array.isArray(patterns) && patterns.length > 0 && matchesAnyPathFn(changedFiles, patterns)) {
      return true;
    }
  }
  return getMatchedRequiredLiveSurfaces(hooksConfig, changedFiles, false, matchesAnyPathFn).length > 0;
}

export function validateMotionClip(
  projectRoot,
  { motionClipPath = '', inspected = false, stat = statSync } = {},
) {
  const trimmed = typeof motionClipPath === 'string' ? motionClipPath.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      reasonCode: 'motion_clip_required',
      message:
        'A motion video clip (--motion-clip <path>) is required for changes matching motionVideoRequiredPaths.',
    };
  }
  const resolved = resolveSafeArtifactPath(projectRoot, trimmed);
  if (!resolved) {
    return {
      ok: false,
      reasonCode: 'motion_clip_required',
      message: `Motion clip path "${trimmed}" is invalid or escapes the repository root.`,
    };
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!MOTION_CLIP_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      reasonCode: 'motion_clip_required',
      message: `Motion clip "${trimmed}" must have a video extension (${[...MOTION_CLIP_EXTENSIONS].join(', ')}).`,
    };
  }
  const fileCheck = checkNonEmptyFile(resolved, stat);
  if (!fileCheck.ok) {
    return {
      ok: false,
      reasonCode: 'motion_clip_required',
      message: `Motion clip "${trimmed}" does not exist or is empty.`,
    };
  }
  if (inspected !== true) {
    return {
      ok: false,
      reasonCode: 'motion_clip_uninspected',
      message:
        `Motion clip "${trimmed}" exists, but inspection was not confirmed. Inspect frames/video and pass --motion-clip-inspected.`,
    };
  }
  return {
    ok: true,
    reasonCode: null,
    message: null,
    clipPath: resolved,
    sizeBytes: fileCheck.sizeBytes,
    inspected: true,
  };
}

export function parseLiveCaptureArgs(rawEntries = []) {
  const entries = {};
  const list = Array.isArray(rawEntries) ? rawEntries : [rawEntries];
  for (const raw of list) {
    const str = typeof raw === 'string' ? raw : '';
    const eqIndex = str.indexOf('=');
    if (eqIndex <= 0) {
      return {
        ok: false,
        reasonCode: 'live_surface_capture_required',
        message: `Invalid --live-capture value "${str}". Expected format <surface>=<path>.`,
        entries: {},
      };
    }
    const surface = str.slice(0, eqIndex).trim();
    const capturePath = str.slice(eqIndex + 1).trim();
    if (!surface || !capturePath) {
      return {
        ok: false,
        reasonCode: 'live_surface_capture_required',
        message: `Invalid --live-capture value "${str}". Both surface name and capture path must be non-empty.`,
        entries: {},
      };
    }
    if (surface in entries) {
      return {
        ok: false,
        reasonCode: 'live_surface_capture_required',
        message: `Duplicate --live-capture entry for surface "${surface}".`,
        entries: {},
      };
    }
    entries[surface] = capturePath;
  }
  return { ok: true, reasonCode: null, message: null, entries };
}

export function validateLiveSurfaceCaptures(
  projectRoot,
  { requiredSurfaces = [], rawCaptures = [], stat = statSync } = {},
) {
  let captureMap = {};
  if (Array.isArray(rawCaptures) || typeof rawCaptures === 'string') {
    const parsed = parseLiveCaptureArgs(rawCaptures);
    if (!parsed.ok) return { ...parsed, captures: {} };
    captureMap = parsed.entries;
  } else if (isPlainObject(rawCaptures)) {
    captureMap = { ...rawCaptures };
  }

  const captures = {};
  for (const [surface, rawPath] of Object.entries(captureMap)) {
    const resolved = resolveSafeArtifactPath(projectRoot, rawPath);
    if (!resolved) {
      return {
        ok: false,
        reasonCode: 'live_surface_capture_required',
        message: `Live capture path "${rawPath}" for surface "${surface}" is invalid or escapes the repository root.`,
        captures,
      };
    }
    const fileCheck = checkNonEmptyFile(resolved, stat);
    if (!fileCheck.ok) {
      return {
        ok: false,
        reasonCode: 'live_surface_capture_required',
        message: `Live capture "${rawPath}" for surface "${surface}" does not exist or is empty.`,
        captures,
      };
    }
    captures[surface] = { path: resolved, sizeBytes: fileCheck.sizeBytes };
  }

  const missing = requiredSurfaces.filter((surface) => !(surface in captures));
  if (missing.length > 0) {
    return {
      ok: false,
      reasonCode: 'live_surface_capture_required',
      message: `Missing required live surface capture(s): ${missing.join(', ')}. Pass --live-capture <surface>=<path> for each triggered surface.`,
      captures,
      missingSurfaces: missing,
    };
  }

  return { ok: true, reasonCode: null, message: null, captures };
}

export function validateUnscriptedCheck({ required = false, summary = '' } = {}) {
  const trimmed = typeof summary === 'string' ? summary.trim() : '';
  if (required && !trimmed) {
    return {
      ok: false,
      reasonCode: 'unscripted_check_required',
      message:
        'An unscripted adversarial verifier check (--unscripted-check "<summary>") is required because requireUnscriptedCheck is enabled for this diff.',
      required: true,
      summary: null,
    };
  }
  return {
    ok: true,
    reasonCode: null,
    message: null,
    required: Boolean(required),
    summary: trimmed || null,
  };
}

export function validateTier2ProofForRecord({
  projectRoot,
  hooksConfig,
  changedFiles = [],
  docsOnly = false,
  verdict,
  motionClipPath = '',
  motionClipInspected = false,
  liveCaptures = [],
  unscriptedCheck = '',
  fileMatchesPatternsFn,
  matchesAnyPathFn,
  stat = statSync,
}) {
  const matchedMotionPaths = getMatchedMotionVideoPaths(hooksConfig, changedFiles, docsOnly, fileMatchesPatternsFn);
  const motionRequired = verdict === 'PASS' && matchedMotionPaths.length > 0;
  const requiredSurfaces = verdict === 'PASS'
    ? getMatchedRequiredLiveSurfaces(hooksConfig, changedFiles, docsOnly, matchesAnyPathFn)
    : [];
  const unscriptedRequired = verdict === 'PASS'
    && isUnscriptedCheckRequired(hooksConfig, changedFiles, docsOnly, matchesAnyPathFn);

  let motionVideo = {
    required: matchedMotionPaths.length > 0,
    matchedPaths: matchedMotionPaths,
    clipPath: null,
    sizeBytes: null,
    inspected: Boolean(motionClipInspected),
  };
  let liveSurfaces = {
    required: getMatchedRequiredLiveSurfaces(hooksConfig, changedFiles, docsOnly, matchesAnyPathFn),
    captures: {},
  };
  let unscriptedRecord = {
    required: isUnscriptedCheckRequired(hooksConfig, changedFiles, docsOnly, matchesAnyPathFn),
    summary: typeof unscriptedCheck === 'string' && unscriptedCheck.trim() ? unscriptedCheck.trim() : null,
  };

  if (verdict !== 'PASS') {
    return { ok: true, motionVideo, liveSurfaces, unscriptedCheck: unscriptedRecord };
  }

  const hasVoluntaryClip = typeof motionClipPath === 'string' && motionClipPath.trim().length > 0;
  if (motionRequired || hasVoluntaryClip) {
    const clipCheck = validateMotionClip(projectRoot, {
      motionClipPath,
      inspected: Boolean(motionClipInspected),
      stat,
    });
    if (!clipCheck.ok) {
      return {
        ok: false,
        reasonCode: clipCheck.reasonCode,
        message: clipCheck.message,
        details: matchedMotionPaths.length > 0 ? { matchedPaths: matchedMotionPaths } : null,
      };
    }
    motionVideo = {
      required: matchedMotionPaths.length > 0,
      matchedPaths: matchedMotionPaths,
      clipPath: clipCheck.clipPath,
      sizeBytes: clipCheck.sizeBytes,
      inspected: true,
    };
  }

  const hasVoluntaryCaptures = Array.isArray(liveCaptures) ? liveCaptures.length > 0 : Boolean(liveCaptures);
  if (requiredSurfaces.length > 0 || hasVoluntaryCaptures) {
    const captureCheck = validateLiveSurfaceCaptures(projectRoot, {
      requiredSurfaces,
      rawCaptures: liveCaptures,
      stat,
    });
    if (!captureCheck.ok) {
      return {
        ok: false,
        reasonCode: captureCheck.reasonCode,
        message: captureCheck.message,
        details: captureCheck.missingSurfaces ? { missingSurfaces: captureCheck.missingSurfaces } : null,
      };
    }
    liveSurfaces = {
      required: requiredSurfaces,
      captures: captureCheck.captures,
    };
  }

  const unscriptedResult = validateUnscriptedCheck({
    required: unscriptedRequired,
    summary: unscriptedCheck,
  });
  if (!unscriptedResult.ok) {
    return {
      ok: false,
      reasonCode: unscriptedResult.reasonCode,
      message: unscriptedResult.message,
      details: null,
    };
  }
  unscriptedRecord = {
    required: unscriptedResult.required,
    summary: unscriptedResult.summary,
  };

  return {
    ok: true,
    motionVideo,
    liveSurfaces,
    unscriptedCheck: unscriptedRecord,
  };
}

export function checkTier2ProofForMerge({
  repoRoot,
  hooksConfig,
  stamp,
  changedFiles = [],
  docsOnly = false,
  fileMatchesPatternsFn,
  matchesAnyPathFn,
  stat = statSync,
}) {
  if (docsOnly) return null;

  const tier2 = stamp?.tier2 ?? {};
  const matchedMotionPaths = getMatchedMotionVideoPaths(hooksConfig, changedFiles, false, fileMatchesPatternsFn);
  const motionRequired = matchedMotionPaths.length > 0 || tier2.motionVideo?.required === true;
  if (motionRequired) {
    const clipCheck = validateMotionClip(repoRoot, {
      motionClipPath: tier2.motionVideo?.clipPath ?? '',
      inspected: tier2.motionVideo?.inspected === true,
      stat,
    });
    if (!clipCheck.ok) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (${clipCheck.reasonCode}): ${clipCheck.message}`,
      };
    }
  }

  const matchedSurfaces = getMatchedRequiredLiveSurfaces(hooksConfig, changedFiles, false, matchesAnyPathFn);
  const storedRequiredSurfaces = Array.isArray(tier2.liveSurfaces?.required) ? tier2.liveSurfaces.required : [];
  const requiredSurfaces = [...new Set([...matchedSurfaces, ...storedRequiredSurfaces])].sort();
  if (requiredSurfaces.length > 0) {
    const storedCaptures = isPlainObject(tier2.liveSurfaces?.captures) ? tier2.liveSurfaces.captures : {};
    const capturePaths = {};
    for (const [surface, meta] of Object.entries(storedCaptures)) {
      if (typeof meta?.path === 'string' && meta.path.trim()) {
        capturePaths[surface] = meta.path.trim();
      } else if (typeof meta === 'string' && meta.trim()) {
        capturePaths[surface] = meta.trim();
      }
    }
    const captureCheck = validateLiveSurfaceCaptures(repoRoot, {
      requiredSurfaces,
      rawCaptures: capturePaths,
      stat,
    });
    if (!captureCheck.ok) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (${captureCheck.reasonCode}): ${captureCheck.message}`,
      };
    }
  }

  const unscriptedRequired =
    isUnscriptedCheckRequired(hooksConfig, changedFiles, false, matchesAnyPathFn) ||
    tier2.unscriptedCheck?.required === true;
  if (unscriptedRequired) {
    const check = validateUnscriptedCheck({
      required: true,
      summary: tier2.unscriptedCheck?.summary ?? '',
    });
    if (!check.ok) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (${check.reasonCode}): ${check.message}`,
      };
    }
  }

  return null;
}

export { isExistingFile };
