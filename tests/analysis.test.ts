import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze,
  buildStainMask,
  findPath,
  formatRanges,
  VERDICT,
  type PairAnnotation,
  type StainRect,
} from '../src/analysis';

/* eslint-disable @typescript-eslint/no-explicit-any */
function expect(actual: any) {
  return {
    toBe: (expected: any) => assert.equal(actual, expected),
    toEqual: (expected: any) => assert.deepEqual(actual, expected),
    toContain: (expected: any) => assert.ok(actual.includes(expected)),
    toContainEqual: (expected: any) =>
      assert.ok(actual.some((v: unknown) => JSON.stringify(v) === JSON.stringify(expected))),
    toBeNull: () => assert.equal(actual, null),
    toBeGreaterThan: (expected: number) => assert.ok(actual > expected),
    not: {
      toBe: (expected: any) => assert.notEqual(actual, expected),
      toContain: (expected: any) => assert.ok(!actual.includes(expected)),
      toBeNull: () => assert.notEqual(actual, null),
    },
  };
}

/** 用字符串画灰度图：'#'=10（深），'.'=255（白），数字为自定义灰度 */
function makeGray(rows: string[], lut: Record<string, number> = {}): {
  gray: Uint8Array;
  width: number;
  height: number;
} {
  const height = rows.length;
  const width = rows[0].length;
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x];
      let v: number;
      if (ch === '#') v = 10;
      else if (ch === '.') v = 255;
      else v = lut[ch] ?? Number(ch);
      gray[y * width + x] = v;
    }
  }
  return { gray, width, height };
}

function pair(id: number, ax: number, ay: number, bx: number, by: number, kind: PairAnnotation['kind']): PairAnnotation {
  return { id, a: { x: ax, y: ay }, b: { x: bx, y: by }, kind };
}

describe('基础连通与阈值判定', () => {
  // 两条竖笔画，中间一桥（灰度 100）
  //   # . #
  //   # b #   b = 灰度 100 的桥
  //   # . #
  const rows = ['#.#', '#b#', '#.#'];
  const { gray, width, height } = makeGray(rows, { b: 100 });

  it('桥未显黑时两点分开；桥显黑后误连', () => {
    const pairs = [pair(1, 0, 1, 2, 1, 'separated')];
    const r = analyze({ gray, width, height, pairs, stains: [] });

    // t < 100：桥白，两侧黑点各自连通，两端点都显黑且分开 -> 满足
    for (let t = 10; t < 100; t++) {
      expect(r.pairResults[0].verdicts[t]).toBe(VERDICT.separated);
    }
    // t >= 100：桥显黑 -> 误连
    for (let t = 100; t < 255; t++) {
      expect(r.pairResults[0].verdicts[t]).toBe(VERDICT.connected);
    }
    // 可用阈值恰好是 10..99
    expect(r.validThresholds).toEqual(Array.from({ length: 90 }, (_, i) => i + 10));
  });

  it('“应连通”标注在桥显黑后才满足', () => {
    const pairs = [pair(1, 0, 1, 2, 1, 'connected')];
    const r = analyze({ gray, width, height, pairs, stains: [] });
    expect(r.validThresholds[0]).toBe(100);
    expect(r.validThresholds).toContain(255);
    expect(r.pairResults[0].verdicts[99]).toBe(VERDICT.separated);
    expect(r.pairResults[0].verdicts[100]).toBe(VERDICT.connected);
  });

  it('端点未显黑时判定为 not-black，且不计入可用阈值', () => {
    // 端点灰度 10，t=0 时不显黑
    const pairs = [pair(1, 0, 1, 2, 1, 'separated')];
    const r = analyze({ gray, width, height, pairs, stains: [] });
    expect(r.pairResults[0].verdicts[0]).toBe(VERDICT.notBlack);
    expect(r.validThresholds).not.toContain(0);
  });
});

describe('误连路径 BFS', () => {
  // 一条带弯折的连通黑线
  //   # # .
  //   . # .
  //   . # #
  const rows = ['##.', '.#.', '.##'];
  const { gray, width, height } = makeGray(rows);

  it('连通时返回四邻路径且每一步相邻', () => {
    const path = findPath(
      gray,
      width,
      height,
      [],
      { x: 0, y: 0 },
      { x: 2, y: 2 },
      128,
    );
    expect(path).not.toBeNull();
    expect(path![0]).toEqual({ x: 0, y: 0 });
    expect(path![path!.length - 1]).toEqual({ x: 2, y: 2 });
    for (let i = 1; i < path!.length; i++) {
      const dx = Math.abs(path![i].x - path![i - 1].x);
      const dy = Math.abs(path![i].y - path![i - 1].y);
      expect(dx + dy).toBe(1); // 四邻
    }
    // 路径上每个像素在该阈值下都显黑
    for (const p of path!) {
      expect(gray[p.y * width + p.x] <= 128).toBe(true);
    }
  });

  it('不连通或端点不显黑时返回 null', () => {
    // 阈值 5：灰度 10 的笔画整体不显黑
    expect(findPath(gray, width, height, [], { x: 0, y: 0 }, { x: 2, y: 2 }, 5)).toBeNull();
    // 两个白点
    expect(findPath(gray, width, height, [], { x: 2, y: 0 }, { x: 0, y: 2 }, 128)).toBeNull();
  });
});

describe('纸污框：改框后可用阈值与路径更新', () => {
  // 两条竖笔画 + 灰度 100 的桥
  const rows = ['#.#', '#b#', '#.#'];
  const { gray, width, height } = makeGray(rows, { b: 100 });
  const pairs = [pair(1, 0, 1, 2, 1, 'separated')];

  it('框住桥后，中等阈值下桥永不显黑、两点保持分开且无路径', () => {
    const stains: StainRect[] = [{ id: 1, x0: 1, y0: 1, x1: 1, y1: 1 }];
    const mask = buildStainMask(width, height, stains);
    expect(mask[1 * width + 1]).toBe(1);

    const r = analyze({ gray, width, height, pairs, stains });
    // t=150：背景（灰度 255）仍为白，桥被框成白底 -> 分开
    expect(r.pairResults[0].verdicts[150]).toBe(VERDICT.separated);
    expect(r.validThresholds).toContain(150);
    expect(r.validThresholds).not.toContain(0); // t=0 端点未显黑

    // 该阈值下找不到连通路径
    const path = findPath(gray, width, height, stains, { x: 0, y: 1 }, { x: 2, y: 1 }, 150);
    expect(path).toBeNull();

    // 注意：t=255 时灰度 255 的背景也显黑，可经上/下背景绕行连通，
    // 单像素纸污框无法在 255 下阻断——这是阈值规则的正确行为
    expect(r.pairResults[0].verdicts[255]).toBe(VERDICT.connected);
    expect(r.validThresholds).not.toContain(255);
  });

  it('框住整列后即使 t=255 也无法绕行，两点保持分开', () => {
    // 中间列全部按白底处理，左、右两列在任何阈值下都不连通
    const stains: StainRect[] = [{ id: 1, x0: 1, y0: 0, x1: 1, y1: 2 }];
    const r = analyze({ gray, width, height, pairs, stains });
    expect(r.pairResults[0].verdicts[255]).toBe(VERDICT.separated);
    expect(r.validThresholds).toContain(255);
    expect(r.validThresholds[0]).toBe(10); // 端点灰度 10，t>=10 才显黑
    expect(
      findPath(gray, width, height, stains, { x: 0, y: 1 }, { x: 2, y: 1 }, 255),
    ).toBeNull();
  });

  it('删除纸污框后恢复误连，可用阈值重新收缩', () => {
    const withStain = analyze({
      gray,
      width,
      height,
      pairs,
      stains: [{ id: 1, x0: 1, y0: 1, x1: 1, y1: 1 }],
    });
    const without = analyze({ gray, width, height, pairs, stains: [] });
    expect(withStain.validThresholds.length).toBeGreaterThan(without.validThresholds.length);
    expect(without.validThresholds).not.toContain(150);
    expect(withStain.validThresholds).toContain(150);

    // 无框时高阈值能找到路径（误连路径可在图上标出）
    const path = findPath(gray, width, height, [], { x: 0, y: 1 }, { x: 2, y: 1 }, 150);
    expect(path).not.toBeNull();
    expect(path).toContainEqual({ x: 1, y: 1 });
  });

  it('框住端点后该端点永不显黑，任何阈值都不可用', () => {
    const stains: StainRect[] = [{ id: 1, x0: 0, y0: 1, x1: 0, y1: 1 }];
    const r = analyze({ gray, width, height, pairs, stains });
    expect(r.validThresholds.length).toBe(0);
    for (let t = 0; t < 256; t++) {
      expect(r.pairResults[0].verdicts[t]).toBe(VERDICT.notBlack);
    }
  });
});

describe('多对点对联合约束', () => {
  const rows = ['#.#', '#b#', '#.#'];
  const { gray, width, height } = makeGray(rows, { b: 100 });

  it('一对要求分开、一对要求连通时不存在可用阈值，但逐对判定仍可查', () => {
    const pairs = [
      pair(1, 0, 0, 2, 0, 'separated'),
      pair(2, 0, 2, 2, 2, 'connected'),
    ];
    const r = analyze({ gray, width, height, pairs, stains: [] });
    expect(r.validThresholds.length).toBe(0);
    // 低阈值：第一对满足（分开），第二对不满足（也分开但要求连通）
    expect(r.pairResults[0].verdicts[50]).toBe(VERDICT.separated);
    expect(r.pairResults[1].verdicts[50]).toBe(VERDICT.separated);
    // 高阈值：两对都连通
    expect(r.pairResults[0].verdicts[200]).toBe(VERDICT.connected);
    expect(r.pairResults[1].verdicts[200]).toBe(VERDICT.connected);
  });

  it('没有点对时所有阈值均可用', () => {
    const r = analyze({ gray, width, height, pairs: [], stains: [] });
    expect(r.empty).toBe(true);
    expect(r.validThresholds.length).toBe(0); // 面板层补全为 0..255
  });
});

describe('区间压缩', () => {
  it('formatRanges', () => {
    expect(formatRanges([])).toBe('');
    expect(formatRanges([5])).toBe('5');
    expect(formatRanges([0, 1, 2, 3, 5, 7, 8])).toBe('0–3, 5, 7–8');
    expect(formatRanges(Array.from({ length: 256 }, (_, i) => i))).toBe('0–255');
  });
});
