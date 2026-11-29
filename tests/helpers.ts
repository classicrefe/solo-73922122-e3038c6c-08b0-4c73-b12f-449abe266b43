import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { readPngInfo } from '../src';

/** 测试用最小 PNG 解码器（8 位灰度，支持全部 5 种行滤波器） */
export function decodeGrayPng(bytes: Uint8Array): { gray: Uint8Array; width: number; height: number } {
  const info = readPngInfo(bytes);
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
  const stride = width;
  const gray = new Uint8Array(width * height);
  let p = 0;
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const line = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[p++];
      const a = x >= 1 ? line[x - 1] : 0;
      const b = prev[x];
      const c = x >= 1 ? prev[x - 1] : 0;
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

export function loadSampleGray(): { gray: Uint8Array; width: number; height: number } {
  const bytes = new Uint8Array(readFileSync(new URL('../public/sample/sample.png', import.meta.url)));
  return decodeGrayPng(bytes);
}
