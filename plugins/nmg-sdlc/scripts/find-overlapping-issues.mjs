#!/usr/bin/env node

import { parseArgs } from 'node:util';
import {
  DEFAULT_GH_TIMEOUT_MS,
  DEFAULT_MAX_PAGES,
  DEFAULT_PAGE_SIZE,
  defaultRun,
  fetchOpenIssues,
  isCliEntry,
  resolveRepository,
} from './lib/github-rest.mjs';

export const OVERLAP_CHECK_UNAVAILABLE = 'overlap_check_unavailable';
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;
export const DEFAULT_EXCERPT_LENGTH = 200;

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const STOPWORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'been', 'before', 'being', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'down', 'during',
  'each', 'few', 'for', 'from', 'go', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how',
  'if', 'in', 'into', 'is', 'it', 'its', 'just',
  'may', 'me', 'more', 'most', 'must', 'my',
  'need', 'new', 'no', 'nor', 'not', 'now',
  'of', 'off', 'on', 'once', 'only', 'onto', 'or', 'other', 'our', 'out', 'over', 'own',
  'same', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'up', 'us', 'use', 'used', 'using',
  'very', 'want', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would',
  'you', 'your',
]);

export class OverlapCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OverlapCheckError';
    this.reasonCode = OVERLAP_CHECK_UNAVAILABLE;
  }
}

function normalizePhrase(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Tokenize free text into deduplicated lowercase terms, dropping stopwords and single-char noise.
 */
export function tokenize(text) {
  const normalized = normalizePhrase(text);
  if (!normalized) return [];
  const seen = new Set();
  for (const token of normalized.split(' ')) {
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    seen.add(token);
  }
  return [...seen].sort();
}

function extractQueryTerms(queries) {
  return tokenize(queries.join(' '));
}

function matchToken(term, tokenSet) {
  if (tokenSet.has(term)) return 'exact';
  if (term.length < 4) return null;
  for (const candidate of tokenSet) {
    if (candidate.length >= 4 && (candidate.startsWith(term) || term.startsWith(candidate))) {
      return 'stem';
    }
  }
  return null;
}

/**
 * Collapse markdown/newlines and truncate an issue body to a compact plain-text excerpt.
 */
export function buildExcerpt(body, maxLength = DEFAULT_EXCERPT_LENGTH) {
  const cleaned = String(body ?? '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length <= maxLength) return cleaned;
  if (maxLength <= 3) return cleaned.slice(0, Math.max(0, maxLength));
  return `${cleaned.slice(0, maxLength - 3).trimEnd()}...`;
}

/**
 * Deterministically score overlap between a normalized open issue and query terms/phrases.
 */
export function scoreIssueOverlap(issue, queryTerms, queryPhrases = []) {
  const titleTokens = new Set(tokenize(issue.title));
  const labelTokens = new Set(tokenize((issue.labels ?? []).join(' ')));
  const milestoneTokens = new Set(tokenize(issue.milestone ?? ''));
  const bodyTokens = new Set(tokenize(issue.body));

  let score = 0;
  const matchedTerms = [];

  for (const term of queryTerms) {
    const titleHit = matchToken(term, titleTokens);
    const labelHit = matchToken(term, labelTokens);
    const milestoneHit = matchToken(term, milestoneTokens);
    const bodyHit = matchToken(term, bodyTokens);

    let termScore = 0;
    if (titleHit === 'exact') termScore += 6;
    else if (titleHit === 'stem') termScore += 4;

    if (labelHit === 'exact') termScore += 4;
    else if (labelHit === 'stem') termScore += 3;

    if (milestoneHit === 'exact') termScore += 2;
    else if (milestoneHit === 'stem') termScore += 1;

    if (bodyHit === 'exact') termScore += 2;
    else if (bodyHit === 'stem') termScore += 1;

    if (termScore > 0) {
      score += termScore;
      matchedTerms.push(term);
    }
  }

  if (matchedTerms.length > 0 && queryPhrases.length > 0) {
    const paddedTitle = ` ${normalizePhrase(issue.title)} `;
    const paddedBody = ` ${normalizePhrase(issue.body)} `;
    let titlePhraseMatched = false;
    let bodyPhraseMatched = false;
    for (const phrase of queryPhrases) {
      const boundedPhrase = ` ${phrase} `;
      if (!titlePhraseMatched && paddedTitle.includes(boundedPhrase)) {
        score += 4;
        titlePhraseMatched = true;
      } else if (!bodyPhraseMatched && paddedBody.includes(boundedPhrase)) {
        score += 2;
        bodyPhraseMatched = true;
      }
    }
  }

  return { score, matchedTerms };
}

/**
 * Fetch open issues via REST and return deterministically ranked overlap candidates.
 */
export function findOverlappingIssues({
  projectRoot,
  queries = [],
  limit = DEFAULT_LIMIT,
  exclude = [],
  excerptLength = DEFAULT_EXCERPT_LENGTH,
  run = defaultRun,
  env = process.env,
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  timeoutMs = DEFAULT_GH_TIMEOUT_MS,
} = {}) {
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  const repo = resolveRepository(projectRoot, run, { timeoutMs, env });
  if (!repo) {
    throw new OverlapCheckError('origin is not a GitHub repository');
  }

  let openIssues;
  try {
    openIssues = fetchOpenIssues({
      cwd: projectRoot,
      repository: repo.fullName,
      run,
      pageSize,
      maxPages,
      timeoutMs,
    });
  } catch (error) {
    throw new OverlapCheckError(error.message);
  }

  const normalizedQueries = (Array.isArray(queries) ? queries : [queries])
    .map((q) => String(q ?? '').trim())
    .filter(Boolean);
  const queryTerms = extractQueryTerms(normalizedQueries);
  const queryPhrases = [
    ...new Set(
      normalizedQueries
        .map((q) => normalizePhrase(q))
        .filter((phrase) => phrase.length >= 6 && phrase.includes(' ')),
    ),
  ];

  const excludedSet = new Set(exclude.map((n) => Number(n)));
  const scored = [];
  for (const issue of openIssues) {
    if (excludedSet.has(issue.number)) continue;
    const { score, matchedTerms } = scoreIssueOverlap(issue, queryTerms, queryPhrases);
    if (score <= 0) continue;
    scored.push({
      number: issue.number,
      title: issue.title,
      labels: issue.labels,
      milestone: issue.milestone,
      score,
      matchedTerms,
      excerpt: buildExcerpt(issue.body, excerptLength),
    });
  }

  scored.sort(
    (a, b) => b.score - a.score || b.matchedTerms.length - a.matchedTerms.length || a.number - b.number,
  );
  const candidates = scored.slice(0, limit);

  return {
    ok: true,
    repository: repo.fullName,
    status: candidates.length > 0 ? 'matches_found' : 'no_matches',
    totalOpenIssues: openIssues.length,
    candidates,
  };
}

function parsePositiveIntOption(raw, flagName, { max = Number.MAX_SAFE_INTEGER } = {}) {
  const text = String(raw ?? '').trim();
  if (!POSITIVE_INT_RE.test(text)) {
    throw new Error(`${flagName} must be a positive integer`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
    throw new Error(`${flagName} must be between 1 and ${max}`);
  }
  return value;
}

function parseExcludeOption(rawValues) {
  if (!rawValues || rawValues.length === 0) return [];
  const excluded = new Set();
  for (const raw of rawValues) {
    const parts = String(raw).split(',');
    for (const part of parts) {
      const num = parsePositiveIntOption(part, '--exclude');
      excluded.add(num);
    }
  }
  return [...excluded].sort((a, b) => a - b);
}

function usage() {
  return (
    'Usage: find-overlapping-issues.mjs --project <dir> --query <text> [--query <text> ...] ' +
    `[--limit <1-${MAX_LIMIT}>] [--exclude <issueNumber>]\n`
  );
}

export function runCli(
  argv,
  { stdout = process.stdout, stderr = process.stderr, run = defaultRun, env = process.env } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' },
        query: { type: 'string', multiple: true },
        limit: { type: 'string' },
        exclude: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h', default: false },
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
  if (!values.project || !values.project.trim()) {
    stderr.write(`Argument error: --project is required\n${usage()}`);
    return 2;
  }

  const queries = (values.query ?? []).map((q) => q.trim()).filter(Boolean);
  if (queries.length === 0) {
    stderr.write(`Argument error: at least one non-empty --query is required\n${usage()}`);
    return 2;
  }

  let limit = DEFAULT_LIMIT;
  let exclude = [];
  try {
    if (values.limit !== undefined) {
      limit = parsePositiveIntOption(values.limit, '--limit', { max: MAX_LIMIT });
    }
    exclude = parseExcludeOption(values.exclude);
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  try {
    const result = findOverlappingIssues({
      projectRoot: values.project,
      queries,
      limit,
      exclude,
      run,
      env,
    });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    stdout.write(
      `${JSON.stringify({ ok: false, reasonCode: OVERLAP_CHECK_UNAVAILABLE, message: String(error.message ?? error) })}\n`,
    );
    return 1;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
