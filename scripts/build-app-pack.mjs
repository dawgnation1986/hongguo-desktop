#!/usr/bin/env node
// 生成「应用增量更新包」：只打包 resources/app.asar（+ 变化的 resources/update-helper.js）。
// Electron 运行时与 ffmpeg 未变的版本优先下发这个小包（约几 MB），替代 ~200MB 全量 zip。
// 用法：先 electron-builder 产出 dist/win-unpacked，再执行本脚本；或 node scripts/build-app-pack.mjs --dir <unpacked 目录>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = String(pkg.version || '').replace(/^v/i, '');
if (!version) {
  console.error('[app-pack] package.json 缺少 version');
  process.exit(1);
}

const args = process.argv.slice(2);
const dirIdx = args.indexOf('--dir');
const unpacked = dirIdx >= 0 && args[dirIdx + 1] ? path.resolve(args[dirIdx + 1]) : path.join(root, 'dist', 'win-unpacked');

const entries = [
  { from: 'resources/app.asar', to: 'resources/app.asar', required: true },
  { from: 'resources/update-helper.js', to: 'resources/update-helper.js', required: false },
];

const zip = new AdmZip();
const included = [];
for (const e of entries) {
  const full = path.join(unpacked, e.from);
  if (!fs.existsSync(full)) {
    if (e.required) {
      console.error(`[app-pack] 缺少 ${full}，请先执行 electron-builder --win dir`);
      process.exit(1);
    }
    continue;
  }
  zip.addLocalFile(full, path.posix.dirname(e.to), path.posix.basename(e.to));
  included.push(`${e.from}(${fs.statSync(full).size})`);
}

const outName = `HongGuoDesktop-${version}-win-x64-app.zip`;
const outFile = path.join(root, 'dist', outName);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
zip.writeZip(outFile);

const buf = fs.readFileSync(outFile);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
const electronBase = String((pkg.devDependencies && pkg.devDependencies.electron) || '').replace(/^[^\d]*/, '');
const entry = {
  name: outName,
  size: buf.length,
  sha256,
  base: electronBase,
  origin_url: `https://github.com/dawgnation1986/hongguo-desktop/releases/download/v${version}/${outName}`,
};

fs.writeFileSync(path.join(root, 'dist', 'app-pack-info.json'), JSON.stringify(entry, null, 2) + '\n');
console.log(`[app-pack] ${outName} size=${buf.length} sha256=${sha256}`);
console.log(`[app-pack] included: ${included.join(', ')}`);
console.log(`[app-pack] update.json assets["win-x64-app"] = ${JSON.stringify(entry)}`);
