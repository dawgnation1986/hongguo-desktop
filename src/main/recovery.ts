// @ts-nocheck
'use strict';

/**
 * 启动失败恢复：显示报错界面，并可从官网服务器拉取最新修复包，
 * 在客户端自身目录的临时文件夹内下载、校验、解压、替换文件，完成后自动清理并重启。
 */
const fs = require('fs');
// Electron 会拦截结尾为 .asar 的路径，更新/修复包内自带的 resources/app.asar 必须用未劫持的 original-fs 读写
let rawFs;
try { rawFs = require('original-fs'); } catch (_) { rawFs = fs; }
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const AdmZip = require('adm-zip');

const SITE_BASE = (process.env.HONGGUO_SITE_URL || 'https://hg.miyuku.dpdns.org').replace(/\/+$/, '');
let recoveryWin = null;
let ctx = { dataDir: '', installDir: '', log: () => {}, onProgress: () => {} };
let ipcRegistered = false;
let repairing = false;

function init(config) {
  ctx = { ...ctx, ...(config || {}) };
  registerIpc();
}

function emitProgress(stage, message, percent) {
  try { if (recoveryWin && !recoveryWin.isDestroyed()) recoveryWin.webContents.send('recovery:progress', { stage, message, percent }); } catch (_) {}
  try { ctx.onProgress({ stage, message, percent }); } catch (_) {}
  try { ctx.log(`[recovery] ${stage}: ${message}`); } catch (_) {}
}

function jsonRequest(url, { method = 'GET', body = null, timeoutMs = 15000, redirects = 4 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('服务器地址无效')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { 'User-Agent': 'HongGuoDesktop-Recovery/1.0', Accept: 'application/json' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    const req = lib.request(u, { method, headers, timeout: timeoutMs }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
        res.resume();
        jsonRequest(new URL(res.headers.location, u).toString(), { method: 'GET', timeoutMs, redirects: redirects - 1 }).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (status < 200 || status >= 300) { reject(new Error(`服务器返回 HTTP ${status}`)); return; }
        try { resolve(JSON.parse(text)); } catch (_) { reject(new Error('服务器返回内容无法解析')); }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('连接服务器超时'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function downloadFile(url, dest, { timeoutMs = 45000, redirects = 6, onProgress = null } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('下载地址无效')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    rawFs.mkdirSync(path.dirname(dest), { recursive: true });
    const req = lib.request(u, { method: 'GET', headers: { 'User-Agent': 'HongGuoDesktop-Recovery/1.0' }, timeout: timeoutMs }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
        res.resume();
        downloadFile(new URL(res.headers.location, u).toString(), dest, { timeoutMs, redirects: redirects - 1, onProgress }).then(resolve, reject);
        return;
      }
      if (status < 200 || status >= 300) { res.resume(); reject(new Error(`下载修复包失败：HTTP ${status}`)); return; }
      const total = Number(res.headers['content-length'] || 0) || 0;
      let got = 0;
      const out = rawFs.createWriteStream(dest);
      out.on('error', (e) => { try { req.destroy(); } catch (_) {} reject(e); });
      res.on('data', (c) => {
        got += c.length;
        if (onProgress) { try { onProgress(got, total); } catch (_) {} }
      });
      res.on('end', () => { out.end(() => resolve({ bytes: got, total })); });
      res.on('error', reject);
      res.pipe(out);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('下载修复包超时'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end();
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const st = rawFs.createReadStream(file);
    st.on('data', (d) => h.update(d));
    st.on('end', () => resolve(h.digest('hex')));
    st.on('error', reject);
  });
}

function extractZip(zipPath, targetDir) {
  rawFs.rmSync(targetDir, { recursive: true, force: true });
  rawFs.mkdirSync(targetDir, { recursive: true });
  const zip = new AdmZip(zipPath);
  const root = path.resolve(targetDir);
  for (const entry of zip.getEntries()) {
    const name = String(entry.entryName || '').replace(/\\/g, '/');
    if (!name || name.endsWith('/')) continue;
    const dest = path.resolve(root, name);
    if (!dest.startsWith(root + path.sep)) throw new Error('修复包包含非法路径: ' + name);
    rawFs.mkdirSync(path.dirname(dest), { recursive: true });
    rawFs.writeFileSync(dest, entry.getData());
  }
  return targetDir;
}

function makeRepairScript() {
  return String.raw`param([int]$WaitPid, [string]$Manifest)
$ErrorActionPreference = 'Continue'
$m = $null
try {
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }
  Start-Sleep -Milliseconds 700
  $m = Get-Content -Raw -Encoding UTF8 -LiteralPath $Manifest | ConvertFrom-Json
  $log = Join-Path $m.tempRoot 'repair.log'
  Add-Content -LiteralPath $log -Value ('[' + (Get-Date).ToString('s') + '] repair start ' + $m.version)
  $srcRoot = $m.stagingDir
  $dirs = Get-ChildItem -LiteralPath $m.stagingDir -Directory -ErrorAction SilentlyContinue
  if ($dirs.Count -eq 1 -and -not (Get-ChildItem -LiteralPath $m.stagingDir -File -ErrorAction SilentlyContinue)) { $srcRoot = $dirs[0].FullName }
  $files = Get-ChildItem -LiteralPath $srcRoot -Recurse -File
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($srcRoot.Length).TrimStart('\')
    $dst = Join-Path $m.installDir $rel
    $dir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $ok = $false
    for ($i = 0; $i -lt 24; $i++) {
      try { Copy-Item -LiteralPath $f.FullName -Destination $dst -Force -ErrorAction Stop; $ok = $true; break } catch { Start-Sleep -Milliseconds 300 }
    }
    if (-not $ok) { Add-Content -LiteralPath $log -Value ('copy failed: ' + $rel) }
  }
  Add-Content -LiteralPath $log -Value ('repair copied ' + $files.Count + ' files')
} catch {
  try { $log2 = if ($m -ne $null) { Join-Path $m.tempRoot 'repair.log' } else { Join-Path (Split-Path -Parent $Manifest) 'repair.log' }; Add-Content -LiteralPath $log2 -Value ('repair error: ' + $_) } catch {}
}
finally {
  if ($m -ne $null) {
    try { Start-Process -FilePath (Join-Path $m.installDir $m.exeName) } catch {}
    Start-Sleep -Seconds 2
    try { Remove-Item -LiteralPath $m.tempRoot -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  }
  try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch {}
}
`.replace(/\n/g, '\r\n');
}

async function repair(options = {}) {
  if (repairing) throw new Error('修复任务正在进行中，请稍候');
  repairing = true;
  const dataDir = options.dataDir || ctx.dataDir || app.getPath('userData');
  const installDir = options.installDir || ctx.installDir || (app.isPackaged ? path.dirname(app.getPath('exe')) : path.join(process.cwd(), '.dev-install'));
  const tempRoot = path.join(installDir, '.hg-update-tmp', 'repair');
  try {
    emitProgress('manifest', '正在连接官网服务器获取最新修复包信息…', 4);
    const meta = await jsonRequest(`${SITE_BASE}/api.php?action=update`, { timeoutMs: 15000 });
    const r = (meta && meta.repair) || meta || {};
    const version = String(r.version || meta.version || '').replace(/^v/i, '');
    const packageUrl = String(r.package_url || (meta.assets && meta.assets['win-x64'] && meta.assets['win-x64'].url) || '');
    const sha256 = String(r.sha256 || meta.sha256 || '').toLowerCase();
    const size = Number(r.size || (meta.assets && meta.assets['win-x64'] && meta.assets['win-x64'].size) || 0);
    if (!packageUrl) throw new Error('服务器尚未配置可用的修复包，请联系管理员在后台发布版本');
    const absoluteUrl = packageUrl.startsWith('/') ? SITE_BASE + packageUrl : packageUrl;
    if (process.platform !== 'win32') {
      // 开发/非 Windows 环境仅验证服务器清单可达，不实际替换正在运行的程序
      emitProgress('unsupported', `已获取 v${version || '最新'} 修复包信息（当前平台不执行自动替换）`, 100);
      return { ok: false, error: '自动替换仅支持 Windows 打包版，请使用 Windows 客户端执行修复', version, packageUrl: absoluteUrl };
    }
    rawFs.rmSync(tempRoot, { recursive: true, force: true });
    rawFs.mkdirSync(tempRoot, { recursive: true });
    const zipPath = path.join(tempRoot, `HongGuoDesktop-${version || 'repair'}.zip`);
    emitProgress('download', `正在从官网服务器下载 v${version || '最新'} 修复包…`, 8);
    await downloadFile(absoluteUrl, zipPath, {
      timeoutMs: 45000,
      onProgress: (got, total) => {
        const pct = total > 0 ? Math.min(78, 8 + Math.round((got / total) * 70)) : 40;
        emitProgress('download', `正在下载修复包 ${total > 0 ? Math.round((got / total) * 100) : '?'}%（${(got / 1048576).toFixed(1)} MB）`, pct);
      },
    });
    const stat = rawFs.statSync(zipPath);
    if (size > 0 && stat.size !== size) throw new Error(`修复包大小不一致（${stat.size}/${size}）`);
    if (/^[a-f0-9]{64}$/.test(sha256)) {
      emitProgress('verify', '正在校验修复包 SHA256…', 82);
      const got = await sha256File(zipPath);
      if (got !== sha256) throw new Error('修复包 SHA256 校验不通过，已停止修复');
    }
    emitProgress('extract', '正在程序自身临时目录解压修复包…', 86);
    const stagingDir = path.join(tempRoot, 'staging');
    extractZip(zipPath, stagingDir);
    rawFs.rmSync(zipPath, { force: true });
    const manifestPath = path.join(tempRoot, 'repair-manifest.json');
    const manifest = {
      version: version || 'latest',
      stagingDir,
      installDir,
      exeName: app.isPackaged ? path.basename(app.getPath('exe')) : 'HongGuoDesktop.exe',
      tempRoot: path.join(installDir, '.hg-update-tmp'),
    };
    rawFs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const scriptPath = path.join(tempRoot, 'apply-repair.ps1');
    rawFs.writeFileSync(scriptPath, makeRepairScript(), 'utf8');
    emitProgress('apply', '修复包准备完成，正在退出并替换文件，完成后自动重启并清理临时目录…', 96);
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-WaitPid', String(process.pid), '-Manifest', manifestPath], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    emitProgress('restart', '即将重启客户端…', 100);
    return { ok: true, version, restarting: true };
  } catch (e) {
    rawFs.rmSync(tempRoot, { recursive: true, force: true });
    throw e;
  } finally {
    repairing = false;
  }
}

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.handle('recovery:repair', async () => {
    try {
      const res = await repair();
      if (res && res.ok) {
        setTimeout(() => { try { app.exit(0); } catch (_) { app.quit(); } }, 900);
      }
      return res;
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle('recovery:openDataDir', async () => {
    try { await shell.openPath(ctx.dataDir || app.getPath('userData')); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.on('recovery:quit', () => { try { app.exit(1); } catch (_) { app.quit(); } });
  ipcMain.on('recovery:restart', () => { try { app.relaunch(); } catch (_) {} try { app.exit(0); } catch (_) { app.quit(); } });
}

function errorHtml(err) {
  const message = String((err && err.message) || err || '未知错误');
  const stack = String((err && err.stack) || '').slice(0, 4000);
  const safe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><title>红果短剧 · 启动失败</title><style>
  *{box-sizing:border-box}html,body{height:100%;margin:0;background:#0b0c10;color:#f3f4f7;font-family:"Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;user-select:none}
  body{display:flex;align-items:center;justify-content:center;background:radial-gradient(900px 500px at 80% -10%,rgba(255,77,79,.16),transparent 60%),#0b0c10}
  .card{width:min(760px,92vw);background:#15171f;border:1px solid rgba(255,255,255,.1);border-radius:20px;padding:30px 32px;box-shadow:0 30px 90px rgba(0,0,0,.55)}
  .head{display:flex;align-items:center;gap:14px;margin-bottom:14px}
  .icon{width:46px;height:46px;border-radius:13px;background:linear-gradient(135deg,#ff3b4e,#ff7a45);display:grid;place-items:center;font-size:24px;font-weight:800}
  h1{margin:0;font-size:22px}.sub{margin:4px 0 0;color:#9aa0ae;font-size:13px}
  .msg{padding:14px 16px;border-radius:12px;background:rgba(255,77,79,.1);border:1px solid rgba(255,77,79,.25);color:#ffc0c4;font-size:14px;line-height:1.7;word-break:break-word}
  details{margin-top:12px}summary{cursor:pointer;color:#7f8593;font-size:12px}pre{margin:10px 0 0;padding:12px;border-radius:10px;background:#0d0e13;border:1px solid rgba(255,255,255,.07);color:#9da3b0;font-size:11.5px;line-height:1.55;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto;user-select:text}
  .status{margin-top:16px;padding:12px 14px;border-radius:11px;background:#1b1e28;border:1px solid rgba(255,255,255,.08);font-size:13px;color:#c7ccd8;display:flex;align-items:center;gap:10px;min-height:46px}
  .status.hide{display:none}.spinner{width:16px;height:16px;border:2px solid rgba(255,255,255,.18);border-top-color:#ff7a45;border-radius:50%;animation:spin 1s linear infinite;flex-shrink:0}
  @keyframes spin{to{transform:rotate(360deg)}}
  .bar{height:6px;border-radius:99px;background:rgba(255,255,255,.08);margin-top:10px;overflow:hidden}.bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#ff3b4e,#ff7a45);transition:width .25s}
  .actions{display:flex;gap:10px;margin-top:20px;flex-wrap:wrap}
  button{height:40px;padding:0 20px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:#1d202a;color:#e9ebf1;font:inherit;font-weight:650;cursor:pointer}
  button:hover{background:#262a37}button.primary{background:linear-gradient(135deg,#ff3b4e,#ff7a45);border-color:transparent;color:#fff}button:disabled{opacity:.55;cursor:not-allowed}
  .tip{margin-top:14px;color:#6f7583;font-size:11.5px;line-height:1.7}
  </style></head><body><div class="card">
  <div class="head"><div class="icon">!</div><div><h1>启动失败</h1><div class="sub">红果短剧桌面版遇到问题，未能正常启动</div></div></div>
  <div class="msg">${safe(message)}</div>
  <details><summary>查看错误详情</summary><pre>${safe(stack)}</pre></details>
  <div class="status hide" id="status"><span class="spinner"></span><span id="status-text"></span></div>
  <div class="bar hide" id="bar"><i id="bar-i"></i></div>
  <div class="actions">
    <button class="primary" id="btn-repair">从服务器下载修复包</button>
    <button id="btn-dir">打开数据目录</button>
    <button id="btn-retry">重新启动</button>
    <button id="btn-quit">退出</button>
  </div>
  <div class="tip">修复包会下载到客户端自身目录的临时文件夹 <code>.hg-update-tmp</code> 内解压并校验，替换完成后自动清理临时文件并重启。数据目录：${safe(ctx.dataDir || '')}</div>
  </div><script>
  const { ipcRenderer } = require('electron');
  const $ = (s) => document.querySelector(s);
  const statusEl = $('#status'), statusText = $('#status-text'), barEl = $('#bar'), barI = $('#bar-i');
  const btnRepair = $('#btn-repair');
  ipcRenderer.on('recovery:progress', (_e, p) => {
    statusEl.classList.remove('hide'); statusEl.querySelector('.spinner').style.display = p.stage === 'restart' ? 'none' : '';
    statusText.textContent = p.message || '处理中…';
    if (typeof p.percent === 'number') { barEl.classList.remove('hide'); barI.style.width = Math.max(0, Math.min(100, p.percent)) + '%'; }
  });
  btnRepair.onclick = async () => {
    btnRepair.disabled = true;
    statusEl.classList.remove('hide'); statusText.textContent = '正在连接官网服务器…';
    try {
      const res = await ipcRenderer.invoke('recovery:repair');
      if (res && res.ok) { statusText.textContent = '修复包已准备完成，客户端即将退出并自动重启…'; }
      else { statusText.textContent = '修复失败：' + ((res && res.error) || '未知错误'); statusEl.querySelector('.spinner').style.display = 'none'; btnRepair.disabled = false; }
    } catch (e) { statusText.textContent = '修复失败：' + (e.message || e); statusEl.querySelector('.spinner').style.display = 'none'; btnRepair.disabled = false; }
  };
  $('#btn-dir').onclick = () => ipcRenderer.invoke('recovery:openDataDir');
  $('#btn-retry').onclick = () => { try { require('electron').ipcRenderer.send('recovery:restart'); } catch (_) {} location.reload(); };
  $('#btn-quit').onclick = () => ipcRenderer.send('recovery:quit');
  </script></body></html>`;
}

function showStartupError(err, config = {}) {
  if (config && (config.dataDir || config.installDir)) ctx = { ...ctx, ...config };
  registerIpc();
  try { ctx.log('[recovery] showing startup error window: ' + ((err && err.stack) || err)); } catch (_) {}
  if (recoveryWin && !recoveryWin.isDestroyed()) {
    try { recoveryWin.webContents.send('recovery:progress', { stage: 'error', message: String((err && err.message) || err) }); recoveryWin.show(); recoveryWin.focus(); return recoveryWin; } catch (_) {}
  }
  try {
    recoveryWin = new BrowserWindow({
      width: 820,
      height: 640,
      minWidth: 680,
      minHeight: 520,
      backgroundColor: '#0b0c10',
      title: '红果短剧 · 启动失败',
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, spellcheck: false },
    });
    recoveryWin.setMenu(null);
    recoveryWin.on('closed', () => { recoveryWin = null; });
    const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(errorHtml(err));
    recoveryWin.loadURL(dataUrl).catch(() => {});
    recoveryWin.show();
  } catch (e) {
    try { ctx.log('[recovery] failed to show error window: ' + e); } catch (_) {}
  }
  return recoveryWin;
}

module.exports = { init, repair, showStartupError, emitProgress, getWindow: () => recoveryWin };