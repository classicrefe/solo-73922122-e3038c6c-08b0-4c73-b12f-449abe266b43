/**
 * PNG 读取：先手工解析 IHDR 校验“8 位灰度、边长不超过 256”，
 * 再用 Canvas/ImageBitmap 解码像素并转为灰度数组。
 */

export interface LoadedImage {
  gray: Uint8Array;
  width: number;
  height: number;
  name: string;
}

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** 解析 PNG 的 IHDR；不是合法 PNG 时抛错 */
export function readPngInfo(bytes: Uint8Array): PngInfo {
  if (bytes.length < 24) throw new Error('文件过小，不是合法 PNG。');
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) throw new Error('文件不是 PNG 格式。');
  }
  // 签名(8) + IHDR 长度(4) + "IHDR"(4) 之后即数据
  const width = readUint32(bytes, 16);
  const height = readUint32(bytes, 20);
  const bitDepth = bytes[24];
  const colorType = bytes[25];
  return { width, height, bitDepth, colorType };
}

function readUint32(b: Uint8Array, offset: number): number {
  return (
    (b[offset] * 0x1000000) +
    (b[offset + 1] << 16) +
    (b[offset + 2] << 8) +
    b[offset + 3]
  ) >>> 0;
}

/** 校验 IHDR 是否符合“8 位灰度、边长不超过 256”，不符合时抛错 */
export function validateGrayPngInfo(info: PngInfo): void {
  if (info.colorType !== 0) {
    throw new Error(
      `仅支持 8 位灰度 PNG（color type 0），本文件 color type=${info.colorType}。`,
    );
  }
  if (info.bitDepth !== 8) {
    throw new Error(`仅支持 8 位灰度 PNG，本文件位深=${info.bitDepth}。`);
  }
  if (info.width > 256 || info.height > 256) {
    throw new Error(
      `图片边长至多 256 像素，本文件为 ${info.width}×${info.height}。`,
    );
  }
  if (info.width === 0 || info.height === 0) {
    throw new Error('图片尺寸为 0。');
  }
}

/**
 * 校验并载入图片。
 * 仅接受 8 位（bit depth = 8）灰度（color type = 0）PNG，且宽高均不超过 256。
 */
export async function loadGrayPng(
  file: File | Blob,
  name: string,
): Promise<LoadedImage> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const info = readPngInfo(bytes);
  validateGrayPngInfo(info);
  const bitmap = await createImageBitmap(new Blob([buffer], { type: 'image/png' }));
  try {
    if (bitmap.width !== info.width || bitmap.height !== info.height) {
      throw new Error('PNG 头尺寸与解码结果不一致，文件可能损坏。');
    }
    const canvas = document.createElement('canvas');
    canvas.width = info.width;
    canvas.height = info.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建 Canvas 2D 上下文。');
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, info.width, info.height).data;
    const gray = new Uint8Array(info.width * info.height);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      // 灰度图的 R=G=B，直接取红通道
      gray[p] = rgba[i];
    }
    return { gray, width: info.width, height: info.height, name };
  } finally {
    bitmap.close();
  }
}
