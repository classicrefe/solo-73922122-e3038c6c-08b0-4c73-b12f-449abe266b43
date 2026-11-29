import './styles.css';
import {
  analyze,
  findPath,
  formatRanges,
  verdictName,
  VERDICT,
  type AnalysisResult,
  type PairAnnotation,
  type PairKind,
  type Point,
  type StainRect,
} from './analysis';
import { loadGrayPng, type LoadedImage } from './png';
import { render } from './render';

type Mode = 'view' | 'pair' | 'stain';

interface AppState {
  image: LoadedImage | null;
  pairs: PairAnnotation[];
  stains: StainRect[];
  nextPairId: number;
  nextStainId: number;
  threshold: number;
  mode: Mode;
  pairKind: PairKind;
  pendingPoint: Point | null;
  drafting: { start: Point; rect: StainRect } | null;
  selectedPairId: number | null;
  path: Point[] | null;
  analysis: AnalysisResult | null;
  hoverPoint: Point | null;
}

const state: AppState = {
  image: null,
  pairs: [],
  stains: [],
  nextPairId: 1,
  nextStainId: 1,
  threshold: 128,
  mode: 'view',
  pairKind: 'connected',
  pendingPoint: null,
  drafting: null,
  selectedPairId: null,
  path: null,
  analysis: null,
  hoverPoint: null,
};

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('main-canvas');
const placeholder = $<HTMLDivElement>('canvas-placeholder');
const statusBar = $<HTMLDivElement>('status-bar');
const slider = $<HTMLInputElement>('threshold-slider');
const numberInput = $<HTMLInputElement>('threshold-number');
const pairListEl = $<HTMLUListElement>('pair-list');
const stainListEl = $<HTMLUListElement>('stain-list');
const validSummary = $<HTMLDivElement>('valid-summary');
const validRanges = $<HTMLDivElement>('valid-ranges');
const pairCountEl = $<HTMLSpanElement>('pair-count');
const stainCountEl = $<HTMLSpanElement>('stain-count');
const prevValidBtn = $<HTMLButtonElement>('prev-valid');
const nextValidBtn = $<HTMLButtonElement>('next-valid');
const pairKindSelect = $<HTMLSelectElement>('pair-kind');

// ---------- 工具 ----------

function setStatus(text: string, isError = false): void {
  statusBar.textContent = text;
  statusBar.classList.toggle('error', isError);
}

function pointEqual(p: Point, q: Point): boolean {
  return p.x === q.x && p.y === q.y;
}

function eventToPixel(ev: MouseEvent): Point | null {
  const img = state.image;
  if (!img) return null;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const cx = (ev.clientX - rect.left) * scaleX;
  const cy = (ev.clientY - rect.top) * scaleY;
  const x = Math.floor(cx / (canvas.width / img.width));
  const y = Math.floor(cy / (canvas.height / img.height));
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return null;
  return { x, y };
}

function currentVerdict(pairId: number): number | null {
  const { analysis } = state;
  if (!analysis) return null;
  const r = analysis.pairResults.find((pr) => pr.pairId === pairId);
  return r ? r.verdicts[state.threshold] : null;
}

// ---------- 核心状态流转 ----------

/** 点对或纸污变化后：重算可用阈值与逐阈值判定，并更新/清除旧路径 */
function recompute(): void {
  const img = state.image;
  if (!img) return;
  state.analysis = analyze({
    gray: img.gray,
    width: img.width,
    height: img.height,
    pairs: state.pairs,
    stains: state.stains,
  });

  // 选中的点对若已被删除，清除路径
  if (state.selectedPairId !== null && !state.pairs.some((p) => p.id === state.selectedPairId)) {
    state.selectedPairId = null;
    state.path = null;
  }
  refreshPath();
  updatePanels();
  draw();
}

/** 按当前阈值重算选中点对的连通路径；不连通或端点不显黑时清除 */
function refreshPath(): void {
  const img = state.image;
  if (!img || state.selectedPairId === null) {
    state.path = null;
    return;
  }
  const pair = state.pairs.find((p) => p.id === state.selectedPairId);
  if (!pair) {
    state.path = null;
    return;
  }
  state.path = findPath(
    img.gray,
    img.width,
    img.height,
    state.stains,
    pair.a,
    pair.b,
    state.threshold,
  );
}

function setThreshold(t: number): void {
  if (!Number.isFinite(t)) return;
  const clamped = Math.max(0, Math.min(255, Math.round(t)));
  state.threshold = clamped;
  slider.value = String(clamped);
  numberInput.value = String(clamped);
  refreshPath();
  updatePairVerdictBadges();
  updateValidNavButtons();
  draw();
}

// ---------- 渲染 ----------

function draw(): void {
  const img = state.image;
  if (!img) return;
  render(canvas, {
    gray: img.gray,
    width: img.width,
    height: img.height,
    threshold: state.threshold,
    stains: state.stains,
    pairs: state.pairs,
    pathPairId: state.selectedPairId,
    path: state.path,
    pendingPoint: state.pendingPoint,
    hoverPoint: state.hoverPoint,
    draftingRect: state.drafting ? state.drafting.rect : null,
  });
}

function fitCanvas(): void {
  const img = state.image;
  if (!img) return;
  const maxSide = Math.max(img.width, img.height);
  const scale = Math.max(1, Math.min(16, Math.floor(560 / maxSide)));
  canvas.width = img.width * scale;
  canvas.height = img.height * scale;
  canvas.style.display = 'block';
  placeholder.style.display = 'none';
  draw();
}

// ---------- 侧栏面板 ----------

function updatePanels(): void {
  updateValidPanel();
  updatePairList();
  updateStainList();
  updateValidNavButtons();
  pairCountEl.textContent = state.pairs.length ? `(${state.pairs.length})` : '';
  stainCountEl.textContent = state.stains.length ? `(${state.stains.length})` : '';
}

function validValues(): number[] {
  const a = state.analysis;
  if (!a) return [];
  return a.empty ? Array.from({ length: 256 }, (_, i) => i) : a.validThresholds;
}

function updateValidPanel(): void {
  if (!state.image) {
    validSummary.textContent = '请先载入图片';
    validRanges.textContent = '';
    return;
  }
  const vals = validValues();
  if (state.pairs.length === 0) {
    validSummary.innerHTML = '尚无点对标注：<b>全部 256 个阈值</b>均可使用';
  } else if (vals.length === 0) {
    validSummary.innerHTML = '<span class="warn">没有满足全部标注的阈值</span>，仍可在下方点对列表查看每对的实时判定';
  } else {
    validSummary.innerHTML = `满足全部标注的阈值共 <b>${vals.length}</b> 个（共 256 个整数阈值）`;
  }
  validRanges.textContent = vals.length ? `可用区间：${formatRanges(vals)}` : '';
}

function updateValidNavButtons(): void {
  const vals = validValues();
  const has = vals.length > 0;
  prevValidBtn.disabled = !has || vals[0] >= state.threshold;
  nextValidBtn.disabled = !has || vals[vals.length - 1] <= state.threshold;
}

function verdictBadge(pair: PairAnnotation): { text: string; cls: string } {
  const v = currentVerdict(pair.id);
  if (v === null) return { text: '—', cls: 'badge neutral' };
  const name = verdictName(v);
  if (name === 'not-black') return { text: '端点未显黑', cls: 'badge gray' };
  if (name === 'connected') {
    return pair.kind === 'connected'
      ? { text: '连通 ✓', cls: 'badge ok' }
      : { text: '误连 ✗', cls: 'badge bad' };
  }
  return pair.kind === 'separated'
    ? { text: '分开 ✓', cls: 'badge ok' }
    : { text: '误分 ✗', cls: 'badge bad' };
}

function updatePairList(): void {
  pairListEl.innerHTML = '';
  state.pairs.forEach((pair, idx) => {
    const li = document.createElement('li');
    li.className = 'anno-item' + (pair.id === state.selectedPairId ? ' selected' : '');
    li.dataset.pairId = String(pair.id);

    const head = document.createElement('div');
    head.className = 'anno-head';
    const title = document.createElement('span');
    title.className = 'anno-title';
    title.textContent = `点对 ${idx + 1}：(${pair.a.x}, ${pair.a.y}) ↔ (${pair.b.x}, ${pair.b.y})`;
    head.appendChild(title);

    const badge = document.createElement('span');
    const b = verdictBadge(pair);
    badge.className = b.cls;
    badge.textContent = b.text;
    head.appendChild(badge);
    li.appendChild(head);

    const actions = document.createElement('div');
    actions.className = 'anno-actions';

    const kindBtn = document.createElement('button');
    kindBtn.type = 'button';
    kindBtn.className = 'btn tiny';
    kindBtn.textContent = pair.kind === 'connected' ? '要求：连通' : '要求：分开';
    kindBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      pair.kind = pair.kind === 'connected' ? 'separated' : 'connected';
      recompute();
    });
    actions.appendChild(kindBtn);

    const pathBtn = document.createElement('button');
    pathBtn.type = 'button';
    pathBtn.className = 'btn tiny';
    pathBtn.textContent = pair.id === state.selectedPairId ? '隐藏路径' : '查看路径';
    pathBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state.selectedPairId === pair.id) {
        state.selectedPairId = null;
        state.path = null;
      } else {
        state.selectedPairId = pair.id;
        refreshPath();
        if (!state.path) {
          setStatus(`点对 ${idx + 1} 在阈值 ${state.threshold} 下不连通（或端点未显黑），无路径可显示。`);
        }
      }
      updatePairList();
      draw();
    });
    actions.appendChild(pathBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn tiny danger';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.pairs = state.pairs.filter((p) => p.id !== pair.id);
      recompute();
    });
    actions.appendChild(delBtn);

    li.appendChild(actions);
    li.addEventListener('click', () => {
      state.selectedPairId = pair.id === state.selectedPairId ? null : pair.id;
      if (state.selectedPairId === null) state.path = null;
      else refreshPath();
      updatePairList();
      draw();
    });
    pairListEl.appendChild(li);
  });
}

/** 阈值拖动时只刷新徽标，不重建整个列表 */
function updatePairVerdictBadges(): void {
  const items = pairListEl.querySelectorAll<HTMLElement>('li.anno-item');
  items.forEach((li) => {
    const id = Number(li.dataset.pairId);
    const pair = state.pairs.find((p) => p.id === id);
    const badge = li.querySelector('.badge');
    if (!pair || !badge) return;
    const b = verdictBadge(pair);
    badge.className = b.cls;
    badge.textContent = b.text;
  });
}

function updateStainList(): void {
  stainListEl.innerHTML = '';
  state.stains.forEach((s, idx) => {
    const li = document.createElement('li');
    li.className = 'anno-item';
    const head = document.createElement('div');
    head.className = 'anno-head';
    const title = document.createElement('span');
    title.className = 'anno-title';
    title.textContent = `纸污 ${idx + 1}：(${s.x0}, ${s.y0})–(${s.x1}, ${s.y1})，${s.x1 - s.x0 + 1}×${s.y1 - s.y0 + 1} 像素`;
    head.appendChild(title);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn tiny danger';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', () => {
      state.stains = state.stains.filter((x) => x.id !== s.id);
      recompute();
    });
    head.appendChild(delBtn);
    li.appendChild(head);
    stainListEl.appendChild(li);
  });
}

// ---------- 画布交互 ----------

canvas.addEventListener('mousedown', (ev) => {
  const pt = eventToPixel(ev);
  if (!pt) return;
  if (state.mode === 'pair') {
    if (!state.pendingPoint) {
      state.pendingPoint = pt;
      setStatus(`已选第一个点 (${pt.x}, ${pt.y})，再点一个像素完成点对。`);
    } else {
      if (pointEqual(state.pendingPoint, pt)) {
        setStatus('两个端点不能是同一个像素，请重新选择第二个点。', true);
        return;
      }
      const pair: PairAnnotation = {
        id: state.nextPairId++,
        a: state.pendingPoint,
        b: pt,
        kind: state.pairKind,
      };
      state.pairs.push(pair);
      state.pendingPoint = null;
      setStatus(`已建立点对（要求${pair.kind === 'connected' ? '连通' : '分开'}），可用阈值已重算。`);
      recompute();
      return;
    }
    draw();
  } else if (state.mode === 'stain') {
    state.drafting = {
      start: pt,
      rect: { id: -1, x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y },
    };
    ev.preventDefault();
  }
});

canvas.addEventListener('mousemove', (ev) => {
  const pt = eventToPixel(ev);
  state.hoverPoint = pt;
  if (!pt) {
    draw();
    return;
  }
  if (state.drafting) {
    const s = state.drafting.start;
    state.drafting.rect = {
      id: -1,
      x0: Math.min(s.x, pt.x),
      y0: Math.min(s.y, pt.y),
      x1: Math.max(s.x, pt.x),
      y1: Math.max(s.y, pt.y),
    };
  }
  updateHoverStatus(pt);
  draw();
});

window.addEventListener('mouseup', () => {
  if (state.drafting) {
    const r = state.drafting.rect;
    state.stains.push({ ...r, id: state.nextStainId++ });
    state.drafting = null;
    setStatus('已添加纸污框，框内像素按白底处理，可用阈值已重算。');
    recompute();
  }
});

canvas.addEventListener('mouseleave', () => {
  state.hoverPoint = null;
  draw();
});

function updateHoverStatus(pt: Point): void {
  const img = state.image;
  if (!img) return;
  const idx = pt.y * img.width + pt.x;
  const g = img.gray[idx];
  const inStain = state.stains.some((s) => pt.x >= s.x0 && pt.x <= s.x1 && pt.y >= s.y0 && pt.y <= s.y1);
  const black = !inStain && g <= state.threshold;
  setStatus(
    `像素 (${pt.x}, ${pt.y})，灰度 ${g}，阈值 ${state.threshold}：` +
      (inStain ? '纸污（白底）' : black ? '显黑' : '显白'),
  );
}

// ---------- 控件 ----------

document.querySelectorAll<HTMLInputElement>('input[name="mode"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    state.mode = radio.value as Mode;
    state.pendingPoint = null;
    state.drafting = null;
    const hint =
      state.mode === 'pair'
        ? '依次点击两个像素建立点对。'
        : state.mode === 'stain'
          ? '按住鼠标拖出纸污矩形。'
          : '查看模式：拖动阈值滑块观察二值效果。';
    setStatus(hint);
    draw();
  });
});

pairKindSelect.addEventListener('change', () => {
  state.pairKind = pairKindSelect.value as PairKind;
});

slider.addEventListener('input', () => setThreshold(Number(slider.value)));
numberInput.addEventListener('change', () => setThreshold(Number(numberInput.value)));

prevValidBtn.addEventListener('click', () => {
  const vals = validValues();
  const lower = vals.filter((v) => v < state.threshold);
  if (lower.length) setThreshold(lower[lower.length - 1]);
});
nextValidBtn.addEventListener('click', () => {
  const vals = validValues();
  const higher = vals.find((v) => v > state.threshold);
  if (higher !== undefined) setThreshold(higher);
});

// ---------- 文件载入 ----------

async function handleFile(file: File): Promise<void> {
  try {
    const img = await loadGrayPng(file, file.name);
    state.image = img;
    state.pairs = [];
    state.stains = [];
    state.pendingPoint = null;
    state.drafting = null;
    state.selectedPairId = null;
    state.path = null;
    state.threshold = 128;
    slider.disabled = false;
    numberInput.disabled = false;
    slider.value = '128';
    numberInput.value = '128';
    $('image-meta').textContent = `${img.name}：${img.width}×${img.height}，8 位灰度`;
    fitCanvas();
    recompute();
    setStatus(`已载入 ${img.name}（${img.width}×${img.height}）。灰度 ≤ 阈值的像素显黑，四邻连通。`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`载入失败：${msg}`, true);
  }
}

$<HTMLInputElement>('file-input').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  if (input.files && input.files[0]) await handleFile(input.files[0]);
  input.value = '';
});

$<HTMLButtonElement>('sample-btn').addEventListener('click', async () => {
  try {
    const resp = await fetch('./sample/sample.png');
    if (!resp.ok) throw new Error(`示例图缺失（HTTP ${resp.status}）`);
    const blob = await resp.blob();
    await handleFile(new File([blob], 'sample.png', { type: 'image/png' }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`示例图载入失败：${msg}`, true);
  }
});

// 拖放支持
const wrap = $<HTMLDivElement>('canvas-wrap');
['dragover', 'dragenter'].forEach((name) =>
  wrap.addEventListener(name, (ev) => {
    ev.preventDefault();
    wrap.classList.add('dragover');
  }),
);
wrap.addEventListener('dragleave', () => wrap.classList.remove('dragover'));
wrap.addEventListener('drop', async (ev) => {
  ev.preventDefault();
  wrap.classList.remove('dragover');
  const file = ev.dataTransfer?.files?.[0];
  if (file) await handleFile(file);
});

setStatus('就绪：请打开一张边长不超过 256 像素的 8 位灰度 PNG。');
updateValidPanel();
