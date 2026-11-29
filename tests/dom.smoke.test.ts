import { register } from 'node:module';
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// CSS 导入替换为空模块，必须在导入 main.ts 前注册
register(new URL('./hooks/css-empty.mjs', import.meta.url).href);

import { loadSampleGray } from './helpers';

interface FillRectCall {
  fillStyle: string;
  args: [number, number, number, number];
}

describe('DOM 交互冒烟（真实事件驱动 main.ts）', () => {
  let window: Window & typeof globalThis;
  let document: Document;
  let fillRectCalls: FillRectCall[];

  before(async () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf-8');
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      url: 'http://localhost/',
    });
    window = dom.window as unknown as Window & typeof globalThis;
    document = window.document;
    const defineGlobal = (key: string, value: unknown): void => {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    };
    defineGlobal('window', window as unknown as object);
    defineGlobal('document', document);
    defineGlobal('navigator', window.navigator);
    defineGlobal('HTMLElement', window.HTMLElement);
    defineGlobal('MouseEvent', window.MouseEvent);
    defineGlobal('File', window.File);
    defineGlobal('Blob', window.Blob);

    const { gray, width, height } = loadSampleGray();

    // Canvas 2D 上下文桩：记录 fillRect 及当时的 fillStyle
    fillRectCalls = [];
    const fakeCtx = {
      fillStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      imageSmoothingEnabled: false,
      setLineDash: () => {},
      save: () => {},
      restore: () => {},
      fillRect: (...args: [number, number, number, number]) =>
        fillRectCalls.push({ fillStyle: fakeCtx.fillStyle, args }),
      strokeRect: () => {},
      drawImage: () => {},
      putImageData: () => {},
      getImageData: (x: number, y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0, p = 0; i < w * h; i++, p += 4) {
          const g = gray[(y + Math.floor(i / w)) * width + (x + (i % w))];
          data[p] = g; data[p + 1] = g; data[p + 2] = g; data[p + 3] = 255;
        }
        return { data, width: w, height: h };
      },
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fill: () => {},
      arc: () => {},
    };
    // fillRect 需要读取当前 fillStyle，用 Proxy 绑定
    const ctxProxy = new Proxy(fakeCtx, {
      get(target, prop) {
        if (prop === 'fillRect') {
          return (...args: [number, number, number, number]) =>
            fillRectCalls.push({ fillStyle: target.fillStyle, args });
        }
        const v = (target as Record<string | symbol, unknown>)[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
      set(target, prop, value) {
        (target as Record<string | symbol, unknown>)[prop] = value;
        return true;
      },
    });
    window.HTMLCanvasElement.prototype.getContext = ((() =>
      ctxCtxHolder.ctx) as unknown) as HTMLCanvasElement['getContext'];
    const ctxCtxHolder: { ctx: CanvasRenderingContext2D } = { ctx: ctxProxy as unknown as CanvasRenderingContext2D };
    window.HTMLCanvasElement.prototype.getBoundingClientRect = function () {
      const c = this as HTMLCanvasElement;
      return { left: 0, top: 0, right: c.width, bottom: c.height, width: c.width, height: c.height, x: 0, y: 0, toJSON() {} };
    };

    (globalThis as Record<string, unknown>).createImageBitmap = async () => ({
      width,
      height,
      close: () => {},
    });

    // 导入应用主模块（模块级单例，绑定上面的 jsdom document）
    await import('../src/main');
  });

  function $(id: string): HTMLElement {
    const el = document.getElementById(id);
    assert.ok(el, `缺少元素 #${id}`);
    return el;
  }

  function fire(el: EventTarget, type: string): void {
    el.dispatchEvent(new window.MouseEvent(type, { bubbles: true }));
  }

  function clickPixel(canvas: HTMLCanvasElement, x: number, y: number): void {
    const scale = canvas.width / 48; // 48 为示例图边长
    canvas.dispatchEvent(
      new window.MouseEvent('mousedown', {
        bubbles: true,
        clientX: x * scale + scale / 2,
        clientY: y * scale + scale / 2,
      }),
    );
  }

  function firstBadge(): HTMLElement {
    const badge = document.querySelector('li.anno-item .badge') as HTMLElement | null;
    assert.ok(badge);
    return badge;
  }

  function pathButton(): HTMLButtonElement {
    const buttons = document.querySelectorAll<HTMLButtonElement>('li.anno-item .anno-actions button');
    return buttons[1]; // 要求切换 / 查看路径 / 删除
  }

  function kindButton(): HTMLButtonElement {
    return document.querySelectorAll<HTMLButtonElement>('li.anno-item .anno-actions button')[0];
  }

  it('完整流程：载入 → 点对 → 误连 → 路径 → 纸污框 → 重算 → 删框 → 切换要求', async () => {
    // 1) 通过文件选择框载入真实示例 PNG
    // jsdom 的 File/Blob 未实现 arrayBuffer()，这里构造带该方法的最小 File 桩
    const buf = readFileSync(new URL('../public/sample/sample.png', import.meta.url));
    const file = Object.create(window.File.prototype) as File;
    Object.defineProperty(file, 'name', { value: 'sample.png' });
    Object.defineProperty(file, 'type', { value: 'image/png' });
    Object.defineProperty(file, 'size', { value: buf.length });
    file.arrayBuffer = async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const input = $('file-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: { 0: file, length: 1, item: () => file }, configurable: true });
    fire(input, 'change');
    await new Promise((r) => setTimeout(r, 30));

    const canvas = $('main-canvas') as HTMLCanvasElement;
    assert.equal(canvas.width, 48 * 11); // fitCanvas 放大 11 倍
    assert.match($('image-meta').textContent ?? '', /48×48/);
    assert.equal(($('threshold-slider') as HTMLInputElement).disabled, false);

    // 2) 标注“应分开”点对 (11,20) ↔ (36,20)
    const pairRadio = document.querySelector('input[name="mode"][value="pair"]') as HTMLInputElement;
    pairRadio.checked = true;
    fire(pairRadio, 'change');
    const kindSelect = $('pair-kind') as HTMLSelectElement;
    kindSelect.value = 'separated';
    fire(kindSelect, 'change');
    clickPixel(canvas, 11, 20);
    clickPixel(canvas, 36, 20);

    assert.equal(document.querySelectorAll('li.anno-item').length, 1);
    // 默认阈值 128 >= 110：两笔已误连，与“应分开”要求不符
    assert.match(firstBadge().textContent ?? '', /误连/);

    // 3) 可用阈值面板已给出区间，且不含 110、含 109
    const rangesText = $('valid-ranges').textContent ?? '';
    assert.match(rangesText, /可用区间/);
    const slider = $('threshold-slider') as HTMLInputElement;
    const numberInput = $('threshold-number') as HTMLInputElement;

    // 4) 拖动滑块：109 分开 ✓，110 误连 ✗
    slider.value = '109';
    fire(slider, 'input');
    assert.match(firstBadge().textContent ?? '', /分开/);
    assert.equal(numberInput.value, '109');
    slider.value = '110';
    fire(slider, 'input');
    assert.match(firstBadge().textContent ?? '', /误连/);

    // 5) 查看误连路径：橙色像素被绘制
    pathButton().click();
    await new Promise((r) => setTimeout(r, 0));
    const orangeWithPath = fillRectCalls.filter((c) => c.fillStyle === '#ffb020').length;
    assert.ok(orangeWithPath > 0, '路径应以橙色绘制');
    // 再次点击隐藏路径
    pathButton().click();
    await new Promise((r) => setTimeout(r, 0));
    fillRectCalls.length = 0;
    // 触发一次重绘（滑块微动到同值）确认无橙色
    slider.value = '110';
    fire(slider, 'input');
    assert.equal(fillRectCalls.filter((c) => c.fillStyle === '#ffb020').length, 0);

    // 6) 框纸污盖住浅灰桥 y=24 → 重算后 110 恢复分开、路径清除
    const stainRadio = document.querySelector('input[name="mode"][value="stain"]') as HTMLInputElement;
    stainRadio.checked = true;
    fire(stainRadio, 'change');
    const scale = canvas.width / 48;
    canvas.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 11 * scale + 2, clientY: 24 * scale + 2 }));
    canvas.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 36 * scale + 8, clientY: 24 * scale + 8 }));
    window.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(document.querySelectorAll('#stain-list li.anno-item').length, 1);
    assert.match(firstBadge().textContent ?? '', /分开/);
    assert.equal(fillRectCalls.filter((c) => c.fillStyle === '#ffb020').length, 0, '旧路径应随改框清除');

    // 7) 删除纸污框 → 再次误连
    const delStain = document.querySelector('#stain-list button') as HTMLButtonElement;
    delStain.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(document.querySelectorAll('#stain-list li.anno-item').length, 0);
    assert.match(firstBadge().textContent ?? '', /误连/);

    // 8) 切换点对要求为“应连通” → 110 下判定满足
    kindButton().click();
    await new Promise((r) => setTimeout(r, 0));
    assert.match(kindButton().textContent ?? '', /连通/);
    assert.match(firstBadge().textContent ?? '', /连通 ✓/);

    // 9) 删除点对 → 面板回到“尚无点对”状态
    const delPair = document.querySelectorAll<HTMLButtonElement>('li.anno-item .anno-actions button')[2];
    delPair.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(document.querySelectorAll('#pair-list li.anno-item').length, 0);
    assert.match($('valid-summary').textContent ?? '', /全部 256 个阈值/);
  });
});
