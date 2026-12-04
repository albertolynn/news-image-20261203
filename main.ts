// news-image-20261203 — "The World in One Day"
// A newspaper front page summing up the world news of Thursday
// 3 December 2026, drawn entirely in code: a tiny PNG writer,
// a supersampled canvas, and a 5x7 bitmap font. No assets, no
// network, no randomness, so two runs write byte-identical
// out/entry.png.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const SS = 2; // supersample factor: the canvas is drawn at 2x

type RGB = [number, number, number];

// ------------------------------------------------ PNG writer

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(kind: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(payload.length, 0);
  head.write(kind, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(kind, "ascii"), payload])), 0);
  return Buffer.concat([head, payload, tail]);
}

function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0; // filter: none
    rgb.copy(raw, y * (1 + width * 3) + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------ canvas
// All drawing coordinates are final-image pixels; the sheet
// behind them is SS times larger and averaged back down.

class Canvas {
  readonly sw = W * SS;
  readonly sh = H * SS;
  readonly px = new Uint8Array(this.sw * this.sh * 3);

  fill(c: RGB): void {
    for (let i = 0; i < this.px.length; i += 3) {
      this.px[i] = c[0];
      this.px[i + 1] = c[1];
      this.px[i + 2] = c[2];
    }
  }

  put(x: number, y: number, c: RGB): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.sw || iy >= this.sh) return;
    const o = (iy * this.sw + ix) * 3;
    this.px[o] = c[0];
    this.px[o + 1] = c[1];
    this.px[o + 2] = c[2];
  }

  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.round(x * SS);
    const y0 = Math.round(y * SS);
    const x1 = Math.round((x + w) * SS);
    const y1 = Math.round((y + h) * SS);
    for (let iy = y0; iy < y1; iy++)
      for (let ix = x0; ix < x1; ix++) this.put(ix, iy, c);
  }

  disc(cx: number, cy: number, r: number, c: RGB): void {
    const rr = r * SS;
    const x0 = Math.round((cx - r) * SS);
    const x1 = Math.round((cx + r) * SS);
    const y0 = Math.round((cy - r) * SS);
    const y1 = Math.round((cy + r) * SS);
    for (let iy = y0; iy <= y1; iy++) {
      for (let ix = x0; ix <= x1; ix++) {
        const dx = ix + 0.5 - cx * SS;
        const dy = iy + 0.5 - cy * SS;
        if (dx * dx + dy * dy <= rr * rr) this.put(ix, iy, c);
      }
    }
  }

  // Thick segment, stamped as a chain of discs.
  line(x0: number, y0: number, x1: number, y1: number, wd: number, c: RGB): void {
    const dx = (x1 - x0) * SS;
    const dy = (y1 - y0) * SS;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, wd / 2, c);
    }
  }

  // Starburst: rays out of a centre point, alternating colours.
  burst(cx: number, cy: number, r: number, c1: RGB, c2: RGB): void {
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4 + 0.4;
      this.line(cx, cy, cx + r * Math.cos(a), cy + r * Math.sin(a), 2.5, k % 2 ? c1 : c2);
    }
    this.disc(cx, cy, 4.5, [246, 220, 160]);
  }

  // Filled polygon by scanline intersection.
  poly(pts: Array<[number, number]>, c: RGB): void {
    const ys = pts.map((p) => p[1]);
    const top = Math.max(0, Math.floor(Math.min(...ys)));
    const bot = Math.min(H - 1, Math.ceil(Math.max(...ys)));
    for (let y = top; y <= bot; y++) {
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
          xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
        }
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) this.rect(xs[i], y, xs[i + 1] - xs[i], 1, c);
    }
  }

  // Average each SSxSS block down to the final image.
  down(): Buffer {
    const out = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx = 0; sx < SS; sx++) {
            const o = ((y * SS + sy) * this.sw + (x * SS + sx)) * 3;
            r += this.px[o];
            g += this.px[o + 1];
            b += this.px[o + 2];
          }
        }
        const o = (y * W + x) * 3;
        out[o] = Math.round(r / (SS * SS));
        out[o + 1] = Math.round(g / (SS * SS));
        out[o + 2] = Math.round(b / (SS * SS));
      }
    }
    return out;
  }
}

// ------------------------------------------------ bitmap font
// 5 wide, 7 tall; '#' is a filled cell. Everything is set in
// capitals; the text writer upper-cases its input.

const GLYPHS: Record<string, string[]> = {
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
  C: [" ####", "#    ", "#    ", "#    ", "#    ", "#    ", " ####"],
  D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  G: [" ####", "#    ", "#    ", "# ###", "#   #", "#   #", " ### "],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  I: [" ### ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  J: ["  ###", "   # ", "   # ", "   # ", "   # ", "#  # ", " ##  "],
  K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
  L: ["#    ", "#    ", "#    ", "#    ", "#    ", "#    ", "#####"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  N: ["#   #", "##  #", "##  #", "# # #", "#  ##", "#  ##", "#   #"],
  O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
  R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
  U: ["#   #", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
  W: ["#   #", "#   #", "#   #", "# # #", "# # #", "## ##", "#   #"],
  X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
  Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
  Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "# #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#### ", "    #", "    #", " ### ", "    #", "    #", "#### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": [" ### ", "#    ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "   # ", "  #  ", "  #  ", "  #  "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "    #", " ### "],
  ".": ["     ", "     ", "     ", "     ", "     ", " ##  ", " ##  "],
  ",": ["     ", "     ", "     ", "     ", " ##  ", " ##  ", " #   "],
  ":": ["     ", " ##  ", " ##  ", "     ", " ##  ", " ##  ", "     "],
  ";": ["     ", " ##  ", " ##  ", "     ", " ##  ", " ##  ", " #   "],
  "'": ["  #  ", "  #  ", " #   ", "     ", "     ", "     ", "     "],
  "-": ["     ", "     ", "     ", " ### ", "     ", "     ", "     "],
  "(": ["   ##", "  #  ", " #   ", " #   ", " #   ", "  #  ", "   ##"],
  ")": ["##   ", "  #  ", "   # ", "   # ", "   # ", "  #  ", "##   "],
  "/": ["    #", "    #", "   # ", "  #  ", " #   ", "#    ", "#    "],
  "+": ["     ", "  #  ", "  #  ", " ### ", "  #  ", "  #  ", "     "],
  "=": ["     ", "     ", " ### ", "     ", " ### ", "     ", "     "],
  "!": ["  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "     ", "  #  "],
  "?": [" ### ", "#   #", "    #", "   # ", "  #  ", "     ", "  #  "],
  "%": ["#   #", "#  # ", "   # ", "  #  ", " #   ", "#  # ", "#   #"],
  $: ["  #  ", " ####", "# #  ", " ### ", "  # #", "#### ", "  #  "],
  "•": ["     ", "     ", " ##  ", " ##  ", "     ", "     ", "     "],
  '"': [" # # ", " # # ", "     ", "     ", "     ", "     ", "     "],
};

function glyphUnit(size: number): number {
  return size / 7;
}

// Advance of one character, in final pixels (5 cells + 1 gap).
function advance(size: number, tracking = 0): number {
  return 6 * glyphUnit(size) + tracking;
}

function textWidth(raw: string, size: number, tracking = 0): number {
  let w = 0;
  for (const ch of raw.toUpperCase()) {
    w += ch === " " ? 3 * glyphUnit(size) + tracking : advance(size, tracking);
  }
  return w - tracking;
}

function drawGlyph(cv: Canvas, ch: string, x: number, y: number, size: number, c: RGB): void {
  const g = GLYPHS[ch];
  if (!g) return;
  const u = glyphUnit(size);
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 5; col++) {
      if (g[row][col] === "#") cv.rect(x + col * u, y + row * u, u + 0.5, u + 0.5, c);
    }
  }
}

type Align = "left" | "center" | "right";

function drawText(
  cv: Canvas,
  raw: string,
  x: number,
  y: number,
  size: number,
  c: RGB,
  align: Align = "left",
  tracking = 0,
): void {
  const str = raw.toUpperCase();
  const w = textWidth(str, size, tracking);
  let cx = x;
  if (align === "center") cx = x - w / 2;
  if (align === "right") cx = x - w;
  for (const ch of str) {
    if (ch === " ") {
      cx += 3 * glyphUnit(size) + tracking;
      continue;
    }
    drawGlyph(cv, ch, cx, y, size, c);
    cx += advance(size, tracking);
  }
}

// Greedy word wrap into lines that fit maxWidth.
function wrapLines(str: string, size: number, maxWidth: number, tracking = 0): string[] {
  const words = str.toUpperCase().split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const trial = cur ? cur + " " + word : word;
    if (textWidth(trial, size, tracking) <= maxWidth || !cur) cur = trial;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Draw wrapped lines; returns the y just below the last line.
function para(
  cv: Canvas,
  raw: string,
  x: number,
  y: number,
  size: number,
  maxWidth: number,
  c: RGB,
  leading = 1.5,
): number {
  let yy = y;
  for (const line of wrapLines(raw, size, maxWidth)) {
    drawText(cv, line, x, yy, size, c);
    yy += size * leading;
  }
  return yy;
}

// ------------------------------------------------ palette

const PAPER: RGB = [247, 242, 230];
const PANEL: RGB = [233, 227, 211];
const INK: RGB = [26, 22, 17];
const BODY: RGB = [52, 46, 38];
const RED: RGB = [178, 34, 22];
const BLUE: RGB = [30, 80, 160];
const GREY: RGB = [110, 102, 88];
const CREAM: RGB = [252, 250, 244];
const NAVY: RGB = [16, 24, 48];
const SKY: RGB = [216, 228, 238];
const SEA: RGB = [32, 74, 120];
const ORANGE: RGB = [214, 110, 24];
const GOLD: RGB = [212, 164, 32];
const GREEN: RGB = [40, 120, 70];

function rule(cv: Canvas, x: number, y: number, w: number, h: number, c: RGB = INK): void {
  cv.rect(x, y, w, h, c);
}

// ------------------------------------------------ scenes

// A tanker on a grey sea, a spiked mine drifting beside it,
// flames rising from the deck where the blast hit.
function tankerScene(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h * 0.55, SKY);
  cv.rect(x, y + h * 0.55, w, h * 0.45, SEA);
  // Hull and deck.
  cv.poly(
    [
      [x + w * 0.08, y + h * 0.55],
      [x + w * 0.92, y + h * 0.55],
      [x + w * 0.88, y + h * 0.86],
      [x + w * 0.12, y + h * 0.86],
    ],
    [40, 40, 44],
  );
  cv.rect(x + w * 0.7, y + h * 0.3, w * 0.14, h * 0.25, CREAM);
  cv.rect(x + w * 0.73, y + h * 0.18, w * 0.05, h * 0.13, RED);
  // Smoke puffs from the funnel.
  cv.disc(x + w * 0.76, y + h * 0.1, 3, GREY);
  cv.disc(x + w * 0.79, y + h * 0.05, 2.5, GREY);
  // Flames above the deck, mid-ship.
  cv.burst(x + w * 0.45, y + h * 0.42, 14, ORANGE, GOLD);
  cv.burst(x + w * 0.55, y + h * 0.47, 9, ORANGE, GOLD);
  // The mine, spiked and black, with a splash ring.
  const mx = x + w * 0.07;
  const my = y + h * 0.74;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    cv.line(mx + 4 * Math.cos(a), my + 4 * Math.sin(a), mx + 9 * Math.cos(a), my + 9 * Math.sin(a), 2, INK);
  }
  cv.disc(mx, my, 5, INK);
  cv.line(mx - 12, my + 9, mx + 12, my + 9, 2, CREAM);
  // Wave lines.
  cv.line(x + w * 0.3, y + h * 0.8, x + w * 0.5, y + h * 0.8, 2, CREAM);
  cv.line(x + w * 0.55, y + h * 0.92, x + w * 0.8, y + h * 0.92, 2, CREAM);
}

// A night skyline over Kyiv: dark blocks, one burning.
function kyivScene(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, NAVY);
  const stars: Array<[number, number]> = [
    [0.06, 0.14], [0.18, 0.08], [0.3, 0.18], [0.44, 0.1], [0.56, 0.16],
    [0.68, 0.08], [0.8, 0.15], [0.92, 0.1], [0.12, 0.32], [0.5, 0.3],
    [0.66, 0.36], [0.86, 0.32], [0.26, 0.42], [0.38, 0.5],
  ];
  for (const [fx, fy] of stars) cv.disc(x + fx * w, y + fy * h, 1.6, [210, 210, 190]);
  // Rooftops.
  const blocks: Array<[number, number, number]> = [
    [0.02, 0.55, 0.16],
    [0.2, 0.38, 0.14],
    [0.36, 0.62, 0.18],
    [0.56, 0.42, 0.14],
    [0.72, 0.58, 0.12],
    [0.86, 0.46, 0.12],
  ];
  for (const [fx, fy, fw] of blocks) {
    cv.rect(x + fx * w, y + fy * h, fw * w, (1 - fy) * h, [8, 12, 26]);
  }
  // Fire over the middle block and smoke above it.
  cv.burst(x + w * 0.45, y + h * 0.5, 11, ORANGE, GOLD);
  cv.disc(x + w * 0.43, y + h * 0.3, 3, GREY);
  cv.disc(x + w * 0.47, y + h * 0.2, 2.5, GREY);
  // Lit windows.
  for (const [fx, fy] of [[0.08, 0.68], [0.24, 0.55], [0.6, 0.6], [0.9, 0.62]] as Array<[number, number]>) {
    cv.rect(x + fx * w, y + fy * h, 4, 5, GOLD);
  }
}

// A chip on a dark board, with a red falling arrow: the market
// verdict on a day of Senate questions.
function chipScene(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [24, 34, 58]);
  const cx = x + w * 0.26;
  const cy = y + h * 0.5;
  const s = 17;
  // Pins.
  for (let k = -1; k <= 1; k++) {
    cv.rect(cx - s - 7, cy + k * 10 - 1.5, 7, 3, GOLD);
    cv.rect(cx + s, cy + k * 10 - 1.5, 7, 3, GOLD);
  }
  cv.rect(cx - s, cy - s, s * 2, s * 2, GREEN);
  cv.rect(cx - s + 4, cy - s + 4, s * 2 - 8, s * 2 - 8, [24, 90, 52]);
  drawText(cv, "AI", cx, cy - 7, 15, CREAM, "center");
  // Falling arrow, pointing down: the market verdict.
  const ax = x + w * 0.52;
  const ay = y + 7;
  cv.poly(
    [
      [ax + 2, ay],
      [ax + 14, ay],
      [ax + 14, ay + 20],
      [ax + 26, ay + 20],
      [ax + 8, ay + 44],
      [ax - 10, ay + 20],
      [ax + 2, ay + 20],
    ],
    RED,
  );
  drawText(cv, "-1.3%", x + w * 0.74, y + 8, 16, RED);
  drawText(cv, "SHARES", x + w * 0.74, y + 28, 10, GREY);
}

// ------------------------------------------------ the page

function drawPage(): Canvas {
  const cv = new Canvas();
  cv.fill(PAPER);
  // Outer frame.
  rule(cv, 24, 24, W - 48, 3);
  rule(cv, 24, H - 27, W - 48, 3);
  rule(cv, 24, 24, 3, H - 48);
  rule(cv, W - 27, 24, 3, H - 48);

  // Masthead.
  drawText(cv, "THE WORLD IN ONE DAY", W / 2, 44, 46, INK, "center", 3);
  rule(cv, 36, 102, W - 72, 4, RED);
  drawText(cv, "THURSDAY 3 DECEMBER 2026", 36, 114, 15, BODY);
  drawText(cv, "ONE IMAGE - TEN STORIES", W - 36, 114, 15, BODY, "right");
  rule(cv, 36, 136, W - 72, 1, GREY);

  // Lead: the Gulf.
  drawText(cv, "THE GULF - IRAN WAR", 36, 150, 16, RED, "left", 2);
  drawText(cv, "TANKER HITS MINE", 36, 172, 64, INK);
  drawText(cv, "IN THE STRAIT OF HORMUZ", 36, 246, 20, BODY);
  para(
    cv,
    "An oil tanker exploded and caught fire after hitting a sea mine while leaving the Strait of Hormuz, Iran's Revolutionary Guard navy said. Iran also struck ships and US drones in the strait as the war at sea widened.",
    36, 278, 15, 500, BODY, 1.45,
  );
  tankerScene(cv, 560, 278, 428, 152);

  rule(cv, 36, 446, W - 72, 2);

  // Middle: Kyiv and Nvidia.
  drawText(cv, "UKRAINE", 36, 460, 16, RED, "left", 2);
  drawText(cv, "KYIV HIT AGAIN", 36, 482, 26, INK);
  kyivScene(cv, 52, 516, 430, 58);
  para(
    cv,
    "Russian strikes hit a shopping centre in Kyiv, killing at least four, the mayor said, and damaged the German embassy. Ukraine said it struck a refinery in Tatarstan, 1,000 km from the front.",
    36, 582, 14, 462, BODY,
  );
  drawText(cv, "TECH", 526, 460, 16, RED, "left", 2);
  drawText(cv, "HUANG ON THE HILL", 526, 482, 26, INK);
  chipScene(cv, 542, 516, 430, 58);
  para(
    cv,
    "Nvidia chief Jensen Huang was grilled by senators over an affair with an alleged Chinese spy and whether its chips reached China. He denied selling restricted chips to diverters. Shares fell 1.3%.",
    526, 582, 14, 462, BODY,
  );

  rule(cv, 36, 720, W - 72, 2);

  // Bottom: two columns and the also-list.
  const cols = [36, 362, 688];
  rule(cv, 349, 734, 1, 206, GREY);
  rule(cv, 675, 734, 1, 206, GREY);

  drawText(cv, "MARKETS", cols[0], 734, 16, RED, "left", 2);
  drawText(cv, "BITCOIN TUMBLES 14%", cols[0], 754, 18, INK);
  para(
    cv,
    "Bitcoin fell nearly 14%, dragging the crypto market below $2 trillion, after the US government and tech firms warned that AI advances threaten encryption.",
    cols[0], 786, 14, 300, BODY, 1.45,
  );

  drawText(cv, "NEPAL", cols[1], 734, 16, RED, "left", 2);
  drawText(cv, "4,000 DECLARED DEAD", cols[1], 754, 18, INK);
  para(
    cv,
    "Nepal declared nearly 4,000 people missing since August's floods legally dead, clearing the way for death certificates.",
    cols[1], 786, 14, 300, BODY, 1.45,
  );

  drawText(cv, "ALSO ON THE DAY", cols[2], 734, 16, RED, "left", 2);
  let yy = 758;
  for (const item of [
    "ISRAEL: EISENKOT BACK ON TRACK TO UNSEAT NETANYAHU",
    "INDIA VOTES 177-65 TO EXPAND PARLIAMENT",
    "GAZA FORCE TO DEPLOY 500 TROOPS IN 60 DAYS",
    "NOVEMBER HOTTEST MONTH ON RECORD, FIRST ABOVE 2C",
  ]) {
    yy = para(cv, "• " + item, cols[2], yy, 13, 300, BODY, 1.5) + 6;
  }

  // Footer.
  rule(cv, 36, 950, W - 72, 2);
  drawText(
    cv,
    "DRAWN IN CODE - NO PHOTOGRAPHS • SOURCES: REUTERS, AP, JUST SECURITY, COPERNICUS • 3 DECEMBER 2026",
    W / 2, 962, 12, GREY, "center",
  );
  return cv;
}

// ------------------------------------------------ run

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
mkdirSync(outDir, { recursive: true });
const png = encodePng(W, H, drawPage().down());
writeFileSync(join(outDir, "entry.png"), png);
console.log(`wrote ${join(outDir, "entry.png")} (${png.length} bytes, ${W}x${H})`);
