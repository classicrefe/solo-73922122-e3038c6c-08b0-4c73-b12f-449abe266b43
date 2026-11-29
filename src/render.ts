/**
 * Canvas 渲染：白底 + 当前阈值下的黑点 + 纸污框 + 点对标注 + 误连路径
 */
import type { PairAnnotation, Point, StainRect } from './analysis';
import { buildStainMask } from './analysis';

export interface RenderOptions {
  gray: Uint8Array;
  width: number;
  height: number;
  threshold: number;
  stains: StainRect[];
  pairs: PairAnnotation[];
  /** 当前展开查看路径的点对 id（可能为 null） */
  pathPairId: number | null;
  /** 路径像素，坐标为原图像素 */
  path: Point[] | null;
  /** 标注点对模式下已点下的第一个点 */
  pendingPoint: Point | null;
  /** 鼠标悬停的原图像素坐标 */
  hoverPoint: Point | null;
  /** 正在拖出的临时纸污框 */
  draftingRect: StainRect | null;
}

const COLORS = {
  stainFill: 'rgba(70, 135, 255, 0.18)',
  stroke: 'rgba(70, 135, 255, 0.95)',
  connected: '#e05a3a',
  separated: '#2e9e5b',
  path: '#ffb020',
  pending: '#ffd23d',
  hover: 'rgba(255, 255, 255, 0.85)',
};

export function render(canvas: HTMLCanvasElement, opts: RenderOptions): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height, gray, threshold } = opts;
  const scale = Math.max(1, Math.floor(canvas.width / width));
  const displayW = width * scale;
  const displayH = height * scale;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const stainMask = buildStainMask(width, height, opts.stains);

  // 二值黑点
  const img = ctx.createImageData(width, height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    if (stainMask[i]) {
      // 纸污：白底，带浅蓝提示色
      img.data[p] = 235;
      img.data[p + 1] = 242;
      img.data[p + 2] = 255;
      img.data[p + 3] = 255;
    } else if (gray[i] <= threshold) {
      img.data[p] = 0;
      img.data[p + 1] = 0;
      img.data[p + 2] = 0;
      img.data[p + 3] = 255;
    } else {
      img.data[p] = 255;
      img.data[p + 1] = 255;
      img.data[p + 2] = 255;
      img.data[p + 3] = 255;
    }
  }
  // 用离屏 canvas 放大绘制，保证硬边缘
  const off = document.createElement('canvas');
  off.width = width;
  off.height = height;
  off.getContext('2d')!.putImageData(img, 0, 0);
  ctx.drawImage(off, 0, 0, displayW, displayH);

  // 误连路径（画在黑点之上、标注之下）
  if (opts.path && opts.pathPairId !== null) {
    ctx.fillStyle = COLORS.path;
    for (const pt of opts.path) {
      ctx.fillRect(pt.x * scale, pt.y * scale, scale, scale);
    }
  }

  // 已确认的纸污框边线
  ctx.lineWidth = Math.max(1, Math.min(scale, 3));
  ctx.strokeStyle = COLORS.stroke;
  ctx.fillStyle = COLORS.stainFill;
  for (const s of opts.stains) {
    ctx.fillRect(s.x0 * scale, s.y0 * scale, (s.x1 - s.x0 + 1) * scale, (s.y1 - s.y0 + 1) * scale);
    ctx.strokeRect(
      s.x0 * scale + 0.5,
      s.y0 * scale + 0.5,
      (s.x1 - s.x0 + 1) * scale - 1,
      (s.y1 - s.y0 + 1) * scale - 1,
    );
  }

  // 正在拖出的临时框
  if (opts.draftingRect) {
    const s = opts.draftingRect;
    ctx.setLineDash([4, 3]);
    ctx.fillStyle = COLORS.stainFill;
    ctx.strokeStyle = COLORS.stroke;
    ctx.fillRect(s.x0 * scale, s.y0 * scale, (s.x1 - s.x0 + 1) * scale, (s.y1 - s.y0 + 1) * scale);
    ctx.strokeRect(
      s.x0 * scale + 0.5,
      s.y0 * scale + 0.5,
      (s.x1 - s.x0 + 1) * scale - 1,
      (s.y1 - s.y0 + 1) * scale - 1,
    );
    ctx.setLineDash([]);
  }

  // 点对端点与连线
  const radius = Math.max(3, Math.min(scale, 10));
  for (const pair of opts.pairs) {
    const color = pair.kind === 'connected' ? COLORS.connected : COLORS.separated;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pair.a.x * scale + scale / 2, pair.a.y * scale + scale / 2);
    ctx.lineTo(pair.b.x * scale + scale / 2, pair.b.y * scale + scale / 2);
    ctx.globalAlpha = pair.id === opts.pathPairId ? 0.95 : 0.45;
    ctx.stroke();
    ctx.globalAlpha = 1;
    drawMarker(ctx, pair.a, scale, radius, color, pair.id === opts.pathPairId);
    drawMarker(ctx, pair.b, scale, radius, color, pair.id === opts.pathPairId);
  }

  if (opts.pendingPoint) {
    drawMarker(ctx, opts.pendingPoint, scale, radius, COLORS.pending, false);
  }

  if (opts.hoverPoint) {
    ctx.strokeStyle = COLORS.hover;
    ctx.lineWidth = 1;
    ctx.strokeRect(opts.hoverPoint.x * scale + 0.5, opts.hoverPoint.y * scale + 0.5, scale - 1, scale - 1);
  }

  ctx.restore();
}

function drawMarker(
  ctx: CanvasRenderingContext2D,
  pt: Point,
  scale: number,
  radius: number,
  color: string,
  filled: boolean,
): void {
  const cx = pt.x * scale + scale / 2;
  const cy = pt.y * scale + scale / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  if (filled) {
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  // 白色圆心增强辨识度
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1, radius / 3), 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}
