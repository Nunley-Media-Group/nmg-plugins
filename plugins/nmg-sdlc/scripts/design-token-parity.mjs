#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  checkDesignMdParity,
  checkFontParity,
  checkForbiddenColorsAndTerms,
  checkRegistryAndContracts,
  collectFilesRecursive,
  extractNodesArray,
  loadConfigFile,
  parseCsvList,
  parseFutureNodesInput,
} from './lib/design-parity-checks.mjs';
import { scanRawHexColors } from './lib/font-parity.mjs';
import { defaultRun, fetchOpenIssues, isCliEntry, resolveRepository } from './lib/github-rest.mjs';
import { auditStitchHygiene, normalizeHexColor } from './lib/stitch-contract.mjs';
import { collectIssueStitchNodeIds, isValidStitchId, normalizeRelativePosix } from './lib/stitch-parser.mjs';

/**
 * Run design-token, font-manifest, copy, registry/contract, and optional Stitch Canvas hygiene checks.
 */
export function runDesignTokenParity(options = {}) {
  const projectRoot = path.resolve(options.projectRoot ?? options.cwd ?? process.cwd());
  const violations = [];
  const warnings = [];

  let fileConfig = {};
  let configPath = null;
  try {
    const loaded = loadConfigFile(projectRoot);
    fileConfig = loaded.config;
    configPath = loaded.configPath;
  } catch (error) {
    return {
      ok: false,
      exitCode: 2,
      status: 'config_error',
      violations: [{ code: 'invalid_config', message: String(error.message ?? error) }],
      warnings: [],
      summary: { violations: 1, warnings: 0 },
    };
  }

  const mergePath = (cliVal, cfgVal) => {
    const chosen = cliVal ?? cfgVal ?? null;
    return chosen ? path.resolve(projectRoot, chosen) : null;
  };
  const mergeList = (cliVal, cfgVal) => parseCsvList(cliVal !== undefined && cliVal !== null ? cliVal : cfgVal);

  const registryPath = mergePath(options.registry, fileConfig.registry);
  const defaultRegistryPath = path.join(projectRoot, '.stitch', 'screen-registry.json');
  const resolvedRegistryPath = registryPath ?? (existsSync(defaultRegistryPath) ? defaultRegistryPath : null);

  let loadedRegistry = null;
  if (resolvedRegistryPath && existsSync(resolvedRegistryPath)) {
    try {
      loadedRegistry = JSON.parse(readFileSync(resolvedRegistryPath, 'utf8'));
    } catch (error) {
      violations.push({
        code: 'invalid_screen_registry',
        filePath: normalizeRelativePosix(path.relative(projectRoot, resolvedRegistryPath)),
        message: `Failed to parse screen registry JSON: ${error.message}`,
      });
    }
  } else if (registryPath) {
    violations.push({
      code: 'missing_screen_registry',
      filePath: normalizeRelativePosix(path.relative(projectRoot, registryPath)),
      message: `Configured screen registry does not exist: ${registryPath}`,
    });
  }

  if (options.checkStitchHygiene) {
    const run = options.run ?? defaultRun;
    const env = options.env ?? process.env;
    const hygieneNodesPath = path.resolve(options.cwd ?? process.cwd(), options.checkStitchHygiene);
    let nodesData;
    try {
      nodesData = extractNodesArray(JSON.parse(readFileSync(hygieneNodesPath, 'utf8')));
    } catch (error) {
      return {
        ok: false,
        exitCode: 2,
        status: 'input_error',
        mode: 'stitch_hygiene',
        violations: [{ code: 'invalid_nodes_json', message: `Failed to load nodes JSON: ${error.message}` }],
        warnings: [],
        summary: { violations: 1, warnings: 0 },
      };
    }

    const futureIdSet = new Set();
    try {
      for (const id of parseFutureNodesInput(options.futureNodes, options.cwd ?? process.cwd())) {
        futureIdSet.add(id);
      }
    } catch (error) {
      return {
        ok: false,
        exitCode: 2,
        status: 'input_error',
        mode: 'stitch_hygiene',
        violations: [{ code: 'invalid_future_nodes', message: `Failed to parse --future-nodes: ${error.message}` }],
        warnings: [],
        summary: { violations: 1, warnings: 0 },
      };
    }

    if (options.stitchProject !== undefined && options.stitchProject !== null && !isValidStitchId(options.stitchProject)) {
      return {
        ok: false,
        exitCode: 2,
        status: 'input_error',
        mode: 'stitch_hygiene',
        violations: [{ code: 'invalid_stitch_project', message: `Invalid --stitch-project ID: "${options.stitchProject}".` }],
        warnings: [],
        summary: { violations: 1, warnings: 0 },
      };
    }

    if (options.openIssuesFromGitHub) {
      const repo = resolveRepository(projectRoot, run, { env });
      if (!repo) {
        return {
          ok: false,
          exitCode: 2,
          status: 'input_error',
          mode: 'stitch_hygiene',
          violations: [{ code: 'open_issues_fetch_failed', message: `Could not resolve GitHub origin repository from ${projectRoot}.` }],
          warnings: [],
          summary: { violations: 1, warnings: 0 },
        };
      }
      try {
        const openIssues = fetchOpenIssues({ cwd: projectRoot, repository: repo.fullName, run });
        const { nodeIds } = collectIssueStitchNodeIds(openIssues, {
          projectId: options.stitchProject ?? null,
        });
        for (const id of nodeIds) futureIdSet.add(id);
      } catch (error) {
        return {
          ok: false,
          exitCode: 2,
          status: 'input_error',
          mode: 'stitch_hygiene',
          violations: [{ code: 'open_issues_fetch_failed', message: `Failed to fetch open GitHub issues: ${error.message}` }],
          warnings: [],
          summary: { violations: 1, warnings: 0 },
        };
      }
    }

    const hygiene = auditStitchHygiene({
      nodes: nodesData,
      registry: loadedRegistry,
      futureNodeIds: [...futureIdSet].sort(),
    });
    const allViolations = [...violations, ...hygiene.violations];
    const allWarnings = [...warnings, ...hygiene.warnings];
    const byCode = {};
    for (const v of allViolations) byCode[v.code] = (byCode[v.code] ?? 0) + 1;
    const ok = allViolations.length === 0;
    return {
      ok,
      exitCode: ok ? 0 : 1,
      status: ok ? 'passed' : 'failed',
      mode: 'stitch_hygiene',
      violations: allViolations,
      warnings: allWarnings,
      summary: {
        ...hygiene.summary,
        violations: allViolations.length,
        warnings: allWarnings.length,
        byCode,
      },
    };
  }

  const strict = options.strict !== undefined ? Boolean(options.strict) : Boolean(fileConfig.strict);
  const scanDirsList = mergeList(options.scanDirs, fileConfig.scanDirs);
  const allowHexFiles = mergeList(options.allowHexFiles, fileConfig.allowHexFiles);
  const checkHex = options.checkHex !== undefined
    ? Boolean(options.checkHex)
    : fileConfig.checkHex !== undefined ? Boolean(fileConfig.checkHex) : allowHexFiles.length > 0 || strict;

  const sourceFiles = [];
  const seenAbs = new Set();
  for (const rel of scanDirsList) {
    for (const f of collectFilesRecursive(path.resolve(projectRoot, rel), projectRoot)) {
      if (!seenAbs.has(f.absPath)) { seenAbs.add(f.absPath); sourceFiles.push(f); }
    }
  }

  const designTokensChecked = checkDesignMdParity({
    projectRoot,
    designMdPath: mergePath(options.designMd, fileConfig.designMd),
    tokenFilesList: mergeList(options.tokenFiles, fileConfig.tokenFiles),
    violations,
  });

  checkForbiddenColorsAndTerms({
    sourceFiles,
    forbiddenColors: mergeList(options.forbiddenColors, fileConfig.forbiddenColors).map((c) => normalizeHexColor(c) ?? c.toUpperCase()),
    forbiddenTerms: mergeList(options.forbiddenTerms, fileConfig.forbiddenTerms),
    violations,
  });

  const registeredFontFamilies = checkFontParity({
    projectRoot,
    fontManifestPath: mergePath(options.fontManifest, fileConfig.fontManifest),
    fontAssetsDir: mergePath(options.fontAssetsDir, fileConfig.fontAssetsDir),
    cssFontFiles: mergeList(options.cssFontFiles, fileConfig.cssFontFiles),
    requiredWeightsByFamily: options.requiredWeightsByFamily ?? fileConfig.requiredWeightsByFamily ?? {},
    ignoreDefaultFonts: new Set(mergeList(options.ignoreDefaultFonts, fileConfig.ignoreDefaultFonts).map((f) => f.toLowerCase())),
    defaultFontFamily: options.defaultFontFamily ?? fileConfig.defaultFontFamily ?? null,
    sourceFiles,
    violations,
  });

  let rawHexCount = 0;
  if (checkHex && sourceFiles.length > 0) {
    const rawScan = scanRawHexColors(sourceFiles, allowHexFiles);
    rawHexCount = rawScan.findings.length;
    for (const f of rawScan.findings) {
      const item = {
        code: 'raw_hex_color',
        filePath: f.filePath,
        line: f.line,
        hex: f.hex,
        raw: f.raw,
        message: `Raw hex color ${f.raw} (${f.hex}) found outside allowlisted token files in ${f.filePath}:${f.line}.`,
      };
      if (strict) violations.push(item);
      else warnings.push(item);
    }
  }

  const { registryValid, contractsChecked } = checkRegistryAndContracts({
    projectRoot,
    loadedRegistry,
    resolvedRegistryPath,
    contractsDir: mergePath(options.contractsDir, fileConfig.contractsDir),
    violations,
  });

  const byCode = {};
  for (const v of violations) byCode[v.code] = (byCode[v.code] ?? 0) + 1;
  const ok = violations.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    status: ok ? 'passed' : 'failed',
    mode: 'parity',
    configPath,
    violations,
    warnings,
    summary: {
      sourceFilesScanned: sourceFiles.length,
      designTokensChecked,
      registeredFontFamilies,
      rawHexCount,
      registryValid,
      contractsChecked,
      violations: violations.length,
      warnings: warnings.length,
      byCode,
    },
  };
}

function usage() {
  return (
    'Usage:\n' +
    '  design-token-parity.mjs [--project <dir>] [--design-md <file>] [--token-files <csv>]\n' +
    '    [--scan-dirs <csv>] [--allow-hex-files <csv>] [--font-manifest <file>]\n' +
    '    [--registry <file>] [--contracts-dir <dir>] [--forbidden-colors <csv>]\n' +
    '    [--forbidden-terms <csv>] [--check-stitch-hygiene <nodes-json>]\n' +
    '    [--future-nodes <json-or-csv>] [--open-issues-from-github] [--stitch-project <id>]\n' +
    '    [--strict] [--json]\n'
  );
}

export function runCli(
  argv,
  { cwd = process.cwd(), run = defaultRun, env = process.env, stdout = process.stdout, stderr = process.stderr } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        project: { type: 'string', default: '.' },
        'design-md': { type: 'string' },
        'token-files': { type: 'string' },
        'scan-dirs': { type: 'string' },
        'allow-hex-files': { type: 'string' },
        'font-manifest': { type: 'string' },
        registry: { type: 'string' },
        'contracts-dir': { type: 'string' },
        'forbidden-colors': { type: 'string' },
        'forbidden-terms': { type: 'string' },
        'check-stitch-hygiene': { type: 'string' },
        'future-nodes': { type: 'string' },
        'open-issues-from-github': { type: 'boolean', default: false },
        'stitch-project': { type: 'string' },
        strict: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }
  if (values.help) { stdout.write(usage()); return 0; }

  const projectRoot = path.isAbsolute(values.project) ? values.project : path.resolve(cwd, values.project);
  const result = runDesignTokenParity({
    projectRoot,
    cwd,
    run,
    env,
    designMd: values['design-md'],
    tokenFiles: values['token-files'],
    scanDirs: values['scan-dirs'],
    allowHexFiles: values['allow-hex-files'],
    fontManifest: values['font-manifest'],
    registry: values.registry,
    contractsDir: values['contracts-dir'],
    forbiddenColors: values['forbidden-colors'],
    forbiddenTerms: values['forbidden-terms'],
    checkStitchHygiene: values['check-stitch-hygiene'],
    futureNodes: values['future-nodes'],
    openIssuesFromGitHub: values['open-issues-from-github'],
    stitchProject: values['stitch-project'],
    strict: values.strict || undefined,
  });

  if (values.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    stdout.write(`design-token-parity (${result.mode ?? 'parity'}): ${result.ok ? 'PASS' : 'FAIL'} (${result.violations.length} violation(s), ${result.warnings.length} warning(s))\n`);
    for (const v of result.violations) stdout.write(`  [ERROR ${v.code}] ${v.message}\n`);
    for (const w of result.warnings) stdout.write(`  [WARN  ${w.code}] ${w.message}\n`);
  }
  return result.exitCode;
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
