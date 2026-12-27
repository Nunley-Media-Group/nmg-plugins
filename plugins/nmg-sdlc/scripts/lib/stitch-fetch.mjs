import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defaultRun } from './github-rest.mjs';
import { defaultHasBinary, normalizePlatform } from './hooks-core.mjs';
import {
  etagsMatch,
  extractRelativeHtmlAssets,
  isBaselinePath,
  isValidStitchId,
  normalizeRelativePosix,
  resolveSafeScratchPath,
  validateBaselineSlotPath,
} from './stitch-parser.mjs';

export const DEFAULT_TIMEOUT_SEC = 30;
const BATCH_GET_CHUNK_SIZE = 10;
const BASELINE_MANIFEST_PATH = '.baselines/manifest.json';
const CLEARED_BASELINE_MARKER = '<!-- cleared -->';
const BASELINE_META_COMMENT_RE = /<!--\s*nmg-stitch-baseline:\s*(\{[^}]*\})\s*-->/i;

export const AUTH_ERROR_CODES = new Set([
  'MISSING_CANVAS_CREDENTIALS',
  'CANVAS_AUTH_REJECTED',
  'AUTH_FAILED',
  'UNAUTHENTICATED',
]);

export class StitchDesignRefError extends Error {
  constructor(reasonCode, message, details = {}) {
    super(message);
    this.name = 'StitchDesignRefError';
    this.reasonCode = reasonCode;
    this.details = details;
  }
}

function safeParseJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function throwIfAuthError(res) {
  if (res && !res.ok && AUTH_ERROR_CODES.has(res.code)) {
    throw new StitchDesignRefError('unauthenticated', res.message, { code: res.code });
  }
}

/**
 * Execute a `stitch ... --json` subprocess with a bounded wall-clock timeout.
 */
export function runStitchJson(args, { run, env, cwd, timeoutMs }) {
  const res = run('stitch', args, { cwd, env, timeout: timeoutMs });
  const timedOut = Boolean(res?.error?.code === 'ETIMEDOUT' || res?.signal === 'SIGTERM');
  if (timedOut) {
    return {
      ok: false,
      timedOut: true,
      code: 'TIMEOUT',
      message: `stitch ${args[0] ?? ''} timed out after ${Math.round(timeoutMs / 1000)}s.`,
      raw: res,
    };
  }

  const parsed = safeParseJson(res?.stdout) ?? safeParseJson(res?.stderr);
  if (parsed && typeof parsed === 'object') {
    if (parsed.success === false || parsed.error) {
      const errCode = String(parsed.error?.code ?? 'STITCH_ERROR');
      const errMsg = String(parsed.error?.message ?? res?.stderr ?? `stitch ${args.join(' ')} failed`).trim();
      return {
        ok: false,
        timedOut: false,
        code: errCode,
        message: errMsg,
        remediation: parsed.error?.remediation ?? null,
        data: parsed.data ?? null,
      };
    }
    if (res?.status === 0) {
      return {
        ok: true,
        timedOut: false,
        data: parsed.data !== undefined ? parsed.data : parsed,
      };
    }
  }

  const stderrText = String(res?.stderr || res?.error?.message || '').trim();
  if (res?.error?.code === 'ENOENT') {
    return {
      ok: false,
      timedOut: false,
      code: 'MISSING_BINARY',
      message: 'stitch CLI binary not found on PATH.',
    };
  }
  return {
    ok: false,
    timedOut: false,
    code: 'STITCH_CLI_ERROR',
    message: stderrText || `stitch ${args[0] ?? ''} exited with status ${res?.status ?? 'unknown'}.`,
  };
}

/**
 * Probe stitch CLI availability and authentication state via `stitch status --json`.
 */
export function probeStitchCli({
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  cwd = process.cwd(),
  hasBinary = defaultHasBinary,
  timeoutMs = DEFAULT_TIMEOUT_SEC * 1000,
} = {}) {
  const normPlatform = normalizePlatform(platform);
  if (!hasBinary('stitch', { run, platform: normPlatform, env })) {
    return {
      available: false,
      status: 'unavailable',
      reason: 'missing_binary',
      remediation:
        'Install the Stitch CLI and run `stitch login` to enable live Stitch Canvas design verification.',
    };
  }

  const probe = runStitchJson(['status', '--json'], { run, env, cwd, timeoutMs });
  if (!probe.ok) {
    if (probe.code === 'MISSING_BINARY') {
      return {
        available: false,
        status: 'unavailable',
        reason: 'missing_binary',
        remediation:
          'Install the Stitch CLI and run `stitch login` to enable live Stitch Canvas design verification.',
      };
    }
    if (AUTH_ERROR_CODES.has(probe.code)) {
      return {
        available: false,
        status: 'unauthenticated',
        reason: probe.code.toLowerCase(),
        remediation: probe.remediation || 'Run `stitch login` on this host to verify against live Stitch mockups.',
      };
    }
    return {
      available: false,
      status: 'unavailable',
      reason: probe.timedOut ? 'status_timeout' : 'status_failed',
      message: probe.message,
      remediation:
        'Verify Stitch CLI connectivity (`stitch status --json`) or rely on local DESIGN.md fallback.',
    };
  }

  const data = probe.data ?? {};
  if (data.authenticated !== true) {
    return {
      available: false,
      status: 'unauthenticated',
      reason: 'not_authenticated',
      remediation: 'Run `stitch login` on this host to enable live Stitch Canvas design verification.',
    };
  }

  return {
    available: true,
    status: 'authenticated',
    user: data.user ?? null,
    canvasEnabled: Boolean(data.experiments?.canvas ?? data.canvas?.present),
    canvasPresent: Boolean(data.canvas?.present),
  };
}

function writeScratchTextFile(baseDir, relPath, content) {
  const fullPath = resolveSafeScratchPath(baseDir, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, String(content ?? ''), 'utf8');
  return fullPath;
}

function resolveCanonicalUrl(resource, id, projectId, fallbackUrl, ctx) {
  const args =
    resource === 'project'
      ? ['url', 'project', id, '--json']
      : ['url', resource, id, '--project', projectId, '--json'];
  const res = runStitchJson(args, ctx);
  if (res.ok && typeof res.data?.url === 'string' && res.data.url.trim()) {
    return res.data.url.trim();
  }
  return fallbackUrl;
}

function extractEmbeddedBaselineEtag(htmlContent) {
  const match = BASELINE_META_COMMENT_RE.exec(String(htmlContent ?? ''));
  if (!match) return null;
  const meta = safeParseJson(match[1]);
  return typeof meta?.etag === 'string' ? meta.etag : null;
}

function resolveOffCanvasBaseline({
  node,
  sourceUri,
  pinnedEtag,
  projectId,
  projectOutDir,
  filePathSet,
  getManifest,
  ctx,
}) {
  if (!sourceUri || !pinnedEtag) return null;
  const manifest = getManifest();
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  const matchingEntries = entries.filter(
    (entry) =>
      entry &&
      entry.status !== 'cleared' &&
      normalizeRelativePosix(entry.sourceUri) === sourceUri &&
      (!entry.nodeId || String(entry.nodeId) === String(node.id)) &&
      etagsMatch(entry.etag, pinnedEtag),
  );
  if (Number.isSafeInteger(ctx.issueNumber) && ctx.issueNumber > 0) {
    matchingEntries.sort((a, b) => {
      const aExact = Number(a.issueNumber) === ctx.issueNumber ? 0 : 1;
      const bExact = Number(b.issueNumber) === ctx.issueNumber ? 0 : 1;
      return aExact - bExact;
    });
  }

  const candidates = [];
  const addCandidate = (rel) => {
    const valid = validateBaselineSlotPath(rel);
    if (!valid || candidates.includes(valid)) return;
    candidates.push(valid);
  };
  for (const entry of matchingEntries) addCandidate(entry.slotPath);
  addCandidate(`.baselines/${sourceUri}`);
  addCandidate(`.baselines/slot-2/${sourceUri}`);
  if (Number.isSafeInteger(ctx.issueNumber) && ctx.issueNumber > 0) {
    addCandidate(`.baselines/issue-${ctx.issueNumber}/${sourceUri}`);
  }

  const baselinesRoot = path.join(projectOutDir, '.baselines');
  for (const candidate of candidates) {
    if (filePathSet.size > 0 && !filePathSet.has(candidate)) continue;
    // Skip slots actively owned by a manifest entry for a different `(nodeId, sourceUri, etag)`.
    const conflictingActive = entries.find(
      (entry) =>
        entry &&
        entry.status !== 'cleared' &&
        validateBaselineSlotPath(entry.slotPath) === candidate &&
        (normalizeRelativePosix(entry.sourceUri) !== sourceUri ||
          (entry.nodeId && String(entry.nodeId) !== String(node.id)) ||
          !etagsMatch(entry.etag, pinnedEtag)),
    );
    if (conflictingActive) continue;
    const relInsideBaselines = candidate.slice('.baselines/'.length);
    try {
      resolveSafeScratchPath(baselinesRoot, relInsideBaselines);
    } catch {
      continue;
    }
    const slotRes = runStitchJson(
      ['get', 'file', candidate, '--allow-missing', '--project', projectId, '--json'],
      ctx,
    );
    throwIfAuthError(slotRes);
    if (!slotRes.ok || slotRes.data?.missing === true || typeof slotRes.data?.content !== 'string') {
      continue;
    }
    const content = slotRes.data.content;
    if (!content.trim() || content.trim() === CLEARED_BASELINE_MARKER) continue;

    const manifestMatched = matchingEntries.some(
      (entry) => normalizeRelativePosix(entry.slotPath) === candidate,
    );
    const embeddedEtag = extractEmbeddedBaselineEtag(content);
    const itemEtag = slotRes.data?.etag ?? null;
    if (!manifestMatched && !etagsMatch(embeddedEtag, pinnedEtag) && !etagsMatch(itemEtag, pinnedEtag)) {
      continue;
    }
    const localPath = writeScratchTextFile(projectOutDir, candidate, content);
    return { slotPath: candidate, localPath, etag: pinnedEtag };
  }
  return null;
}

/**
 * Fetch Canvas (DESIGN_V2) DESIGN.md, screen HTML, and sibling assets into scratch storage.
 */
export function fetchCanvasProject(projectRef, projectMeta, projectOutDir, ctx) {
  const projectId = projectRef.projectId;
  const warnings = [];
  const missingNodes = [];

  const nodesRes = runStitchJson(['find', 'nodes', '--project', projectId, '--json'], ctx);
  if (!nodesRes.ok) {
    throwIfAuthError(nodesRes);
    throw new StitchDesignRefError('fetch_error', `Failed to list nodes for Stitch project ${projectId}: ${nodesRes.message}`);
  }
  const allNodes = Array.isArray(nodesRes.data?.items) ? nodesRes.data.items : [];
  const nodesById = new Map(allNodes.map((n) => [String(n.id), n]));

  const filesRes = runStitchJson(['find', 'files', '--project', projectId, '--json'], ctx);
  if (!filesRes.ok) {
    throwIfAuthError(filesRes);
  }
  const allFiles = filesRes.ok && Array.isArray(filesRes.data?.items) ? filesRes.data.items : [];
  const filePathSet = new Set(allFiles.map((f) => normalizeRelativePosix(f.path ?? f.id)));

  const targetNodes = [];
  if (projectRef.nodeIds.length > 0) {
    for (const reqId of projectRef.nodeIds) {
      let node = nodesById.get(reqId);
      if (!node) {
        const singleRes = runStitchJson(['get', 'node', reqId, '--project', projectId, '--json'], ctx);
        throwIfAuthError(singleRes);
        if (singleRes.ok && singleRes.data?.id) node = singleRes.data;
      }
      if (node) {
        targetNodes.push(node);
      } else {
        missingNodes.push(reqId);
        warnings.push(`Requested Stitch node "${reqId}" was not found in project ${projectId}.`);
      }
    }
    if (targetNodes.length === 0 && projectRef.filePaths.length === 0) {
      throw new StitchDesignRefError(
        'fetch_error',
        `None of the requested Stitch nodes (${missingNodes.join(', ')}) were found in project ${projectId}.`,
        { missingNodes },
      );
    }
  } else {
    for (const node of allNodes) {
      if (isBaselinePath(node.sourceUri ?? '')) continue;
      if (node.type === 'screen' || node.sourceType === 'SCREEN') targetNodes.push(node);
    }
  }

  const textFilesToFetch = [];
  const addTextFile = (relPath) => {
    const norm = normalizeRelativePosix(relPath);
    if (norm && !textFilesToFetch.includes(norm)) textFilesToFetch.push(norm);
  };
  if (filePathSet.size === 0 || filePathSet.has('DESIGN.md')) addTextFile('DESIGN.md');
  for (const node of targetNodes) {
    if (node.sourceUri && !/\.(?:png|jpe?g|webp|gif|ico)$/i.test(node.sourceUri)) {
      addTextFile(node.sourceUri);
    }
  }
  for (const fp of projectRef.filePaths) addTextFile(fp);

  const fetchedFiles = new Map();
  for (let i = 0; i < textFilesToFetch.length; i += BATCH_GET_CHUNK_SIZE) {
    const chunk = textFilesToFetch.slice(i, i + BATCH_GET_CHUNK_SIZE);
    const batchRes = runStitchJson(
      ['batch-get', 'file', ...chunk, '--allow-missing', '--project', projectId, '--json'],
      ctx,
    );
    if (!batchRes.ok) {
      throwIfAuthError(batchRes);
      throw new StitchDesignRefError(
        'fetch_error',
        `Failed to fetch Stitch files (${chunk.join(', ')}) from project ${projectId}: ${batchRes.message}`,
      );
    }
    const items = Array.isArray(batchRes.data?.items) ? batchRes.data.items : [];
    for (const item of items) {
      const rel = normalizeRelativePosix(item.path ?? item.id);
      if (!rel || item.missing === true || typeof item.content !== 'string') {
        if (rel && item.missing === true) {
          warnings.push(`Stitch file "${rel}" was reported missing in project ${projectId}.`);
        }
        continue;
      }
      const localPath = writeScratchTextFile(projectOutDir, rel, item.content);
      fetchedFiles.set(rel, { path: rel, localPath, etag: item.etag ?? null, content: item.content });
    }
  }

  const siblingAssets = [];
  const candidateAssets = new Set();
  if (filePathSet.has('tailwind.config.js') && !fetchedFiles.has('tailwind.config.js')) {
    candidateAssets.add('tailwind.config.js');
  }
  for (const [rel, entry] of fetchedFiles.entries()) {
    if (!/\.html?$/i.test(rel)) continue;
    for (const assetRel of extractRelativeHtmlAssets(entry.content, rel)) {
      if (!fetchedFiles.has(assetRel) && (filePathSet.size === 0 || filePathSet.has(assetRel))) {
        candidateAssets.add(assetRel);
      }
    }
  }

  for (const assetRel of candidateAssets) {
    let destPath;
    try {
      destPath = resolveSafeScratchPath(projectOutDir, assetRel);
    } catch {
      continue;
    }
    mkdirSync(path.dirname(destPath), { recursive: true });
    const assetRes = runStitchJson(
      ['get', 'file', assetRel, '--out', destPath, '--project', projectId, '--json'],
      ctx,
    );
    if (assetRes.ok) {
      siblingAssets.push({ path: assetRel, localPath: destPath });
    } else {
      throwIfAuthError(assetRes);
      warnings.push(`Could not fetch sibling asset "${assetRel}" (${assetRes.code}): ${assetRes.message}`);
    }
  }

  const projectUrl = resolveCanonicalUrl(
    'project',
    projectId,
    projectId,
    `https://stitch.google.com/projects/${projectId}`,
    ctx,
  );
  let manifestLoaded = false;
  let manifestCache = null;
  const getManifest = () => {
    if (manifestLoaded) return manifestCache;
    manifestLoaded = true;
    if (filePathSet.size > 0 && !filePathSet.has(BASELINE_MANIFEST_PATH)) {
      manifestCache = null;
      return manifestCache;
    }
    const manRes = runStitchJson(
      ['get', 'file', BASELINE_MANIFEST_PATH, '--allow-missing', '--project', projectId, '--json'],
      ctx,
    );
    throwIfAuthError(manRes);
    if (manRes.ok && manRes.data?.missing !== true && typeof manRes.data?.content === 'string') {
      manifestCache = safeParseJson(manRes.data.content);
    }
    return manifestCache;
  };

  const screens = targetNodes.map((node) => {
    const sourceUri = node.sourceUri ? normalizeRelativePosix(node.sourceUri) : null;
    const fetched = sourceUri ? fetchedFiles.get(sourceUri) : null;
    if (sourceUri && !fetched && !/\.(?:png|jpe?g|webp|gif|ico)$/i.test(sourceUri)) {
      warnings.push(`Screen HTML "${sourceUri}" for node "${node.id}" was not fetched.`);
    }
    const nodeUrl = resolveCanonicalUrl(
      'node',
      String(node.id),
      projectId,
      `https://stitch.google.com/projects/${projectId}?node-id=${node.id}`,
      ctx,
    );

    const nodeId = String(node.id);
    const liveEtag = fetched?.etag ?? node.etag ?? null;
    const pinnedEtag =
      projectRef.nodeEtags?.[nodeId] ?? (sourceUri ? projectRef.fileEtags?.[sourceUri] : null) ?? null;
    let divergedByFutureIssue = false;
    let baselineSource = 'live';
    let baselineSlotPath = null;
    let htmlPath = fetched?.localPath ?? null;
    let effectiveEtag = liveEtag;

    if (pinnedEtag && liveEtag && !etagsMatch(liveEtag, pinnedEtag)) {
      divergedByFutureIssue = true;
      const baseline = resolveOffCanvasBaseline({
        node,
        sourceUri,
        pinnedEtag,
        projectId,
        projectOutDir,
        filePathSet,
        getManifest,
        ctx,
      });
      if (baseline) {
        baselineSource = 'off_canvas_baseline';
        baselineSlotPath = baseline.slotPath;
        htmlPath = baseline.localPath;
        effectiveEtag = pinnedEtag;
      } else {
        warnings.push(
          `Screen "${nodeId}" (${sourceUri ?? 'unknown'}) live ETag ${liveEtag} differs from pinned ETag ${pinnedEtag}, and no matching off-canvas baseline was found.`,
        );
      }
    }

    return {
      id: nodeId,
      title: node.title ?? node.label ?? nodeId,
      type: node.type ?? 'screen',
      sourceUri,
      url: nodeUrl,
      width: node.width ?? null,
      height: node.height ?? null,
      deviceType: node.deviceType ?? null,
      htmlPath,
      ...(baselineSource === 'off_canvas_baseline' ? { liveHtmlPath: fetched?.localPath ?? null } : {}),
      imagePath: null,
      etag: effectiveEtag,
      baselineSource,
      liveEtag,
      pinnedEtag,
      divergedByFutureIssue,
      baselineSlotPath,
    };
  });

  const designMdEntry = fetchedFiles.get('DESIGN.md') ?? null;
  return {
    projectId,
    projectType: projectMeta.projectType ?? 'DESIGN_V2',
    title: projectMeta.title ?? projectId,
    projectUrl,
    designMdPath: designMdEntry?.localPath ?? null,
    designMdEtag: designMdEntry?.etag ?? null,
    screens,
    assets: siblingAssets,
    missingNodes,
    warnings,
  };
}

/**
 * Fetch classic (non-Canvas) screen HTML + PNG screenshots into scratch storage.
 */
export function fetchClassicProject(projectRef, projectMeta, projectOutDir, ctx) {
  const projectId = projectRef.projectId;
  const warnings = [];
  const missingNodes = [];

  const screensRes = runStitchJson(['find', 'screens', '--project', projectId, '--json'], ctx);
  if (!screensRes.ok) {
    throwIfAuthError(screensRes);
    throw new StitchDesignRefError(
      'fetch_error',
      `Failed to list screens for classic Stitch project ${projectId}: ${screensRes.message}`,
    );
  }
  const allScreens = Array.isArray(screensRes.data?.items) ? screensRes.data.items : [];
  const screensById = new Map(allScreens.map((s) => [String(s.id), s]));

  const targetScreens = [];
  if (projectRef.nodeIds.length > 0) {
    for (const reqId of projectRef.nodeIds) {
      let screen = screensById.get(reqId);
      if (!screen) {
        const singleRes = runStitchJson(['get', 'screen', reqId, '--project', projectId, '--json'], ctx);
        throwIfAuthError(singleRes);
        if (singleRes.ok && singleRes.data?.id) screen = singleRes.data;
      }
      if (screen) {
        targetScreens.push(screen);
      } else {
        missingNodes.push(reqId);
        warnings.push(`Requested classic Stitch screen "${reqId}" was not found in project ${projectId}.`);
      }
    }
    if (targetScreens.length === 0) {
      throw new StitchDesignRefError(
        'fetch_error',
        `None of the requested Stitch screens (${missingNodes.join(', ')}) were found in project ${projectId}.`,
        { missingNodes },
      );
    }
  } else {
    targetScreens.push(...allScreens);
  }

  const projectUrl = resolveCanonicalUrl(
    'project',
    projectId,
    projectId,
    `https://stitch.google.com/projects/${projectId}`,
    ctx,
  );
  const screensBaseDir = path.join(projectOutDir, 'screens');
  mkdirSync(screensBaseDir, { recursive: true });

  const screens = [];
  let downloadedCount = 0;
  for (const screen of targetScreens) {
    const screenId = String(screen.id);
    if (!isValidStitchId(screenId)) {
      warnings.push(`Skipped classic Stitch screen with unsafe ID "${screenId}".`);
      continue;
    }
    const screenOutDir = resolveSafeScratchPath(screensBaseDir, screenId);
    mkdirSync(screenOutDir, { recursive: true });
    const dlRes = runStitchJson(
      ['download', 'screen', screenId, '--project', projectId, '--html', '--image', '--output', screenOutDir, '--json'],
      ctx,
    );
    if (!dlRes.ok) {
      throwIfAuthError(dlRes);
      warnings.push(`Failed to download screen "${screenId}": ${dlRes.message}`);
    } else {
      downloadedCount += 1;
    }
    const screenUrl = resolveCanonicalUrl(
      'screen',
      screenId,
      projectId,
      `https://stitch.google.com/projects/${projectId}/screens/${screenId}`,
      ctx,
    );
    screens.push({
      id: screenId,
      title: screen.title ?? screenId,
      type: 'screen',
      sourceUri: null,
      url: screenUrl,
      width: screen.width ?? null,
      height: screen.height ?? null,
      deviceType: screen.deviceType ?? null,
      htmlPath: dlRes.ok ? dlRes.data?.htmlPath ?? null : null,
      imagePath: dlRes.ok ? dlRes.data?.imagePath ?? dlRes.data?.screenshotPath ?? null : null,
      etag: null,
      baselineSource: 'live',
      liveEtag: null,
      pinnedEtag: null,
      divergedByFutureIssue: false,
      baselineSlotPath: null,
    });
  }

  if (targetScreens.length > 0 && downloadedCount === 0) {
    throw new StitchDesignRefError(
      'fetch_error',
      `Failed to download any classic Stitch screens for project ${projectId}: ${warnings.join('; ')}`,
    );
  }

  return {
    projectId,
    projectType: projectMeta.projectType ?? 'CLASSIC',
    title: projectMeta.title ?? projectId,
    projectUrl,
    designMdPath: null,
    designMdEtag: null,
    screens,
    assets: [],
    missingNodes,
    warnings,
  };
}
