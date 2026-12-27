// @ts-nocheck
'use strict';

/**
 * 云更新：检测 GitHub Release（直连 + 国内加速镜像竞速），下载校验后解压到临时目录，
 * 与当前安装目录逐文件对比差异，仅替换变化的文件，并由独立 Node 模式更新助手（ELECTRON_RUN_AS_NODE）在旧进程退出后校验、替换并重启。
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
const AdmZip = require('adm-zip');

const REPO = 'dawgnation1986/hongguo-desktop';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RAW_UPDATE_URLS = [
  `https://raw.githubusercontent.com/${REPO}/main/update.json`,
];
const SITE_UPDATE_URL = 'https://hg.miyuku.dpdns.org/api.php?action=update';
const SITE_PACKAGE_URL = 'https://hg.miyuku.dpdns.org/api.php?action=package_latest';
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
const UPDATE_CHANNELS = [
  { id: 'auto', label: '自动测速（推荐）', desc: '同时测速官网通道、GitHub 直连与全部国内镜像，自动选择最快的一条' },
  { id: 'site', label: '官网更新通道（不跳 GitHub）', desc: '从 hg.miyuku.dpdns.org 服务器代理下载更新包' },
  ...MIRROR_PREFIXES.map((m) => ({
    id: m.id,
    label: m.id === 'direct' ? 'GitHub 直连' : m.label.replace(' 国内加速', ' 国内镜像'),
    desc: m.id === 'direct' ? '直接连接 GitHub Release 下载' : `通过 ${m.label} 下载，固定使用该线路，失败时不会自动切换`,
  })),
];

let opts = {
  dataDir: '',
  log: () => {},
  onStatus: () => {},
  currentVersion: '0.0.0',
  installDir: '',
  exeName: 'HongGuoDesktop.exe',
  platform: process.platform,
  updateChannel: 'auto',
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
  variant: '',
  channel: 'auto',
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
  try { rawFs.rmSync(tempRootDir(), { recursive: true, force: true }); } catch (_) {}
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
        rawFs.mkdirSync(path.dirname(o.outputPath), { recursive: true });
        fileStream = rawFs.createWriteStream(o.outputPath);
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

function decodeReleaseText(text) {
  let s = String(text || '');
  if (/\\u[0-9a-fA-F]{4}/.test(s)) {
    try {
      s = JSON.parse('"' + s.replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"');
    } catch (_) {
      s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    }
  }
  return s.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
}

const APP_ZIP_RE = /^HongGuoDesktop-.+-win-x64-app\.zip$/i;

function normalizeGithubRelease(json) {
  if (!json || !json.tag_name) throw new Error('API 返回不是 Release');
  const version = normalizeVersion(json.tag_name);
  const assets = Array.isArray(json.assets) ? json.assets : [];
  const appZip = assets.find((a) => APP_ZIP_RE.test(String(a.name || '')));
  const zip = assets.find((a) => /^HongGuoDesktop-.+-win-x64\.zip$/i.test(String(a.name || '')))
    || assets.find((a) => /\.zip$/i.test(String(a.name || '')) && a !== appZip);
  if (!zip) throw new Error('Release 中缺少 zip 资产');
  const shaAsset = assets.find((a) => String(a.name || '') === `${zip.name}.sha256`);
  const appShaAsset = appZip ? assets.find((a) => String(a.name || '') === `${appZip.name}.sha256`) : null;
  return {
    source: 'github-release',
    version,
    tag: json.tag_name || `v${version}`,
    notes: decodeReleaseText(json.body || ''),
    publishedAt: json.published_at || '',
    asset: {
      name: zip.name,
      size: Number(zip.size) || 0,
      url: zip.browser_download_url || zip.url,
    },
    appAsset: appZip
      ? {
          name: appZip.name,
          size: Number(appZip.size) || 0,
          url: appZip.browser_download_url || appZip.url,
          originUrl: appZip.browser_download_url || appZip.url,
          sha256: '',
          base: '',
        }
      : null,
    sha256Name: shaAsset ? shaAsset.name : `${zip.name}.sha256`,
    sha256Url: shaAsset ? (shaAsset.browser_download_url || shaAsset.url) : '',
    appSha256Name: appShaAsset ? appShaAsset.name : (appZip ? `${appZip.name}.sha256` : ''),
    appSha256Url: appShaAsset ? (appShaAsset.browser_download_url || appShaAsset.url) : '',
    sha256: '',
  };
}

function normalizeUpdateJson(json) {
  if (!json || !json.version) throw new Error('update.json 无版本');
  const win = (json.assets && (json.assets['win-x64'] || json.assets.win)) || null;
  if (!win || !win.url) throw new Error('update.json 无 win-x64 资产');
  const ver = normalizeVersion(json.version);
  const winApp = (json.assets && json.assets['win-x64-app']) || null;
  const appAsset = winApp && winApp.url
    ? {
        name: winApp.name || `HongGuoDesktop-${ver}-win-x64-app.zip`,
        size: Number(winApp.size) || 0,
        url: winApp.url,
        originUrl: /^https?:\/\//i.test(String(winApp.origin_url || '')) ? String(winApp.origin_url).trim() : '',
        base: String(winApp.base || '').trim(),
        sha256: String(winApp.sha256 || '').trim(),
      }
    : null;
  return {
    source: json.self_hosted ? 'site-update' : 'update.json',
    selfHosted: !!json.self_hosted,
    version: ver,
    tag: json.tag || `v${ver}`,
    notes: decodeReleaseText(json.notes || ''),
    publishedAt: json.published_at || '',
    asset: { name: win.name || `HongGuoDesktop-${ver}-win-x64.zip`, size: Number(win.size) || 0, url: win.url },
    appAsset,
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

async function resolveAssetSha(asset, sha256Url, log) {
  if (asset.sha256 && /^[a-f0-9]{64}$/i.test(asset.sha256)) return asset.sha256.toLowerCase();
  const urls = [];
  for (const m of MIRROR_PREFIXES) urls.push(withPrefix(m.prefix, asset.url + '.sha256'));
  if (sha256Url) {
    for (const m of MIRROR_PREFIXES) urls.push(withPrefix(m.prefix, sha256Url));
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

async function resolveSha256(release, log) {
  if (release.appAsset) {
    try {
      release.appAsset.sha256 = await resolveAssetSha(release.appAsset, release.appSha256Url || '', log);
    } catch (e) {
      log('[update] 应用包 SHA256 不可用，回退完整包: ' + ((e && e.message) || e));
      release.appAsset = null;
    }
  }
  const full = { name: release.asset.name, size: release.asset.size, url: release.asset.url, sha256: release.sha256 };
  return resolveAssetSha(full, release.sha256Url || '', log);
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

function normalizeChannel(value) {
  const id = String(value || 'auto').trim();
  if (id === 'auto' || id === 'site') return id;
  return MIRROR_PREFIXES.some((m) => m.id === id) ? id : 'auto';
}

function channelLabel(value) {
  const id = normalizeChannel(value);
  const found = UPDATE_CHANNELS.find((c) => c.id === id);
  return found ? found.label : UPDATE_CHANNELS[0].label;
}

function siteMirror() {
  return { id: 'site', label: '官网更新通道', prefix: '' };
}

// 当前应下载的资产：有应用包且底座版本匹配时优先应用包（只含 resources/app.asar 等），否则完整包
function activeAsset(release) {
  const app = release && release.appAsset;
  if (app && app.url && (!app.base || app.base === process.versions.electron)) {
    return { kind: 'app', name: app.name, size: Number(app.size) || 0, url: app.url, sha256: app.sha256 || '' };
  }
  const a = (release && release.asset) || {};
  return { kind: 'full', name: a.name, size: Number(a.size) || 0, url: a.url, sha256: release ? (release.sha256 || '') : '' };
}

function sitePackageUrl(kind) {
  return kind === 'app' ? `${SITE_PACKAGE_URL}&variant=app` : SITE_PACKAGE_URL;
}

function assetOriginUrl(release, asset) {
  if (asset && asset.kind === 'app') {
    const app = (release && release.appAsset) || {};
    if (/^https?:\/\//i.test(String(app.originUrl || ''))) return String(app.originUrl).trim();
    if (/^https?:\/\//i.test(String(asset.url || '')) && !String(asset.url).includes('/api.php?action=package_latest')) return String(asset.url).trim();
    return '';
  }
  if (release && /^https?:\/\//i.test(String(release.githubAssetUrl || ''))) return String(release.githubAssetUrl).trim();
  const u = String((asset && asset.url) || '');
  if (/^https?:\/\//i.test(u) && !u.includes('/api.php?action=package_latest')) return u;
  return '';
}

function originUrlOf(release) {
  return assetOriginUrl(release, activeAsset(release));
}

async function probeMirrors(release, log, asset) {
  const target = asset || activeAsset(release);
  const origin = assetOriginUrl(release, target);
  const candidates = [{ mirror: siteMirror(), url: sitePackageUrl(target.kind) }];
  if (origin) {
    for (const m of MIRROR_PREFIXES) candidates.push({ mirror: m, url: withPrefix(m.prefix, origin) });
  }
  const all = await Promise.all(
    candidates.map((c) => probeMirror(c.url, c.mirror, c.mirror.id === 'site' ? 4200 : 3800))
  );
  for (const x of all) {
    log(`[update] probe ${x.mirror.id}: ${x.speed > 0 ? `${x.ms}ms ${(x.speed * 1000 / 1024).toFixed(0)}KB/s` : 'fail ' + x.error}`);
  }
  const ok = all.filter((x) => x.speed > 0).sort((a, b) => b.speed - a.speed);
  if (!ok.length) throw new Error('官网更新通道、GitHub 直连与国内镜像均暂时无法连接');
  // 直连速度达到最快的 70% 时优先直连，否则使用最快的线路（可能是官网通道或国内镜像）
  const direct = ok.find((x) => x.mirror.id === 'direct');
  if (direct && direct.speed >= ok[0].speed * 0.7) {
    return [direct, ...ok.filter((x) => x !== direct)];
  }
  return ok;
}

function buildManualCandidates(release, channel, asset) {
  const target = asset || activeAsset(release);
  if (channel === 'site') return [{ mirror: siteMirror(), url: sitePackageUrl(target.kind) }];
  const origin = assetOriginUrl(release, target);
  if (!origin) throw new Error('当前版本信息里没有 GitHub 下载地址，无法使用所选线路，请切换为官网更新通道或自动测速');
  const m = MIRROR_PREFIXES.find((x) => x.id === channel);
  if (!m) return [{ mirror: siteMirror(), url: sitePackageUrl(target.kind) }];
  return [{ mirror: m, url: withPrefix(m.prefix, origin) }];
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

function cleanupPartFiles(dest) {
  try { rawFs.rmSync(dest + '.part', { force: true }); } catch (_) {}
  try {
    for (const name of rawFs.readdirSync(path.dirname(dest))) {
      if (name.startsWith(path.basename(dest) + '.range')) {
        try { rawFs.rmSync(path.join(path.dirname(dest), name), { force: true }); } catch (_) {}
      }
    }
  } catch (_) {}
}

async function probeRangeSupport(url) {
  try {
    const res = await httpRequest(url, {
      headers: { Range: 'bytes=0-1023' },
      timeoutMs: 10000,
      totalTimeoutMs: 12000,
      maxBytes: 1024,
    });
    return res.status === 206;
  } catch (_) {
    return false;
  }
}

function downloadRange(url, start, end, partPath, onBytes, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (_) { reject(new Error('分段下载地址无效')); return; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') { reject(new Error('不支持的下载协议')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'HongGuoDesktop-Updater/1.1',
          Range: `bytes=${start}-${end}`,
        },
        timeout: 45000,
      },
      (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (redirectsLeft > 0 && status >= 300 && status < 400 && loc) {
          res.resume();
          downloadRange(new URL(loc, u).toString(), start, end, partPath, onBytes, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status !== 206) {
          res.resume();
          reject(Object.assign(new Error(status === 200 ? '线路不支持分段下载（HTTP 200）' : `分段请求返回 HTTP ${status}`), { code: 'NO_RANGE', status }));
          return;
        }
        let ws = null;
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          try { if (ws) ws.destroy(); } catch (_) {}
          try { res.destroy(); } catch (_) {}
          reject(err);
        };
        try { ws = rawFs.createWriteStream(partPath); } catch (e) { fail(e); return; }
        ws.on('error', fail);
        res.on('data', (chunk) => {
          if (settled) return;
          if (onBytes) onBytes(chunk.length);
          const ok = ws.write(chunk);
          if (!ok) {
            res.pause();
            ws.once('drain', () => res.resume());
          }
        });
        res.on('aborted', () => fail(new Error('分段连接被中断')));
        res.on('error', fail);
        res.on('end', () => {
          if (settled) return;
          if (!res.complete) { fail(new Error('分段数据不完整')); return; }
          ws.end(() => {
            if (settled) return;
            settled = true;
            resolve(true);
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('分段下载超时'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => {
      if (e && e.code === 'ERR_STREAM_DESTROYED') return;
      reject(e);
    });
    req.end();
  });
}

async function concatParts(parts, dest) {
  const out = rawFs.createWriteStream(dest);
  let outErr = null;
  out.on('error', (e) => { outErr = e; });
  for (const p of parts) {
    await new Promise((resolve, reject) => {
      const rs = rawFs.createReadStream(p.file);
      rs.on('error', reject);
      rs.on('end', resolve);
      rs.pipe(out, { end: false });
    });
  }
  await new Promise((resolve, reject) => out.end(() => (outErr ? reject(outErr) : resolve())));
}

async function downloadParallel(url, dest, total, log, onProgress) {
  const threads = total >= 120 * 1024 * 1024 ? 6 : total >= 24 * 1024 * 1024 ? 4 : 2;
  const chunkSize = Math.ceil(total / threads);
  const parts = [];
  for (let i = 0; i < threads; i++) {
    const start = i * chunkSize;
    const end = Math.min(total - 1, (i + 1) * chunkSize - 1);
    if (start > end) break;
    parts.push({ index: i, start, end, size: end - start + 1, file: `${dest}.range${i}` });
  }
  let received = 0;
  let lastEmit = 0;
  const started = Date.now();
  const emit = (force) => {
    const now = Date.now();
    if (!force && now - lastEmit < 160) return;
    lastEmit = now;
    const elapsed = Math.max(1, now - started);
    if (onProgress) {
      try { onProgress({ received: Math.min(total, received), total, speed: Math.round((received / elapsed) * 1000) }); } catch (_) {}
    }
  };
  try {
    await Promise.all(parts.map((p) =>
      downloadRange(url, p.start, p.end, p.file, (len) => { received += len; emit(false); }).then(() => {
        const got = rawFs.statSync(p.file).size;
        if (got !== p.size) throw new Error(`第 ${p.index + 1} 个分段大小不一致（${got}/${p.size}）`);
      })
    ));
    emit(true);
    await concatParts(parts, dest);
    const finalSize = rawFs.statSync(dest).size;
    if (finalSize !== total) throw new Error(`合并后的更新包大小不一致（${finalSize}/${total}）`);
    for (const p of parts) { try { rawFs.rmSync(p.file, { force: true }); } catch (_) {} }
    emit(true);
  } catch (e) {
    for (const p of parts) { try { rawFs.rmSync(p.file, { force: true }); } catch (_) {} }
    try { rawFs.rmSync(dest, { force: true }); } catch (_) {}
    throw e;
  }
}

async function downloadViaUrl(url, dest, totalHint, log, onProgress) {
  let rangeOk = false;
  if (totalHint >= 8 * 1024 * 1024) rangeOk = await probeRangeSupport(url);
  if (rangeOk && totalHint >= 8 * 1024 * 1024) {
    try {
      const threads = totalHint >= 120 * 1024 * 1024 ? 6 : totalHint >= 24 * 1024 * 1024 ? 4 : 2;
      log(`[update] parallel range download enabled: ${threads} connections`);
      await downloadParallel(url, dest, totalHint, log, onProgress);
      return 'parallel';
    } catch (e) {
      log('[update] parallel download failed, fallback to single connection: ' + ((e && e.message) || e));
      cleanupPartFiles(dest);
    }
  }
  const started = Date.now();
  let lastEmit = 0;
  await httpRequest(url, {
    timeoutMs: 45000,
    totalHint: totalHint || 0,
    outputPath: dest,
    onProgress: (p) => {
      const now = Date.now();
      const total = p.total || totalHint || 0;
      if (now - lastEmit < 180 && p.received < total) return;
      lastEmit = now;
      const elapsed = Math.max(1, now - started);
      if (onProgress) onProgress({ received: p.received, total, speed: Math.round((p.received / elapsed) * 1000) });
    },
  });
  try {
    const size = rawFs.statSync(dest).size;
    if (onProgress) {
      const elapsed = Math.max(1, Date.now() - started);
      onProgress({ received: size, total: size, speed: Math.round((size / elapsed) * 1000) });
    }
  } catch (_) {}
  return 'single';
}

async function downloadOne(release, asset, sha256, log, onProgress) {
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('缺少有效 SHA256，无法校验更新包');
  const updatesDir = tempRootDir();
  rawFs.rmSync(updatesDir, { recursive: true, force: true });
  rawFs.mkdirSync(updatesDir, { recursive: true });
  const zipPath = path.join(updatesDir, asset.name);
  const channel = normalizeChannel(opts.updateChannel);
  const manual = channel !== 'auto';
  const candidates = manual ? buildManualCandidates(release, channel, asset) : await probeMirrors(release, log, asset);
  let lastErr = null;
  for (const cand of candidates) {
    const url = cand.url || withPrefix(cand.mirror.prefix, asset.url);
    const tmp = zipPath + '.part';
    try {
      log(`[update] downloading ${asset.kind} via ${cand.mirror.id} channel=${channel}${manual ? ' (manual)' : ' (auto)'}: ${url}`);
      setState({
        mirror: cand.mirror.label,
        channel,
        variant: asset.kind,
        channelLabel: channelLabel(channel),
        speed: 0,
        downloaded: 0,
        total: asset.size || 0,
        progress: 0,
        error: '',
      });
      cleanupPartFiles(tmp);
      const mode = await downloadViaUrl(url, tmp, asset.size || 0, log, (p) => {
        const total = p.total || asset.size || 0;
        setState({
          downloaded: p.received,
          total,
          speed: p.speed,
          progress: total > 0 ? Math.min(99, Math.floor((p.received / total) * 100)) : 0,
        });
        if (onProgress) onProgress(getStatus());
      });
      const size = rawFs.statSync(tmp).size;
      if (asset.size && size !== asset.size) {
        throw new Error(`大小不一致（${size}/${asset.size}）`);
      }
      setState({ phase: 'verifying', progress: 99, downloaded: size, total: asset.size || size, speed: 0 });
      const got = await sha256File(tmp);
      if (got.toLowerCase() !== sha256.toLowerCase()) throw new Error('SHA256 校验不通过');
      rawFs.rmSync(zipPath, { force: true });
      rawFs.renameSync(tmp, zipPath);
      log(`[update] download verified (${asset.kind}) via ${cand.mirror.id} (${mode}), ${size} bytes`);
      return { zipPath, mirror: cand.mirror.label, mode, variant: asset.kind, size };
    } catch (e) {
      lastErr = e;
      try { rawFs.rmSync(tmp, { force: true }); } catch (_) {}
      cleanupPartFiles(tmp);
      log(`[update] download (${asset.kind}) via ${cand.mirror.id} failed: ${(e && e.message) || e}`);
      if (manual) break;
    }
  }
  if (manual) {
    throw new Error(`所选线路「${channelLabel(channel)}」下载失败：${(lastErr && lastErr.message) || '未知错误'}。请在设置中切换其他线路后重试`);
  }
  throw new Error('下载更新包失败：' + ((lastErr && lastErr.message) || '所有线路均失败'));
}

async function downloadAsset(release, sha256, log, onProgress) {
  const active = activeAsset(release);
  if (active.kind === 'app') {
    const appSha = (release.appAsset && release.appAsset.sha256) || active.sha256;
    if (appSha && /^[a-f0-9]{64}$/i.test(appSha)) {
      try {
        return await downloadOne(release, active, appSha, log, onProgress);
      } catch (e) {
        log('[update] 应用包下载失败，自动回退完整包: ' + ((e && e.message) || e));
      }
    } else {
      log('[update] 应用包缺少有效 SHA256，改用完整包');
    }
  }
  const full = { kind: 'full', name: release.asset.name, size: Number(release.asset.size) || 0, url: release.asset.url, sha256: release.sha256 };
  return downloadOne(release, full, sha256, log, onProgress);
}

/* ---------------- 解压与差异对比 ---------------- */

function extractZip(zipPath, targetDir) {
  rawFs.rmSync(targetDir, { recursive: true, force: true });
  rawFs.mkdirSync(targetDir, { recursive: true });
  const zip = new AdmZip(zipPath);
  const root = path.resolve(targetDir);
  for (const entry of zip.getEntries()) {
    const name = String(entry.entryName || '').replace(/\\/g, '/');
    if (!name || name.endsWith('/')) continue;
    const dest = path.resolve(root, name);
    if (!dest.startsWith(root + path.sep)) throw new Error('更新包包含非法路径: ' + name);
    rawFs.mkdirSync(path.dirname(dest), { recursive: true });
    rawFs.writeFileSync(dest, entry.getData());
  }
  return targetDir;
}

function walkFiles(dir, base = dir, out = []) {
  if (!rawFs.existsSync(dir)) return out;
  for (const ent of rawFs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, base, out);
    else if (ent.isFile()) out.push({ rel: path.relative(base, full).split(path.sep).join('/'), full, size: rawFs.statSync(full).size });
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
    if (rawFs.existsSync(target)) {
      try {
        const st = rawFs.statSync(target);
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

function writeApplyManifest(updatesDir, manifest) {
  const file = path.join(updatesDir, 'apply-manifest.json');
  rawFs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8');
  return file;
}

/* ---------------- 对外主流程 ---------------- */

function getStatus() {
  const channel = normalizeChannel(opts.updateChannel);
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
    variant: state.variant || '',
    channel,
    channelLabel: channelLabel(channel),
    channels: UPDATE_CHANNELS.map((c) => ({ ...c })),
    plan: state.plan,
    error: state.error,
    checkedAt: state.checkedAt,
    auto: state.auto,
    publishedAt: state.publishedAt,
    canApply: !!opts.installDir,
    lastApplyResult: readLastApplyResult(),
  };
}

function readLastApplyResult() {
  try {
    const file = path.join(opts.dataDir || path.join(opts.installDir || '', 'data'), 'update-result.json');
    if (!rawFs.existsSync(file)) return null;
    const data = JSON.parse(rawFs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch (_) {
    return null;
  }
}

function setState(patch) {
  state = { ...state, ...patch };
  try { opts.onStatus(getStatus()); } catch (_) {}
}

function init(config) {
  opts = { ...opts, ...(config || {}) };
  opts.updateChannel = normalizeChannel(opts.updateChannel);
  state.channel = opts.updateChannel;
  state.currentVersion = opts.currentVersion || '0.0.0';
  return getStatus();
}

function configure(patch) {
  if (patch && patch.updateChannel !== undefined) {
    opts.updateChannel = normalizeChannel(patch.updateChannel);
    state.channel = opts.updateChannel;
    setState({});
  }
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
    const act = activeAsset(release);
    opts.log(`[update] package=${act.kind} size=${act.size || '?'} app=${release.appAsset ? 'yes' : 'no'}`);
    setState({
      checkedAt: Date.now(),
      latestVersion: release.version,
      notes: release.notes,
      publishedAt: release.publishedAt,
      phase: newer ? 'available' : 'latest',
      error: '',
      variant: act.kind,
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
  setState({ phase: 'downloading', error: '', progress: 0, downloaded: 0, total: activeAsset(release).size || 0, speed: 0, variant: activeAsset(release).kind });
  try {
    cleanupTempDir();
    const got = await downloadAsset(release, release.sha256, opts.log, () => {});
    const updatesDir = tempRootDir();
    const stagingDir = path.join(updatesDir, `staging-${release.version}`);
    setState({ phase: 'extracting', progress: 100, mirror: got.mirror, variant: got.variant || 'full' });
    extractZip(got.zipPath, stagingDir);
    // 解压成功后立即删除压缩包，临时目录内不留大文件
    try { rawFs.rmSync(got.zipPath, { force: true }); } catch (_) {}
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
  if (!rawFs.existsSync(stagingDir)) throw new Error('更新解压目录不存在，请重新下载');
  const diff = await planDiff(stagingDir, opts.installDir, opts.log);
  const helperPath = path.join(opts.installDir, 'resources', 'update-helper.js');
  if (!rawFs.existsSync(helperPath)) {
    throw new Error('缺少更新辅助程序 resources/update-helper.js，请下载完整安装包覆盖后再试');
  }
  // 记录每个待替换文件的 SHA256，由独立更新进程释放文件后校验并替换
  const files = [];
  for (const rel of diff.changed) {
    files.push({ rel, sha256: await sha256File(path.join(stagingDir, rel)) });
  }
  const manifestPath = writeApplyManifest(updatesDir, {
    version: currentRelease.version,
    sourceDir: stagingDir,
    tempRoot: updatesDir,
    installDir: opts.installDir,
    exeName: opts.exeName,
    files,
    parentPid: process.pid,
    logFile: path.join(opts.dataDir || path.join(opts.installDir, 'data'), 'update-apply.log'),
    createdAt: Date.now(),
  });
  setState({ phase: 'applying', plan: diff });
  opts.log(`[update] launching apply helper: ${diff.changed.length} files, helper=${helperPath}`);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  // Electron 本体是 GUI 子系统程序，run-as-node 也不会弹出控制台窗口；
  // 这里不再传 windowsHide，避免与 detached 同时设置控制台标志。
  const child = spawn(process.execPath, [helperPath, manifestPath], {
    detached: true,
    stdio: 'ignore',
    cwd: opts.installDir,
    env,
  });
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      let spawned = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      child.once('error', (err) => fail(new Error('无法启动更新进程：' + ((err && err.message) || err))));
      child.once('spawn', () => {
        spawned = true;
        setTimeout(() => {
          if (settled) return;
          if (child.exitCode !== null || child.signalCode) {
            fail(new Error(`更新进程启动后立即退出（${child.exitCode}）`));
            return;
          }
          settled = true;
          resolve();
        }, 700);
      });
      child.once('exit', (code) => {
        if (!spawned) fail(new Error(`更新进程启动失败（${code}）`));
      });
    });
  } catch (e) {
    setState({ phase: 'ready', error: (e && e.message) || '无法启动更新进程' });
    throw e;
  }
  try { child.unref(); } catch (_) {}
  return { ok: true, changed: diff.changed.length, files: diff.changed, helper: path.basename(helperPath) };
}

module.exports = {
  init,
  configure,
  check,
  download,
  apply,
  getStatus,
  _test: {
    normalizeVersion,
    compareVersions,
    normalizeChannel,
    normalizeGithubRelease,
    normalizeUpdateJson,
    activeAsset,
    sitePackageUrl,
    downloadOne,
    probeMirror,
    probeMirrors,
    buildManualCandidates,
    downloadAsset,
    downloadViaUrl,
    probeRangeSupport,
    resolveSha256,
    extractZip,
    planDiff,
    writeApplyManifest,
    sha256File,
    MIRROR_PREFIXES,
    UPDATE_CHANNELS,
    SITE_PACKAGE_URL,
    withPrefix,
  },
};
