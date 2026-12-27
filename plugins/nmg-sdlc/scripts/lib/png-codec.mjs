import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_PIXELS = 64_000_000;
const BYTES_PER_PIXEL = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export class PngDecodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PngDecodeError';
    this.code = code;
  }
}

export class VisualParityInputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VisualParityInputError';
    this.code = code;
  }
}

function crc32(buf, start = 0, end = buf.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  const expected = height * (stride + 1);
  if (raw.length !== expected) {
    throw new PngDecodeError('invalid_scanline_length', `Expected ${expected} inflated bytes, got ${raw.length}`);
  }
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * (stride + 1);
    const filter = raw[srcRow];
    if (filter > 4) {
      throw new PngDecodeError('invalid_filter', `Unsupported PNG scanline filter type ${filter} at row ${y}`);
    }
    const dstRow = y * stride;
    const prevRow = dstRow - stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[srcRow + 1 + x];
      const a = x >= bpp ? out[dstRow + x - bpp] : 0;
      const b = y > 0 ? out[prevRow + x] : 0;
      const c = y > 0 && x >= bpp ? out[prevRow + x - bpp] : 0;
      if (filter === 0) out[dstRow + x] = val;
      else if (filter === 1) out[dstRow + x] = (val + a) & 0xff;
      else if (filter === 2) out[dstRow + x] = (val + b) & 0xff;
      else if (filter === 3) out[dstRow + x] = (val + ((a + b) >> 1)) & 0xff;
      else out[dstRow + x] = (val + paethPredictor(a, b, c)) & 0xff;
    }
  }
  return out;
}

function expandToRgba(pixels, width, height, colorType, palette, trns) {
  const total = width * height;
  const rgba = new Uint8Array(total * 4);
  if (colorType === 6) {
    rgba.set(pixels);
    return rgba;
  }
  if (colorType === 2) {
    const hasKey = trns && trns.length >= 6;
    const [kr, kg, kb] = hasKey ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : [-1, -1, -1];
    for (let i = 0; i < total; i += 1) {
      const [r, g, b] = [pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2]];
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = hasKey && r === kr && g === kg && b === kb ? 0 : 255;
    }
    return rgba;
  }
  if (colorType === 0) {
    const hasKey = trns && trns.length >= 2;
    const key = hasKey ? trns.readUInt16BE(0) : -1;
    for (let i = 0; i < total; i += 1) {
      const g = pixels[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = hasKey && g === key ? 0 : 255;
    }
    return rgba;
  }
  if (colorType === 4) {
    for (let i = 0; i < total; i += 1) {
      const g = pixels[i * 2];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = pixels[i * 2 + 1];
    }
    return rgba;
  }
  if (!palette || palette.length < 3 || palette.length % 3 !== 0) {
    throw new PngDecodeError('invalid_palette', 'Indexed PNG is missing a valid PLTE chunk');
  }
  const paletteCount = palette.length / 3;
  for (let i = 0; i < total; i += 1) {
    const idx = pixels[i];
    if (idx >= paletteCount) {
      throw new PngDecodeError('invalid_palette_index', `Palette index ${idx} exceeds PLTE size ${paletteCount}`);
    }
    rgba[i * 4] = palette[idx * 3];
    rgba[i * 4 + 1] = palette[idx * 3 + 1];
    rgba[i * 4 + 2] = palette[idx * 3 + 2];
    rgba[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
  }
  return rgba;
}

function parseIhdr(chunkData, len) {
  if (len !== 13) throw new PngDecodeError('invalid_ihdr', `IHDR must be 13 bytes, got ${len}`);
  const width = chunkData.readUInt32BE(0);
  const height = chunkData.readUInt32BE(4);
  const bitDepth = chunkData[8];
  const colorType = chunkData[9];
  const compression = chunkData[10];
  const filter = chunkData[11];
  const interlace = chunkData[12];
  if (width === 0 || height === 0 || width * height > MAX_PNG_PIXELS) {
    throw new PngDecodeError('invalid_dimensions', `Invalid PNG dimensions ${width}x${height}`);
  }
  if (bitDepth !== 8) throw new PngDecodeError('unsupported_bit_depth', `Only 8-bit PNGs are supported (got ${bitDepth}-bit)`);
  if (!(colorType in BYTES_PER_PIXEL)) throw new PngDecodeError('unsupported_color_type', `Unsupported PNG color type ${colorType}`);
  if (compression !== 0 || filter !== 0) {
    throw new PngDecodeError('invalid_ihdr', `Unsupported compression/filter method (${compression}/${filter})`);
  }
  if (interlace !== 0) throw new PngDecodeError('unsupported_interlace', 'Interlaced PNGs (Adam7) are not supported');
  return { width, height, bitDepth, colorType, interlace };
}

/**
 * Decode an 8-bit non-interlaced PNG buffer (color types 0, 2, 3, 4, 6) into RGBA.
 */
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new PngDecodeError('invalid_signature', 'Buffer does not start with a valid PNG signature');
  }
  let offset = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  let seenIend = false;
  const idatChunks = [];

  while (offset < buf.length) {
    if (offset + 12 > buf.length) throw new PngDecodeError('truncated_chunk', `Truncated PNG chunk header at offset ${offset}`);
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) throw new PngDecodeError('truncated_chunk', `Truncated PNG chunk "${type}" at offset ${offset}`);
    if (buf.readUInt32BE(dataEnd) !== crc32(buf, offset + 4, dataEnd)) {
      throw new PngDecodeError('crc_mismatch', `CRC mismatch in "${type}" chunk at offset ${offset}`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);
    if (!ihdr && type !== 'IHDR') throw new PngDecodeError('missing_ihdr', `Expected IHDR as first chunk, got "${type}"`);
    if (type === 'IHDR') {
      if (ihdr) throw new PngDecodeError('duplicate_ihdr', 'PNG contains duplicate IHDR chunk');
      ihdr = parseIhdr(chunkData, len);
    } else if (type === 'PLTE') {
      if (len === 0 || len % 3 !== 0 || len > 768) throw new PngDecodeError('invalid_palette', `Invalid PLTE chunk length ${len}`);
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!ihdr) throw new PngDecodeError('missing_ihdr', 'PNG is missing IHDR chunk');
  if (!seenIend) throw new PngDecodeError('missing_iend', 'PNG is missing IEND chunk');
  if (idatChunks.length === 0) throw new PngDecodeError('missing_idat', 'PNG is missing IDAT chunk');

  const bpp = BYTES_PER_PIXEL[ihdr.colorType];
  const expectedRawBytes = ihdr.height * (ihdr.width * bpp + 1);
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedRawBytes });
  } catch (err) {
    throw new PngDecodeError('invalid_idat', `Failed to decompress IDAT stream: ${err.message}`);
  }
  const pixels = unfilterScanlines(raw, ihdr.width, ihdr.height, bpp);
  return { width: ihdr.width, height: ihdr.height, data: expandToRgba(pixels, ihdr.width, ihdr.height, ihdr.colorType, palette, trns) };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

/**
 * Encode an RGBA Uint8Array image (`{ width, height, data }`) as an 8-bit PNG Buffer.
 */
export function encodePng({ width, height, data }) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new VisualParityInputError('invalid_dimensions', `Invalid dimensions ${width}x${height}`);
  }
  if (!data || data.length !== width * height * 4) {
    throw new VisualParityInputError('invalid_pixel_buffer', `Expected ${width * height * 4} RGBA bytes`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(data.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIGNATURE, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

/**
 * Bilinearly resize an RGBA image to targetW x targetH using center-aligned sampling.
 */
export function resizeBilinear(img, targetW, targetH) {
  const dstW = Math.max(1, Math.round(targetW));
  const dstH = Math.max(1, Math.round(targetH));
  if (img.width === dstW && img.height === dstH) {
    return { width: dstW, height: dstH, data: new Uint8Array(img.data) };
  }
  const { width: srcW, height: srcH, data: src } = img;
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    const w0y = 1 - fy;
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;
      const w0x = 1 - fx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const k00 = w0x * w0y;
      const k10 = fx * w0y;
      const k01 = w0x * fy;
      const k11 = fx * fy;

      const a = src[i00 + 3] * k00 + src[i10 + 3] * k10 + src[i01 + 3] * k01 + src[i11 + 3] * k11;
      const dst = (y * dstW + x) * 4;
      out[dst + 3] = Math.round(a);
      if (a > 0) {
        for (let c = 0; c < 3; c += 1) {
          const premul =
            src[i00 + c] * src[i00 + 3] * k00 +
            src[i10 + c] * src[i10 + 3] * k10 +
            src[i01 + c] * src[i01 + 3] * k01 +
            src[i11 + c] * src[i11 + 3] * k11;
          out[dst + c] = Math.min(255, Math.max(0, Math.round(premul / a)));
        }
      }
    }
  }
  return { width: dstW, height: dstH, data: out };
}
