import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// A code-drawn newspaper front page for Thursday 3 December 2026.
// Everything is drawn in this file: its own PNG writer, its own
// raster, its own 5x7 bitmap letterforms, and the page layout.

const PAGE_W = 1024;
const PAGE_H = 1024;

type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const INK: RGB = hexToRgb('#1a1512');
const PAPER: RGB = hexToRgb('#f4efe2');
const RED: RGB = hexToRgb('#b3271e');
const SKY: RGB = hexToRgb('#cfe0f0');
const SEA: RGB = hexToRgb('#1e4f8a');
const NIGHT: RGB = hexToRgb('#111b34');
const LEAF: RGB = hexToRgb('#2f7d33');
const AMBER: RGB = hexToRgb('#e8a020');
const WHITE: RGB = [255, 255, 255];
const SMOKE: RGB = hexToRgb('#8d8578');

// ---- PNG writer -------------------------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(kind: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length);
  for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
  out.set(payload, 8);
  const signed = new Uint8Array(4 + payload.length);
  signed.set(out.subarray(4, 8 + payload.length));
  view.setUint32(8 + payload.length, crc32(signed));
  return out;
}

function encodePng(w: number, h: number, rgb: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, w);
  hv.setUint32(4, h);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour RGB
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0; // filter: none
    raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (1 + w * 3) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  let total = 0;
  for (const p of parts) total += p.length;
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

// ---- Raster -----------------------------------------------------------

class Sheet {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array;

  constructor(w: number, h: number, bg: RGB) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      this.px[i * 3] = bg[0];
      this.px[i * 3 + 1] = bg[1];
      this.px[i * 3 + 2] = bg[2];
    }
  }

  set(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] = c[0];
    this.px[i + 1] = c[1];
    this.px[i + 2] = c[2];
  }

  fill(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.w, x + w);
    const y1 = Math.min(this.h, y + h);
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const i = (yy * this.w + xx) * 3;
        this.px[i] = c[0];
        this.px[i + 1] = c[1];
        this.px[i + 2] = c[2];
      }
    }
  }

  frame(x: number, y: number, w: number, h: number, t: number, c: RGB): void {
    this.fill(x, y, w, t, c);
    this.fill(x, y + h - t, w, t, c);
    this.fill(x, y, t, h, c);
    this.fill(x + w - t, y, t, h, c);
  }

  disc(cx: number, cy: number, r: number, c: RGB): void {
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r * r) this.set(x, y, c);
      }
    }
  }

  // Bresenham line, used for rays, arrows and slanted hull edges.
  line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    let ax = x0;
    let ay = y0;
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(ax, ay, c);
      if (ax === x1 && ay === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        ax += sx;
      }
      if (e2 <= dx) {
        err += dx;
        ay += sy;
      }
    }
  }

  // Eight-ray starburst, the explosion mark used in the scenes.
  burst(cx: number, cy: number, r: number, c: RGB): void {
    this.disc(cx, cy, Math.max(2, Math.floor(r / 3)), c);
    const dirs: Array<[number, number]> = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ];
    for (const [dx, dy] of dirs) {
      this.line(cx, cy, cx + dx * r, cy + dy * r, c);
    }
  }
}

// ---- Bitmap letterforms ----------------------------------------------
// Each glyph is 5 columns by 7 rows, '#' on, '.' off. The page sets
// everything in capitals, so only capitals, digits and punctuation
// are drawn; anything else falls back to a blank.

const GLYPHS: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#..##', '#.#.#', '##..#', '#...#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '...#.', '..#..', '..#..', '..#..'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '.##..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  ';': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.#...'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '%': ['##..#', '##.#.', '...#.', '..#..', '.#...', '#.##.', '#..##'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '&': ['.###.', '#...#', '#...#', '.#.#.', '#.#..', '#.#.#', '.##.#'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  $: ['..#..', '.####', '#.#..', '.###.', '..#.#', '####.', '..#..'],
  '"': ['.#.#.', '.#.#.', '.#.#.', '.....', '.....', '.....', '.....'],
  '*': ['.....', '.#.#.', '..#..', '#####', '..#..', '.#.#.', '.....'],
  '•': ['.....', '.....', '.###.', '.###.', '.###.', '.....', '.....'],
  '°': ['.##..', '#..#.', '.##..', '.....', '.....', '.....', '.....'],
};

function tidy(text: string): string {
  return text
    .toUpperCase()
    .replace(/[’‘]/g, "'")
    .replace(/—/g, '-')
    .replace(/–/g, '-');
}

const CELL = 6; // 5 glyph columns plus one blank column

function textWidth(text: string, scale: number): number {
  return tidy(text).length * CELL * scale - scale;
}

function drawGlyph(s: Sheet, ch: string, x: number, y: number, scale: number, c: RGB): void {
  const rows = GLYPHS[ch];
  if (!rows) return;
  for (let r = 0; r < 7; r++) {
    const row = rows[r];
    for (let col = 0; col < 5; col++) {
      if (row[col] === '#') {
        s.fill(x + col * scale, y + r * scale, scale, scale, c);
      }
    }
  }
}

function drawText(s: Sheet, text: string, x: number, y: number, scale: number, c: RGB): void {
  const clean = tidy(text);
  for (let i = 0; i < clean.length; i++) {
    drawGlyph(s, clean[i], x + i * CELL * scale, y, scale, c);
  }
}

function drawCentred(s: Sheet, text: string, cx: number, y: number, scale: number, c: RGB): void {
  const w = textWidth(text, scale);
  drawText(s, text, cx - Math.floor(w / 2), y, scale, c);
}

// Greedy word wrap on the rendered width; returns the lines.
function wrapLines(text: string, maxW: number, scale: number): string[] {
  const words = tidy(text).split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const trial = cur ? cur + ' ' + word : word;
    if (textWidth(trial, scale) <= maxW || !cur) {
      cur = trial;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Draws a wrapped paragraph; returns the y just below the last line.
function drawPara(
  s: Sheet,
  text: string,
  x: number,
  y: number,
  maxW: number,
  scale: number,
  leading: number,
  c: RGB,
): number {
  const lines = wrapLines(text, maxW, scale);
  for (let i = 0; i < lines.length; i++) {
    drawText(s, lines[i], x, y + i * leading, scale, c);
  }
  return y + lines.length * leading;
}

// ---- Scenes ------------------------------------------------------------
// Small flat illustrations drawn with the raster primitives above.

function drawTanker(s: Sheet, x: number, y: number, w: number, h: number): void {
  const horizon = Math.floor(h * 0.62);
  s.fill(x, y, w, horizon, SKY);
  s.fill(x, y + horizon, w, h - horizon, SEA);
  // Hull with a slanted bow.
  s.fill(x + 24, y + horizon + 4, w - 76, 26, INK);
  s.line(x + w - 52, y + horizon + 4, x + w - 30, y + horizon + 16, INK);
  s.line(x + w - 52, y + horizon + 30, x + w - 30, y + horizon + 16, INK);
  s.fill(x + w - 52, y + horizon + 4, 22, 26, INK);
  // White superstructure and red funnel.
  s.fill(x + w - 96, y + horizon - 26, 58, 30, WHITE);
  s.fill(x + w - 84, y + horizon - 40, 24, 14, RED);
  // Smoke drifting from the funnel.
  s.disc(x + w - 72, y + horizon - 48, 4, SMOKE);
  s.disc(x + w - 62, y + horizon - 56, 3, SMOKE);
  // Fire where the mine struck, amidships.
  s.burst(x + 150, y + horizon - 14, 16, AMBER);
  s.burst(x + 196, y + horizon - 6, 11, RED);
  // The mine itself, low in the water at the bow side.
  const mx = x + 30;
  const my = y + horizon + 40;
  s.disc(mx, my, 6, INK);
  s.line(mx - 9, my, mx + 9, my, INK);
  s.line(mx, my - 9, mx, my + 9, INK);
  // Wake lines.
  s.fill(x + 44, y + h - 8, w - 130, 2, WHITE);
  s.fill(x + 90, y + h - 2, w - 220, 2, WHITE);
}

function drawKyiv(s: Sheet, x: number, y: number, w: number, h: number): void {
  const BUILD: RGB = hexToRgb('#263257');
  s.fill(x, y, w, h, NIGHT);
  const stars: Array<[number, number]> = [
    [0.08, 0.14], [0.22, 0.08], [0.36, 0.2], [0.55, 0.1],
    [0.7, 0.18], [0.85, 0.08], [0.94, 0.24], [0.47, 0.26],
  ];
  for (const [fx, fy] of stars) {
    s.disc(x + Math.floor(fx * w), y + Math.floor(fy * h), 2, WHITE);
  }
  // Rooftops of varying height.
  const tops = [0.42, 0.58, 0.34, 0.5, 0.62, 0.4, 0.55];
  const bw = Math.floor(w / tops.length);
  for (let i = 0; i < tops.length; i++) {
    const top = y + Math.floor(tops[i] * h);
    s.fill(x + i * bw + 2, top, bw - 4, y + h - top, BUILD);
  }
  // Lit windows.
  const wins: Array<[number, number]> = [
    [0.06, 0.62], [0.13, 0.72], [0.2, 0.66], [0.31, 0.56],
    [0.44, 0.7], [0.52, 0.6], [0.63, 0.74], [0.74, 0.62],
    [0.82, 0.7], [0.91, 0.58],
  ];
  for (const [fx, fy] of wins) {
    s.fill(x + Math.floor(fx * w), y + Math.floor(fy * h), 6, 8, AMBER);
  }
  // Blast over the rooftops.
  s.burst(x + Math.floor(w * 0.48), y + Math.floor(h * 0.3), 14, AMBER);
  s.burst(x + Math.floor(w * 0.58), y + Math.floor(h * 0.38), 8, RED);
}

function drawChip(s: Sheet, x: number, y: number, w: number, h: number): void {
  s.fill(x, y, w, h, NIGHT);
  // Green chip with pins, left of the panel.
  const cx = x + 40;
  const cy = y + 24;
  s.fill(cx, cy, 84, 44, LEAF);
  for (let i = 0; i < 4; i++) {
    s.fill(cx - 8, cy + 6 + i * 10, 8, 4, LEAF);
    s.fill(cx + 84, cy + 6 + i * 10, 8, 4, LEAF);
  }
  drawText(s, 'AI', cx + 25, cy + 12, 3, WHITE);
  // Red down arrow in the middle.
  const ax = x + w - 168;
  s.fill(ax + 10, y + 22, 10, 32, RED);
  s.fill(ax, y + 54, 30, 6, RED);
  s.fill(ax + 6, y + 60, 18, 6, RED);
  s.fill(ax + 12, y + 66, 6, 6, RED);
  // The fall, in red.
  drawText(s, '-1.3%', x + w - 112, y + 28, 3, RED);
  drawText(s, 'SHARES', x + w - 112, y + 58, 2, WHITE);
}

// ---- Page ---------------------------------------------------------------

function buildPage(): Sheet {
  const s = new Sheet(PAGE_W, PAGE_H, PAPER);
  s.frame(18, 18, 988, 988, 3, INK);

  // Masthead.
  drawCentred(s, 'THE WORLD IN ONE DAY', 512, 42, 6, INK);
  s.fill(36, 128, 952, 5, RED);
  drawText(s, 'THURSDAY 3 DECEMBER 2026', 36, 142, 2, INK);
  drawText(s, 'ONE IMAGE - TEN STORIES', 988 - textWidth('ONE IMAGE - TEN STORIES', 2), 142, 2, INK);
  s.fill(36, 168, 952, 2, INK);

  // Lead story: the tanker in the Strait of Hormuz.
  drawText(s, 'THE GULF - IRAN WAR', 36, 182, 2, RED);
  drawCentred(s, 'TANKER HITS MINE', 512, 206, 8, INK);
  drawCentred(s, 'IN THE STRAIT OF HORMUZ', 512, 272, 3, INK);
  drawPara(
    s,
    "AN OIL TANKER EXPLODED AND CAUGHT FIRE AFTER HITTING A MINE AS IT SAILED OUT OF THE STRAIT OF HORMUZ, IRAN'S REVOLUTIONARY GUARD NAVY SAID, IN THE LATEST BLOW AS THE WAR AT SEA WIDENS.",
    36, 306, 500, 2, 21, INK,
  );
  drawTanker(s, 556, 306, 432, 130);
  s.fill(36, 462, 952, 2, INK);

  // Second row: Kyiv and the Senate hearing.
  s.fill(510, 478, 2, 280, INK);
  drawText(s, 'UKRAINE', 36, 478, 2, RED);
  drawText(s, 'KYIV HIT AGAIN', 36, 500, 4, INK);
  drawKyiv(s, 36, 540, 466, 92);
  drawPara(
    s,
    'RUSSIAN STRIKES HIT A KYIV SHOPPING CENTRE, KILLING AT LEAST FOUR PEOPLE, MAYOR KLITSCHKO SAID, AND DAMAGED THE GERMAN EMBASSY. UKRAINE SAID IT STRUCK THE TANECO REFINERY IN TATARSTAN, ABOUT 1,000 KM FROM THE FRONT.',
    36, 644, 466, 2, 19, INK,
  );
  drawText(s, 'TECH', 522, 478, 2, RED);
  drawText(s, 'HUANG ON THE HILL', 522, 500, 4, INK);
  drawChip(s, 522, 540, 466, 92);
  drawPara(
    s,
    'NVIDIA CHIEF JENSEN HUANG FACED TOUGH QUESTIONS FROM THE US SENATE BANKING COMMITTEE OVER AN AFFAIR WITH AN ALLEGED CHINESE SPY AND WHETHER ITS CHIPS REACHED CHINA. NVIDIA SHARES FELL 1.3%.',
    522, 644, 466, 2, 19, INK,
  );
  s.fill(36, 770, 952, 2, INK);

  // Third row: markets, Nepal, and the rest of the day.
  s.fill(346, 784, 2, 162, INK);
  s.fill(668, 784, 2, 162, INK);
  drawText(s, 'MARKETS', 36, 784, 2, RED);
  drawText(s, 'BITCOIN TUMBLES 14%', 36, 804, 2, INK);
  drawPara(
    s,
    'BITCOIN FELL NEARLY 14% AND THE CRYPTO MARKET SLIPPED BELOW $2 TRILLION AFTER WASHINGTON AND TECH FIRMS WARNED AI COULD BREAK ENCRYPTION.',
    36, 824, 306, 2, 18, INK,
  );
  drawText(s, 'NEPAL', 358, 784, 2, RED);
  drawText(s, '4,000 DECLARED DEAD', 358, 804, 2, INK);
  drawPara(
    s,
    "NEPAL DECLARED NEARLY 4,000 PEOPLE MISSING SINCE AUGUST'S FLOODS LEGALLY DEAD, SO FAMILIES CAN NOW GET DEATH CERTIFICATES.",
    358, 824, 306, 2, 18, INK,
  );
  drawText(s, 'ALSO ON THE DAY', 680, 784, 2, RED);
  const bullets = [
    'ISRAEL: EISENKOT TO CHALLENGE NETANYAHU',
    'INDIA 177-65: PARLIAMENT GROWS, WOMEN GET SEATS',
    'GAZA FORCE: 500 TROOPS FROM RAFAH IN 60 DAYS',
    'NOVEMBER: FIRST MONTH ABOVE 2C, AT 2.05C',
  ];
  let by = 800;
  for (const b of bullets) {
    drawText(s, '•', 680, by, 2, RED);
    const lines = wrapLines(b, 288, 2);
    for (let i = 0; i < lines.length; i++) {
      drawText(s, lines[i], 698, by + i * 17, 2, INK);
    }
    by += lines.length * 17 + 4;
  }

  // Footer.
  s.fill(36, 956, 952, 2, INK);
  drawCentred(
    s,
    'DRAWN IN CODE - NO PHOTOGRAPHS • SOURCES: REUTERS, AP, COPERNICUS',
    512, 968, 2, INK,
  );
  return s;
}

function main(): void {
  const dir = process.env.MAKEFUN_OUTPUT_DIR ?? 'out';
  mkdirSync(dir, { recursive: true });
  const sheet = buildPage();
  const png = encodePng(PAGE_W, PAGE_H, sheet.px);
  writeFileSync(`${dir}/entry.png`, png);
}

main();
