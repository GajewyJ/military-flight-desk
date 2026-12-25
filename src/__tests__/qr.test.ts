import { describe, it, expect } from 'vitest';
import { qrCapacity, qrEncode, qrSvgPath, type QrMatrix } from '../utils/qr';

const asRows = (m: QrMatrix) => m.modules.map((r) => r.map((d) => (d ? '#' : '.')).join(''));

// "A" with mask 0, version 1. This matrix was decoded with an independent QR reader (OpenCV) when it was made: it is here to
// notice any change in what the encoder produces.
const GOLDEN_A_MASK0 = [
    '#######..###..#######',
    '#.....#.#.###.#.....#',
    '#.###.#...#...#.###.#',
    '#.###.#..#....#.###.#',
    '#.###.#.##..#.#.###.#',
    '#.....#...#.#.#.....#',
    '#######.#.#.#.#######',
    '...........##........',
    '#.#.#.#...##....#..#.',
    '#..###...#....#...##.',
    '.#....#.###.#...#...#',
    '#.#.#....##...#...#..',
    '#.#..##.#.#.#.#.#.#.#',
    '........####.#.#.#.#.',
    '#######....#.###.####',
    '#.....#..#.###.###...',
    '#.###.#.##.#.###.##.#',
    '#.###.#.......#...##.',
    '#.###.#.##..#...#...#',
    '#.....#..##...#...##.',
    '#######.#...#.#.#.###',
];

describe('qrEncode', () => {
  it('makes the matrix that was checked with an independent reader', () => {
    const m = qrEncode('A', { mask: 0 });
    expect(m.version).toBe(1);
    expect(m.size).toBe(21);
    expect(asRows(m)).toEqual(GOLDEN_A_MASK0);
  });

  it('picks the smallest version that holds the text, up to 213 bytes', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(qrCapacity)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
    expect(qrEncode('x'.repeat(14)).version).toBe(1);
    expect(qrEncode('x'.repeat(15)).version).toBe(2);
    expect(qrEncode('x'.repeat(62)).version).toBe(4);
    expect(qrEncode('x'.repeat(63)).version).toBe(5);
    expect(qrEncode('x'.repeat(213)).version).toBe(10);
    expect(qrEncode('x'.repeat(213)).size).toBe(57);
    expect(() => qrEncode('x'.repeat(214))).toThrow(/too long/);
    // The size follows the version, and UTF-8 counts in bytes
    expect(qrEncode('x'.repeat(100)).size).toBe(17 + 4 * qrEncode('x'.repeat(100)).version);
    expect(qrEncode('\u017c'.repeat(8)).version).toBe(qrEncode('x'.repeat(16)).version);
  });

  it('the address of the mobile page is a version 5 code of 37 by 37 modules (or smaller)', () => {
    const m = qrEncode('http://192.168.100.100:8787/?k=0123456789abcdef0123456789abcdef');
    expect(m.version).toBeLessThanOrEqual(5);
    expect(m.size).toBeLessThanOrEqual(37);
  });

  it('has the finder, timing and alignment patterns and the dark module in place, for every mask and several versions', () => {
    for (const text of ['A', 'x'.repeat(30), 'http://192.168.1.2:8787/?k=0123456789abcdef0123456789abcdef', 'y'.repeat(150)]) {
      for (let mask = 0; mask < 8; mask++) {
        const m = qrEncode(text, { mask });
        const n = m.size;
        const g = m.modules;
        // The three finder patterns: dark ring, light ring, dark 3 by 3 centre
        for (const [x0, y0] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
          for (let dy = 0; dy < 7; dy++) {
            for (let dx = 0; dx < 7; dx++) {
              const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
              expect(g[y0 + dy][x0 + dx]).toBe(ring !== 2);
            }
          }
        }
        // Timing patterns between the finders
        for (let i = 8; i < n - 8; i++) {
          expect(g[6][i]).toBe(i % 2 === 0);
          expect(g[i][6]).toBe(i % 2 === 0);
        }
        // The dark module
        expect(g[n - 8][8]).toBe(true);
        // The alignment pattern of version 2 and up, at the lower right
        if (m.version >= 2) {
          const c = n - 7;
          expect(g[c][c]).toBe(true);
          expect(g[c - 1][c - 1]).toBe(false);
          expect(g[c - 2][c - 2]).toBe(true);
        }
      }
    }
  });

  it('writes the format information twice, and it names the mask that was used (BCH checked)', () => {
    const readFormat = (m: QrMatrix, second: boolean) => {
      const n = m.size;
      const g = m.modules;
      let bits = 0;
      const put = (i: number, v: boolean) => {
        if (v) bits |= 1 << i;
      };
      if (!second) {
        for (let i = 0; i <= 5; i++) put(i, g[i][8]);
        put(6, g[7][8]);
        put(7, g[8][8]);
        put(8, g[8][7]);
        for (let i = 9; i < 15; i++) put(i, g[8][14 - i]);
      } else {
        for (let i = 0; i < 8; i++) put(i, g[8][n - 1 - i]);
        for (let i = 8; i < 15; i++) put(i, g[n - 15 + i][8]);
      }
      return bits;
    };
    for (let mask = 0; mask < 8; mask++) {
      const m = qrEncode('http://10.0.0.5:8787/?k=0123456789abcdef0123456789abcdef', { mask });
      const a = readFormat(m, false);
      const b = readFormat(m, true);
      expect(a).toBe(b);
      const data = (a ^ 0x5412) >>> 10;
      expect(data).toBe(mask); // level M is 00, then the three bits of the mask
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      expect(((data << 10) | rem) ^ 0x5412).toBe(a);
    }
  });

  it('chooses a mask by itself, the same every time, and the masks differ', () => {
    const text = 'http://192.168.1.23:8787/?k=0123456789abcdef0123456789abcdef';
    const a = qrEncode(text);
    const b = qrEncode(text);
    expect(a.mask).toBe(b.mask);
    expect(asRows(a)).toEqual(asRows(b));
    const all = new Set(Array.from({ length: 8 }, (_, mask) => asRows(qrEncode(text, { mask })).join('/')));
    expect(all.size).toBe(8);
  });
});

describe('qrSvgPath', () => {
  it('draws every dark module once, with the quiet zone around', () => {
    const m = qrEncode('Hello, world');
    const { path, size } = qrSvgPath(m);
    expect(size).toBe(m.size + 8);
    // Each run of dark modules is one "M x y h w v1 h-w z"; the areas add up to the number of dark modules
    let area = 0;
    for (const run of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
      expect(run[3]).toBe(run[4]);
      area += Number(run[3]);
    }
    expect(area).toBe(m.modules.flat().filter(Boolean).length);
    expect(qrSvgPath(m, 0).size).toBe(m.size);
    expect(path.startsWith('M')).toBe(true);
  });
});
