#!/usr/bin/env node
// The icon family from one geometry: `node scripts/icon-png.mjs` rewrites vscode/icon.svg, docs/brand/{desk,comms,po,qa}.svg
// and vscode/icon.png. The PNG is drawn here with node:zlib (no image package): a stroke is every pixel within half the
// stroke width of a segment, 4 x 4 samples per pixel. Shortcut: one flat colour on a flat tile, no gradients or fonts.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { isMain, KIT as ROOT } from '../lib/config.mjs';

const STROKE = 1.5;
// Polylines on the 24 px grid; a polyline that ends where it began is closed.
const DESK =[[[3, 9], [21, 9]], [[5, 9], [5, 20]], [[9, 9], [9, 5], [15, 5], [15, 9]]];
const MARKS = {
  comms: [[[12, 13], [22, 13], [22, 19], [16, 19], [14, 21], [14, 19], [12, 19], [12, 13]]],
  po: [[[12, 14], [22, 14], [22, 16.5], [20.5, 17.5], [22, 18.5], [22, 21], [12, 21], [12, 18.5], [13.5, 17.5], [12, 16.5], [12, 14]]],
  qa: [[[12, 18], [15, 21], [22, 14]]],
};
// One accent per product: contrast against #ffffff and #1e1e1e is in docs/brand/README.md.
export const ACCENT = { desk: '#0f766e', comms: '#1d6fd1', po: '#b45309', qa: '#9333ea' };
const TILE ='#1e1e1e';

const closed = (p) => p.length > 2 && p[0][0] === p.at(-1)[0] && p[0][1] === p.at(-1)[1];
const path = (p) => `<path d="M${p.slice(0, closed(p) ? -1 : undefined).map(([x, y]) => `${x} ${y}`).join('L')}${closed(p) ? 'Z' : ''}"/>`;
const svg =(shapes) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round">${shapes.map(path).join('')}</svg>\n`;

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const segDist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

// The desk glyph in the desk accent on a solid tile, SIZE x SIZE, centred on the glyph's own box (3..21 x 5..20).
function png(size = 128, scale = 5, samples = 4) {
  const segs = DESK.flatMap((p) => p.slice(1).map((q, i) => [p[i], q]));
  const [tile, ink] = [rgb(TILE), rgb(ACCENT.desk)], raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
        const ux = 12 +(x + (sx + 0.5) / samples - size / 2) / scale, uy = 12.5 + (y + (sy + 0.5) / samples - size / 2) / scale;
        if (segs.some(([a, b]) => segDist(ux, uy, a, b) <= STROKE / 2)) hit++;
      }
      for (let c = 0; c < 3; c++) raw[y * (size * 3 + 1) + 1 + x * 3 + c] = Math.round(tile[c] + (ink[c] - tile[c]) * hit / samples ** 2);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Every file this script owns, by repo path.
export const files = () => ({
  'vscode/icon.svg': svg(DESK),
  'vscode/icon.png': png(),
  'docs/brand/desk.svg': svg(DESK),
  ...Object.fromEntries(Object.entries(MARKS).map(([name, mark]) => [`docs/brand/${name}.svg`, svg([...DESK, ...mark])])),
});

if (isMain(import.meta.url)) {
  mkdirSync(join(ROOT, 'docs/brand'), { recursive: true });
  for (const [f, body] of Object.entries(files())) writeFileSync(join(ROOT, f), body);
}
