import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function makeConfigError(ErrorCtor, reasonCode, message) {
  if (typeof ErrorCtor === 'function' && ErrorCtor !== Error) {
    return new ErrorCtor(reasonCode, message);
  }
  const err = new Error(message);
  err.reasonCode = reasonCode;
  return err;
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

  let visualParityRequiredPaths = [];
  if (parsed.visualParityRequiredPaths !== undefined) {
    if (
      !Array.isArray(parsed.visualParityRequiredPaths) ||
      parsed.visualParityRequiredPaths.some((v) => typeof v !== 'string' || !v.trim())
    ) {
      throw makeConfigError(
        ErrorCtor,
        'invalid_hooks_config',
        '.agents/sdlc-hooks.json visualParityRequiredPaths must be an array of non-empty strings.',
      );
    }
    visualParityRequiredPaths = parsed.visualParityRequiredPaths.map((v) => v.trim());
  }

  return { requireVisualParity, visualParityRequiredPaths };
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

export function validateVisualParityReports(projectRoot, reportPaths = [], { inspected = false } = {}) {
  const normalizedPaths = (Array.isArray(reportPaths) ? reportPaths : [reportPaths])
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);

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

    summaries.push({
      reportPath: resolvedReportPath,
      screenId: typeof parsed.screenId === 'string' ? parsed.screenId : null,
      verdict: parsed.verdict,
      ok: parsed.ok,
      compositePath: resolvedComposite,
      meanDeltaE: parsed.color?.meanDeltaE ?? null,
      mismatchFraction: parsed.color?.mismatchFraction ?? null,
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
  };
}
