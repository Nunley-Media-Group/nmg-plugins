export function splitShellSegments(command) {
  const segments = [];
  let raw = '';
  let unquoted = '';
  let quote = null;

  const pushSegment = () => {
    if (raw.trim() || unquoted.trim()) {
      segments.push({ raw, unquoted });
    }
    raw = '';
    unquoted = '';
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      raw += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        raw += command[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        unquoted += quote;
        quote = null;
      }
      continue;
    }

    if (ch === '\\' && i + 1 < command.length) {
      raw += ch + command[i + 1];
      unquoted += ch + command[i + 1];
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      raw += ch;
      unquoted += ch;
      continue;
    }

    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      pushSegment();
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|') {
      pushSegment();
      continue;
    }

    raw += ch;
    unquoted += ch;
  }

  pushSegment();
  return segments;
}

export function tokenizeSegment(rawSegment) {
  const tokens = [];
  let current = '';
  let unquotedPrefix = '';
  let sawQuoteOrEscape = false;
  let hasToken = false;
  let quoted = false;
  let startsQuoted = false;
  let quote = null;

  const pushToken = () => {
    if (hasToken) {
      const isEnvAssign = !startsQuoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(unquotedPrefix);
      tokens.push({ value: current, quoted, startsQuoted, isEnvAssign });
    }
    current = '';
    unquotedPrefix = '';
    sawQuoteOrEscape = false;
    hasToken = false;
    quoted = false;
    startsQuoted = false;
  };

  for (let i = 0; i < rawSegment.length; i += 1) {
    const ch = rawSegment[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < rawSegment.length) {
        current += rawSegment[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (!hasToken) startsQuoted = true;
      sawQuoteOrEscape = true;
      quote = ch;
      hasToken = true;
      quoted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }

    if (ch === '\\' && i + 1 < rawSegment.length) {
      sawQuoteOrEscape = true;
      hasToken = true;
      current += rawSegment[i + 1];
      i += 1;
      continue;
    }

    hasToken = true;
    current += ch;
    if (!sawQuoteOrEscape) {
      unquotedPrefix += ch;
    }
  }

  pushToken();
  return tokens;
}

export function stripLeadingTokenPrefixes(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.isEnvAssign) {
      i += 1;
      continue;
    }
    if (!tok.quoted && (tok.value === 'exec' || tok.value === 'time' || tok.value === 'nohup')) {
      i += 1;
      continue;
    }
    if (!tok.quoted && tok.value === 'command') {
      i += 1;
      while (i < tokens.length && !tokens[i].quoted && /^-[pvV]+$/.test(tokens[i].value)) {
        i += 1;
      }
      continue;
    }
    if (!tok.quoted && tok.value === 'env') {
      i += 1;
      while (i < tokens.length && !tokens[i].quoted) {
        if (tokens[i].value === '-i' || tokens[i].value === '--ignore-environment') {
          i += 1;
          continue;
        }
        if (tokens[i].value === '-u' && i + 1 < tokens.length) {
          i += 2;
          continue;
        }
        if (/^--unset=/.test(tokens[i].value)) {
          i += 1;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }
  return tokens.slice(i);
}
