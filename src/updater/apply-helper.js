// @ts-nocheck
'use strict';

/**
 * 独立更新应用进程（由主程序以 ELECTRON_RUN_AS_NODE=1 启动，不加载 app.asar）。
 * 负责：等待旧进程退出 → 校验并替换变化的文件（app.asar 等）→ 替换 exe → 启动新版本 → 写日志。
 * 不依赖 PowerShell；所有步骤同步执行并写入 data/update-apply.log，失败时不会启动旧版本冒充更新成功。
 */
const fs = require('fs');
let rawFs;
try { rawFs = require('original-fs'); } catch (_) { rawFs = fs; }
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const manifestPath = process.argv[2] || '';
let manifest = null;
let logFile = '';

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms | 0));
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try { console.log(line); } catch (_) {}
  const targets = [];
  if (manifest && manifest.tempRoot) targets.push(path.join(manifest.tempRoot, 'apply.log'));
  if (logFile) targets.push(logFile);
  for (const file of targets) {
    try {
      rawFs.mkdirSync(path.dirname(file), { recursive: true });
      rawFs.appendFileSync(file, line + '\n', 'utf8');
    } catch (_) {}
  }
}

function sha256FileSync(file) {
  const hash = crypto.createHash('sha256');
  const fd = rawFs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = rawFs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    try { rawFs.closeSync(fd); } catch (_) {}
  }
  return hash.digest('hex');
}

function readManifest() {
  if (!manifestPath || !rawFs.existsSync(manifestPath)) throw new Error('更新清单不存在: ' + manifestPath);
  return JSON.parse(rawFs.readFileSync(manifestPath, 'utf8'));
}

function waitForParent(pid) {
  if (!pid || pid <= 0) return;
  const deadline = Date.now() + 90000;
  let logged = false;
  while (Date.now() < deadline) {
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch (e) {
      alive = !!(e && e.code === 'EPERM');
    }
    if (!alive) return;
    if (!logged) {
      log(`waiting old process pid=${pid}`);
      logged = true;
    }
    sleepSync(250);
  }
  throw new Error(`等待旧进程退出超时 pid=${pid}`);
}

function copyAndReplace(rel, src, dst, expectedSha) {
  let lastErr = '';
  const tmpBase = dst + '.hgnew-' + process.pid;
  for (let i = 0; i < 140; i++) {
    const tmp = `${tmpBase}-${i}`;
    try {
      rawFs.mkdirSync(path.dirname(dst), { recursive: true });
      rawFs.copyFileSync(src, tmp);
      const srcSize = rawFs.statSync(src).size;
      const tmpSize = rawFs.statSync(tmp).size;
      if (srcSize !== tmpSize) throw new Error(`大小不一致 ${tmpSize}/${srcSize}`);
      if (expectedSha) {
        const gotTmp = sha256FileSync(tmp);
        if (gotTmp.toLowerCase() !== expectedSha.toLowerCase()) throw new Error('临时文件 SHA256 不一致');
      }
      rawFs.renameSync(tmp, dst);
      if (expectedSha) {
        const gotDst = sha256FileSync(dst);
        if (gotDst.toLowerCase() !== expectedSha.toLowerCase()) throw new Error('目标文件 SHA256 不一致');
      }
      log(`copied: ${rel}${expectedSha ? ' sha256 ok' : ''}`);
      return;
    } catch (e) {
      lastErr = (e && e.message) || String(e);
      try { rawFs.rmSync(tmp, { force: true }); } catch (_) {}
      sleepSync(250);
    }
  }
  throw new Error(`复制失败 ${rel}: ${lastErr}`);
}

function escapeBatch(value) {
  return String(value || '').replace(/%/g, '%%');
}

function writeFallbackBatch(manifest, srcExe, exePath) {
  const batchPath = path.join(manifest.tempRoot, 'apply-finalize.cmd');
  const logPath = logFile;
  const body = [
    '@echo off',
    'setlocal EnableExtensions',
    ':wait',
    `tasklist /FI "PID eq ${process.pid}" /NH 2>nul | findstr /C:"${process.pid}" >nul`,
    'if not errorlevel 1 (',
    '  ping -n 1 -w 400 127.0.0.1 >nul',
    '  goto wait',
    ')',
    'ping -n 2 127.0.0.1 >nul',
    `copy /Y "${escapeBatch(srcExe)}" "${escapeBatch(exePath)}" >> "${escapeBatch(logPath)}" 2>&1`,
    'if errorlevel 1 (',
    `  echo RESULT FAILED version=${escapeBatch(manifest.version)} exe fallback copy failed>> "${escapeBatch(logPath)}"`,
    '  exit /b 1',
    ')',
    `start "" /D "${escapeBatch(manifest.installDir)}" "${escapeBatch(exePath)}"`,
    `echo RESULT OK version=${escapeBatch(manifest.version)} via=cmd-fallback>> "${escapeBatch(logPath)}"`,
    'exit /b 0',
    '',
  ].join('\r\n');
  rawFs.writeFileSync(batchPath, body, 'ascii');
  return batchPath;
}

function writeResult(ok, extra) {
  try {
    if (!manifest || !manifest.installDir) return;
    const file = path.join(manifest.installDir, 'data', 'update-result.json');
    rawFs.mkdirSync(path.dirname(file), { recursive: true });
    rawFs.writeFileSync(file, JSON.stringify({ ok: !!ok, version: manifest.version || '', time: Date.now(), ...(extra || {}) }, null, 2), 'utf8');
  } catch (_) {}
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.ELECTRON_ENABLE_LOGGING;
  return env;
}

function spawnNewApp(exePath, installDir) {
  const child = spawn(exePath, [], {
    cwd: installDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: cleanEnv(),
  });
  let error = null;
  let exitCode = null;
  child.once('error', (e) => { error = e; });
  child.once('exit', (code) => { exitCode = code; });
  try { child.unref(); } catch (_) {}
  return {
    error: () => error,
    exitCode: () => exitCode,
  };
}

async function main() {
  manifest = readManifest();
  logFile = manifest.logFile || path.join(manifest.installDir || '', 'data', 'update-apply.log');
  log(`==== apply start version=${manifest.version} helperPid=${process.pid} execPath=${process.execPath} ====`);
  log(`installDir=${manifest.installDir} sourceDir=${manifest.sourceDir} exeName=${manifest.exeName} files=${(manifest.files || []).length}`);
  await sleep(50);
  if (process.env.HG_UPDATE_TEST_SKIP_WAIT !== '1') waitForParent(Number(manifest.parentPid) || 0);
  // 旧主进程退出后，再留一点时间让 Chromium 子进程与文件句柄释放
  sleepSync(1200);

  const installDir = manifest.installDir;
  const sourceDir = manifest.sourceDir;
  const exeName = manifest.exeName || 'HongGuoDesktop.exe';
  const exePath = path.join(installDir, exeName);
  const srcExe = path.join(sourceDir, exeName);
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  const exeChanged = files.some((f) => String((f && f.rel) || f) === exeName);

  // 1) 先替换 app.asar 等普通文件（此时 helper 以纯 Node 模式运行，不占用 app.asar）
  for (const item of files) {
    const rel = String((typeof item === 'string' ? item : item && item.rel) || '').replace(/\\/g, '/');
    if (!rel || rel === exeName) continue;
    const expectedSha = item && item.sha256 ? String(item.sha256) : '';
    const src = path.join(sourceDir, rel);
    const dst = path.join(installDir, rel);
    if (!rawFs.existsSync(src)) throw new Error('更新文件缺失: ' + rel);
    copyAndReplace(rel, src, dst, expectedSha);
  }

  // 2) 替换主程序 exe。正在运行的 exe 不能直接覆盖，先在同目录内改名，再写入新 exe。
  if (exeChanged) {
    if (!rawFs.existsSync(srcExe)) throw new Error('更新包中缺少主程序: ' + exeName);
    const expectedSha = (files.find((f) => String((f && f.rel) || f) === exeName) || {}).sha256 || '';
    const oldPath = `${exePath}.old-${process.pid}`;
    let renamed = false;
    let lastErr = '';
    for (let i = 0; i < 40; i++) {
      try {
        rawFs.renameSync(exePath, oldPath);
        renamed = true;
        break;
      } catch (e) {
        lastErr = (e && e.message) || String(e);
        sleepSync(250);
      }
    }
    if (renamed) {
      log(`renamed old exe -> ${path.basename(oldPath)}`);
      try {
        copyAndReplace(exeName, srcExe, exePath, expectedSha);
      } catch (e) {
        log('exe replace after rename failed: ' + ((e && e.message) || e));
        // exePath 已经不存在，用 cmd 在 helper 退出后再复制并启动
        const batchPath = writeFallbackBatch(manifest, srcExe, exePath);
        const fb = spawn('cmd.exe', ['/d', '/c', 'call', batchPath], { detached: true, stdio: 'ignore', windowsHide: true });
        fb.once('error', (err) => log('fallback cmd spawn error: ' + ((err && err.message) || err)));
        try { fb.unref(); } catch (_) {}
        log('started cmd fallback for exe replacement');
        return 0;
      }
    } else {
      log('rename running exe failed, will use cmd fallback: ' + lastErr);
      const batchPath = writeFallbackBatch(manifest, srcExe, exePath);
      const fb = spawn('cmd.exe', ['/d', '/c', 'call', batchPath], { detached: true, stdio: 'ignore', windowsHide: true });
      fb.once('error', (err) => log('fallback cmd spawn error: ' + ((err && err.message) || err)));
      try { fb.unref(); } catch (_) {}
      log('started cmd fallback for exe replacement');
      return 0;
    }
  }

  // 3) 启动新版本并确认它没有立即退出
  log('all files replaced, starting new version');
  // 在启动新进程前先写成功结果，避免新窗口读取到上一次失败的记录
  writeResult(true);
  const child = spawnNewApp(exePath, installDir);
  await sleep(1400);
  if (child.error()) {
    throw new Error('启动新版本失败: ' + ((child.error() && child.error().message) || child.error()));
  }
  if (child.exitCode() !== null) throw new Error(`新版本启动后立即退出 code=${child.exitCode()}`);
  log(`RESULT OK version=${manifest.version} pid=${process.pid}`);
  writeResult(true);
  return 0;
}

main()
  .then((code) => {
    try { process.exit(code || 0); } catch (_) { process.exit(0); }
  })
  .catch((e) => {
    const message = (e && e.message) || String(e);
    log('RESULT FAILED: ' + ((e && e.stack) || message));
    writeResult(false, { error: message });
    try { process.exit(1); } catch (_) { process.exit(1); }
  });
