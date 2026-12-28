#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isCliEntry } from './lib/github-rest.mjs';
import { loadHooksConfig } from './lib/hooks-core.mjs';
import {
  PngDecodeError,
  VisualParityInputError,
  compareImages,
  decodePng,
  renderCompositeDiffPng,
} from './lib/png-diff.mjs';
import { VALID_SURFACES } from './lib/stitch-contract.mjs';
import { validateVisualParityThresholds } from './lib/visual-parity-gate.mjs';

export const VISUAL_PARITY_SCHEMA_VERSION = 1;

export const DEFAULT_THRESHOLDS = {
  deltaEThreshold: 2.3,
  maxMeanDeltaE: 3.5,
  maxMismatchFraction: 0.05,
  maxAlignDeltaDp: 4,
  aspectTolerance: 0.04,
  verticalOffsetSearchPx: 0,
};

const HELP_TEXT = `Usage: node scripts/visual-parity-check.mjs --mock <png> --live <png> --out <3up.png> [options]

Required:
  --mock <png>                     Reference/mock PNG path
  --live <png>                     Live captured PNG path
  --out <3up.png>                  Output 3-up composite PNG path

Optional:
  --project <dir>                  Project root to load .agents/sdlc-hooks.json (default: cwd)
  --surface <name>                 Target surface (${[...VALID_SURFACES].join('|')})
  --report <json>                  Write JSON report to path
  --contract <json>                Design contract JSON (viewport, elements, screenId, surface)
  --masks <json>                   ROI masks JSON array or { masks: [...] }
  --registry <json>                Screen registry JSON (requires --screen)
  --screen <id>                    Screen ID to resolve from --registry
  --live-boxes <json>              Live element bounding boxes JSON for alignment/overlap/clip checks
  --delta-e-threshold <n>          Per-pixel CIEDE2000 JND threshold (default: 2.3)
  --max-mean-delta-e <n>           Maximum mean CIEDE2000 (default: 3.5)
  --max-mismatch-fraction <n>      Maximum fraction of pixels > delta-e-threshold (default: 0.05)
  --max-align-delta-dp <n>         Maximum alignment delta in dp/pt (default: 4)
  --aspect-tolerance <n>           Maximum relative aspect ratio mismatch (default: 0.04)
  --vertical-offset-search-px <n>  Integer vertical shift search radius in mock-PNG px after resizing live (default: 0)
  --help                           Show this help message
`;

const CANONICAL_NUMBER_RE = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const CANONICAL_UINT_RE = /^\d+$/;

function parseNonNegativeNumber(raw, flagName) {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!CANONICAL_NUMBER_RE.test(trimmed)) {
    throw new VisualParityInputError('invalid_flag', `Flag ${flagName} must be a finite non-negative number (got "${raw}")`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    throw new VisualParityInputError('invalid_flag', `Flag ${flagName} must be a finite non-negative number (got "${raw}")`);
  }
  return num;
}

function parseNonNegativeInteger(raw, flagName) {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!CANONICAL_UINT_RE.test(trimmed)) {
    throw new VisualParityInputError('invalid_flag', `Flag ${flagName} must be a non-negative integer (got "${raw}")`);
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new VisualParityInputError('invalid_flag', `Flag ${flagName} must be a non-negative integer (got "${raw}")`);
  }
  return num;
}

function resolveSurface({ explicitSurface, registryEntry, contract }) {
  for (const [label, candidate] of [
    ['--surface', explicitSurface],
    ['registry surface', registryEntry?.surface],
    ['contract surface', contract?.surface],
  ]) {
    if (candidate === undefined || candidate === null) continue;
    if (typeof candidate !== 'string' || !VALID_SURFACES.has(candidate)) {
      throw new VisualParityInputError(
        'invalid_flag',
        `Invalid ${label} "${candidate}" (valid: ${[...VALID_SURFACES].join(', ')})`,
      );
    }
    return candidate;
  }
  return null;
}

function resolveEffectiveThresholds({ hooksConfig, surface, registryEntry, cliOverrides }) {
  const configured = { ...DEFAULT_THRESHOLDS };
  const vpConfig = hooksConfig?.visualParity;
  if (vpConfig?.default) Object.assign(configured, vpConfig.default);
  if (surface && vpConfig?.surfaces?.[surface]) Object.assign(configured, vpConfig.surfaces[surface]);

  const effective = { ...configured };
  if (registryEntry?.thresholds !== undefined) {
    const label = `registry screen "${registryEntry.screenId ?? registryEntry.id ?? ''}" thresholds`;
    Object.assign(
      effective,
      validateVisualParityThresholds(registryEntry.thresholds, label, VisualParityInputError, 'invalid_registry_thresholds'),
    );
  }
  const cleanCli = {};
  for (const [key, value] of Object.entries(cliOverrides)) {
    if (value !== undefined) cleanCli[key] = value;
  }
  const validatedCli =
    Object.keys(cleanCli).length > 0
      ? validateVisualParityThresholds(cleanCli, 'CLI threshold overrides', VisualParityInputError, 'invalid_flag')
      : {};
  Object.assign(effective, validatedCli);

  const thresholdOverrides = {};
  for (const [key, used] of Object.entries(validatedCli)) {
    if (used > configured[key]) {
      thresholdOverrides[key] = { configured: configured[key], used };
    }
  }

  return {
    effectiveThresholds: effective,
    thresholdRelaxed: Object.keys(thresholdOverrides).length > 0,
    thresholdOverrides,
  };
}

function readJsonFile(filePath, label, readFile) {
  let text;
  try {
    text = readFile(filePath, 'utf8');
  } catch (err) {
    throw new VisualParityInputError('missing_input', `Failed to read ${label} "${filePath}": ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new VisualParityInputError('invalid_json', `Failed to parse ${label} JSON "${filePath}": ${err.message}`);
  }
}

function readPngFile(filePath, label, readFile) {
  let buf;
  try {
    buf = readFile(filePath);
  } catch (err) {
    throw new VisualParityInputError('missing_input', `Failed to read ${label} PNG "${filePath}": ${err.message}`);
  }
  try {
    return decodePng(buf);
  } catch (err) {
    if (err instanceof PngDecodeError) {
      throw new VisualParityInputError('invalid_png', `Failed to decode ${label} PNG "${filePath}": ${err.message}`);
    }
    throw err;
  }
}

function resolveRegistryEntry(registry, screenId) {
  const list = Array.isArray(registry?.screens)
    ? registry.screens
    : Array.isArray(registry)
      ? registry
      : null;
  if (list) {
    return list.find((entry) => (entry?.screenId ?? entry?.id) === screenId) ?? null;
  }
  if (registry && typeof registry === 'object' && screenId in registry) {
    return registry[screenId];
  }
  return null;
}

function extractMaskList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.masks)) return raw.masks;
  if (Array.isArray(raw.roiMasks)) return raw.roiMasks;
  throw new VisualParityInputError('invalid_mask', 'Masks JSON must be an array or an object with a masks/roiMasks array');
}

function ensureParentDir(filePath, mkdir) {
  mkdir(path.dirname(filePath), { recursive: true });
}

/**
 * Run visual parity comparison between mock and live PNGs, write 3-up composite PNG (and optional JSON report),
 * and return the structured schemaVersion-1 report plus exitCode.
 */
export function runVisualParityCheck({
  mockPath,
  livePath,
  outPath,
  projectPath = null,
  surface = null,
  reportPath = null,
  contractPath = null,
  masksPath = null,
  registryPath = null,
  screenId = null,
  liveBoxesPath = null,
  deltaEThreshold,
  maxMeanDeltaE,
  maxMismatchFraction,
  maxAlignDeltaDp,
  aspectTolerance,
  verticalOffsetSearchPx,
  cwd = process.cwd(),
  readFile = readFileSync,
  writeFile = writeFileSync,
  mkdir = mkdirSync,
} = {}) {
  if (!mockPath || !livePath || !outPath) {
    throw new VisualParityInputError('missing_flag', 'Flags --mock, --live, and --out are required');
  }
  if (registryPath && !screenId) {
    throw new VisualParityInputError('missing_flag', 'Flag --screen is required when --registry is provided');
  }

  if (projectPath !== null && projectPath !== undefined && (typeof projectPath !== 'string' || !projectPath.trim())) {
    throw new VisualParityInputError('invalid_flag', 'Flag --project must be a non-empty path');
  }

  const resolvedProject = projectPath ? path.resolve(cwd, projectPath) : cwd;
  const hooksConfig = loadHooksConfig(resolvedProject, { readFile });

  const resolvedMock = path.resolve(cwd, mockPath);
  const resolvedLive = path.resolve(cwd, livePath);
  const resolvedOut = path.resolve(cwd, outPath);
  const resolvedReport = reportPath ? path.resolve(cwd, reportPath) : null;

  const mockImg = readPngFile(resolvedMock, 'mock', readFile);
  const liveImg = readPngFile(resolvedLive, 'live', readFile);

  const contract = contractPath ? readJsonFile(path.resolve(cwd, contractPath), 'contract', readFile) : null;
  const liveBoxes = liveBoxesPath ? readJsonFile(path.resolve(cwd, liveBoxesPath), 'live-boxes', readFile) : null;

  let resolvedScreenId = screenId ?? contract?.screenId ?? contract?.id ?? null;
  let effectiveContract = contract;
  let registryEntry = null;
  const combinedMasks = [];

  if (registryPath) {
    const registry = readJsonFile(path.resolve(cwd, registryPath), 'registry', readFile);
    registryEntry = resolveRegistryEntry(registry, screenId);
    if (!registryEntry) {
      throw new VisualParityInputError('screen_not_found', `Screen "${screenId}" was not found in registry "${registryPath}"`);
    }
    resolvedScreenId = registryEntry.screenId ?? registryEntry.id ?? screenId;
    if (!effectiveContract && registryEntry.viewport?.width && registryEntry.viewport?.height) {
      effectiveContract = { viewport: registryEntry.viewport };
    }
    if (Array.isArray(registryEntry.masks)) combinedMasks.push(...registryEntry.masks);
    else if (Array.isArray(registryEntry.roiMasks)) combinedMasks.push(...registryEntry.roiMasks);
  }

  if (masksPath) {
    const masksJson = readJsonFile(path.resolve(cwd, masksPath), 'masks', readFile);
    combinedMasks.push(...extractMaskList(masksJson));
  }

  const resolvedSurface = resolveSurface({ explicitSurface: surface, registryEntry, contract });
  const { effectiveThresholds, thresholdRelaxed, thresholdOverrides } = resolveEffectiveThresholds({
    hooksConfig,
    surface: resolvedSurface,
    registryEntry,
    cliOverrides: {
      deltaEThreshold,
      maxMeanDeltaE,
      maxMismatchFraction,
      maxAlignDeltaDp,
      aspectTolerance,
      verticalOffsetSearchPx,
    },
  });

  const comparison = compareImages(mockImg, liveImg, {
    masks: combinedMasks,
    deltaEThreshold: effectiveThresholds.deltaEThreshold,
    maxMeanDeltaE: effectiveThresholds.maxMeanDeltaE,
    maxMismatchFraction: effectiveThresholds.maxMismatchFraction,
    maxAllowedDeltaDp: effectiveThresholds.maxAlignDeltaDp,
    aspectTolerance: effectiveThresholds.aspectTolerance,
    verticalOffsetSearchPx: effectiveThresholds.verticalOffsetSearchPx,
    contract: effectiveContract,
    liveBoxes,
  });

  const compositeBuf = renderCompositeDiffPng(mockImg, liveImg, comparison);
  ensureParentDir(resolvedOut, mkdir);
  writeFile(resolvedOut, compositeBuf);

  const report = {
    schemaVersion: VISUAL_PARITY_SCHEMA_VERSION,
    ok: comparison.ok,
    verdict: comparison.verdict,
    screenId: resolvedScreenId,
    surface: resolvedSurface,
    mockPath: resolvedMock,
    livePath: resolvedLive,
    compositePath: resolvedOut,
    viewport: comparison.viewport,
    liveSize: comparison.liveSize,
    scaleFactor: comparison.scaleFactor,
    appliedVerticalOffsetPx: comparison.appliedVerticalOffsetPx,
    thresholds: effectiveThresholds,
    thresholdRelaxed,
    thresholdOverrides,
    masks: comparison.masks,
    color: comparison.color,
    alignment: comparison.alignment,
    violations: comparison.violations,
    warnings: comparison.warnings,
  };

  if (resolvedReport) {
    ensureParentDir(resolvedReport, mkdir);
    writeFile(resolvedReport, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { report, exitCode: report.ok ? 0 : 1 };
}

/**
 * CLI entrypoint with injected streams, cwd, and filesystem handlers.
 */
export function main(
  argv = process.argv.slice(2),
  {
    stdout = process.stdout,
    stderr = process.stderr,
    cwd = process.cwd(),
    readFile = readFileSync,
    writeFile = writeFileSync,
    mkdir = mkdirSync,
  } = {},
) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        mock: { type: 'string' },
        live: { type: 'string' },
        out: { type: 'string' },
        project: { type: 'string' },
        surface: { type: 'string' },
        report: { type: 'string' },
        contract: { type: 'string' },
        masks: { type: 'string' },
        registry: { type: 'string' },
        screen: { type: 'string' },
        'live-boxes': { type: 'string' },
        'delta-e-threshold': { type: 'string' },
        'max-mean-delta-e': { type: 'string' },
        'max-mismatch-fraction': { type: 'string' },
        'max-align-delta-dp': { type: 'string' },
        'aspect-tolerance': { type: 'string' },
        'vertical-offset-search-px': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    }));
  } catch (err) {
    stderr.write(`Error: ${err.message}\n${HELP_TEXT}`);
    return 2;
  }

  if (values.help) {
    stdout.write(HELP_TEXT);
    return 0;
  }

  try {
    const { report, exitCode } = runVisualParityCheck({
      mockPath: values.mock,
      livePath: values.live,
      outPath: values.out,
      projectPath: values.project ?? null,
      surface: values.surface ?? null,
      reportPath: values.report ?? null,
      contractPath: values.contract ?? null,
      masksPath: values.masks ?? null,
      registryPath: values.registry ?? null,
      screenId: values.screen ?? null,
      liveBoxesPath: values['live-boxes'] ?? null,
      deltaEThreshold: parseNonNegativeNumber(values['delta-e-threshold'], '--delta-e-threshold'),
      maxMeanDeltaE: parseNonNegativeNumber(values['max-mean-delta-e'], '--max-mean-delta-e'),
      maxMismatchFraction: parseNonNegativeNumber(values['max-mismatch-fraction'], '--max-mismatch-fraction'),
      maxAlignDeltaDp: parseNonNegativeNumber(values['max-align-delta-dp'], '--max-align-delta-dp'),
      aspectTolerance: parseNonNegativeNumber(values['aspect-tolerance'], '--aspect-tolerance'),
      verticalOffsetSearchPx: parseNonNegativeInteger(values['vertical-offset-search-px'], '--vertical-offset-search-px'),
      cwd,
      readFile,
      writeFile,
      mkdir,
    });
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return exitCode;
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = main();
}
