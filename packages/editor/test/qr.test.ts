import { describe, expect, it } from "vitest";
import { qrMatrix, qrSvg } from "../src/lib/qr.js";

/** Reads a QR code back the way a scanner does: format info, unmasking, data codewords, de-interleaving, byte mode. */
function decode(m: boolean[][]): string {
  const n = m.length;
  const version = (n - 17) / 4;
  // The format info says which mask; check both copies agree and the level is M.
  const first = [...Array(6).keys()].map((i) => m[i]![8]!).concat([m[7]![8]!, m[8]![8]!, m[8]![7]!], [9, 10, 11, 12, 13, 14].map((i) => m[8]![14 - i]!));
  const second = [...Array(8).keys()].map((i) => m[8]![n - 1 - i]!).concat([8, 9, 10, 11, 12, 13, 14].map((i) => m[n - 15 + i]![8]!));
  const toNum = (bits: boolean[]) => bits.reduce((a, b, i) => a | ((b ? 1 : 0) << i), 0);
  expect(toNum(first)).toBe(toNum(second));
  const format = toNum(first) ^ 0x5412;
  expect(format >> 13).toBe(0); // level M
  const mask = (format >> 10) & 7;
  const masks = [
    (r: number, c: number) => (r + c) % 2 === 0,
    (r: number) => r % 2 === 0,
    (_: number, c: number) => c % 3 === 0,
    (r: number, c: number) => (r + c) % 3 === 0,
    (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  // Which modules belong to function patterns: rebuilt from the same rules.
  const fn = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const mark = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < n && c < n) fn[r]![c] = true;
  };
  mark(0, 0, 9, 9);
  mark(0, n - 8, 9, 8);
  mark(n - 8, 0, 8, 9);
  mark(6, 0, 1, n);
  mark(0, 6, n, 1);
  const align: Record<number, number[]> = { 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
  const centres = align[version] ?? [];
  for (const r of centres) for (const c of centres) if (!((r === 6 && c === 6) || (r === 6 && c === centres.at(-1)) || (r === centres.at(-1) && c === 6))) mark(r - 2, c - 2, 5, 5);
  if (version >= 7) {
    mark(0, n - 11, 6, 3);
    mark(n - 11, 0, 3, 6);
  }
  const bits: number[] = [];
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (const c of [right, right - 1]) if (!fn[r]![c]) bits.push(m[r]![c]! !== masks[mask]!(r, c) ? 1 : 0);
    }
  }
  const words: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  // Level M block layout of the versions we make.
  const layout: Record<number, { blocks: number[]; ec: number }> = {
    1: { blocks: [16], ec: 10 }, 2: { blocks: [28], ec: 16 }, 3: { blocks: [44], ec: 26 }, 4: { blocks: [32, 32], ec: 18 },
    5: { blocks: [43, 43], ec: 24 }, 6: { blocks: [27, 27, 27, 27], ec: 16 }, 7: { blocks: [31, 31, 31, 31], ec: 18 },
    8: { blocks: [38, 38, 39, 39], ec: 22 }, 9: { blocks: [36, 36, 36, 37, 37], ec: 22 }, 10: { blocks: [43, 43, 43, 43, 44], ec: 26 },
  };
  const { blocks } = layout[version]!;
  const data: number[][] = blocks.map(() => []);
  let at = 0;
  for (let i = 0; i < Math.max(...blocks); i++) blocks.forEach((len, b) => i < len && data[b]!.push(words[at++]!));
  // Every block, data and error codewords together, must have zero syndromes: that is what a scanner checks.
  const { ec } = layout[version]!;
  const parity: number[][] = blocks.map(() => []);
  for (let i = 0; i < ec; i++) blocks.forEach((_, b) => parity[b]!.push(words[at++]!));
  const exp: number[] = [];
  const log: number[] = [];
  for (let i = 0, x = 1; i < 255; i++, x = x & 0x80 ? (x << 1) ^ 0x11d : x << 1) {
    exp[i] = x;
    log[x] = i;
  }
  blocks.forEach((_, b) => {
    const poly = [...data[b]!, ...parity[b]!];
    for (let j = 0; j < ec; j++) {
      let sum = 0;
      poly.forEach((cw, k) => {
        if (cw) sum ^= exp[(log[cw]! + j * (poly.length - 1 - k)) % 255]!;
      });
      expect(sum, `block ${b} syndrome ${j}`).toBe(0);
    }
  });
  const stream = data.flat().flatMap((w) => [...Array(8).keys()].map((i) => (w >> (7 - i)) & 1));
  const take = (from: number, count: number) => parseInt(stream.slice(from, from + count).join("") || "0", 2);
  expect(take(0, 4)).toBe(4); // byte mode
  const lenBits = version >= 10 ? 16 : 8;
  const length = take(4, lenBits);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = take(4 + lenBits + i * 8, 8);
  return new TextDecoder().decode(out);
}

describe("qr codes", () => {
  it("reads back as the link it was made from, for every size", () => {
    const base = "https://surveys.example.com/s/customer-feedback";
    for (const extra of [0, 3, 20, 50, 70, 100, 120, 140, 160]) {
      const text = base + "?x=" + "a".repeat(extra);
      const m = qrMatrix(text);
      expect(decode(m), `${text.length} characters`).toBe(text);
    }
    const unicode = "https://example.com/s/анкета";
    expect(decode(qrMatrix(unicode))).toBe(unicode);
  });

  it("has the finder patterns and the right size for the version", () => {
    const m = qrMatrix("https://example.com/s/a");
    expect(m.length).toBe(25); // version 2
    for (const [r, c] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]] as const) {
      expect(m[r + 3]![c + 3]).toBe(true);
      expect(m[r + 1]![c + 1]).toBe(false);
      expect(m[r]![c]).toBe(true);
      expect(m[r + 6]![c + 6]).toBe(true);
    }
  });

  it("a damaged module fails the error correction check", () => {
    const text = "https://example.com/s/check";
    const m = qrMatrix(text).map((row) => [...row]);
    expect(decode(m)).toBe(text);
    const r = m.length - 3;
    const c = m.length - 1;
    m[r]![c] = !m[r]![c];
    expect(() => decode(m)).toThrow(/syndrome/);
  });

  it("refuses a link too long, and makes an svg with a quiet zone", () => {
    expect(() => qrMatrix("https://example.com/" + "a".repeat(300))).toThrow(/too long/);
    const svg = qrSvg("https://example.com/s/a");
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain('viewBox="0 0 33 33"');
  });
});
