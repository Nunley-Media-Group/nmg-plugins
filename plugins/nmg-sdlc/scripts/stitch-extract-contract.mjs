#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import { defaultHasBinary, normalizePlatform } from './lib/hooks-core.mjs';
import {
  VALID_SURFACES,
  buildExtractionScript,
  evaluateComplianceInvariants,
  sortContractDeterministically,
  validateContract,
  validateScreenRegistry,
} from './lib/stitch-contract.mjs';
import { normalizeRelativePosix, resolveSafeScratchPath } from './lib/stitch-parser.mjs';

export const DEFAULT_AGENTCHROME_PORT = 9229;
export const DEFAULT_EXTRACT_TIMEOUT_SEC = 30;
export const DEFAULT_DEVICE_SCALE = 1;
export const DEFAULT_LARGE_RESPONSE_THRESHOLD = 16_777_216;

const VIEWPORT_RE = /^([1-9]\d*)x([1-9]\d*)$/i;

/**
 * Parse a `WxH` viewport string into `{ width, height }`, or throw on invalid input.
 */
export function parseViewport(raw) {
  const match = VIEWPORT_RE.exec(String(raw ?? '').trim());
  if (!match) {
    throw new Error(`Invalid viewport "${raw}". Expected "<width>x<height>" (e.g., 390x844).`);
  }
  return {
    width: Number.parseInt(match[1], 10),
    height: Number.parseInt(match[2], 10),
  };
}

function parseCsvList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isTimedOut(res) {
  return Boolean(res?.error?.code === 'ETIMEDOUT' || res?.signal === 'SIGTERM');
}

function runAgentChrome(args, { run, env, cwd, timeoutMs, label }) {
  const res = run('agentchrome', args, { cwd, env, timeout: timeoutMs });
  if (isTimedOut(res)) {
    throw new Error(`agentchrome ${label} timed out after ${Math.round(timeoutMs / 1000)}s.`);
  }
  if (res?.error?.code === 'ENOENT') {
    throw new Error('agentchrome binary not found on PATH.');
  }
  if (!res || res.status !== 0) {
    const detail = String(res?.stderr || res?.error?.message || res?.stdout || '').trim();
    throw new Error(
      `agentchrome ${label} failed (exit ${res?.status ?? 'unknown'})${detail ? `: ${detail}` : ''}`,
    );
  }
  return String(res.stdout ?? '');
}

/**
 * Parse JSON returned from `agentchrome js exec`, tolerating double-encoded strings,
 * `output_file` large-response spill files, or wrapper objects. Fails closed if `elements`
 * is not an array.
 */
export function parseJsExecOutput(stdout, { readFile = readFileSync, unlink = unlinkSync } = {}) {
  const raw = String(stdout ?? '').trim();
  if (!raw) {
    throw new Error('agentchrome js exec returned empty output.');
  }
  const parseJsonLoose = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start !== -1 && end > start) {
        return JSON.parse(text.slice(start, end + 1));
      }
      throw new Error(`agentchrome js exec returned non-JSON output: ${text.slice(0, 200)}`);
    }
  };
  let parsed = parseJsonLoose(raw);
  if (typeof parsed === 'string') {
    parsed = parseJsonLoose(parsed);
  }
  if (parsed && typeof parsed === 'object' && typeof parsed.output_file === 'string' && parsed.output_file.trim()) {
    const spillPath = parsed.output_file.trim();
    try {
      const spillText = String(readFile(spillPath, 'utf8') ?? '').trim();
      if (!spillText) {
        throw new Error(`agentchrome js exec spill file was empty: ${spillPath}`);
      }
      parsed = parseJsonLoose(spillText);
      if (typeof parsed === 'string') {
        parsed = parseJsonLoose(parsed);
      }
    } finally {
      try {
        unlink(spillPath);
      } catch {
        // Best-effort cleanup of temp spill file.
      }
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.elements)) {
    if (parsed.value && typeof parsed.value === 'object' && Array.isArray(parsed.value.elements)) {
      return parsed.value;
    }
    if (parsed.result && typeof parsed.result === 'object' && Array.isArray(parsed.result.elements)) {
      return parsed.result;
    }
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.elements)) {
    throw new Error('agentchrome js exec output did not contain a valid elements array.');
  }
  return parsed;
}

function buildFinalContract(rawExtracted, meta, bannedTerms) {
  const viewport = meta.viewport ?? rawExtracted?.viewport ?? { width: 0, height: 0 };
  const compliance = evaluateComplianceInvariants({
    elements: rawExtracted?.elements ?? [],
    surface: meta.surface ?? 'mobile',
    textContent: rawExtracted?.textContent ?? '',
    options: {
      viewport,
      bannedTerms,
      minTouchTarget: meta.minTouchTarget,
    },
  });

  const contract = sortContractDeterministically({
    screenId: meta.screenId,
    nodeId: meta.nodeId ?? null,
    title: meta.title || rawExtracted?.title || '',
    surface: meta.surface ?? 'mobile',
    sourceUri: meta.sourceUri ?? null,
    viewport,
    fonts: rawExtracted?.fonts ?? [],
    palette: rawExtracted?.palette ?? [],
    elements: rawExtracted?.elements ?? [],
    geometry: compliance.geometry,
    textContent: rawExtracted?.textContent ?? '',
    compliance: {
      violations: compliance.violations,
      warnings: compliance.warnings,
    },
  });

  const check = validateContract(contract);
  if (!check.valid) {
    throw new Error(`Extracted contract failed validation: ${check.errors.join(' ')}`);
  }
  return contract;
}

function writeJsonFile(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

/**
 * Extract one or more Stitch HTML screen contracts using headless `agentchrome`.
 * Always runs `agentchrome connect --disconnect` in a `finally` block once connect is attempted.
 */
export function extractContracts({
  screens,
  port = DEFAULT_AGENTCHROME_PORT,
  deviceScale = DEFAULT_DEVICE_SCALE,
  largeResponseThreshold = DEFAULT_LARGE_RESPONSE_THRESHOLD,
  timeoutSec = DEFAULT_EXTRACT_TIMEOUT_SEC,
  cwd = process.cwd(),
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
  readFile = readFileSync,
  unlink = unlinkSync,
} = {}) {
  if (!Array.isArray(screens) || screens.length === 0) {
    return {
      ok: false,
      exitCode: 2,
      error: 'No screens provided for extraction.',
      contracts: [],
    };
  }

  const normPlatform = normalizePlatform(platform);
  if (!hasBinary('agentchrome', { run, platform: normPlatform, env })) {
    return {
      ok: false,
      exitCode: 1,
      reason: 'missing_binary',
      error:
        'agentchrome binary not found on PATH. Install agentchrome before running stitch-extract-contract.',
      contracts: [],
    };
  }

  const timeoutMs = Math.max(1, Number(timeoutSec) || DEFAULT_EXTRACT_TIMEOUT_SEC) * 1000;
  const ctx = { run, env, cwd, timeoutMs };
  const results = [];
  let connectAttempted = false;

  try {
    connectAttempted = true;
    runAgentChrome(
      ['connect', '--launch', '--headless', '--port', String(port)],
      { ...ctx, label: 'connect' },
    );

    for (const screen of screens) {
      const htmlPath = path.resolve(cwd, screen.htmlPath);
      if (!existsSync(htmlPath)) {
        throw new Error(`Screen HTML file not found: ${htmlPath}`);
      }
      const viewportStr = `${screen.viewport.width}x${screen.viewport.height}`;
      const scale = Number.isFinite(Number(screen.deviceScale)) && Number(screen.deviceScale) > 0
        ? Number(screen.deviceScale)
        : deviceScale;
      runAgentChrome(['emulate', 'set', '--viewport', viewportStr, '--device-scale', String(scale)], {
        ...ctx,
        label: `emulate set (${screen.screenId})`,
      });
      const fileUrl = pathToFileURL(htmlPath).href;
      runAgentChrome(['navigate', fileUrl], {
        ...ctx,
        label: `navigate (${screen.screenId})`,
      });
      const expr = buildExtractionScript({ maxElements: screen.maxElements });
      const jsOut = runAgentChrome(
        ['js', 'exec', '--large-response-threshold', String(largeResponseThreshold), expr],
        { ...ctx, label: `js exec (${screen.screenId})` },
      );
      const rawExtracted = parseJsExecOutput(jsOut, { readFile, unlink });

      let pngWritten = null;
      if (screen.pngPath) {
        const absPng = path.resolve(cwd, screen.pngPath);
        mkdirSync(path.dirname(absPng), { recursive: true });
        runAgentChrome(['page', 'screenshot', '--file', absPng], {
          ...ctx,
          label: `page screenshot (${screen.screenId})`,
        });
        pngWritten = absPng;
      }

      const contract = buildFinalContract(rawExtracted, screen, screen.bannedTerms ?? []);
      const absOut = path.resolve(cwd, screen.outPath);
      writeJsonFile(absOut, contract);

      results.push({
        screenId: contract.screenId,
        contractPath: absOut,
        pngPath: pngWritten,
        elementCount: contract.elements.length,
        fontCount: contract.fonts.length,
        violationCount: contract.compliance.violations.length,
      });
    }

    return {
      ok: true,
      exitCode: 0,
      contracts: results,
    };
  } catch (error) {
    return {
      ok: false,
      exitCode: 1,
      error: String(error?.message ?? error),
      contracts: results,
    };
  } finally {
    if (connectAttempted) {
      try {
        run('agentchrome', ['connect', '--disconnect'], { cwd, env, timeout: timeoutMs });
      } catch {
        // Best-effort cleanup so the primary extraction error is preserved.
      }
    }
  }
}

function usage() {
  return (
    'Usage:\n' +
    '  Single screen:\n' +
    '    stitch-extract-contract.mjs --html <file> --out <contract.json> --viewport <WxH>\n' +
    '      [--png <ref.png>] [--id <screenId>] [--title <title>] [--node-id <id>]\n' +
    '      [--surface <mobile|ios|android|carplay|android-auto|web>] [--banned-terms <csv>]\n' +
    '      [--device-scale <n>] [--port <n>] [--timeout-sec <n>]\n' +
    '  Batch registry:\n' +
    '    stitch-extract-contract.mjs --registry <file> --stitch-dir <dir> --out-dir <dir>\n' +
    '      [--only <csv>] [--png-dir <dir>] [--banned-terms <csv>] [--device-scale <n>] [--port <n>] [--timeout-sec <n>]\n'
  );
}

export function runCli(
  argv,
  {
    cwd = process.cwd(),
    run = defaultRun,
    env = process.env,
    platform = process.platform,
    hasBinary = defaultHasBinary,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        html: { type: 'string' },
        out: { type: 'string' },
        png: { type: 'string' },
        viewport: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        'node-id': { type: 'string' },
        surface: { type: 'string' },
        'banned-terms': { type: 'string' },
        registry: { type: 'string' },
        'stitch-dir': { type: 'string' },
        'out-dir': { type: 'string' },
        'png-dir': { type: 'string' },
        only: { type: 'string' },
        port: { type: 'string' },
        'device-scale': { type: 'string' },
        'timeout-sec': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  if (values.help) {
    stdout.write(usage());
    return 0;
  }

  const port = values.port !== undefined ? Number(values.port) : DEFAULT_AGENTCHROME_PORT;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    stderr.write(`Argument error: --port must be an integer between 1 and 65535.\n${usage()}`);
    return 2;
  }

  const deviceScale =
    values['device-scale'] !== undefined ? Number(values['device-scale']) : DEFAULT_DEVICE_SCALE;
  if (!Number.isFinite(deviceScale) || deviceScale <= 0) {
    stderr.write(`Argument error: --device-scale must be a positive number.\n${usage()}`);
    return 2;
  }

  const timeoutSec =
    values['timeout-sec'] !== undefined ? Number(values['timeout-sec']) : DEFAULT_EXTRACT_TIMEOUT_SEC;
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    stderr.write(`Argument error: --timeout-sec must be a positive number.\n${usage()}`);
    return 2;
  }

  const isBatch = values.registry !== undefined;
  const isSingle = values.html !== undefined || values.out !== undefined;
  if (isBatch === isSingle) {
    stderr.write(`Argument error: specify either single-screen (--html --out --viewport) or batch (--registry --stitch-dir --out-dir) mode.\n${usage()}`);
    return 2;
  }

  const globalBannedTerms = parseCsvList(values['banned-terms']);
  let screens = [];

  if (isSingle) {
    if (!values.html || !values.out || !values.viewport) {
      stderr.write(`Argument error: single-screen mode requires --html, --out, and --viewport.\n${usage()}`);
      return 2;
    }
    let viewport;
    try {
      viewport = parseViewport(values.viewport);
    } catch (error) {
      stderr.write(`Argument error: ${error.message}\n${usage()}`);
      return 2;
    }
    if (values.surface && !VALID_SURFACES.has(values.surface)) {
      stderr.write(`Argument error: --surface must be one of ${[...VALID_SURFACES].join(', ')}.\n${usage()}`);
      return 2;
    }
    const htmlPath = path.resolve(cwd, values.html);
    const screenId = values.id || path.basename(htmlPath, path.extname(htmlPath));
    screens = [
      {
        screenId,
        nodeId: values['node-id'] ?? null,
        title: values.title ?? '',
        surface: values.surface ?? 'mobile',
        sourceUri: normalizeRelativePosix(path.basename(htmlPath)),
        viewport,
        htmlPath,
        outPath: path.resolve(cwd, values.out),
        pngPath: values.png ? path.resolve(cwd, values.png) : null,
        bannedTerms: globalBannedTerms,
      },
    ];
  } else {
    if (!values['stitch-dir'] || !values['out-dir']) {
      stderr.write(`Argument error: batch mode requires --registry, --stitch-dir, and --out-dir.\n${usage()}`);
      return 2;
    }
    const registryPath = path.resolve(cwd, values.registry);
    let registry;
    try {
      registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    } catch (error) {
      stderr.write(`Failed to read registry "${registryPath}": ${error.message}\n`);
      return 2;
    }
    const validation = validateScreenRegistry(registry);
    if (!validation.valid) {
      stderr.write(`Invalid screen registry:\n- ${validation.errors.join('\n- ')}\n`);
      return 2;
    }
    const onlySet = new Set(parseCsvList(values.only));
    const stitchDir = path.resolve(cwd, values['stitch-dir']);
    const outDir = path.resolve(cwd, values['out-dir']);
    const pngDir = values['png-dir'] ? path.resolve(cwd, values['png-dir']) : null;

    for (const entry of registry.screens) {
      if (onlySet.size > 0 && !onlySet.has(entry.screenId)) continue;
      if (!entry.sourceUri) {
        stderr.write(`Screen "${entry.screenId}" has no sourceUri for HTML extraction.\n`);
        return 2;
      }
      let htmlPath;
      let outPath;
      let pngPath = null;
      try {
        htmlPath = resolveSafeScratchPath(stitchDir, entry.sourceUri);
        outPath = resolveSafeScratchPath(outDir, `${entry.screenId}.contract.json`);
        if (pngDir) pngPath = resolveSafeScratchPath(pngDir, `${entry.screenId}.png`);
      } catch (error) {
        stderr.write(`Unsafe path for screen "${entry.screenId}": ${error.message}\n`);
        return 2;
      }
      const entryBanned = Array.isArray(entry.bannedTerms) ? entry.bannedTerms : [];
      screens.push({
        screenId: entry.screenId,
        nodeId: entry.nodeId,
        title: entry.title ?? '',
        surface: entry.surface ?? 'mobile',
        sourceUri: normalizeRelativePosix(entry.sourceUri),
        viewport: entry.viewport,
        htmlPath,
        outPath,
        pngPath,
        bannedTerms: [...new Set([...globalBannedTerms, ...entryBanned])],
      });
    }

    if (screens.length === 0) {
      stderr.write('No matching screens found in registry after applying --only filter.\n');
      return 2;
    }
  }

  const result = extractContracts({
    screens,
    port,
    deviceScale,
    timeoutSec,
    cwd,
    run,
    env,
    platform,
    hasBinary,
  });

  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.exitCode;
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
