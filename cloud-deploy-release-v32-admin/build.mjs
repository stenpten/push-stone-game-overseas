import { access, copyFile, cp, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const source = resolve(root, './frontend/dist-v21');
const destination = resolve(root, 'publish-dist-v21');

try {
  await access(source);
} catch {
  throw new Error(`静态前端目录不存在：${source}`);
}

const indexSource = resolve(source, 'index.html');
const indexHTML = await readFile(indexSource, 'utf8');
const assetPaths = [...indexHTML.matchAll(/(?:src|href)="\/(assets\/[^"?#]+)"/g)].map((match) => match[1]);
if (!assetPaths.length) throw new Error('入口页面未引用任何静态资源');

await mkdir(destination, { recursive: true });
for (const assetPath of new Set(assetPaths)) {
  const sourcePath = resolve(source, assetPath);
  const destinationPath = resolve(destination, assetPath);
  await access(sourcePath);
  await mkdir(dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
}
await copyFile(indexSource, resolve(destination, 'index.html'));
const adminDestination = resolve(destination, 'admin');
await mkdir(adminDestination, { recursive: true });
await copyFile(indexSource, resolve(adminDestination, 'index.html'));

const musicSource = resolve(source, 'music');
const musicDestination = resolve(destination, 'music');
await access(musicSource);
await mkdir(musicDestination, { recursive: true });
await cp(musicSource, musicDestination, { recursive: true, force: false, errorOnExist: false });
