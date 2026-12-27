/**
 * Build a self-contained browser JS expression executed via `agentchrome js exec`.
 */
export function buildExtractionScript(options = {}) {
  const maxElements = Number.isFinite(options.maxElements) && options.maxElements > 0
    ? Math.floor(options.maxElements)
    : 400;
  return `(async () => {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const parseRgba = (raw) => {
    const s = String(raw || '').trim();
    if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = s.match(/^rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*,\\s*([\\d.]+%?))?\\s*\\)$/i)
      || s.match(/^rgba?\\(\\s*([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+%?))?\\s*\\)$/i);
    if (!m) return { r: 0, g: 0, b: 0, a: 0 };
    const aRaw = m[4];
    const alpha = aRaw === undefined ? 1 : (aRaw.endsWith('%') ? Number(aRaw.slice(0, -1)) / 100 : Number(aRaw));
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(m[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(m[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(m[3])))),
      a: Math.max(0, Math.min(1, alpha)),
    };
  };
  const blend = (fg, bg) => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
    return {
      r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
      g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
      b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
      a,
    };
  };
  const toHex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
  const lum = (c) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const la = lum(a); const lb = lum(b);
    return r2((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05));
  };
  const compositeBg = (el) => {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg.a > 0) layers.push(bg);
      if (bg.a >= 0.999) break;
      cur = cur.parentElement;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) acc = blend(layers[i], acc);
    return acc;
  };
  const directText = (el) => {
    let out = '';
    for (const child of el.childNodes) if (child.nodeType === 3) out += child.nodeValue || '';
    return out.replace(/\\s+/g, ' ').trim();
  };
  const skipTags = new Set(['script', 'style', 'meta', 'link', 'head', 'noscript', 'br']);
  const interactiveRoles = new Set(['button', 'link', 'tab', 'checkbox', 'radio', 'switch', 'slider', 'menuitem', 'textbox', 'combobox', 'searchbox', 'option']);
  const interactiveTags = new Set(['button', 'a', 'input', 'select', 'textarea']);
  const paletteCounts = new Map();
  const trackColor = (hex) => { paletteCounts.set(hex, (paletteCounts.get(hex) || 0) + 1); };
  const idMap = new WeakMap();
  const elements = [];
  let seq = 0;
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (elements.length >= ${maxElements}) break;
    const tag = el.tagName.toLowerCase();
    if (skipTags.has(tag)) continue;
    if (el.closest('svg') && tag !== 'svg') continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const text = directText(el);
    const role = (el.getAttribute('role') || '').trim().toLowerCase() || null;
    const interactive = interactiveTags.has(tag) || (role !== null && interactiveRoles.has(role));
    const hasBg = parseRgba(style.backgroundColor).a > 0;
    const explicitId = el.getAttribute('data-testid') || el.getAttribute('id') || '';
    if (!text && !interactive && !hasBg && !explicitId && tag !== 'svg' && tag !== 'img') continue;
    seq += 1;
    const id = explicitId || (tag + '_' + seq);
    idMap.set(el, id);
    let parentId = null;
    let p = el.parentElement;
    while (p) { if (idMap.has(p)) { parentId = idMap.get(p); break; } p = p.parentElement; }
    const fg = parseRgba(style.color);
    const bg = compositeBg(el);
    const fgBlended = blend(fg, bg);
    const colorHex = toHex(fgBlended);
    const backgroundColorHex = toHex(bg);
    if (text) trackColor(colorHex);
    if (hasBg) trackColor(backgroundColorHex);
    const clipped = ((style.overflowX === 'hidden' || style.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1) || ((style.overflowY === 'hidden' || style.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1);
    const fontWeightNum = style.fontWeight === 'bold' ? 700 : (style.fontWeight === 'normal' ? 400 : (parseInt(style.fontWeight, 10) || 400));
    elements.push({
      id,
      parentId,
      tag,
      role,
      interactive,
      text: text.slice(0, 200),
      bbox: { x: r2(rect.x), y: r2(rect.y), width: r2(rect.width), height: r2(rect.height) },
      fontFamily: style.fontFamily || '',
      fontWeight: fontWeightNum,
      fontSizePx: r2(parseFloat(style.fontSize)),
      lineHeightPx: style.lineHeight === 'normal' ? null : r2(parseFloat(style.lineHeight)),
      letterSpacingPx: style.letterSpacing === 'normal' ? 0 : r2(parseFloat(style.letterSpacing)),
      colorHex,
      backgroundColorHex,
      contrastRatio: text ? ratio(fgBlended, bg) : null,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      scrollWidth: Math.round(el.scrollWidth),
      clientWidth: Math.round(el.clientWidth),
      scrollHeight: Math.round(el.scrollHeight),
      clientHeight: Math.round(el.clientHeight),
      clipped,
    });
  }
  const fonts = [];
  if (document.fonts) {
    for (const f of document.fonts) {
      fonts.push({
        family: String(f.family || '').replace(/^["']|["']$/g, ''),
        weight: String(f.weight || '400'),
        style: String(f.style || 'normal'),
        status: String(f.status || 'unloaded'),
      });
    }
  }
  return {
    title: document.title || '',
    viewport: { width: window.innerWidth, height: window.innerHeight },
    fonts,
    elements,
    palette: Array.from(paletteCounts.entries()).map(([hex, count]) => ({ hex, count })),
    textContent: document.body ? String(document.body.innerText || '').trim() : '',
  };
})()`;
}
