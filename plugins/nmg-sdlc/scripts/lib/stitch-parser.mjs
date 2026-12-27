import path from 'node:path';

const DESIGN_REF_HEADING_RE = /^##\s+Design\s+Reference\s*$/im;
const NEXT_H2_RE = /\n##\s+/;
export const VALID_STITCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STITCH_URL_RE =
  /https?:\/\/stitch\.google\.com\/projects\/([A-Za-z0-9][A-Za-z0-9_-]*)(?:\/screens\/([A-Za-z0-9][A-Za-z0-9_-]*))?([^)\s>"'`\]]*)/gi;
const PROJECT_ID_FIELD_RE =
  /(?:^|\n)\s*(?:[-*+]\s*)?(?:\*\*)?(?:stitch\s+)?project(?:\s+id|Id)?(?:\*\*)?\s*[:=]\s*`?([A-Za-z0-9][A-Za-z0-9_-]*)`?(?:\s|$)/gi;
const DESIGN_MD_FIELD_RE =
  /(?:^|\n)\s*(?:[-*+]\s*)?(?:\*\*)?DESIGN\.md(?:\*\*)?\s*[:=]\s*([^\n]+)/i;
const NODE_ID_TOKEN_RE = /\b(node_[A-Za-z0-9_-]+|screen_[A-Za-z0-9_-]+)\b/g;
const HTML_PATH_TOKEN_RE = /`((?:screens|docs)\/[A-Za-z0-9_./-]+\.(?:html?|md))`/gi;
const HTML_ATTR_REF_RE = /\b(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
const TABLE_SEPARATOR_CELL_RE = /^:?-{3,}:?$/;
const NODE_ID_HEADER_RE = /\b(?:node|screen)\b/i;
const ETAG_HEADER_RE = /\b(?:etag|revision)\b/i;
const NODE_ID_LINE_TEST_RE = /\b(?:node_[A-Za-z0-9_-]+|screen_[A-Za-z0-9_-]+)\b/;
const STITCH_URL_LINE_TEST_RE = /https?:\/\/stitch\.google\.com\/projects\/[A-Za-z0-9][A-Za-z0-9_-]*/i;
const HTML_PATH_LINE_TEST_RE = /`(?:screens|docs)\/[A-Za-z0-9_./-]+\.(?:html?|md)`/i;
const ETAG_LINE_RE =
  /^\s*(?:[-*+]\s*)?(?:\*\*)?(?:revision\s*\/\s*)?etag(?:\*\*)?\s*[:=]\s*`?([^`\n]+?)`?(?:\s*$)/i;
const INLINE_ETAG_RE = /(?:\*\*)?\b(?:revision\s*\/\s*)?etag\b(?:\*\*)?\s*[:=]\s*`?([^\s`,);]+)`?/i;
const BASELINE_PATH_RE = /^\.baselines(?:\/|$)/i;
const EMPTY_ETAG_RE = /^(?:n\/a|none|null|tbd|-+|—|–)$/i;

/**
 * Return true when a normalized project-relative path lives under Stitch's off-canvas `.baselines/` namespace.
 */
export function isBaselinePath(filePath) {
  const norm = normalizeRelativePosix(filePath);
  if (!norm) return false;
  const collapsed = path.posix.normalize(norm);
  if (collapsed === '.' || collapsed.startsWith('..')) return false;
  return BASELINE_PATH_RE.test(collapsed);
}

/**
 * Validate that a baseline slot path stays strictly inside `.baselines/` and is not `.baselines/manifest.json`.
 */
export function validateBaselineSlotPath(slotPath) {
  const raw = String(slotPath ?? '');
  if (!raw || raw.includes('\0')) return null;
  const norm = normalizeRelativePosix(raw);
  if (!norm || path.isAbsolute(norm) || /^[A-Za-z]:\//.test(norm)) return null;
  if (norm.split('/').includes('..')) return null;
  const collapsed = path.posix.normalize(norm);
  if (!collapsed.startsWith('.baselines/') || collapsed === '.baselines/') return null;
  if (collapsed.toLowerCase() === '.baselines/manifest.json') return null;
  return collapsed;
}

/**
 * Normalize an ETag token (stripping surrounding backticks/whitespace), or return null if empty/placeholder.
 */
export function normalizeEtag(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^`+|`+$/g, '').trim();
  if (!cleaned || EMPTY_ETAG_RE.test(cleaned)) return null;
  return cleaned;
}

/**
 * Compare two ETag values ignoring optional matching double-quotes.
 */
export function etagsMatch(a, b) {
  const stripQuotes = (val) => {
    const norm = normalizeEtag(val);
    if (!norm) return null;
    const unwrapped = norm.replace(/^"(.*)"$/, '$1').trim();
    return unwrapped || null;
  };
  const left = stripQuotes(a);
  const right = stripQuotes(b);
  return Boolean(left && right && left === right);
}

/**
 * Validate that a Stitch project, node, or screen ID matches the safe identifier allowlist.
 */
export function isValidStitchId(value) {
  return VALID_STITCH_ID_RE.test(String(value ?? '').trim());
}

/**
 * Normalize a relative path to POSIX separators without leading `./`.
 */
export function normalizeRelativePosix(value) {
  return String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

/**
 * Resolve a project-relative artifact path safely inside baseDir, rejecting traversal.
 */
export function resolveSafeScratchPath(baseDir, relativePath) {
  const raw = String(relativePath ?? '');
  if (!raw || raw.includes('\0')) {
    throw new Error(`Invalid relative artifact path: "${raw}"`);
  }
  const normalized = normalizeRelativePosix(raw);
  if (!normalized || path.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) {
    throw new Error(`Artifact path must be relative: "${raw}"`);
  }
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, normalized);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Artifact path escapes target directory: "${raw}"`);
  }
  return resolved;
}

function extractDesignRefSection(issueBody) {
  const text = String(issueBody ?? '');
  const match = DESIGN_REF_HEADING_RE.exec(text);
  if (!match) return null;
  const afterHeading = text.slice(match.index + match[0].length);
  const nextSection = NEXT_H2_RE.exec(afterHeading);
  return (nextSection ? afterHeading.slice(0, nextSection.index) : afterHeading).trim();
}

function addUnique(list, value) {
  const cleaned = String(value ?? '').trim();
  if (cleaned && !list.includes(cleaned)) {
    list.push(cleaned);
  }
}

function addUniqueStitchId(list, value) {
  const cleaned = String(value ?? '').trim();
  if (isValidStitchId(cleaned) && !list.includes(cleaned)) {
    list.push(cleaned);
  }
}

function getOrCreateProject(map, projectId) {
  const id = String(projectId ?? '').trim();
  if (!isValidStitchId(id)) return null;
  if (!map.has(id)) {
    map.set(id, {
      projectId: id,
      nodeIds: [],
      filePaths: [],
      urls: [],
      nodeEtags: {},
      fileEtags: {},
    });
  }
  return map.get(id);
}

function cleanUrlTrailingPunctuation(rawUrl) {
  return String(rawUrl ?? '').replace(/[.,;!?]+$/, '');
}

function parseQueryIds(queryOrSuffix) {
  const ids = [];
  const raw = cleanUrlTrailingPunctuation(queryOrSuffix);
  const qIndex = raw.indexOf('?');
  if (qIndex === -1) return ids;
  const queryPart = raw.slice(qIndex + 1).split('#')[0];
  let params;
  try {
    params = new URLSearchParams(queryPart);
  } catch {
    return ids;
  }
  for (const key of ['node-id', 'nodeId', 'screen-id', 'screenId']) {
    const val = params.get(key);
    if (val) addUniqueStitchId(ids, cleanUrlTrailingPunctuation(val.trim()));
  }
  return ids;
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  const parts = trimmed.split('|');
  const inner = parts.slice(1, trimmed.endsWith('|') ? -1 : undefined);
  return inner.map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return Array.isArray(cells) && cells.length > 0 && cells.every((c) => TABLE_SEPARATOR_CELL_RE.test(c));
}

function parseTableDesignRows(sectionText) {
  const nodeIds = [];
  const filePaths = [];
  const rows = [];
  const lines = String(sectionText ?? '').split(/\r?\n/);

  let idColIndex = -1;
  let etagColIndex = -1;
  let inTable = false;

  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitMarkdownTableRow(lines[i]);
    if (!cells) {
      inTable = false;
      idColIndex = -1;
      etagColIndex = -1;
      continue;
    }

    if (!inTable) {
      const nextCells = i + 1 < lines.length ? splitMarkdownTableRow(lines[i + 1]) : null;
      if (isSeparatorRow(nextCells)) {
        inTable = true;
        idColIndex = cells.findIndex((header) => NODE_ID_HEADER_RE.test(header));
        etagColIndex = cells.findIndex((header) => ETAG_HEADER_RE.test(header));
        i += 1; // Skip separator row
        continue;
      }
      continue;
    }

    let rowNodeId = null;
    if (idColIndex >= 0 && idColIndex < cells.length) {
      const candidate = cells[idColIndex].replace(/^`+|`+$/g, '').trim();
      if (candidate && !/^https?$/i.test(candidate) && isValidStitchId(candidate)) {
        addUniqueStitchId(nodeIds, candidate);
        rowNodeId = candidate;
      }
    }

    const rowEtag =
      etagColIndex >= 0 && etagColIndex < cells.length ? normalizeEtag(cells[etagColIndex]) : null;

    const rowFilePaths = [];
    for (const cell of cells) {
      for (const match of cell.matchAll(HTML_PATH_TOKEN_RE)) {
        const norm = normalizeRelativePosix(match[1]);
        if (isBaselinePath(norm)) continue;
        addUnique(filePaths, norm);
        addUnique(rowFilePaths, norm);
      }
    }

    if (rowNodeId || rowFilePaths.length > 0 || rowEtag) {
      rows.push({ nodeId: rowNodeId, filePaths: rowFilePaths, etag: rowEtag });
    }
  }

  return { nodeIds, filePaths, rows };
}

function parseInlineLineEtags(sectionText) {
  const nodeEtags = {};
  const fileEtags = {};
  const standaloneEtags = [];

  for (const line of String(sectionText ?? '').split(/\r?\n/)) {
    if (line.trim().startsWith('|')) continue;
    const hasUrl = STITCH_URL_LINE_TEST_RE.test(line);
    const hasNodeOrFile = NODE_ID_LINE_TEST_RE.test(line) || HTML_PATH_LINE_TEST_RE.test(line) || hasUrl;
    if (!hasNodeOrFile) {
      const standaloneMatch = ETAG_LINE_RE.exec(line);
      if (standaloneMatch) {
        const etag = normalizeEtag(standaloneMatch[1]);
        if (etag) addUnique(standaloneEtags, etag);
      }
      continue;
    }
    const inlineMatch = INLINE_ETAG_RE.exec(line);
    if (!inlineMatch) continue;
    const etag = normalizeEtag(inlineMatch[1]);
    if (!etag) continue;
    const lineNodeIds = [...line.matchAll(NODE_ID_TOKEN_RE)].map((m) => m[1]).filter(isValidStitchId);
    if (hasUrl) {
      for (const urlMatch of line.matchAll(STITCH_URL_RE)) {
        if (urlMatch[2]) addUniqueStitchId(lineNodeIds, urlMatch[2]);
        for (const qid of parseQueryIds(urlMatch[3] ?? '')) addUniqueStitchId(lineNodeIds, qid);
      }
    }
    const lineFiles = [...line.matchAll(HTML_PATH_TOKEN_RE)]
      .map((m) => normalizeRelativePosix(m[1]))
      .filter((fp) => !isBaselinePath(fp));
    for (const id of lineNodeIds) {
      if (!nodeEtags[id]) nodeEtags[id] = etag;
    }
    for (const fp of lineFiles) {
      if (!fileEtags[fp]) fileEtags[fp] = etag;
    }
  }

  return { nodeEtags, fileEtags, standaloneEtags };
}

function parseDesignMdHint(sectionText) {
  if (!sectionText) return null;
  const match = DESIGN_MD_FIELD_RE.exec(sectionText);
  if (!match) {
    return /\bDESIGN\.md\b/.test(sectionText) ? 'DESIGN.md' : null;
  }
  const value = match[1].trim();
  const stripped = value.replace(/^`+|`+$/g, '').trim();
  if (/^(?:none|n\/a|no)\b/i.test(stripped)) return null;
  const backtickMatch = /`([^`]*DESIGN\.md[^`]*)`/i.exec(value);
  if (backtickMatch) return normalizeRelativePosix(backtickMatch[1]);
  const pathMatch = /([A-Za-z0-9_./-]*DESIGN\.md)/i.exec(value);
  if (pathMatch) return normalizeRelativePosix(pathMatch[1]);
  return 'DESIGN.md';
}

/**
 * Parse Stitch Design Reference metadata and Stitch Canvas URLs from a GitHub issue body.
 */
export function parseStitchDesignReference(issueBody) {
  const text = String(issueBody ?? '');
  const section = extractDesignRefSection(text);
  const hasSection = section !== null;
  const projectsMap = new Map();

  // 1. Scan all Stitch URLs across the entire issue body (covers section + inline links).
  for (const match of text.matchAll(STITCH_URL_RE)) {
    const fullUrl = cleanUrlTrailingPunctuation(match[0]);
    const projectId = match[1];
    const pathScreenId = match[2] ?? null;
    const suffix = cleanUrlTrailingPunctuation(match[3] ?? '');
    const entry = getOrCreateProject(projectsMap, projectId);
    if (!entry) continue;
    addUnique(entry.urls, fullUrl);
    if (pathScreenId) addUniqueStitchId(entry.nodeIds, pathScreenId);
    for (const queryId of parseQueryIds(suffix)) {
      addUniqueStitchId(entry.nodeIds, queryId);
    }
  }

  // 2. Parse structured fields inside ## Design Reference when present.
  if (section) {
    for (const match of section.matchAll(PROJECT_ID_FIELD_RE)) {
      getOrCreateProject(projectsMap, match[1]);
    }

    const sectionNodeIds = [];
    const sectionFilePaths = [];
    const tableParsed = parseTableDesignRows(section);
    const inlineEtags = parseInlineLineEtags(section);
    for (const id of tableParsed.nodeIds) addUniqueStitchId(sectionNodeIds, id);
    for (const fp of tableParsed.filePaths) addUnique(sectionFilePaths, fp);
    for (const match of section.matchAll(NODE_ID_TOKEN_RE)) {
      addUniqueStitchId(sectionNodeIds, match[1]);
    }
    for (const match of section.matchAll(HTML_PATH_TOKEN_RE)) {
      const norm = normalizeRelativePosix(match[1]);
      if (!isBaselinePath(norm)) addUnique(sectionFilePaths, norm);
    }

    // Attach section-level node IDs, file paths, and ETag pins to the primary project when exactly one exists.
    if (projectsMap.size === 1) {
      const [onlyProject] = projectsMap.values();
      for (const id of sectionNodeIds) addUniqueStitchId(onlyProject.nodeIds, id);
      for (const fp of sectionFilePaths) addUnique(onlyProject.filePaths, fp);
      for (const row of tableParsed.rows) {
        if (!row.etag) continue;
        if (row.nodeId) onlyProject.nodeEtags[row.nodeId] = row.etag;
        for (const fp of row.filePaths) onlyProject.fileEtags[fp] = row.etag;
      }
      for (const [id, etag] of Object.entries(inlineEtags.nodeEtags)) {
        if (!onlyProject.nodeEtags[id]) onlyProject.nodeEtags[id] = etag;
      }
      for (const [fp, etag] of Object.entries(inlineEtags.fileEtags)) {
        if (!onlyProject.fileEtags[fp]) onlyProject.fileEtags[fp] = etag;
      }
      if (inlineEtags.standaloneEtags.length === 1) {
        const singleEtag = inlineEtags.standaloneEtags[0];
        if (onlyProject.nodeIds.length === 1 && !onlyProject.nodeEtags[onlyProject.nodeIds[0]]) {
          onlyProject.nodeEtags[onlyProject.nodeIds[0]] = singleEtag;
        }
        if (onlyProject.filePaths.length === 1 && !onlyProject.fileEtags[onlyProject.filePaths[0]]) {
          onlyProject.fileEtags[onlyProject.filePaths[0]] = singleEtag;
        }
      }
    }
  }

  const projects = [...projectsMap.values()];
  const designMdHint = parseDesignMdHint(section);
  const hasDesignRef = hasSection || projects.length > 0;

  return {
    hasDesignRef,
    hasSection,
    projects,
    designMdHint,
  };
}

/**
 * Extract relative project asset paths referenced via src/href in a Stitch screen HTML file.
 */
export function extractRelativeHtmlAssets(htmlContent, htmlRelPath) {
  const htmlDir = path.posix.dirname(normalizeRelativePosix(htmlRelPath || '.'));
  const assets = [];

  for (const match of String(htmlContent ?? '').matchAll(HTML_ATTR_REF_RE)) {
    const rawRef = (match[1] ?? match[2] ?? '').trim();
    if (!rawRef) continue;
    if (/^(?:https?:|data:|mailto:|tel:|javascript:|#|\/\/)/i.test(rawRef)) continue;
    const cleanRef = rawRef.split(/[?#]/)[0].trim();
    if (!cleanRef || cleanRef.startsWith('/')) continue;

    const joined = path.posix.normalize(htmlDir === '.' ? cleanRef : path.posix.join(htmlDir, cleanRef));
    if (!joined || joined === '.' || joined.startsWith('..')) continue;
    addUnique(assets, joined);
  }

  return assets;
}

/**
 * Collect Stitch node IDs referenced across open GitHub issues' `## Design Reference` sections.
 */
export function collectIssueStitchNodeIds(issues = [], { projectId = null, excludeNumbers = [] } = {}) {
  const excluded = new Set(excludeNumbers.map((n) => Number(n)));
  const filterProject = projectId ? String(projectId).trim() : null;
  const byNodeId = new Map();

  for (const issue of Array.isArray(issues) ? issues : []) {
    const number = Number(issue?.number);
    if (excluded.has(number)) continue;
    const parsed = parseStitchDesignReference(issue?.body ?? '');
    if (!parsed.hasDesignRef) continue;
    for (const proj of parsed.projects) {
      if (filterProject && proj.projectId !== filterProject) continue;
      for (const nodeId of proj.nodeIds) {
        if (!byNodeId.has(nodeId)) byNodeId.set(nodeId, []);
        const bucket = byNodeId.get(nodeId);
        if (bucket.some((entry) => entry.number === number && entry.projectId === proj.projectId)) continue;
        bucket.push({
          number,
          title: typeof issue?.title === 'string' ? issue.title : '',
          labels: Array.isArray(issue?.labels) ? issue.labels : [],
          milestone: issue?.milestone ?? null,
          projectId: proj.projectId,
          etag: proj.nodeEtags?.[nodeId] ?? null,
        });
      }
    }
  }

  for (const list of byNodeId.values()) {
    list.sort((a, b) => a.number - b.number || a.projectId.localeCompare(b.projectId));
  }
  const nodeIds = [...byNodeId.keys()].sort();
  return { nodeIds, byNodeId };
}
