const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function zlib(data) {
  const cs = new CompressionStream('deflate');
  const stream = new Blob([data]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodePNG(width, height, pixels, channels = 4) {
  const depth = pixels instanceof Uint16Array ? 16 : 8;
  const bpp = channels * (depth / 8);
  const stride = width * bpp;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 0;
    if (depth === 8) {
      raw.set(pixels.subarray(y * width * channels, (y + 1) * width * channels), o + 1);
    } else {
      const row = y * width * channels;
      for (let i = 0; i < width * channels; i++) {
        const v = pixels[row + i];
        raw[o + 1 + 2 * i] = v >> 8;
        raw[o + 2 + 2 * i] = v & 0xff;
      }
    }
  }
  const idat = await zlib(raw);
  const colorType = { 1: 0, 3: 2, 4: 6 }[channels];
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = depth;
  ihdr[9] = colorType;
  const chunks = [chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const total = sig.length + chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of [sig, ...chunks]) { out.set(c, off); off += c.length; }
  return out;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// 8-bit RGB / RGBA, non-interlaced. Returns null for anything else.
// Decoding by hand keeps elevation values exact in every browser (no colour management).
export async function decodePNG(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const parts = [];
  while (o + 8 <= bytes.length) {
    const len = dv.getUint32(o);
    const name = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    if (name === 'IHDR') {
      width = dv.getUint32(o + 8); height = dv.getUint32(o + 12);
      depth = bytes[o + 16]; type = bytes[o + 17]; interlace = bytes[o + 20];
    } else if (name === 'IDAT') parts.push(bytes.subarray(o + 8, o + 8 + len));
    else if (name === 'IEND') break;
    o += 12 + len;
  }
  if (depth !== 8 || interlace || (type !== 2 && type !== 6)) return null;
  const ch = type === 2 ? 3 : 4;
  const joined = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) { joined.set(p, off); off += p.length; }
  const raw = await inflate(joined);
  const stride = width * ch;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride, prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[dst + x - ch] : 0;
      const b = y ? out[prev + x] : 0;
      const c = x >= ch && y ? out[prev + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[dst + x] = v & 255;
    }
  }
  return { width, height, channels: ch, data: out };
}
