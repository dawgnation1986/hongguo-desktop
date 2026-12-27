#!/usr/bin/env node
// styles.css 体检：重复选择器、!important、硬编码颜色（不含 :root / body[data-theme] 变量定义块）
// 用法：node scripts/css-audit.mjs [文件路径]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'src', 'renderer', 'styles.css');
const raw = fs.readFileSync(file, 'utf8');
const lines = raw.split(/\r?\n/);

// 顶层的逗号分隔（跳过 :is(...) / :not(...) 等括号内逗号）
function splitSelectors(sel) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of sel) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const noComments = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const counts = new Map();
const re = /([^{}]+)\{/g;
let m;
let rules = 0;
while ((m = re.exec(noComments))) {
  const sel = m[1].trim();
  if (!sel || sel.startsWith('@')) continue;
  rules++;
  for (const part of splitSelectors(sel)) {
    const key = part.replace(/\s+/g, ' ');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
}
const dups = [...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
const important = [];
lines.forEach((line, i) => {
  if (line.includes('!important')) important.push(`${i + 1}: ${line.trim()}`);
});
let hardcoded = 0;
let inThemeBlock = false;
lines.forEach((line) => {
  if (/^(:root|body\[data-theme)/.test(line.trim())) inThemeBlock = true;
  else if (/^\}/.test(line.trim())) inThemeBlock = false;
  if (!inThemeBlock && /#[0-9a-fA-F]{3,8}\b/.test(line) && /(color|background|border|box-shadow|fill|stroke)/.test(line)) hardcoded++;
});

console.log(`文件: ${file}`);
console.log(`行数: ${lines.length} | 规则: ${rules} | 选择器: ${counts.size} | 重复选择器: ${dups.length}`);
console.log(`!important: ${important.length} 处`);
important.slice(0, 30).forEach((x) => console.log('  ' + x));
console.log(`非变量块内硬编码颜色行: ${hardcoded}`);
console.log('重复最多的选择器:');
dups.slice(0, 15).forEach(([k, n]) => console.log(`  ${n}×  ${k.slice(0, 110)}`));
