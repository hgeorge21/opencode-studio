import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function createIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x += 1) {
      const px = rowStart + 1 + x * 4;
      const nx = x / size;
      const ny = y / size;
      // Dark navy-slate gradient background
      let r = Math.round(11 + nx * 14);
      let g = Math.round(14 + ny * 18);
      let b = Math.round(22 + (nx + ny) * 20);

      // Rounded border glow
      const edge = Math.min(nx, 1 - nx, ny, 1 - ny);
      if (edge > 0.05 && edge < 0.085) {
        r = Math.round(59 + nx * 110);
        g = Math.round(130 - ny * 40);
        b = 246;
      }

      // Prompt chevron `>` and underscore `_`
      const inUpperArm = Math.abs((ny - 0.5) - (nx - 0.45)) < 0.045 && nx >= 0.3 && nx <= 0.47 && ny <= 0.52;
      const inLowerArm = Math.abs((ny - 0.5) + (nx - 0.45)) < 0.045 && nx >= 0.3 && nx <= 0.47 && ny >= 0.48;
      const inUnderscore = ny >= 0.6 && ny <= 0.67 && nx >= 0.52 && nx <= 0.72;
      if (inUpperArm || inLowerArm) {
        r = 96;
        g = 165;
        b = 250;
      } else if (inUnderscore) {
        r = 226;
        g = 232;
        b = 240;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.resolve(import.meta.dirname, '../apps/web/public');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), createIconPng(180));
fs.writeFileSync(path.join(outDir, 'icon-192.png'), createIconPng(192));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), createIconPng(512));
console.log('Generated PWA PNG icons in', outDir);
