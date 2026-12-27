import { VisualParityInputError, encodePng, resizeBilinear } from './png-codec.mjs';

const FONT_5X7 = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
};

const HEAT_STOPS = [
  [0.0, [15, 45, 130]],
  [0.25, [20, 165, 220]],
  [0.5, [40, 200, 110]],
  [0.75, [245, 200, 35]],
  [1.0, [225, 35, 45]],
];

/**
 * Alpha-composite a pixel over solid white (#FFFFFF).
 */
export function compositeOverWhite(data, idx) {
  const a = data[idx + 3] / 255;
  return [
    data[idx] * a + 255 * (1 - a),
    data[idx + 1] * a + 255 * (1 - a),
    data[idx + 2] * a + 255 * (1 - a),
  ];
}

/**
 * Letterbox/fit an RGBA image inside targetW x targetH while preserving aspect ratio.
 */
export function fitContain(src, targetW, targetH) {
  const scale = Math.min(targetW / src.width, targetH / src.height);
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const scaled = resizeBilinear(src, w, h);
  const data = new Uint8Array(targetW * targetH * 4);
  for (let i = 0; i < targetW * targetH; i += 1) {
    data[i * 4] = 30;
    data[i * 4 + 1] = 35;
    data[i * 4 + 2] = 48;
    data[i * 4 + 3] = 255;
  }
  const ox = Math.floor((targetW - w) / 2);
  const oy = Math.floor((targetH - h) / 2);
  for (let y = 0; y < h; y += 1) {
    data.set(scaled.data.subarray(y * w * 4, (y + 1) * w * 4), ((oy + y) * targetW + ox) * 4);
  }
  return { width: targetW, height: targetH, data };
}

function heatColor(dE, threshold) {
  const maxRef = Math.max(threshold * 4, 10);
  const t = Math.min(1, Math.max(0, dE / maxRef));
  for (let i = 0; i < HEAT_STOPS.length - 1; i += 1) {
    const [t0, c0] = HEAT_STOPS[i];
    const [t1, c1] = HEAT_STOPS[i + 1];
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return [225, 35, 45];
}

function setPixel(buf, w, h, x, y, r, g, b, alpha = 1) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const idx = (y * w + x) * 4;
  if (alpha >= 1) {
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = 255;
    return;
  }
  buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha);
  buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha);
  buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha);
  buf[idx + 3] = 255;
}

function drawRectOutline(buf, canvasW, canvasH, ox, oy, rect, r, g, b, thickness = 2) {
  const x0 = ox + rect.x;
  const y0 = oy + rect.y;
  const x1 = x0 + rect.width - 1;
  const y1 = y0 + rect.height - 1;
  for (let t = 0; t < thickness; t += 1) {
    for (let x = x0; x <= x1; x += 1) {
      setPixel(buf, canvasW, canvasH, x, y0 + t, r, g, b);
      setPixel(buf, canvasW, canvasH, x, y1 - t, r, g, b);
    }
    for (let y = y0; y <= y1; y += 1) {
      setPixel(buf, canvasW, canvasH, x0 + t, y, r, g, b);
      setPixel(buf, canvasW, canvasH, x1 - t, y, r, g, b);
    }
  }
}

function drawBitmapText(buf, canvasW, canvasH, text, centerX, centerY, scale, color) {
  const upper = String(text).toUpperCase();
  const charW = 5 * scale;
  const gap = scale;
  const totalW = upper.length * charW + Math.max(0, upper.length - 1) * gap;
  const startX = Math.floor(centerX - totalW / 2);
  const startY = Math.floor(centerY - (7 * scale) / 2);
  for (let ci = 0; ci < upper.length; ci += 1) {
    const glyph = FONT_5X7[upper[ci]] ?? FONT_5X7[' '];
    const gx = startX + ci * (charW + gap);
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (glyph[row][col] !== '1') continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            setPixel(buf, canvasW, canvasH, gx + col * scale + sx, startY + row * scale + sy, color[0], color[1], color[2]);
          }
        }
      }
    }
  }
}

/**
 * Render a 3-up composite PNG (`[MOCK | LIVE | DIFF + GUIDES]`) from a precomputed comparison object.
 */
export function renderCompositeDiffPng(mockImg, _liveImg, comparison) {
  if (!comparison?._internal) {
    throw new VisualParityInputError('missing_comparison', 'renderCompositeDiffPng requires a comparison result from compareImages()');
  }
  const { resizedLive, deltaEMap, maskBitmap, pixelMasks, mockEdgeBox, liveEdgeBox, deltaEThreshold } = comparison._internal;
  const panelW = mockImg.width;
  const panelH = mockImg.height;
  const sepW = 4;
  const headerH = Math.min(56, Math.max(24, Math.round(panelH * 0.045)));
  const totalW = panelW * 3 + sepW * 2;
  const totalH = headerH + panelH;
  const data = new Uint8Array(totalW * totalH * 4);

  for (let y = 0; y < totalH; y += 1) {
    const [r, g, b] = y < headerH ? (y === headerH - 1 ? [51, 65, 85] : [15, 23, 42]) : [30, 41, 59];
    for (let x = 0; x < totalW; x += 1) setPixel(data, totalW, totalH, x, y, r, g, b);
  }

  const fontScale = panelW >= 600 ? 3 : panelW >= 140 ? 2 : 1;
  const labelY = Math.floor((headerH - 1) / 2);
  const xMock = 0;
  const xLive = panelW + sepW;
  const xDiff = (panelW + sepW) * 2;
  drawBitmapText(data, totalW, totalH, 'MOCK', xMock + panelW / 2, labelY, fontScale, [226, 232, 240]);
  drawBitmapText(data, totalW, totalH, 'LIVE', xLive + panelW / 2, labelY, fontScale, [226, 232, 240]);
  drawBitmapText(data, totalW, totalH, 'DIFF + GUIDES', xDiff + panelW / 2, labelY, fontScale, [56, 189, 248]);

  for (let y = 0; y < panelH; y += 1) {
    for (let x = 0; x < panelW; x += 1) {
      const idx = y * panelW + x;
      const [mr, mg, mb] = compositeOverWhite(mockImg.data, idx * 4);
      setPixel(data, totalW, totalH, xMock + x, headerH + y, Math.round(mr), Math.round(mg), Math.round(mb));
      const [lr, lg, lb] = compositeOverWhite(resizedLive.data, idx * 4);
      setPixel(data, totalW, totalH, xLive + x, headerH + y, Math.round(lr), Math.round(lg), Math.round(lb));
      if (maskBitmap[idx]) {
        const stripe = ((x + y) % 12) < 4;
        const dim = 0.2;
        const [hr, hg, hb] = stripe ? [0, 229, 255] : [217, 70, 239];
        setPixel(
          data,
          totalW,
          totalH,
          xDiff + x,
          headerH + y,
          Math.round(lr * dim + hr * (1 - dim)),
          Math.round(lg * dim + hg * (1 - dim)),
          Math.round(lb * dim + hb * (1 - dim)),
        );
      } else {
        const [hr, hg, hb] = comparison.aspectMismatch ? [185, 28, 28] : heatColor(deltaEMap[idx], deltaEThreshold);
        setPixel(data, totalW, totalH, xDiff + x, headerH + y, hr, hg, hb);
      }
    }
  }

  for (let q = 1; q <= 3; q += 1) {
    const gx = Math.floor((panelW * q) / 4);
    const gy = Math.floor((panelH * q) / 4);
    const alpha = q === 2 ? 0.32 : 0.16;
    for (let y = 0; y < panelH; y += 1) {
      if (y % 4 < 2) setPixel(data, totalW, totalH, xDiff + gx, headerH + y, 255, 255, 255, alpha);
    }
    for (let x = 0; x < panelW; x += 1) {
      if (x % 4 < 2) setPixel(data, totalW, totalH, xDiff + x, headerH + gy, 255, 255, 255, alpha);
    }
  }

  if (mockEdgeBox) drawRectOutline(data, totalW, totalH, xDiff, headerH, mockEdgeBox, 34, 211, 238, 1);
  if (liveEdgeBox) drawRectOutline(data, totalW, totalH, xDiff, headerH, liveEdgeBox, 251, 191, 36, 1);

  for (const m of pixelMasks) {
    const w = Math.max(0, m.x1 - m.x0);
    const h = Math.max(0, m.y1 - m.y0);
    if (w > 0 && h > 0) {
      drawRectOutline(data, totalW, totalH, xDiff, headerH, { x: m.x0, y: m.y0, width: w, height: h }, 0, 229, 255, 2);
      if (w > 4 && h > 4) {
        drawRectOutline(data, totalW, totalH, xDiff, headerH, { x: m.x0 + 1, y: m.y0 + 1, width: w - 2, height: h - 2 }, 232, 121, 249, 1);
      }
    }
  }

  return encodePng({ width: totalW, height: totalH, data });
}
