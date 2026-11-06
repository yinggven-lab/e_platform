import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const result = await build({
  configFile: fileURLToPath(new URL('./vite.config.js', import.meta.url)),
  build: { write: false },
});
const bundle = result.output;
const htmlAsset = bundle.find((asset) => asset.fileName === 'index.html');
if (!htmlAsset) throw new Error('构建没有生成 index.html。');

let html = String(htmlAsset.source);
const scripts = bundle.filter((asset) => asset.type === 'chunk');
if (scripts.length !== 1 || scripts[0].imports.length || scripts[0].dynamicImports.length) {
  throw new Error('离线原型必须生成一个无外部模块依赖的 JavaScript 文件。');
}
const script = scripts[0].code.replace(/<\/script/gi, '<\\/script');
html = html.replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/, () => `<script type="module">${script}</script>`);
const styles = bundle.filter((asset) => asset.fileName.endsWith('.css'));
for (const style of styles) {
  html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*>/, () => `<style>${String(style.source).replace(/<\/style/gi, '<\\/style')}</style>`);
}
const unsupported = bundle.filter((asset) => asset !== htmlAsset && !scripts.includes(asset) && !styles.includes(asset));
if (unsupported.length || /<(?:script|link)\b[^>]*(?:src|href)="(?:\.\/|\/)?assets\//.test(html)) {
  throw new Error('构建仍包含未内联资源，不能交付为离线单文件。');
}
const outputDirectory = new URL('../outputs/interview-prototype/', import.meta.url);
await mkdir(outputDirectory, { recursive: true });
await writeFile(new URL('index.html', outputDirectory), html, 'utf8');
console.log(`离线原型已生成：${fileURLToPath(new URL('index.html', outputDirectory))}`);
console.log(`单文件大小：${(Buffer.byteLength(html) / 1024).toFixed(0)} KB；无后端或网络资源依赖。`);
