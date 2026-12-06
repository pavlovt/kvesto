/**
 * A small QR Code encoder for survey links: byte mode, error correction level M, versions 1 to 10 (up to 213
 * characters). No dependencies. `qrMatrix` gives the modules, `qrSvg` an image to show or download.
 */

/** Per version at level M: data codewords per block group `[count, dataPerBlock]`, error codewords per block, alignment centres. */
const VERSIONS: { groups: [number, number][]; ec: number; align: number[] }[] = [
  { groups: [[1, 16]], ec: 10, align: [] },
  { groups: [[1, 28]], ec: 16, align: [6, 18] },
  { groups: [[1, 44]], ec: 26, align: [6, 22] },
  { groups: [[2, 32]], ec: 18, align: [6, 26] },
  { groups: [[2, 43]], ec: 24, align: [6, 30] },
  { groups: [[4, 27]], ec: 16, align: [6, 34] },
  { groups: [[4, 31]], ec: 18, align: [6, 22, 38] },
  { groups: [[2, 38], [2, 39]], ec: 22, align: [6, 24, 42] },
  { groups: [[3, 36], [2, 37]], ec: 22, align: [6, 26, 46] },
  { groups: [[4, 43], [1, 44]], ec: 26, align: [6, 28, 50] },
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

/** The error correction codewords for one block of data. */
function reedSolomon(data: number[], count: number): number[] {
  let gen = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] = next[j]! ^ g;
      next[j + 1] = next[j + 1]! ^ mul(g, EXP[i]!);
    });
    gen = next;
  }
  const rest = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < count; i++) rest[i] = rest[i]! ^ mul(gen[i + 1]!, factor);
  }
  return rest;
}

/** BCH remainder: `value` shifted up and divided by `poly`. */
function bch(value: number, poly: number, bits: number): number {
  let v = value << bits;
  const top = 31 - Math.clz32(poly);
  for (let i = 31 - Math.clz32(v); i >= top; i--) if (v & (1 << i)) v ^= poly << (i - top);
  return v;
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** The QR code for `text` as rows of dark (true) and light (false) modules, without the quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const version = VERSIONS.findIndex((v) => {
    const capacity = v.groups.reduce((a, [n, d]) => a + n * d, 0);
    return Math.ceil((4 + (v === VERSIONS[9] ? 16 : 8) + bytes.length * 8) / 8) <= capacity;
  });
  if (version < 0) throw new Error("The link is too long for a QR code (213 characters at most)");
  const spec = VERSIONS[version]!;
  const size = 17 + 4 * (version + 1);
  const capacity = spec.groups.reduce((a, [n, d]) => a + n * d, 0);

  // Data bits: mode 0100, the length, the bytes, a terminator and padding.
  const bits: number[] = [];
  const put = (value: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(4, 4);
  put(bytes.length, version === 9 ? 16 : 8);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0; words.length < capacity; pad++) words.push(pad % 2 ? 0x11 : 0xec);

  // Blocks, their error codewords, and both interleaved.
  const blocks: number[][] = [];
  let at = 0;
  for (const [n, d] of spec.groups) for (let i = 0; i < n; i++, at += d) blocks.push(words.slice(at, at + d));
  const ecs = blocks.map((b) => reedSolomon(b, spec.ec));
  const stream: number[] = [];
  for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i++) for (const b of blocks) if (i < b.length) stream.push(b[i]!);
  for (let i = 0; i < spec.ec; i++) for (const e of ecs) stream.push(e[i]!);
  const dataBits: number[] = [];
  for (const w of stream) put2(dataBits, w, 8);
  if (version >= 1 && version <= 5) for (let i = 0; i < 7; i++) dataBits.push(0);

  // Function patterns.
  const grid: (boolean | null)[][] = Array.from({ length: size }, () => new Array<boolean | null>(size).fill(null));
  const reserved: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r]![c] = dark;
    reserved[r]![c] = true;
  };
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(r0 + r, c0 + c, ring !== 4 && ring !== 2 ? r >= 0 && r <= 6 && c >= 0 && c <= 6 : false);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const r of spec.align) {
    for (const c of spec.align) {
      // Not where a finder pattern is.
      const last = spec.align.at(-1)!;
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  set(size - 8, 8, true); // the dark module
  // Reserve the format and version areas (filled in below).
  for (let i = 0; i < 9; i++) {
    reserved[8]![i] = true;
    reserved[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    reserved[size - 1 - i]![8] = true;
  }
  if (version >= 6) {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) reserved[i]![size - 11 + j] = reserved[size - 11 + j]![i] = true;
  }

  // Data, in the zigzag of two-column strips from the bottom right.
  const cells: [number, number][] = [];
  for (let right = size - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1]) if (!reserved[r]![c]) cells.push([r, c]);
    }
  }

  const build = (mask: number): boolean[][] => {
    const m = grid.map((row) => [...row]) as (boolean | null)[][];
    cells.forEach(([r, c], i) => {
      const dark = dataBits[i] === 1;
      m[r]![c] = MASKS[mask]!(r, c) ? !dark : dark;
    });
    const format = ((0b00 << 3) | mask) << 10 | bch((0b00 << 3) | mask, 0x537, 10);
    const f = (format ^ 0x5412) & 0x7fff;
    const bit = (i: number) => ((f >> i) & 1) === 1;
    for (let i = 0; i < 15; i++) {
      // First copy around the top left finder, second split between the other two.
      const [r1, c1] = i < 6 ? [i, 8] : i < 8 ? [i + 1, 8] : i === 8 ? [8, 7] : [8, 14 - i];
      m[r1]![c1] = bit(i);
      const [r2, c2] = i < 8 ? [8, size - 1 - i] : [size - 15 + i, 8];
      m[r2]![c2] = bit(i);
    }
    if (version >= 6) {
      const v = ((version + 1) << 12) | bch(version + 1, 0x1f25, 12);
      for (let i = 0; i < 18; i++) {
        const dark = ((v >> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = (i % 3) + size - 11;
        m[a]![b] = dark;
        m[b]![a] = dark;
      }
    }
    return m.map((row) => row.map((x) => x === true));
  };

  let best = build(0);
  let bestScore = penalty(best);
  for (let mask = 1; mask < 8; mask++) {
    const candidate = build(mask);
    const score = penalty(candidate);
    if (score < bestScore) [best, bestScore] = [candidate, score];
  }
  return best;
}

function put2(out: number[], value: number, n: number) {
  for (let i = n - 1; i >= 0; i--) out.push((value >> i) & 1);
}

/** The four penalty rules of the standard: runs, blocks, finder-like patterns and the balance of dark modules. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const runs = (get: (i: number, j: number) => boolean) => {
    for (let i = 0; i < n; i++) {
      let run = 1;
      for (let j = 1; j < n; j++) {
        if (get(i, j) === get(i, j - 1)) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  };
  runs((i, j) => m[i]![j]!);
  runs((i, j) => m[j]![i]!);
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r]![c] === m[r]![c + 1] && m[r]![c] === m[r + 1]![c] && m[r]![c] === m[r + 1]![c + 1]) score += 3;
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const matches = (get: (k: number) => boolean) => pattern.every((p, k) => get(k) === p) || pattern.every((p, k) => get(10 - k) === p);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= n - 11; j++) {
      if (matches((k) => m[i]![j + k]!)) score += 40;
      if (matches((k) => m[j + k]![i]!)) score += 40;
    }
  }
  const dark = m.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** An SVG of the QR code for `text`, with the quiet zone of four modules the standard asks for. */
export function qrSvg(text: string, scale = 4): string {
  const m = qrMatrix(text);
  const q = 4;
  const total = m.length + q * 2;
  let path = "";
  m.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (dark) path += `M${c + q} ${r + q}h1v1h-1z`;
    }),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * scale}" height="${total * scale}" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
