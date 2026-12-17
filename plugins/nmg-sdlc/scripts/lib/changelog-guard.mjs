export const CHANGELOG_SECTIONS = Object.freeze({
  features: 'Features',
  fixes: 'Bug Fixes',
  internal: 'Internal',
});

export const CHANGELOG_SECTION_ORDER = Object.freeze(['features', 'fixes', 'internal']);

const SECTION_ALIASES = new Map([
  ['features', 'features'],
  ['feature', 'features'],
  ['added', 'features'],
  ['fixes', 'fixes'],
  ['fix', 'fixes'],
  ['bug fixes', 'fixes'],
  ['bug fix', 'fixes'],
  ['fixed', 'fixes'],
  ['internal', 'internal'],
  ['maintenance', 'internal'],
  ['chore', 'internal'],
  ['changed', 'internal'],
]);

const STRUCTURAL_LEAK_CHECKS = [
  { label: 'backticked identifier', re: /`[^`]+`/ },
  { label: 'file path', re: /\b(?:scripts|src|lib|mobile|api|deploy|routing|tests?)\/[a-z0-9_./-]+\b/i },
  {
    label: 'source or config filename',
    re: /\b[a-z0-9_-]+\.(?:mjs|cjs|js|ts|tsx|dart|py|sh|yml|yaml|json|toml|sql|swift|kt|cpp|hpp|xcconfig|plist|appiconset)\b/i,
  },
  { label: 'snake_case code identifier', re: /\b[a-z0-9]+_[a-z0-9_]+\b/ },
  { label: 'test scenario ID', re: /\bSCN\d+\b/i },
  { label: 'constant identifier', re: /\b[A-Z]{2,}_[A-Z0-9_]+\b/ },
];

const JARGON_LEAK_CHECKS = [
  {
    label: 'CI/tooling term',
    re: /\b(?:github actions|workflows?|pre-push|pretool|sdlc-(?:deliver|draft-issue|onboard)|nmg-sdlc|worktrees?|hooks?|anti-slop|static analysis|lint(?:ing|er)?|eslint|swiftlint|detekt|cppcheck|mypy|ruff|bandit|shellcheck|trivy|gitleaks|osv-scanner|lizard|sast|cves?)\b/i,
  },
  {
    label: 'test/refactor term',
    re: /\b(?:dead-tests?|stale tests?|integration tests?|unit tests?|robots?|e2e|selective-e2e|gate-stack|multi-lane|srp|refactors?|refactored|refactoring|decompose[sd]?)\b/i,
  },
  {
    label: 'infra/runtime internal term',
    re: /\b(?:helm|terraform|dockerfiles?|docker|kubernetes|k8s|k3d|doks|tilt|tiltfile|sidecars?|cloudflared|warp|r2 buckets?|s3|valkey|redis|ioredis|postgres|postgresql|loki|grafana|grpc|abortsignal|user-agent|entitlements?|appiconset|keepalive|unmountedrefexception|providers?|notifiers?|riverpod|drift|widgets?|splashscreen|homescreen|appfunctions|cpwindow|cpmaneuver|cpnavigationsession|overture maps|places-index|photon|valhalla|ferrostar|maplibre|hrrr|hrdps|open-meteo|testflight build|pin allowlist|reverse-dns|sdk init|release readiness)\b/i,
  },
];

/**
 * Normalize a CHANGELOG subsection heading or CLI --section value.
 * Returns 'features', 'fixes', 'internal', or null when unrecognized.
 */
export function normalizeChangelogSection(value) {
  const key = String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return SECTION_ALIASES.get(key) ?? null;
}

/**
 * Return internal-leakage reasons found in a user-facing changelog bullet,
 * ignoring any trailing `(#N)` issue citation.
 */
export function findInternalLeakReasons(text) {
  const cleaned = String(text ?? '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/\s+\(#\d+\)\s*$/, '')
    .trim();
  if (!cleaned) return [];

  const reasons = [];
  for (const check of [...STRUCTURAL_LEAK_CHECKS, ...JARGON_LEAK_CHECKS]) {
    if (check.re.test(cleaned)) {
      reasons.push(check.label);
    }
  }
  return reasons;
}

/**
 * Validate bullets in user-facing subsections (`features`, `fixes`) against
 * internal/technical leakage rules.
 */
export function validateUserFacingBullets(buckets) {
  const violations = [];
  for (const section of ['features', 'fixes']) {
    for (const bullet of buckets?.[section] ?? []) {
      const reasons = findInternalLeakReasons(bullet);
      if (reasons.length > 0) {
        violations.push({ section, bullet, reasons });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

function addUniqueBullet(list, bullet) {
  if (bullet && !list.includes(bullet)) {
    list.push(bullet);
  }
}

function parseUnreleasedBuckets(unreleasedBody) {
  const buckets = { features: [], fixes: [], internal: [] };
  let activeSection = null;
  for (const rawLine of String(unreleasedBody ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const subMatch = /^###\s+(.+)$/.exec(trimmed);
    if (subMatch) {
      activeSection = normalizeChangelogSection(subMatch[1]) ?? 'internal';
      continue;
    }
    const bulletMatch = /^\s*[-*+]\s+(.+)$/.exec(rawLine);
    if (!bulletMatch) continue;
    const target = activeSection ?? 'internal';
    addUniqueBullet(buckets[target], `- ${bulletMatch[1].trim()}`);
  }
  return buckets;
}

function formatChangelogBullet(rawText, issueNumber, citationRe) {
  const cleaned = String(rawText ?? '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return citationRe.test(cleaned) ? `- ${cleaned}` : `- ${cleaned} (#${issueNumber})`;
}

/**
 * Compute rolled CHANGELOG.md text with Keep a Changelog subsections
 * (`### Features`, `### Bug Fixes`, `### Internal`) and fail-closed leak checks.
 */
export function buildRolledChangelog(
  changelogText,
  {
    nextVersion,
    date,
    issueNumber,
    title,
    section = '',
    entry = '',
    createError = (code, message) => Object.assign(new Error(message), { reasonCode: code }),
  },
) {
  const rawSection = String(section ?? '').trim();
  const rawEntry = String(entry ?? '').trim();
  if (rawEntry && !rawSection) {
    throw createError(
      'changelog_section_required',
      '--entry requires --section <features|fixes|internal>.',
    );
  }

  let normalizedSection = null;
  if (rawSection) {
    normalizedSection = normalizeChangelogSection(rawSection);
    if (!normalizedSection) {
      throw createError(
        'invalid_changelog_section',
        `Unsupported --section "${rawSection}". Expected features, fixes, or internal.`,
      );
    }
  }

  const text = String(changelogText ?? '');
  const match = /^##\s+\[Unreleased\][ \t]*$/m.exec(text);
  const heading = `## [${nextVersion}] - ${date}`;

  let prefix;
  let unreleasedBody;
  let tail;
  if (!match) {
    prefix = '# Changelog\n\n## [Unreleased]';
    unreleasedBody = '';
    tail = '';
  } else {
    const bodyStart = match.index + match[0].length;
    const rest = text.slice(bodyStart);
    const nextHeadingMatch = /\n##\s+\[/.exec(rest);
    unreleasedBody = (nextHeadingMatch ? rest.slice(0, nextHeadingMatch.index) : rest).trim();
    tail = nextHeadingMatch ? rest.slice(nextHeadingMatch.index).replace(/^\n+/, '') : '';
    prefix = text.slice(0, match.index + match[0].length);
  }

  const buckets = parseUnreleasedBuckets(unreleasedBody);
  const citationRe = new RegExp(`#${issueNumber}(?!\\d)`);
  const alreadyCited = CHANGELOG_SECTION_ORDER.some((sec) =>
    buckets[sec].some((bullet) => citationRe.test(bullet)),
  );

  if ((normalizedSection === 'features' || normalizedSection === 'fixes') && !rawEntry) {
    const citedInTarget = buckets[normalizedSection].some((bullet) => citationRe.test(bullet));
    if (!citedInTarget) {
      throw createError(
        'changelog_entry_required',
        `--section ${normalizedSection} requires --entry "<plain-language summary>" when [Unreleased] has no curated entry for #${issueNumber}.`,
      );
    }
  }

  if (rawEntry) {
    const citedInTarget = buckets[normalizedSection].some((bullet) => citationRe.test(bullet));
    if (!citedInTarget) {
      const bullet = formatChangelogBullet(rawEntry, issueNumber, citationRe);
      addUniqueBullet(buckets[normalizedSection], bullet);
    }
  } else if (!alreadyCited) {
    const targetSection = normalizedSection ?? 'internal';
    const candidateText = String(title || `Deliver issue #${issueNumber}`).trim();
    const bullet = formatChangelogBullet(candidateText, issueNumber, citationRe);
    addUniqueBullet(buckets[targetSection], bullet);
  }

  const validation = validateUserFacingBullets(buckets);
  if (!validation.ok) {
    const details = validation.violations
      .map(
        (v) =>
          `### ${CHANGELOG_SECTIONS[v.section]}: ${v.bullet} [${v.reasons.join(', ')}]`,
      )
      .join('; ');
    throw createError(
      'changelog_internal_leak',
      `User-facing CHANGELOG entries cannot contain internal/technical jargon: ${details}. Rewrite in plain, non-technical end-user language or classify under --section internal / ### Internal.`,
    );
  }

  const releaseBody = CHANGELOG_SECTION_ORDER.filter((sec) => buckets[sec].length > 0)
    .map((sec) => `### ${CHANGELOG_SECTIONS[sec]}\n\n${buckets[sec].join('\n')}`)
    .join('\n\n');

  return `${prefix}\n\n${heading}\n\n${releaseBody}\n${tail ? `\n${tail}` : ''}`;
}
