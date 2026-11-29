/**
 * Node ESM 加载钩子：把 .css 导入替换为空模块，
 * 供 node:test 下直接导入含 `import './styles.css'` 的 main.ts 使用。
 */
export async function load(url, context, nextLoad) {
  if (url.endsWith('.css')) {
    return { format: 'module', source: 'export default "";', shortCircuit: true };
  }
  return nextLoad(url, context);
}
