#!/usr/bin/env node
// Generates the Sentinel PWA icons (web/sentinel/icon-192.png, icon-512.png, apple-touch-icon.png).
// Dependency-free: raw RGBA pixels -> PNG via node:zlib. Run: node scripts/build-sentinel-icons.mjs
// The mark matches the site favicon emblem: a steel diamond frame with a cyan bolt on dark.

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BG = [14, 20, 23]; // #0E1417
const STEEL = [179, 189, 200]; // #b3bdc8
const CYAN = [65, 226, 255]; // #41e2ff
const BOLT = [
  [0.58, 0.20],
  [0.34, 0.55],
  [0.49, 0.55],
  [0.42, 0.80],
  [0.68, 0.44],
  [0.52, 0.44],
];

function inPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Diamond test: |x - 0.5| + |y - 0.5| <= r
const inDiamond = (x, y, r) => Math.abs(x - 0.5) + Math.abs(y - 0.5) <= r;

function pixelColor(x, y) {
  if (inDiamond(x, y, 0.36)) {
    if (inDiamond(x, y, 0.33)) {
      if (inPolygon(x, y, BOLT)) return CYAN;
      return BG;
    }
    return STEEL;
  }
  return BG;
}

function render(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 2; // 2x2 supersampling for smooth edges
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          const c = pixelColor(x, y);
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      rgba[i] = Math.round(r / n);
      rgba[i + 1] = Math.round(g / n);
      rgba[i + 2] = Math.round(b / n);
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

export function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function buildSentinelIcons({ root } = {}) {
  const rootDir = resolve(root ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const outDir = join(rootDir, "web", "sentinel");
  mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const [name, size] of [
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["apple-touch-icon.png", 180],
  ]) {
    const png = encodePng(size, render(size));
    writeFileSync(join(outDir, name), png);
    files.push({ name, size, bytes: png.length });
  }
  return files;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  for (const f of buildSentinelIcons()) console.log(`wrote web/sentinel/${f.name} (${f.size}px, ${f.bytes} bytes)`);
}
