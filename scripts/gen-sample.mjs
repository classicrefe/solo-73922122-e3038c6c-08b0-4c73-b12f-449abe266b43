/**
 * 生成示例灰度 PNG（纯 Node，无第三方依赖）：
 * - 左右两条深笔画（灰度 20）
 * - 中间一条浅灰桥（灰度 110）：阈值 < 110 时两笔分开，>= 110 时误连
 * - 右上角一块深色纸污斑点（灰度 30），可框选按白底处理
 * - 轻微背景噪声
 * 输出：public/sample/sample.png（48×48，8 位灰度，color type 0）
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const W = 48;
const H = 48;
const gray = new Uint8Array(W * H).fill(255);

function setPx(x, y, v) {
  if (x >= 0 && x < W && y >= 0 && y < H) gray[y * W + x] = v;
}
function fillRect(x0, y0, x1, y1, v) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) setPx(x, y, v);
}

// 确定性伪随机噪声
let seed = 42;
function rand() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
for (let i = 0; i < gray.length; i++) {
  if (rand() < 0.06) gray[i] = 235 + Math.floor(rand() * 16); // 235..250
}

// 两条竖笔画（灰度 20），宽 2 像素
fillRect(11, 8, 12, 40, 20);
fillRect(35, 8, 36, 40, 20);

// 浅灰桥（灰度 110），高 1 像素，横跨两笔之间
for (let x = 11; x <= 36; x++) setPx(x, 24, 110);

// 第二处更浅的接触（灰度 170），只在高阈值下粘连
for (let x = 11; x <= 36; x++) setPx(x, 33, 170);

// 纸污斑点：右上角 3×3 深灰块（灰度 30），与笔画不接触
fillRect(41, 4, 43, 6, 30);
setPx(44, 5, 45);
setPx(40, 5, 45);

// ---------- PNG 编码（8 位灰度，color type 0） ----------
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // color type 0 = grayscale
ihdr[10] = 0; // compression
ihdr[11] = 0; // filter
ihdr[12] = 0; // interlace

// 每行前加 filter byte 0
const raw = Buffer.alloc(H * (W + 1));
for (let y = 0; y < H; y++) {
  raw[y * (W + 1)] = 0;
  for (let x = 0; x < W; x++) raw[y * (W + 1) + 1 + x] = gray[y * W + x];
}
const idat = deflateSync(raw, { level: 9 });

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', idat),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sample', 'sample.png');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`written ${out} (${png.length} bytes, ${W}x${H}, 8-bit grayscale)`);
