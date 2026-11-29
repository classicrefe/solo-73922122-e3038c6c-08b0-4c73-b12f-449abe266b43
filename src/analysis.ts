/**
 * 阈值分析核心（纯逻辑，无 DOM 依赖，便于单测）
 *
 * 规则：
 * - 灰度不高于阈值 t 的像素显黑；纸污框内的像素永远按白底处理，不会显黑。
 * - 黑点按四邻（上/下/左/右）连通。
 * - 每对点对的两个端点在阈值 t 下都必须显黑。
 * - 标注“应连通”的点对，要求两端点在 t 下属于同一个四邻连通块；
 *   标注“应分开”的点对，要求两端点属于不同连通块（且都显黑）。
 *
 * 求解 0..255 中所有满足全部标注的整数阈值时，采用随 t 递增的增量并查集：
 * t 每增加 1，只把灰度恰为 t 且不在纸污框内的像素加入并查集，并与已加入的
 * 四邻合并，避免对 256 个阈值各跑一次完整连通分析。
 */

export type PairKind = 'connected' | 'separated';

export interface Point {
  x: number;
  y: number;
}

export interface PairAnnotation {
  id: number;
  a: Point;
  b: Point;
  kind: PairKind;
}

export interface StainRect {
  id: number;
  /** 左、上，像素坐标，包含边界 */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type PairVerdict = 'connected' | 'separated' | 'not-black' | 'no-pairs';

export interface AnalysisInput {
  /** 逐行灰度，长度 width*height，取值 0..255 */
  gray: Uint8Array;
  width: number;
  height: number;
  pairs: PairAnnotation[];
  stains: StainRect[];
}

export interface PairResult {
  pairId: number;
  /** 每个阈值 t（0..255）下该点对的判定，长度 256 */
  verdicts: Uint8Array;
}

export interface AnalysisResult {
  /** 每个点对的逐阈值判定 */
  pairResults: PairResult[];
  /** 满足全部标注的阈值，升序 */
  validThresholds: number[];
  /** 没有任何点对时为 true，此时所有阈值都视为可用 */
  empty: boolean;
}

/** 判定值在 Uint8Array 中的编码 */
export const VERDICT = {
  connected: 0,
  separated: 1,
  notBlack: 2,
} as const;

export function verdictName(v: number): PairVerdict {
  if (v === VERDICT.connected) return 'connected';
  if (v === VERDICT.separated) return 'separated';
  return 'not-black';
}

class DSU {
  readonly parent: Int32Array;
  readonly size: Int32Array;

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.size = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = -1; // -1 表示尚未加入
  }

  add(i: number): void {
    if (this.parent[i] === -1) {
      this.parent[i] = i;
      this.size[i] = 1;
    }
  }

  active(i: number): boolean {
    return this.parent[i] !== -1;
  }

  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root];
    let cur = i;
    while (this.parent[cur] !== cur) {
      const next = this.parent[cur];
      this.parent[cur] = root;
      cur = next;
    }
    return root;
  }

  union(i: number, j: number): void {
    const ri = this.find(i);
    const rj = this.find(j);
    if (ri === rj) return;
    if (this.size[ri] < this.size[rj]) {
      this.parent[ri] = rj;
      this.size[rj] += this.size[ri];
    } else {
      this.parent[rj] = ri;
      this.size[ri] += this.size[rj];
    }
  }
}

/** 构造纸污掩膜：框内像素为 1，永不显黑 */
export function buildStainMask(
  width: number,
  height: number,
  stains: StainRect[],
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const s of stains) {
    const x0 = Math.max(0, s.x0);
    const y0 = Math.max(0, s.y0);
    const x1 = Math.min(width - 1, s.x1);
    const y1 = Math.min(height - 1, s.y1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) mask[y * width + x] = 1;
    }
  }
  return mask;
}

/**
 * 增量并查集分析全部 256 个阈值。
 */
export function analyze(input: AnalysisInput): AnalysisResult {
  const { gray, width, height, pairs, stains } = input;
  const n = width * height;
  const stainMask = buildStainMask(width, height, stains);

  // 按灰度分桶，灰度为 g 的像素索引放进 bucket[g]
  const buckets: number[][] = Array.from({ length: 256 }, () => []);
  for (let i = 0; i < n; i++) {
    if (!stainMask[i]) buckets[gray[i]].push(i);
  }

  const dsu = new DSU(n);
  const pairResults: PairResult[] = pairs.map((p) => ({
    pairId: p.id,
    verdicts: new Uint8Array(256).fill(VERDICT.notBlack),
  }));
  const validThresholds: number[] = [];

  for (let t = 0; t < 256; t++) {
    // 加入灰度恰为 t 的像素
    for (const idx of buckets[t]) {
      dsu.add(idx);
      const x = idx % width;
      const y = (idx / width) | 0;
      // 与已加入的四邻合并
      if (x > 0) {
        const left = idx - 1;
        if (dsu.active(left)) dsu.union(idx, left);
      }
      if (x < width - 1) {
        const right = idx + 1;
        if (dsu.active(right)) dsu.union(idx, right);
      }
      if (y > 0) {
        const up = idx - width;
        if (dsu.active(up)) dsu.union(idx, up);
      }
      if (y < height - 1) {
        const down = idx + width;
        if (dsu.active(down)) dsu.union(idx, down);
      }
    }

    let allSatisfied = pairs.length > 0;
    for (let k = 0; k < pairs.length; k++) {
      const p = pairs[k];
      const ia = p.a.y * width + p.a.x;
      const ib = p.b.y * width + p.b.x;
      let v: number;
      if (!dsu.active(ia) || !dsu.active(ib)) {
        v = VERDICT.notBlack;
      } else if (dsu.find(ia) === dsu.find(ib)) {
        v = VERDICT.connected;
      } else {
        v = VERDICT.separated;
      }
      pairResults[k].verdicts[t] = v;

      const satisfied =
        v !== VERDICT.notBlack &&
        ((p.kind === 'connected' && v === VERDICT.connected) ||
          (p.kind === 'separated' && v === VERDICT.separated));
      if (!satisfied) allSatisfied = false;
    }
    if (allSatisfied) validThresholds.push(t);
  }

  return {
    pairResults,
    validThresholds,
    empty: pairs.length === 0,
  };
}

/** 判断某个像素在阈值 t 下是否显黑（纸污框内永不显黑） */
export function isBlack(
  idx: number,
  gray: Uint8Array,
  stainMask: Uint8Array,
  t: number,
): boolean {
  return !stainMask[idx] && gray[idx] <= t;
}

/**
 * 在阈值 t 下做 BFS，返回四邻连通 a、b 两点的黑点路径（含两端）。
 * 若两点不全显黑或不连通，返回 null。
 */
export function findPath(
  gray: Uint8Array,
  width: number,
  height: number,
  stains: StainRect[],
  a: Point,
  b: Point,
  t: number,
): Point[] | null {
  const n = width * height;
  const stainMask = buildStainMask(width, height, stains);
  const start = a.y * width + a.x;
  const goal = b.y * width + b.x;
  if (!isBlack(start, gray, stainMask, t) || !isBlack(goal, gray, stainMask, t)) {
    return null;
  }
  if (start === goal) return [a];

  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  visited[start] = 1;

  const neighbors = new Int32Array(4);
  let found = false;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) {
      found = true;
      break;
    }
    const x = cur % width;
    const y = (cur / width) | 0;
    let m = 0;
    if (x > 0) neighbors[m++] = cur - 1;
    if (x < width - 1) neighbors[m++] = cur + 1;
    if (y > 0) neighbors[m++] = cur - width;
    if (y < height - 1) neighbors[m++] = cur + width;
    for (let k = 0; k < m; k++) {
      const nb = neighbors[k];
      if (visited[nb] || !isBlack(nb, gray, stainMask, t)) continue;
      visited[nb] = 1;
      prev[nb] = cur;
      queue[tail++] = nb;
    }
  }
  if (!found) return null;

  const path: Point[] = [];
  let cur = goal;
  while (cur !== -1) {
    path.push({ x: cur % width, y: (cur / width) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  path.reverse();
  return path;
}

/** 把升序阈值数组压缩成区间文本，例如 [0,1,2,3,5,7,8] => "0–3, 5, 7–8" */
export function formatRanges(values: number[]): string {
  if (values.length === 0) return '';
  const parts: string[] = [];
  let start = values[0];
  let prev = values[0];
  for (let i = 1; i <= values.length; i++) {
    const v = i < values.length ? values[i] : -999;
    if (v !== prev + 1) {
      parts.push(start === prev ? `${start}` : `${start}–${prev}`);
      start = v;
    }
    prev = v;
  }
  return parts.join(', ');
}
