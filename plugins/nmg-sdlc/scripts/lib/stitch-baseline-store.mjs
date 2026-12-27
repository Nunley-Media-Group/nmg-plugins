import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import path from 'node:path';
import {
  AUTH_ERROR_CODES,
  probeStitchCli,
  runStitchJson,
} from './stitch-fetch.mjs';
import {
  isBaselinePath,
  isValidStitchId,
  normalizeRelativePosix,
  resolveSafeScratchPath,
  validateBaselineSlotPath,
} from './stitch-parser.mjs';

export const BASELINE_DIR = '.baselines';
export const MANIFEST_PATH = '.baselines/manifest.json';
export const CLEARED_MARKER = '<!-- cleared -->';
export const DEFAULT_MAX_SLOTS = 2;
const MANIFEST_SCHEMA_VERSION = 1;
const MAX_INLINE_CONTENT_BYTES = 16 * 1024;

export class StitchBaselineError extends Error {
  constructor(reasonCode, message, details = {}) {
    super(message);
    this.name = 'StitchBaselineError';
    this.reasonCode = reasonCode;
    this.details = details;
  }
}

/**
 * Validate and normalize a Stitch screen source URI before nesting it under `.baselines/`.
 */
export function validateBaselineSourceUri(sourceUri) {
  const raw = String(sourceUri ?? '');
  if (!raw || raw.includes('\0')) {
    throw new StitchBaselineError('invalid_source_uri', `Invalid sourceUri: "${raw}"`);
  }
  const normalized = normalizeRelativePosix(raw);
  if (!normalized || path.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must be a safe relative path: "${raw}"`);
  }
  if (normalized.split('/').includes('..')) {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must be a safe relative path: "${raw}"`);
  }
  const collapsed = path.posix.normalize(normalized);
  if (!collapsed || collapsed === '.' || collapsed.startsWith('..')) {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must be a safe relative path: "${raw}"`);
  }
  try {
    const root = '/__baseline_root__';
    const resolved = resolveSafeScratchPath(root, collapsed);
    if (resolved === path.resolve(root)) {
      throw new Error('empty relative path');
    }
  } catch {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must be a safe relative path: "${raw}"`);
  }
  if (isBaselinePath(collapsed)) {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must not already live under ${BASELINE_DIR}/: "${raw}"`);
  }
  if (collapsed.toLowerCase() === 'manifest.json') {
    throw new StitchBaselineError('invalid_source_uri', `sourceUri must not collide with ${MANIFEST_PATH}.`);
  }
  return collapsed;
}

/**
 * Validate that a baseline slot path from a manifest stays strictly inside `.baselines/` and is not `manifest.json`.
 */
export function requireValidBaselineSlotPath(slotPath) {
  const valid = validateBaselineSlotPath(slotPath);
  if (!valid) {
    throw new StitchBaselineError('invalid_slot_path', `Baseline slotPath must stay inside ${BASELINE_DIR}/ (not ${MANIFEST_PATH}): "${slotPath}"`);
  }
  return valid;
}

/**
 * Map a 1-based slot index to a bounded off-canvas path under `.baselines/`.
 */
export function buildSlotPath(sourceUri, slotIndex = 1) {
  const norm = validateBaselineSourceUri(sourceUri);
  if (!Number.isSafeInteger(slotIndex) || slotIndex < 1) {
    throw new StitchBaselineError('invalid_slot_index', `slotIndex must be a positive integer (got ${slotIndex}).`);
  }
  return slotIndex === 1 ? `${BASELINE_DIR}/${norm}` : `${BASELINE_DIR}/slot-${slotIndex}/${norm}`;
}

function emptyManifest() {
  return { schemaVersion: MANIFEST_SCHEMA_VERSION, entries: [] };
}

function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StitchBaselineError('manifest_corrupt', `${MANIFEST_PATH} must be a JSON object.`);
  }
  const entries = Array.isArray(raw.entries) ? raw.entries.filter((e) => e && typeof e === 'object') : [];
  return { schemaVersion: MANIFEST_SCHEMA_VERSION, entries };
}

/**
 * Allocate a bounded off-canvas slot for `(ownerIssue, nodeId, sourceUri)`.
 * Reuses an existing active entry for the exact tuple, otherwise reuses a cleared or free slot up to `maxSlots`.
 */
export function allocateBaselineSlot(
  entries = [],
  { ownerIssue, nodeId, sourceUri, maxSlots = DEFAULT_MAX_SLOTS } = {},
) {
  const normUri = validateBaselineSourceUri(sourceUri);
  const safeMaxSlots = Number.isSafeInteger(maxSlots) && maxSlots >= 1 ? maxSlots : DEFAULT_MAX_SLOTS;
  const list = Array.isArray(entries) ? entries : [];

  const exactActive = list.find(
    (entry) =>
      entry &&
      entry.status !== 'cleared' &&
      Number(entry.issueNumber) === Number(ownerIssue) &&
      String(entry.nodeId ?? '') === String(nodeId ?? '') &&
      normalizeRelativePosix(entry.sourceUri) === normUri,
  );
  if (exactActive) {
    return {
      slotPath: requireValidBaselineSlotPath(exactActive.slotPath),
      reused: true,
      slotExists: true,
      existingEntry: exactActive,
    };
  }

  for (let slotIndex = 1; slotIndex <= safeMaxSlots; slotIndex += 1) {
    const candidate = buildSlotPath(normUri, slotIndex);
    const occupant = list.find((entry) => normalizeRelativePosix(entry?.slotPath) === candidate);
    if (!occupant) {
      return { slotPath: candidate, reused: false, slotExists: false, existingEntry: null };
    }
    if (occupant.status === 'cleared') {
      return { slotPath: candidate, reused: false, slotExists: true, existingEntry: occupant };
    }
  }

  throw new StitchBaselineError(
    'baseline_slots_exhausted',
    `All ${safeMaxSlots} bounded off-canvas baseline slots for "${normUri}" are occupied by active open issues. Deliver or clear an existing baseline issue before modifying this screen again.`,
    { sourceUri: normUri, maxSlots: safeMaxSlots },
  );
}

export function throwIfAuth(res) {
  if (res && !res.ok && AUTH_ERROR_CODES.has(res.code)) {
    throw new StitchBaselineError('unauthenticated', res.message, { code: res.code });
  }
}

export function requireValidStitchProject(stitchProject) {
  const id = String(stitchProject ?? '').trim();
  if (!isValidStitchId(id)) {
    throw new StitchBaselineError('invalid_argument', `Invalid --stitch-project ID: "${id}"`);
  }
  return id;
}

export function requireValidNodeId(nodeId) {
  const id = String(nodeId ?? '').trim();
  if (!isValidStitchId(id)) {
    throw new StitchBaselineError('invalid_argument', `Invalid --node ID: "${id}"`);
  }
  return id;
}

export function requireProbe(projectRoot, { run, env, platform, hasBinary, timeoutMs }) {
  const status = probeStitchCli({ run, env, platform, cwd: projectRoot, hasBinary, timeoutMs });
  if (!status.available) {
    throw new StitchBaselineError(status.status, status.remediation || `Stitch CLI is ${status.status}.`, {
      reason: status.reason,
    });
  }
  return status;
}

export function readStitchFile(stitchProject, filePath, { allowMissing = false } = {}, ctx) {
  const args = ['get', 'file', filePath, '--project', stitchProject];
  if (allowMissing) args.push('--allow-missing');
  args.push('--json');
  const res = runStitchJson(args, ctx);
  throwIfAuth(res);
  if (!res.ok) {
    throw new StitchBaselineError(
      'stitch_read_failed',
      `Failed to read "${filePath}" from Stitch project ${stitchProject}: ${res.message}`,
      { code: res.code, path: filePath },
    );
  }
  const missing = res.data?.missing === true;
  return {
    missing,
    content: missing ? null : typeof res.data?.content === 'string' ? res.data.content : null,
    etag: missing ? null : res.data?.etag ?? null,
  };
}

function saveStitchFile(stitchProject, filePath, content, { etag = null, tmpdir = osTmpdir } = {}, ctx) {
  const text = String(content ?? '');
  const useTempFile = Buffer.byteLength(text, 'utf8') > MAX_INLINE_CONTENT_BYTES;
  let tempDir = null;
  try {
    const args = ['save', 'file', filePath, '--project', stitchProject];
    if (useTempFile) {
      tempDir = mkdtempSync(path.join(tmpdir(), 'nmg-sdlc-baseline-'));
      const tempFile = path.join(tempDir, 'payload.txt');
      writeFileSync(tempFile, text, 'utf8');
      args.push('--file', tempFile);
    } else {
      args.push('--content', text);
    }
    if (etag) args.push('--etag', String(etag));
    args.push('--json');
    const res = runStitchJson(args, ctx);
    throwIfAuth(res);
    return res;
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

export function saveSlotContentWithRetry(stitchProject, slotPath, content, ctx) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = readStitchFile(stitchProject, slotPath, { allowMissing: true }, ctx);
    const saved = saveStitchFile(
      stitchProject,
      slotPath,
      content,
      { etag: current.missing ? null : current.etag, tmpdir: ctx.tmpdir },
      ctx,
    );
    if (saved.ok) return saved.data ?? {};
    if (saved.code === 'ETAG_CONFLICT') {
      if (attempt === 0) continue;
      throw new StitchBaselineError('etag_conflict', `Repeated ETag conflict saving "${slotPath}".`, { slotPath });
    }
    throw new StitchBaselineError(
      'stitch_save_failed',
      `Failed to save baseline slot "${slotPath}" in project ${stitchProject}: ${saved.message}`,
      { code: saved.code, slotPath },
    );
  }
}

export function readManifest(stitchProject, ctx) {
  const file = readStitchFile(stitchProject, MANIFEST_PATH, { allowMissing: true }, ctx);
  if (file.missing) {
    return { manifest: emptyManifest(), etag: null, missing: true };
  }
  if (typeof file.content !== 'string' || !file.content.trim()) {
    throw new StitchBaselineError('manifest_corrupt', `${MANIFEST_PATH} exists but is empty or unreadable.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(file.content);
  } catch (error) {
    throw new StitchBaselineError('manifest_corrupt', `Failed to parse ${MANIFEST_PATH}: ${error.message}`);
  }
  return { manifest: normalizeManifest(parsed), etag: file.etag, missing: false };
}

export function saveManifestWithRetry(stitchProject, mutateFn, ctx) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = readManifest(stitchProject, ctx);
    const nextManifest = normalizeManifest(mutateFn(current.manifest));
    const saved = saveStitchFile(
      stitchProject,
      MANIFEST_PATH,
      `${JSON.stringify(nextManifest, null, 2)}\n`,
      { etag: current.missing ? null : current.etag, tmpdir: ctx.tmpdir },
      ctx,
    );
    if (saved.ok) return nextManifest;
    if (saved.code === 'ETAG_CONFLICT') {
      if (attempt === 0) continue;
      throw new StitchBaselineError('etag_conflict', `Repeated ETag conflict saving ${MANIFEST_PATH}.`);
    }
    throw new StitchBaselineError(
      'stitch_save_failed',
      `Failed to save ${MANIFEST_PATH} in project ${stitchProject}: ${saved.message}`,
      { code: saved.code },
    );
  }
}

export function upsertManifestEntry(manifest, entry) {
  const slotPath = normalizeRelativePosix(entry.slotPath);
  const nextEntries = manifest.entries.filter((e) => normalizeRelativePosix(e?.slotPath) !== slotPath);
  nextEntries.push(entry);
  nextEntries.sort((a, b) => normalizeRelativePosix(a.slotPath).localeCompare(normalizeRelativePosix(b.slotPath)));
  return { ...manifest, entries: nextEntries };
}
