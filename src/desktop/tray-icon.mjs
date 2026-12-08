import zlib from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const PALETTES = {
  idle: { bg: [24, 24, 27], ring: [82, 82, 91], core: [16, 185, 129] },      // zinc + emerald
  running: { bg: [12, 24, 38], ring: [56, 189, 248], core: [56, 189, 248] }, // deep navy + sky
  attention: { bg: [36, 22, 10], ring: [245, 158, 11], core: [251, 191, 36] }, // dark amber + gold
};

/**
 * Render a crisp circular status badge PNG buffer (default 24x24) for Windows tray & window icon.
 */
export function buildTrayIconPng(variant = "idle", size = 24) {
  const palette = PALETTES[variant] || PALETTES.idle;
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const outerR = size * 0.46;
  const ringR = size * 0.36;
  const coreR = size * 0.19;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const offset = (y * size + x) * 4;
      if (d > outerR + 0.8) {
        rgba[offset + 3] = 0;
        continue;
      }
      const alpha = d <= outerR - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((outerR + 0.8 - d) / 1.3 * 255)));
      let color = palette.bg;
      if (d <= coreR) {
        color = palette.core;
      } else if (d >= ringR && d <= outerR - 1.2) {
        color = palette.ring;
      }
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = alpha;
    }
  }
  return encodePngRgba(size, size, rgba);
}
