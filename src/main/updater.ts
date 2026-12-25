// @ts-nocheck
'use strict';

/**
 * 云更新：检测 GitHub Release（直连 + 国内加速镜像竞速），下载校验后解压到临时目录，
 * 与当前安装目录逐文件对比差异，仅替换变化的文件，并由独立 PowerShell 脚本在退出后应用更新并重启。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const REPO = 'dawgnation1986/hongguo-desktop';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RAW_UPDATE_URLS = [
  `https://raw.githubusercontent.com/${REPO}/main/update.json`,
];
const SITE_UPDATE_URL = 'https://hg.miyuku.dpdns.org/api.php?action=update';
const MIRROR_PREFIXES = [
  { id: 'direct', label: 'GitHub 直连', prefix: '' },
  { id: 'ghfast', label: 'ghfast 国内加速', prefix: 'https://ghfast.top/' },
  { id: 'ghproxy', label: 'gh-proxy 国内加速', prefix: 'https://gh-proxy.com/' },
  { id: 'ghproxy_net', label: 'ghproxy.net 国内加速', prefix: 'https://ghproxy.net/' },
  { id: 'moeyy', label: 'moeyy 国内加速', prefix: 'https://github.moeyy.xyz/' },
  { id: 'llkk', label: 'llkk 国内加速', prefix: 'https://gh.llkk.cc/' },
  { id: 'ghproxy_cfd', label: 'ghproxy.cfd 国内加速', prefix: 'https://ghproxy.cfd/' },
  { id: 'ghproxy_org', label: 'gh-proxy.org 国内加速', prefix: 'https://gh-proxy.org/' },
];

let opts = {
  dataDir: '',
  log: () => {},
  onStatus: () => {},
  currentVersion: '0.0.0',
  installDir: '',
  exeName: 'HongGuoDesktop.exe',
  platform: process.platform,
};
let state = {
  phase: 'idle',
  currentVersion: '0.0.0',
  latestVersion: '',
  notes: '',
  progress: 0,
  downloaded: 0,
  total: 0,
  speed: 0,
  mirror: '',
  plan: null,
  error: '',
  checkedAt: 0,
  auto: false,
  publishedAt: '',
};
let currentRelease = null;
let busy = false;

// 更新压缩包、解压目录与应用脚本全部放在程序自身目录下的临时文件夹，更新完成后自动清理
function tempRootDir() {
  if (opts.installDir) return path.join(opts.installDir, '.hg-update-tmp');
  return path.join(opts.dataDir || process.cwd(), '.hg-update-tmp');
}
function cleanupTempDir() {
  try { fs.rmSync(tempRootDir(), { recursive: true, force: true }); } catch (_) {}
}

/* ---------------- 基础 HTTP（支持重定向 / 超时 / 进度 / 落盘） ---------------- */

function requestOnce(url, o, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('更新地址无效: ' + url)); return; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') { reject(new Error('不支持的更新协议')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const method = o.method || 'GET';
    const headers = { 'User-Agent': 'HongGuoDesktop-Updater/1.0', ...(o.headers || {}) };
    let totalTimer = null;
    const clearTotalTimer = () => {
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
    };
    const req = lib.request(u, { method, headers, timeout: o.timeoutMs || 12000 }, (res) => {
      const status = res.statusCode || 0;
      const loc = res.headers.location;
      if (redirectsLeft > 0 && status >= 300 && status < 400 && loc) {
        res.resume();
        clearTotalTimer();
        const next = new URL(loc, u).toString();
        requestOnce(next, o, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(Object.assign(new Error(`HTTP ${status}`), { status }));
        return;
      }
      const chunks = [];
      let fileStream = null;
      let received = 0;
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTotalTimer();
        if (fileStream) {
          fileStream.end(() => {
            if (err) reject(err);
            else resolve({ status, headers: res.headers, body: Buffer.alloc(0), finalUrl: u.toString() });
          });
          return;
        }
        if (err) reject(err);
        else resolve({ status, headers: res.headers, body: Buffer.concat(chunks), finalUrl: u.toString() });
      };
      if (o.outputPath) {
        fs.mkdirSync(path.dirname(o.outputPath), { recursive: true });
        fileStream = fs.createWriteStream(o.outputPath);
        fileStream.on('error', (e) => finish(e));
      }
      const totalHeader = Number(res.headers['content-length'] || 0);
      const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : Number(o.totalHint || 0);
      res.on('data', (chunk) => {
        received += chunk.length;
        if (fileStream) fileStream.write(chunk);
        else chunks.push(chunk);
        if (o.onProgress) {
          try { o.onProgress({ received, total, finalUrl: u.toString() }); } catch (_) {}
        }
        if (o.maxBytes && received >= o.maxBytes) {
          // 探测测速：取够 128KB 立即结束，不拖完整下载
          req.destroy();
          if (fileStream) { fileStream.destroy(); }
          finish(null);
        }
      });
      res.on('end', () => finish(null));
      res.on('error', (e) => finish(e));
    });
    if (o.totalTimeoutMs) {
      // 探测/小文件请求的硬超时：防止镜像慢速滴流让整个并发检测被单个线路拖住
      totalTimer = setTimeout(() => {
        req.destroy(Object.assign(new Error('网络超时'), { code: 'ETIMEDOUT' }));
      }, o.totalTimeoutMs);
    }
    req.on('timeout', () => req.destroy(Object.assign(new Error('网络超时'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => {
      clearTotalTimer();
      if (e && e.code === 'ERR_STREAM_DESTROYED' && o.maxBytes) return;
      reject(e);
    });
    req.end();
  });
}

function httpRequest(url, o = {}, redirectsLeft = 5) {
  return requestOnce(url, o, redirectsLeft);
}

async function fetchSmall(url, { timeoutMs = 7000, headers = {} } = {}) {
  const res = await httpRequest(url, { timeoutMs, totalTimeoutMs: timeoutMs, headers, maxBytes: 512 * 1024 });
  return res.body.toString('utf8');
}

/* ---------------- 版本与 Release 解析 ---------------- */

function normalizeVersion(v) {
  return String(v || '').trim().replace(/^v/i, '').split(/[-+]/)[0];
}
function compareVersions(a, b) {
  const pa = normalizeVersion(a).split('.').map((x) => Number(x) || 0);
  const pb = normalizeVersion(b).split('.').map((x) => Number(x) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function validateRelease(info) {
  if (!info || !info.version) throw new Error('无有效版本信息');
  if (!info.asset || !info.asset.url) throw new Error('未找到 Windows x64 更新包');
  return info;
}

function normalizeGithubRelease(json) {
  if (!json || !json.tag_name) throw new Error('API 返回不是 Release');
  const version = normalizeVersion(json.tag_name);
  const assets = Array.isArray(json.assets) ? json.assets : [];
  const zip = assets.find((a) => /^HongGuoDesktop-.+-win-x64\.zip$/i.test(String(a.name || '')))
    || assets.find((a) => /\.zip$/i.test(String(a.name || '')));
  if (!zip) throw new Error('Release 中缺少 zip 资产');
  const shaAsset = assets.find((a) => String(a.name || '') === `${zip.name}.sha256`);
  return {
    source: 'github-release',
    version,
    tag: json.tag_name || `v${version}`,
    notes: json.body || '',
    publishedAt: json.published_at || '',
    asset: {
      name: zip.name,
      size: Number(zip.size) || 0,
      url: zip.browser_download_url || zip.url,
    },
    sha256Name: shaAsset ? shaAsset.name : `${zip.name}.sha256`,
    sha256Url: shaAsset ? (shaAsset.browser_download_url || shaAsset.url) : '',
    sha256: '',
  };
}

function normalizeUpdateJson(json) {
  if (!json || !json.version) throw new Error('update.json 无版本');
  const win = (json.assets && (json.assets['win-x64'] || json.assets.win)) || null;
  if (!win || !win.url) throw new Error('update.json 无 win-x64 资产');
  return {
    source: json.self_hosted ? 'site-update' : 'update.json',
    selfHosted: !!json.self_hosted,
    version: normalizeVersion(json.version),
    tag: json.tag || `v${normalizeVersion(json.version)}`,
    notes: json.notes || '',
    publishedAt: json.published_at || '',
    asset: { name: win.name || `HongGuoDesktop-${normalizeVersion(json.version)}-win-x64.zip`, size: Number(win.size) || 0, url: win.url },
    githubAssetUrl: /^https?:\/\//i.test(String(json.origin_url || '')) ? String(json.origin_url).trim() : '',
    sha256Name: `${win.name || 'HongGuoDesktop'}.sha256`,
    sha256Url: '',
    sha256: String(win.sha256 || '').trim(),
  };
}

function withPrefix(prefix, url) {
  if (!prefix) return url;
  return prefix.replace(/\/?$/, '/') + url;
}

async function fetchReleaseInfo(log) {
  const tasks = [];
  const pushTask = (label, url, parser) => {
    tasks.push(
      fetchSmall(url, { timeoutMs: 6500 })
        .then((txt) => parser(JSON.parse(txt)))
        .then((info) => { log(`[update] metadata ok via ${label}`); return info; })
    );
  };
  pushTask('github-api', API_URL, normalizeGithubRelease);
  for (const m of MIRROR_PREFIXES) {
    if (!m.prefix) continue;
    pushTask(m.id + '-api', withPrefix(m.prefix, API_URL), normalizeGithubRelease);
  }
  pushTask('site-update', SITE_UPDATE_URL, normalizeUpdateJson);
  for (const raw of RAW_UPDATE_URLS) {
    pushTask('raw-update.json', raw, normalizeUpdateJson);
    for (const m of MIRROR_PREFIXES) {
      if (!m.prefix) continue;
      pushTask(m.id + '-update.json', withPrefix(m.prefix, raw), normalizeUpdateJson);
    }
  }
  try {
    return await Promise.any(tasks);
  } catch (e) {
    const errs = (e && e.errors) || [];
    const first = errs.find((x) => x && x.message);
    throw new Error('检查更新失败：' + ((first && first.message) || '无法连接 GitHub 或镜像'));
  }
}

async function resolveSha256(release, log) {
  if (release.sha256 && /^[a-f0-9]{64}$/i.test(release.sha256)) return release.sha256.toLowerCase();
  const urls = [];
  for (const m of MIRROR_PREFIXES) urls.push(withPrefix(m.prefix, release.asset.url + '.sha256'));
  if (release.sha256Url) {
    for (const m of MIRROR_PREFIXES) urls.push(withPrefix(m.prefix, release.sha256Url));
  }
  const tasks = urls.map((url) =>
    fetchSmall(url, { timeoutMs: 5000 })
      .then((txt) => {
        const m = /[a-f0-9]{64}/i.exec(txt || '');
        if (!m) throw new Error('校验文件中没有 SHA256');
        return m[0].toLowerCase();
      })
  );
  try {
    return await Promise.any(tasks);
  } catch (e) {
    log('[update] 获取 SHA256 失败: ' + ((e && e.message) || e));
    throw new Error('无法获取更新包 SHA256 校验值，已停止更新');
  }
}

/* ---------------- 镜像测速与下载 ---------------- */

async function probeMirror(url, mirror, timeoutMs = 4200) {
  const target = withPrefix(mirror.prefix, url);
  const t0 = Date.now();
  try {
    const res = await httpRequest(target, {
      headers: { Range: 'bytes=0-131071' },
      timeoutMs,
      totalTimeoutMs: timeoutMs,
      maxBytes: 128 * 1024,
    });
    const ms = Math.max(1, Date.now() - t0);
    const bytes = res.body ? res.body.length : 0;
    if (bytes < 1024) throw new Error('探测响应过小');
    return { mirror, url: target, ms, bytes, speed: bytes / ms };
  } catch (e) {
    return { mirror, error: (e && e.message) || String(e), speed: -1 };
  }
}

async function probeMirrors(release, log) {
  if (release.selfHosted) {
    const siteMirror = { id: 'site', label: '官网服务器更新通道', prefix: '' };
    const origin = release.githubAssetUrl || '';
    const tasks = [probeMirror(release.asset.url, siteMirror, 4200)];
    // 同时测速 GitHub 直连与国内加速镜像，官网通道不可用或较慢时自动切换
    if (origin) {
      for (const m of MIRROR_PREFIXES) tasks.push(probeMirror(origin, m, 3800));
    }
    const all = await Promise.all(tasks);
    const siteProbe = all[0];
    if (siteProbe.speed <= 0) log('[update] site mirror probe failed: ' + (siteProbe.error || ''));
    const ok = all.filter((x) => x.speed > 0).sort((a, b) => b.speed - a.speed);
    if (ok.length) return ok;
    throw new Error('官网更新接口、GitHub 直连与国内镜像均暂时无法连接');
  }
  const list = await Promise.all(MIRROR_PREFIXES.map((m) => probeMirror(release.asset.url, m, 4200)));
  const ok = list.filter((x) => x.speed > 0).sort((a, b) => b.speed - a.speed);
  for (const x of list) {
    log(`[update] probe ${x.mirror.id}: ${x.speed > 0 ? `${x.ms}ms ${(x.speed * 1000 / 1024).toFixed(0)}KB/s` : 'fail ' + x.error}`);
  }
  if (!ok.length) throw new Error('直连与所有国内镜像都无法连接更新包');
  // 直连速度达到最快的 70% 时优先直连，否则使用最快的国内镜像
  const direct = ok.find((x) => x.mirror.id === 'direct');
  if (direct && direct.speed >= ok[0].speed * 0.7) {
    return [direct, ...ok.filter((x) => x !== direct)];
  }
  return ok;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const st = fs.createReadStream(file);
    st.on('data', (d) => h.update(d));
    st.on('end', () => resolve(h.digest('hex')));
    st.on('error', reject);
  });
}

async function downloadAsset(release, sha256, log, onProgress) {
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('缺少有效 SHA256，无法校验更新包');
  const updatesDir = tempRootDir();
  fs.rmSync(updatesDir, { recursive: true, force: true });
  fs.mkdirSync(updatesDir, { recursive: true });
  const zipPath = path.join(updatesDir, release.asset.name);
  const candidates = await probeMirrors(release, log);
  let lastErr = null;
  for (const cand of candidates) {
    const url = cand.url || withPrefix(cand.mirror.prefix, release.asset.url);
    const tmp = zipPath + '.part';
    try {
      log(`[update] downloading via ${cand.mirror.id}: ${url}`);
      const started = Date.now();
      setState({ mirror: cand.mirror.label, speed: 0, downloaded: 0, total: release.asset.size || 0, progress: 0 });
      await httpRequest(url, {
        timeoutMs: 45000,
        totalHint: release.asset.size || 0,
        outputPath: tmp,
        onProgress: (p) => {
          const elapsed = Math.max(1, Date.now() - started);
          const speed = Math.round((p.received / elapsed) * 1000);
          const total = p.total || release.asset.size || 0;
          setState({
            downloaded: p.received,
            total,
            speed,
            progress: total > 0 ? Math.min(99, Math.round((p.received / total) * 100)) : 0,
          });
          if (onProgress) onProgress(getStatus());
        },
      });
      const size = fs.statSync(tmp).size;
      if (release.asset.size && size !== release.asset.size) {
        throw new Error(`大小不一致（${size}/${release.asset.size}）`);
      }
      setState({ phase: 'verifying', progress: 99 });
      const got = await sha256File(tmp);
      if (got.toLowerCase() !== sha256.toLowerCase()) throw new Error('SHA256 校验不通过');
      fs.rmSync(zipPath, { force: true });
      fs.renameSync(tmp, zipPath);
      log(`[update] download verified via ${cand.mirror.id}, ${size} bytes`);
      return { zipPath, mirror: cand.mirror.label };
    } catch (e) {
      lastErr = e;
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
      log(`[update] download via ${cand.mirror.id} failed: ${(e && e.message) || e}`);
    }
  }
  throw new Error('下载更新包失败：' + ((lastErr && lastErr.message) || '所有线路均失败'));
}

/* ---------------- 解压与差异对比 ---------------- */

function extractZip(zipPath, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  const zip = new AdmZip(zipPath);
  const root = path.resolve(targetDir);
  for (const entry of zip.getEntries()) {
    const name = String(entry.entryName || '').replace(/\\/g, '/');
    if (!name || name.endsWith('/')) continue;
    const dest = path.resolve(root, name);
    if (!dest.startsWith(root + path.sep)) throw new Error('更新包包含非法路径: ' + name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
  }
  return targetDir;
}

function walkFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, base, out);
    else if (ent.isFile()) out.push({ rel: path.relative(base, full).split(path.sep).join('/'), full, size: fs.statSync(full).size });
  }
  return out;
}

async function planDiff(stagingDir, installDir, log = () => {}) {
  const stageFiles = walkFiles(stagingDir);
  const changed = [];
  let changedBytes = 0;
  let unchanged = 0;
  for (const f of stageFiles) {
    const target = path.join(installDir, f.rel);
    let same = false;
    if (fs.existsSync(target)) {
      try {
        const st = fs.statSync(target);
        if (st.size === f.size) {
          const [a, b] = await Promise.all([sha256File(f.full), sha256File(target)]);
          same = a === b;
        }
      } catch (_) { same = false; }
    }
    if (same) unchanged++;
    else { changed.push(f.rel); changedBytes += f.size; }
  }
  log(`[update] diff: ${changed.length} changed (${changedBytes} bytes), ${unchanged} unchanged`);
  return { changed, unchanged, total: stageFiles.length, changedBytes };
}

/* ---------------- 应用更新脚本 ---------------- */

function makeApplyScriptPath(updatesDir) {
  return path.join(updatesDir, 'apply-update.ps1');
}

function generateApplyPowerShell() {
  return [
    'param([int]$WaitPid, [string]$Manifest)',
    "$ErrorActionPreference = 'Continue'",
    '$m = $null',
    'try {',
    '  $deadline = (Get-Date).AddSeconds(30)',
    '  while ((Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }',
    '  Start-Sleep -Milliseconds 800',
    '  $m = Get-Content -Raw -Encoding UTF8 -LiteralPath $Manifest | ConvertFrom-Json',
    "  $log = Join-Path (Split-Path -Parent $Manifest) 'apply.log'",
    "  Add-Content -LiteralPath $log -Value ('[' + (Get-Date).ToString('s') + '] apply ' + $m.version)",
    '  foreach ($rel in $m.files) {',
    '    $src = Join-Path $m.sourceDir $rel',
    '    $dst = Join-Path $m.installDir $rel',
    '    $dir = Split-Path -Parent $dst',
    "    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }",
    '    $ok = $false',
    '    for ($i = 0; $i -lt 20; $i++) {',
    '      try { Copy-Item -LiteralPath $src -Destination $dst -Force -ErrorAction Stop; $ok = $true; break } catch { Start-Sleep -Milliseconds 300 }',
    '    }',
    "    if (-not $ok) { Add-Content -LiteralPath $log -Value ('copy failed: ' + $rel) }",
    '  }',
    "  Add-Content -LiteralPath $log -Value 'apply done'",
    "} catch { try { Add-Content -LiteralPath (Join-Path (Split-Path -Parent $Manifest) 'apply.log') -Value ('apply error: ' + $_) } catch {} }",
    'finally {',
    '  if ($m -ne $null) {',
    '    Start-Sleep -Milliseconds 300',
    '    try { Start-Process -FilePath (Join-Path $m.installDir $m.exeName) } catch {}',
    '    Start-Sleep -Seconds 2',
    '    if ($m.tempRoot) { try { Remove-Item -LiteralPath $m.tempRoot -Recurse -Force -ErrorAction SilentlyContinue } catch {} }',
    '    try { Remove-Item -LiteralPath $m.sourceDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}',
    '    try { Remove-Item -LiteralPath $Manifest -Force -ErrorAction SilentlyContinue } catch {}',
    '  }',
    '  try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch {}',
    '}',
  ].join('\r\n');
}

function writeApplyManifest(updatesDir, manifest) {
  const file = path.join(updatesDir, 'apply-manifest.json');
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8');
  return file;
}

/* ---------------- 对外主流程 ---------------- */

function getStatus() {
  return {
    phase: state.phase,
    currentVersion: state.currentVersion,
    latestVersion: state.latestVersion,
    notes: state.notes,
    progress: state.progress,
    downloaded: state.downloaded,
    total: state.total,
    speed: state.speed,
    mirror: state.mirror,
    plan: state.plan,
    error: state.error,
    checkedAt: state.checkedAt,
    auto: state.auto,
    publishedAt: state.publishedAt,
    canApply: !!opts.installDir,
  };
}

function setState(patch) {
  state = { ...state, ...patch };
  try { opts.onStatus(getStatus()); } catch (_) {}
}

function init(config) {
  opts = { ...opts, ...(config || {}) };
  state.currentVersion = opts.currentVersion || '0.0.0';
  return getStatus();
}

async function check({ silent = false, autoDownload = false } = {}) {
  if (busy) return getStatus();
  busy = true;
  state.auto = !!silent;
  if (!silent) setState({ phase: 'checking', error: '', progress: 0 });
  else setState({ error: '' });
  try {
    opts.log(`[update] checking update, current=${opts.currentVersion}`);
    const release = await fetchReleaseInfo(opts.log);
    const sha = await resolveSha256(release, opts.log);
    release.sha256 = sha;
    currentRelease = release;
    const newer = compareVersions(release.version, opts.currentVersion) > 0;
    setState({
      checkedAt: Date.now(),
      latestVersion: release.version,
      notes: release.notes,
      publishedAt: release.publishedAt,
      phase: newer ? 'available' : 'latest',
      error: '',
    });
    busy = false;
    opts.log(`[update] latest=${release.version}, newer=${newer}`);
    if (newer && autoDownload) {
      download().catch(() => {});
    }
    return getStatus();
  } catch (e) {
    busy = false;
    const message = (e && e.message) || '检查更新失败';
    opts.log('[update] check failed: ' + message);
    if (!silent) setState({ phase: 'error', error: message });
    return getStatus();
  }
}

async function download() {
  if (!currentRelease) {
    await check({ silent: true });
    if (!currentRelease) throw new Error('请先检查更新');
  }
  const release = currentRelease;
  if (compareVersions(release.version, opts.currentVersion) <= 0) return getStatus();
  if (busy) return getStatus();
  busy = true;
  setState({ phase: 'downloading', error: '', progress: 0, downloaded: 0, total: release.asset.size || 0, speed: 0 });
  try {
    cleanupTempDir();
    const got = await downloadAsset(release, release.sha256, opts.log, () => {});
    const updatesDir = tempRootDir();
    const stagingDir = path.join(updatesDir, `staging-${release.version}`);
    setState({ phase: 'extracting', progress: 100, mirror: got.mirror });
    extractZip(got.zipPath, stagingDir);
    // 解压成功后立即删除压缩包，临时目录内不留大文件
    try { fs.rmSync(got.zipPath, { force: true }); } catch (_) {}
    setState({ phase: 'comparing' });
    if (!opts.installDir) {
      // 开发模式或未打包：只完成下载与解压，随后清理自身临时目录
      cleanupTempDir();
      setState({ phase: 'ready', plan: { changed: [], unchanged: 0, total: 0, changedBytes: 0, previewOnly: true } });
      busy = false;
      return getStatus();
    }
    const diff = await planDiff(stagingDir, opts.installDir, opts.log);
    setState({
      phase: 'ready',
      plan: { ...diff, stagingDir: undefined, previewOnly: false },
    });
    busy = false;
    return getStatus();
  } catch (e) {
    busy = false;
    const message = (e && e.message) || '下载更新失败';
    opts.log('[update] download failed: ' + message);
    cleanupTempDir();
    setState({ phase: 'error', error: message });
    return getStatus();
  }
}

async function apply() {
  if (!currentRelease) throw new Error('没有可用的更新');
  if (!opts.installDir) throw new Error('当前为开发模式，不执行自动替换；请使用 Windows 打包版');
  if (opts.platform !== 'win32') throw new Error('自动替换当前仅支持 Windows 打包版');
  if (state.phase !== 'ready') throw new Error('更新包尚未下载校验完成');
  const updatesDir = tempRootDir();
  const stagingDir = path.join(updatesDir, `staging-${currentRelease.version}`);
  if (!fs.existsSync(stagingDir)) throw new Error('更新解压目录不存在，请重新下载');
  const diff = await planDiff(stagingDir, opts.installDir, opts.log);
  const scriptPath = makeApplyScriptPath(updatesDir);
  fs.writeFileSync(scriptPath, generateApplyPowerShell(), 'utf8');
  const manifestPath = writeApplyManifest(updatesDir, {
    version: currentRelease.version,
    sourceDir: stagingDir,
    tempRoot: updatesDir,
    installDir: opts.installDir,
    exeName: opts.exeName,
    files: diff.changed,
  });
  setState({ phase: 'applying', plan: diff });
  opts.log(`[update] launching apply script: ${diff.changed.length} files`);
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-WaitPid', String(process.pid), '-Manifest', manifestPath],
    { detached: true, stdio: 'ignore', windowsHide: true }
  );
  child.unref();
  return { ok: true, changed: diff.changed.length, files: diff.changed };
}

module.exports = {
  init,
  check,
  download,
  apply,
  getStatus,
  _test: {
    normalizeVersion,
    compareVersions,
    normalizeGithubRelease,
    normalizeUpdateJson,
    probeMirror,
    probeMirrors,
    downloadAsset,
    resolveSha256,
    extractZip,
    planDiff,
    generateApplyPowerShell,
    writeApplyManifest,
    sha256File,
    MIRROR_PREFIXES,
    withPrefix,
  },
};
