import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { VALID_SURFACES } from './stitch-contract.mjs';

export const VISUAL_PARITY_THRESHOLD_KEYS = [
  'deltaEThreshold',
  'maxMeanDeltaE',
  'maxMismatchFraction',
  'maxAlignDeltaDp',
  'aspectTolerance',
  'verticalOffsetSearchPx',
];

const THRESHOLD_KEY_SET = new Set(VISUAL_PARITY_THRESHOLD_KEYS);
const VISUAL_PARITY_TOP_KEYS = new Set(['default', 'surfaces']);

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

/**
 * Parse and trim an optional array of non-empty strings from `.agents/sdlc-hooks.json`.
 */
export function parseNonEmptyStringArray(parsed, fieldName, ErrorCtor = Error) {
  const value = parsed?.[fieldName];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) {
    throw makeConfigError(
      ErrorCtor,
      'invalid_hooks_config',
      `.agents/sdlc-hooks.json ${fieldName} must be an array of non-empty strings.`,
    );
  }
  return value.map((v) => v.trim());
}

/**
 * Validate a visualParity threshold override object fail-closed.
 */
export function validateVisualParityThresholds(
  raw,
  label,
  ErrorCtor = Error,
  reasonCode = 'invalid_hooks_config',
) {
  if (!isPlainObject(raw)) {
    throw makeConfigError(ErrorCtor, reasonCode, `${label} must be a JSON object.`);
  }
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!THRESHOLD_KEY_SET.has(key)) {
      throw makeConfigError(
        ErrorCtor,
        reasonCode,
        `Unknown visualParity threshold "${key}" in ${label} (allowed: ${VISUAL_PARITY_THRESHOLD_KEYS.join(', ')}).`,
      );
    }
    if (key === 'verticalOffsetSearchPx') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw makeConfigError(
          ErrorCtor,
          reasonCode,
          `${label}.${key} must be a non-negative integer.`,
        );
      }
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw makeConfigError(
        ErrorCtor,
        reasonCode,
        `${label}.${key} must be a finite non-negative number.`,
      );
    }
    result[key] = value;
  }
  return result;
}

export function parseVisualParityConfig(parsed, ErrorCtor = Error) {
  let requireVisualParity = false;
  if (parsed.requireVisualParity !== undefined) {
    if (typeof parsed.requireVisualParity !== 'boolean') {
      throw makeConfigError(
        ErrorCtor,
        'invalid_hooks_config',
        '.agents/sdlc-hooks.json requireVisualParity must be a boolean.',
      );
    }
    requireVisualParity = parsed.requireVisualParity;
  }

  const visualParityRequiredPaths = parseNonEmptyStringArray(
    parsed,
    'visualParityRequiredPaths',
    ErrorCtor,
  );

  let visualParity = null;
  if (parsed.visualParity !== undefined) {
    if (!isPlainObject(parsed.visualParity)) {
      throw makeConfigError(
        ErrorCtor,
        'invalid_hooks_config',
        '.agents/sdlc-hooks.json visualParity must be a JSON object.',
      );
    }
    for (const key of Object.keys(parsed.visualParity)) {
      if (!VISUAL_PARITY_TOP_KEYS.has(key)) {
        throw makeConfigError(
          ErrorCtor,
          'invalid_hooks_config',
          `Unknown visualParity key "${key}" in .agents/sdlc-hooks.json (allowed: default, surfaces).`,
        );
      }
    }
    const defaultThresholds =
      parsed.visualParity.default !== undefined
        ? validateVisualParityThresholds(
            parsed.visualParity.default,
            '.agents/sdlc-hooks.json visualParity.default',
            ErrorCtor,
          )
        : {};
    const surfaces = {};
    if (parsed.visualParity.surfaces !== undefined) {
      if (!isPlainObject(parsed.visualParity.surfaces)) {
        throw makeConfigError(
          ErrorCtor,
          'invalid_hooks_config',
          '.agents/sdlc-hooks.json visualParity.surfaces must be a JSON object.',
        );
      }
      for (const [surfaceName, surfaceCfg] of Object.entries(parsed.visualParity.surfaces)) {
        if (!VALID_SURFACES.has(surfaceName)) {
          throw makeConfigError(
            ErrorCtor,
            'invalid_hooks_config',
            `Unknown visualParity surface "${surfaceName}" in .agents/sdlc-hooks.json (valid: ${[...VALID_SURFACES].join(', ')}).`,
          );
        }
        surfaces[surfaceName] = validateVisualParityThresholds(
          surfaceCfg,
          `.agents/sdlc-hooks.json visualParity.surfaces.${surfaceName}`,
          ErrorCtor,
        );
      }
    }
    visualParity = { default: defaultThresholds, surfaces };
  }

  return { requireVisualParity, visualParityRequiredPaths, visualParity };
}

export function loadDesignParityConfig(projectRoot, ErrorCtor = Error) {
  const configPath = path.join(projectRoot, '.stitch', 'design-parity.json');
  if (!existsSync(configPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw makeConfigError(
      ErrorCtor,
      'invalid_design_parity_config',
      `Invalid JSON in .stitch/design-parity.json: ${error.message}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeConfigError(
      ErrorCtor,
      'invalid_design_parity_config',
      '.stitch/design-parity.json must be a JSON object.',
    );
  }
  return parsed;
}

export function isVisualParityRequired(hooksConfig, changedFiles = [], docsOnly = false, matchesAnyPathFn = null) {
  if (docsOnly) return false;
  if (hooksConfig?.requireVisualParity === true) return true;
  const patterns = hooksConfig?.visualParityRequiredPaths;
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return typeof matchesAnyPathFn === 'function' ? matchesAnyPathFn(changedFiles, patterns) : false;
}

export function resolveSafeArtifactPath(projectRoot, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    return null;
  }
  const trimmed = rawPath.trim();
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  const resolvedRoot = path.resolve(projectRoot);
  const resolved = path.resolve(resolvedRoot, trimmed);
  const rel = path.relative(resolvedRoot, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

export function isExistingFile(filePath) {
  try {
    return Boolean(filePath) && existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function validateVisualParityReports(
  projectRoot,
  reportPaths = [],
  { inspected = false, allowThresholdOverrideReason = '' } = {},
) {
  const normalizedPaths = (Array.isArray(reportPaths) ? reportPaths : [reportPaths])
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);
  const trimmedOverrideReason =
    typeof allowThresholdOverrideReason === 'string' ? allowThresholdOverrideReason.trim() : '';

  if (normalizedPaths.length === 0) {
    return {
      ok: false,
      reasonCode: 'visual_parity_required',
      message:
        'At least one visual parity JSON report (--visual-parity-report) is required. Run visual-parity-check.mjs first.',
      summaries: [],
    };
  }

  const summaries = [];
  for (const rawReportPath of normalizedPaths) {
    const resolvedReportPath = resolveSafeArtifactPath(projectRoot, rawReportPath);
    if (!resolvedReportPath) {
      return {
        ok: false,
        reasonCode: 'visual_parity_invalid_report',
        message: `Visual parity report path "${rawReportPath}" is invalid or escapes the repository root.`,
        summaries,
      };
    }
    if (!isExistingFile(resolvedReportPath)) {
      return {
        ok: false,
        reasonCode: 'visual_parity_missing_report',
        message: `Visual parity report file "${rawReportPath}" does not exist.`,
        summaries,
      };
    }

    let parsed;
    try {
      parsed = JSON.parse(readFileSync(resolvedReportPath, 'utf8'));
    } catch (error) {
      return {
        ok: false,
        reasonCode: 'visual_parity_invalid_report',
        message: `Invalid JSON in visual parity report "${rawReportPath}": ${error.message}`,
        summaries,
      };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.compositePath !== 'string' ||
      !parsed.compositePath.trim()
    ) {
      return {
        ok: false,
        reasonCode: 'visual_parity_invalid_report',
        message: `Visual parity report "${rawReportPath}" must be an object with schemaVersion: 1 and non-empty compositePath.`,
        summaries,
      };
    }

    if (parsed.verdict !== 'PASS' || parsed.ok !== true) {
      const label = typeof parsed.screenId === 'string' && parsed.screenId ? ` (${parsed.screenId})` : '';
      return {
        ok: false,
        reasonCode: 'visual_parity_failed',
        message: `Visual parity report "${rawReportPath}"${label} failed (verdict=${String(parsed.verdict ?? 'missing')}, ok=${String(parsed.ok)}).`,
        summaries,
      };
    }

    const resolvedComposite = resolveSafeArtifactPath(projectRoot, parsed.compositePath);
    if (!resolvedComposite) {
      return {
        ok: false,
        reasonCode: 'visual_parity_invalid_report',
        message: `Composite diff path "${parsed.compositePath}" in "${rawReportPath}" is invalid or escapes the repository root.`,
        summaries,
      };
    }
    if (!isExistingFile(resolvedComposite)) {
      return {
        ok: false,
        reasonCode: 'visual_parity_missing_artifact',
        message: `Composite diff PNG "${parsed.compositePath}" referenced by "${rawReportPath}" does not exist on disk.`,
        summaries,
      };
    }

    const overridesObj = isPlainObject(parsed.thresholdOverrides) ? parsed.thresholdOverrides : {};
    const isRelaxed = parsed.thresholdRelaxed === true || Object.keys(overridesObj).length > 0;
    if (isRelaxed && !trimmedOverrideReason) {
      const label = typeof parsed.screenId === 'string' && parsed.screenId ? ` (${parsed.screenId})` : '';
      const details = Object.entries(overridesObj)
        .map(([k, v]) => (isPlainObject(v) ? `${k}: ${v.configured} -> ${v.used}` : k))
        .join(', ');
      return {
        ok: false,
        reasonCode: 'visual_parity_threshold_relaxed',
        message: `Visual parity report "${rawReportPath}"${label} used relaxed CLI thresholds${details ? ` (${details})` : ''}. Re-run within configured thresholds or pass --allow-threshold-override-reason "<reason>".`,
        summaries,
      };
    }

    summaries.push({
      reportPath: resolvedReportPath,
      screenId: typeof parsed.screenId === 'string' ? parsed.screenId : null,
      verdict: parsed.verdict,
      ok: parsed.ok,
      compositePath: resolvedComposite,
      meanDeltaE: parsed.color?.meanDeltaE ?? null,
      mismatchFraction: parsed.color?.mismatchFraction ?? null,
      thresholdRelaxed: isRelaxed,
      thresholdOverrides: overridesObj,
    });
  }

  if (inspected !== true) {
    return {
      ok: false,
      reasonCode: 'visual_parity_uninspected',
      message:
        'Visual parity reports passed, but composite diff PNG(s) were not confirmed inspected. Inspect every 3-up composite PNG and pass --visual-parity-inspected.',
      summaries,
    };
  }

  return {
    ok: true,
    reasonCode: null,
    message: null,
    summaries,
    thresholdOverrideReason: trimmedOverrideReason || null,
  };
}
