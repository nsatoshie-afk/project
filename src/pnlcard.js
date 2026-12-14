// pnlcard.js — draws the shareable PnL card (same layout as the Railway
// version) straight into a palette PNG. Text comes from pre-rendered Inter
// glyphs in glyphs.js, so this runs in a few milliseconds on Workers.

import { GLYPHS } from './glyphs.js';
import { encodeIndexedPng } from './png.js';

const W = 1000;
const H = 560;
const BG_FROM = [0x0b, 0x0e, 0x14];
const BG_TO = [0x13, 0x18, 0x26];
const BANDS = 12;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

const decoded = new Map();
function glyph(style, ch) {
  const set = GLYPHS[style];
  let g = set[ch];
  if (!g) { ch = '?'; g = set['?'] || set['0']; }
  const key = style + ch;
  let d = decoded.get(key);
  if (!d) {
    const [adv, xo, yo, w, h, alpha] = g;
    const a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) {
      const c = alpha.charCodeAt(i);
      a[i] = c < 58 ? c - 48 : c - 87; // '0'-'9', 'a'-'f'
    }
    d = { adv, xo, yo, w, h, a };
    decoded.set(key, d);
  }
  return d;
}

class Card {
  constructor() {
    this.px = new Uint8Array(W * H);
    this.palette = [];
    this.index = new Map();
    this.bgMid = mix(BG_FROM, BG_TO, 0.5);
  }
  color(rgb) {
    const key = rgb.join(',');
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.palette.length;
      if (i > 255) throw new Error('palette full');
      this.palette.push(rgb);
      this.index.set(key, i);
    }
    return i;
  }
  background() {
    const bands = [];
    for (let b = 0; b < BANDS; b++) bands.push(this.color(mix(BG_FROM, BG_TO, b / (BANDS - 1))));
    // Diagonal gradient in BANDS steps: band = floor((x/W + y/H) / 2 * BANDS).
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let x = 0;
      for (let b = 0; b < BANDS && x < W; b++) {
        // first x where the band index exceeds b
        let end = Math.ceil(((2 * (b + 1)) / BANDS - y / H) * W);
        end = Math.max(x, Math.min(W, end));
        if (b === BANDS - 1) end = W;
        this.px.fill(bands[b], row + x, row + end);
        x = end;
      }
    }
  }
  rect(x, y, w, h, rgb) {
    const c = this.color(rgb);
    for (let yy = y; yy < y + h; yy++) this.px.fill(c, yy * W + x, yy * W + x + w);
  }
  textWidth(text, style) {
    let w = 0;
    for (const ch of text) w += glyph(style, ch).adv;
    return w;
  }
  fit(text, style, maxW) {
    if (this.textWidth(text, style) <= maxW) return text;
    let t = text;
    while (t.length > 1 && this.textWidth(t + '…', style) > maxW) t = t.slice(0, -1);
    return t + '…';
  }
  text(str, x, baseline, style, colorHex) {
    const rgb = hex(colorHex);
    const shades = [];
    for (let a = 1; a <= 15; a++) shades[a] = this.color(mix(this.bgMid, rgb, a / 15));
    let pen = x;
    for (const ch of str) {
      const g = glyph(style, ch);
      const gx = Math.round(pen + g.xo);
      const gy = Math.round(baseline + g.yo);
      for (let yy = 0; yy < g.h; yy++) {
        const py = gy + yy;
        if (py < 0 || py >= H) continue;
        for (let xx = 0; xx < g.w; xx++) {
          const a = g.a[yy * g.w + xx];
          if (!a) continue;
          const pxx = gx + xx;
          if (pxx < 0 || pxx >= W) continue;
          this.px[py * W + pxx] = shades[a];
        }
      }
      pen += g.adv;
    }
  }
}

function formatNum(n, decimals = 2) {
  return Number(n).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * trade = { symbol, name, solSpent, solReturned, pnlSol, pnlPct,
 *           entryLabel, exitLabel, holdTimeLabel }
 * Returns a Uint8Array PNG.
 */
export async function generatePnlCard(trade) {
  const c = new Card();
  const isWin = trade.pnlSol >= 0;
  const accent = isWin ? '#22e07a' : '#ff4d4d';

  c.background();
  c.rect(0, 0, W, 8, mix(BG_FROM, hex(accent), 0.12));

  c.text('PAPER TROJAN  ·  DEMO TRADE', 48, 64, 's26', '#8b93a7');
  c.text(c.fit(`$${trade.symbol}`, 'b56', W - 96), 48, 150, 'b56', '#ffffff');
  c.text(c.fit(trade.name || '', 'r26', W - 96), 48, 190, 'r26', '#8b93a7');

  const pctText = `${isWin ? '+' : ''}${formatNum(trade.pnlPct, 1)}%`;
  c.text(pctText, 48, 330, 'b120', accent);
  const solText = `${isWin ? '+' : ''}${formatNum(trade.pnlSol, 3)} SOL`;
  c.text(solText, 48, 385, 's40', accent);

  c.rect(48, 420, W - 96, 1, mix(c.bgMid, [255, 255, 255], 0.08));

  const stats = [
    { label: 'ENTRY MC', value: trade.entryLabel || '-' },
    { label: 'EXIT MC', value: trade.exitLabel || '-' },
    { label: 'SPENT', value: `${formatNum(trade.solSpent, 3)} SOL` },
    { label: 'RETURNED', value: `${formatNum(trade.solReturned, 3)} SOL` },
  ];
  const colWidth = (W - 96) / stats.length;
  stats.forEach((s, i) => {
    const x = Math.round(48 + i * colWidth);
    c.text(s.label, x, 460, 's20', '#5c6579');
    c.text(c.fit(String(s.value), 's26', colWidth - 12), x, 495, 's26', '#e8ebf1');
  });

  c.text(`Hold: ${trade.holdTimeLabel || '-'}   ·   Not real funds — paper trading`, 48, 535, 'r20', '#4a5266');

  return encodeIndexedPng(W, H, c.px, c.palette);
}
