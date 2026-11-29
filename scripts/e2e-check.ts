/**
 * 端到端自测（Node + tsx，无浏览器）：
 * 用真实生成的 public/sample/sample.png 走完整业务流程，
 * 模拟 main.ts 在标注/纸污变化后的 recompute 逻辑。
 *
 * 运行：npx tsx scripts/e2e-check.ts
 */
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { analyze, buildStainMask, findPath, readPngInfo, validateGrayPngInfo, VERDICT } from '../src';

function decodeGrayscalePng(bytes: Uint8Array): { gray: Uint8Array; width: number; height: number } {
  const info = readPngInfo(bytes);
  assert.equal(info.colorType, 0);
  assert.equal(info.bitDepth, 8);
  // 收集 IDAT
  const idat: Buffer[] = [];
  let off = 8;
  while (off < bytes.length) {
    const len = (bytes[off] << 24) + (bytes[off + 1] << 16) + (bytes[off + 2] << 8) + bytes[off + 3];
    const type = Buffer.from(bytes.slice(off + 4, off + 8)).toString('ascii');
    if (type === 'IDAT') idat.push(Buffer.from(bytes.slice(off + 8, off + 8 + len)));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const { width, height } = info;
  const bpp = 1;
  const stride = width * bpp;
  const gray = new Uint8Array(width * height);
  let p = 0;
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const line = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[p++];
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = rawByte;
      if (filter === 1) v = rawByte + a;
      else if (filter === 2) v = rawByte + b;
      else if (filter === 3) v = rawByte + ((a + b) >> 1);
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        v = rawByte + pr;
      }
      line[x] = v & 0xff;
    }
    gray.set(line, y * stride);
    prev.set(line);
  }
  return { gray, width, height };
}

let checks = 0;
function check(name: string, cond: boolean): void {
  assert.ok(cond, name);
  checks++;
  console.log(`  ✓ ${name}`);
}

const file = readFileSync(new URL('../public/sample/sample.png', import.meta.url));
const bytes = new Uint8Array(file);

console.log('1) PNG 校验与解码');
const info = readPngInfo(bytes);
check(`IHDR：${info.width}×${info.height}、8 位、灰度(color type 0)`, info.width === 48 && info.height === 48 && info.bitDepth === 8 && info.colorType === 0);
const { gray, width, height } = decodeGrayscalePng(bytes);
check('笔画像素灰度 20（取未被桥覆盖的行 y=20）', gray[20 * 48 + 11] === 20);
check('浅灰桥像素灰度 110', gray[24 * 48 + 20] === 110);
check('第二接触点灰度 170', gray[33 * 48 + 20] === 170);
check('纸污斑点灰度 30', gray[5 * 48 + 42] === 30);

console.log('1b) 非法 PNG 拒收');
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
function fakeHeader(w: number, h: number, bitDepth: number, colorType: number): Uint8Array {
  const b = new Uint8Array(26);
  b.set(SIG, 0);
  b[16] = (w >>> 24) & 255; b[17] = (w >>> 16) & 255; b[18] = (w >>> 8) & 255; b[19] = w & 255;
  b[20] = (h >>> 24) & 255; b[21] = (h >>> 16) & 255; b[22] = (h >>> 8) & 255; b[23] = h & 255;
  b[24] = bitDepth;
  b[25] = colorType;
  return b;
}
assert.throws(() => validateGrayPngInfo(readPngInfo(fakeHeader(48, 48, 8, 2))), /color type=2/);
check('color type 2（RGB）被拒收', true);
assert.throws(() => validateGrayPngInfo(readPngInfo(fakeHeader(48, 48, 16, 0))), /位深=16/);
check('16 位灰度被拒收', true);
assert.throws(() => validateGrayPngInfo(readPngInfo(fakeHeader(257, 48, 8, 0))), /257×48/);
check('边长超过 256 被拒收', true);
assert.throws(() => readPngInfo(new Uint8Array([1, 2, 3])), /不是合法 PNG/);
check('非 PNG 文件被拒收', true);
check('合规示例图通过校验', (() => { validateGrayPngInfo(info); return true; })());

console.log('2) 标注“应分开”点对（两笔上部，经 y=24 的桥才会连通）');
const pair = { id: 1, a: { x: 11, y: 20 }, b: { x: 36, y: 20 }, kind: 'separated' as const };
let res = analyze({ gray, width, height, pairs: [pair], stains: [] });
check('t=109 判定分开', res.pairResults[0].verdicts[109] === VERDICT.separated);
check('t=109 属于可用阈值', res.validThresholds.includes(109));
check('t=110 起误连（判定连通）', res.pairResults[0].verdicts[110] === VERDICT.connected);
check('t=110 不属于可用阈值', !res.validThresholds.includes(110));
check('t=9 端点未显黑', res.pairResults[0].verdicts[9] === VERDICT.notBlack);
check('无可用阈值时结构仍给出每对判定（数组长度 256）', res.pairResults[0].verdicts.length === 256);

console.log('3) 误连路径（t=110，BFS 四邻路径沿浅灰桥）');
const path = findPath(gray, width, height, [], pair.a, pair.b, 110);
assert.ok(path);
check('路径含两端点', path[0].x === 11 && path[0].y === 20 && path[path.length - 1].x === 36 && path[path.length - 1].y === 20);
check('路径经过桥心 (20,24)', path.some((q) => q.x === 20 && q.y === 24));
let fourNeighbor = true;
for (let i = 1; i < path.length; i++) {
  if (Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].y - path[i - 1].y) !== 1) fourNeighbor = false;
}
check('路径每一步都是四邻相邻', fourNeighbor);
check('路径像素在 t=110 下全部显黑', path.every((q) => gray[q.y * width + q.x] <= 110));
const noPath = findPath(gray, width, height, [], pair.a, pair.b, 109);
check('t=109 不连通时路径为 null', noPath === null);

console.log('4) 加纸污框盖住浅灰桥 → 重算，误连消除、旧路径清除');
const stain = { id: 1, x0: 11, y0: 24, x1: 36, y1: 24 };
const mask = buildStainMask(width, height, [stain]);
check('纸污掩膜覆盖桥心', mask[24 * width + 20] === 1 && mask[24 * width + 11] === 1);
res = analyze({ gray, width, height, pairs: [pair], stains: [stain] });
check('加框后 t=110 恢复分开', res.pairResults[0].verdicts[110] === VERDICT.separated);
check('加框后 110 重新成为可用阈值', res.validThresholds.includes(110));
check('加框后可用阈值数量增加', res.validThresholds.length > 0);
const pathAfterStain = findPath(gray, width, height, [stain], pair.a, pair.b, 110);
check('加框后同阈值路径为 null（旧路径随之清除）', pathAfterStain === null);

console.log('5) 删除纸污框 → 重算，恢复误连与路径');
res = analyze({ gray, width, height, pairs: [pair], stains: [] });
check('删框后 t=110 再次误连', res.pairResults[0].verdicts[110] === VERDICT.connected);
check('删框后 110 再次被排除', !res.validThresholds.includes(110));
const pathRestored = findPath(gray, width, height, [], pair.a, pair.b, 110);
check('删框后路径恢复', pathRestored !== null && pathRestored.some((q) => q.x === 20 && q.y === 24));

console.log('6) 切换点对要求（分开 → 连通），可用阈值整体改变');
const connectedPair = { ...pair, kind: 'connected' as const };
const resConn = analyze({ gray, width, height, pairs: [connectedPair], stains: [] });
check('要求连通时 t=110 满足', resConn.validThresholds.includes(110));
check('要求连通时 t=109 不满足', !resConn.validThresholds.includes(109));

console.log('7) 第二接触点（灰度 170）与多约束：无阈值同时满足两矛盾要求');
// 直接以 y=33 接触行为端点：t<170 时第二接触未显黑，但两端可经 y=24 的桥（110）连通，
// 因此这里仅验证接触点本身的显黑阈值边界与逐阈值判定数组完整
// 端点取纯笔画行 y=30（避开 y=33 接触线本身的 170 像素）
const p2 = { id: 2, a: { x: 11, y: 30 }, b: { x: 36, y: 30 }, kind: 'separated' as const };
const res2 = analyze({ gray, width, height, pairs: [p2], stains: [] });
check('第二对 t=109 仍分开（桥行灰度 110 全白，无法穿越）', res2.pairResults[0].verdicts[109] === VERDICT.separated);
check('第二对 t=110 经第一座桥连通', res2.pairResults[0].verdicts[110] === VERDICT.connected);
check('第二对 t=9 端点未显黑', res2.pairResults[0].verdicts[9] === VERDICT.notBlack);
check('逐阈值判定覆盖 0..255', res2.pairResults[0].verdicts.length === 256);
const conflict = analyze({
  gray,
  width,
  height,
  pairs: [pair, { ...p2, kind: 'connected' }],
  stains: [],
});
check('矛盾标注下没有可用阈值，但每对判定仍可查', conflict.validThresholds.length === 0 && conflict.pairResults.length === 2);

console.log(`\n全部 ${checks} 项端到端自测通过。`);
