import { access, copyFile, cp, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const candidates = [
  resolve(root, '../frontend/dist'),
  resolve(root, '../cloud-deploy-release-v32-admin/frontend/dist-v21'),
];

let source = null;
for (const candidate of candidates) {
  try {
    await access(resolve(candidate, 'index.html'));
    source = candidate;
    break;
  } catch {
    // Try next candidate
  }
}

if (!source) {
  throw new Error('找不到前端构建产物，请先在 frontend/ 目录运行 npm run build');
}

const destination = resolve(root, 'public');
const indexSource = resolve(source, 'index.html');
const indexHTML = await readFile(indexSource, 'utf8');
const assetPaths = [...indexHTML.matchAll(/(?:src|href)="\/(assets\/[^"?#]+)"/g)].map((match) => match[1]);
if (!assetPaths.length) throw new Error('入口页面未引用任何静态资源');

await Promise.all([...new Set(assetPaths)].map((assetPath) => access(resolve(source, assetPath))));
await rm(destination, { recursive: true, force: true });
await cp(source, destination, { recursive: true });

const adminDestination = resolve(destination, 'admin');
await mkdir(adminDestination, { recursive: true });
await copyFile(indexSource, resolve(adminDestination, 'index.html'));
console.log(`已同步前端静态资源: ${source} -> ${destination}`);
