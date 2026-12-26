// @ts-nocheck
'use strict';

/**
 * 官网云端服务：设备与运行时信息采集上报、一键反馈/建议、反馈回复与通知铃铛、启动修复入口。
 * 默认采集完善的设备/运行时快照；反馈提交时可额外附带完整设备快照与最近 10 分钟日志。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { app, screen, powerMonitor, BrowserWindow } = require('electron');
const recovery = require('./recovery');
const { DEFAULT_AGREEMENT } = require('./agreement-default');

const SITE_BASE = (process.env.HONGGUO_SITE_URL || 'https://hg.miyuku.dpdns.org').replace(/\/+$/, '');
const APP_STARTED_AT = Date.now();
const COLLECTOR_VERSION = '3';
const RECENT_LOG_MINUTES = 10;
const MAX_LOG_BYTES = 360 * 1024;

let opts = { dataDir: '', log: () => {}, onUpdate: () => {}, getParentWindow: () => null };
let deviceId = '';
let deviceInfo = null;
let lastSnapshot = null;
let gpuInfoCache = null;
let gpuInfoAt = 0;
let state = { items: [], unread: 0, feedbacks: [], loading: false, error: '', updatedAt: 0 };
let heartbeatTimer = null;
let pollTimer = null;
let notificationsBusy = false;
let feedbackBusy = false;
let feedbacksLoadedAt = 0;
let notificationsLoadedAt = 0;
let agreementCache = null;
let agreementCheckedAt = 0;
let agreementBusy = null;
let lastAgreementInfo = null;
let lastAgreementVersion = 0;
let launchUsageReported = false;

function requestJson(apiPath, o = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(SITE_BASE + apiPath); } catch (e) { reject(new Error('服务器地址无效')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const method = o.method || 'GET';
    const payload = o.body ? Buffer.from(JSON.stringify(o.body), 'utf8') : null;
    const headers = { 'User-Agent': 'HongGuoDesktop-SiteSync/1.0', Accept: 'application/json' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    const req = lib.request(u, { method, headers, timeout: o.timeoutMs || 12000 }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location && method === 'GET') {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        const req2 = (next.startsWith('https:') ? https : http).get(next, { timeout: o.timeoutMs || 12000, headers: { 'User-Agent': headers['User-Agent'] } }, (r2) => {
          const cs = [];
          r2.on('data', (c) => cs.push(c));
          r2.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(cs).toString('utf8'))); } catch (e) { reject(new Error('服务器返回内容无法解析')); }
          });
        });
        req2.on('error', reject);
        req2.on('timeout', () => req2.destroy(new Error('请求超时')));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch (_) {}
        if (status < 200 || status >= 300 || !data) {
          reject(new Error((data && data.error) || `官网服务返回异常 HTTP ${status}`));
          return;
        }
        if (data.ok === false) { reject(new Error(data.error || '请求失败')); return; }
        resolve(data);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('连接官网服务器超时'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function loadOrCreateDeviceId(dataDir) {
  const file = path.join(dataDir, 'device.json');
  try {
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (old && old.deviceId) return String(old.deviceId);
  } catch (_) {}
  const id = 'hg-' + crypto.randomBytes(8).toString('hex');
  try { fs.writeFileSync(file, JSON.stringify({ deviceId: id, createdAt: new Date().toISOString() }, null, 2)); } catch (_) {}
  return id;
}

function round(v, digits = 1) {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  const p = Math.pow(10, digits);
  return Math.round(n * p) / p;
}

function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}

function readDiskInfo(dir) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const st = fs.statfsSync(dir || '.');
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    const used = Math.max(0, total - free);
    return {
      path: dir || '',
      total_bytes: total,
      free_bytes: free,
      used_bytes: used,
      used_percent: total ? round((used / total) * 100, 1) : 0,
    };
  } catch (e) {
    return { path: dir || '', error: String((e && e.message) || e).slice(0, 160) };
  }
}

function getDisplays() {
  try {
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d) => ({
      id: d.id,
      label: d.label || '',
      primary: d.id === primaryId,
      size: d.size ? { width: d.size.width, height: d.size.height } : null,
      work_area: d.workArea ? { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height } : null,
      scale_factor: Number(d.scaleFactor) || 1,
      rotation: Number(d.rotation) || 0,
      internal: !!d.internal,
      color_space: d.colorSpace || '',
      color_depth: Number(d.colorDepth) || 0,
    }));
  } catch (_) {
    return [];
  }
}

async function getGpuInfo() {
  const now = Date.now();
  if (gpuInfoCache && now - gpuInfoAt < 5 * 60 * 1000) return gpuInfoCache;
  try {
    const p = app.getGPUInfo ? app.getGPUInfo('basic') : Promise.resolve(null);
    const info = await Promise.race([
      p,
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 2200)),
    ]);
    gpuInfoCache = info || null;
    gpuInfoAt = now;
    return gpuInfoCache;
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 160) };
  }
}

function summarizeGpu(info) {
  if (!info || typeof info !== 'object') return null;
  const out = {};
  const devices = Array.isArray(info.gpuDevice) ? info.gpuDevice : (Array.isArray(info.gpuDevices) ? info.gpuDevices : []);
  if (devices.length) {
    out.devices = devices.map((d) => ({
      vendor_id: d.vendorId ?? d.vendor_id ?? '',
      device_id: d.deviceId ?? d.device_id ?? '',
      vendor_string: d.vendorString || d.vendor_string || '',
      device_string: d.deviceString || d.device_string || '',
      driver_version: d.driverVersion || d.driver_version || '',
      active: !!d.active,
    }));
  }
  const aux = info.auxAttributes || {};
  if (aux.glVendor) out.gl_vendor = aux.glVendor;
  if (aux.glRenderer) out.gl_renderer = aux.glRenderer;
  if (aux.glVersion) out.gl_version = aux.glVersion;
  if (info.machineModelName) out.machine_model = info.machineModelName;
  if (info.machineModelVersion) out.machine_model_version = info.machineModelVersion;
  if (info.timeout) out.timeout = true;
  if (info.error) out.error = String(info.error).slice(0, 160);
  return out;
}

function getPowerState() {
  try {
    return {
      on_battery: safe(() => powerMonitor.isOnBatteryPower(), null),
      idle_time_sec: safe(() => powerMonitor.getSystemIdleTime(), null),
      idle_state: safe(() => powerMonitor.getSystemIdleState(60), ''),
    };
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 120) };
  }
}

function getNetworkDetails() {
  const out = [];
  try {
    const nif = os.networkInterfaces();
    for (const [name, list] of Object.entries(nif || {})) {
      for (const it of list || []) {
        out.push({
          name,
          address: it.address || '',
          family: it.family || '',
          mac: it.mac || '',
          internal: !!it.internal,
          cidr: it.cidr || '',
          netmask: it.netmask || '',
          scopeid: it.scopeid || 0,
        });
      }
    }
  } catch (_) {}
  return out;
}

function collectRuntimeMetrics() {
  const mem = process.memoryUsage();
  const total = os.totalmem();
  const free = os.freemem();
  const metrics = safe(() => app.getAppMetrics(), []) || [];
  let cpuPercentSum = 0;
  const processes = metrics.map((m) => {
    const cpu = m.cpu || {};
    const mm = m.memory || {};
    const pct = Number(cpu.percentCPUUsage) || 0;
    cpuPercentSum += pct;
    return {
      pid: m.pid,
      type: m.type || '',
      name: m.name || '',
      service_name: m.serviceName || '',
      cpu_percent: round(pct, 1),
      idle_wakeups_per_second: round(cpu.idleWakeupsPerSecond, 1),
      working_set_bytes: Number(mm.workingSetSize) || 0,
      peak_working_set_bytes: Number(mm.peakWorkingSetSize) || 0,
      private_bytes: Number(mm.privateBytes) || 0,
      shared_bytes: Number(mm.sharedBytes) || 0,
    };
  });
  const windows = safe(() => BrowserWindow.getAllWindows().map((w) => ({
    id: w.id,
    visible: w.isVisible(),
    maximized: w.isMaximized(),
    minimized: w.isMinimized(),
    fullscreen: w.isFullScreen(),
    bounds: w.getBounds(),
  })), []) || [];
  return {
    collected_at: new Date().toISOString(),
    app_pid: process.pid,
    ppid: process.ppid,
    app_uptime_sec: round((Date.now() - APP_STARTED_AT) / 1000, 1),
    process_uptime_sec: round(process.uptime(), 1),
    system_uptime_sec: round(os.uptime(), 1),
    load_avg: (os.loadavg() || []).map((x) => round(x, 2)),
    memory: {
      total_bytes: total,
      free_bytes: free,
      used_bytes: Math.max(0, total - free),
      used_percent: total ? round(((total - free) / total) * 100, 1) : 0,
    },
    process_memory: {
      rss: mem.rss,
      heap_total: mem.heapTotal,
      heap_used: mem.heapUsed,
      external: mem.external,
      array_buffers: mem.arrayBuffers || 0,
    },
    cpu_percent_sum: round(cpuPercentSum, 1),
    process_count: processes.length,
    processes,
    windows,
  };
}

async function gatherSnapshot() {
  const cpus = safe(() => os.cpus(), []) || [];
  const displays = getDisplays();
  const primary = displays.find((d) => d.primary) || displays[0] || null;
  const gpuRaw = await getGpuInfo();
  const dataDir = opts.dataDir || safe(() => app.getPath('userData'), '') || '';
  const osVersionText = `${os.type()} ${os.release()} (${safe(() => os.version(), '')})`.trim();
  const snapshot = {
    collected_at: new Date().toISOString(),
    app: {
      name: safe(() => app.getName(), ''),
      version: safe(() => app.getVersion(), ''),
      is_packaged: !!safe(() => app.isPackaged, false),
      locale: safe(() => app.getLocale(), 'zh-CN'),
      system_locale: safe(() => (app.getSystemLocale ? app.getSystemLocale() : ''), ''),
      preferred_languages: safe(() => (app.getPreferredSystemLanguages ? app.getPreferredSystemLanguages() : []), []),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
      pid: process.pid,
      ppid: process.ppid,
      exec_path: safe(() => app.getPath('exe'), ''),
      app_path: safe(() => app.getAppPath(), ''),
      resources_path: safe(() => process.resourcesPath, ''),
      data_dir: dataDir,
    },
    os: {
      platform: process.platform,
      type: os.type(),
      release: os.release(),
      version: safe(() => os.version(), ''),
      version_text: osVersionText,
      arch: process.arch,
      machine: safe(() => (os.machine ? os.machine() : ''), ''),
      hostname: safe(() => os.hostname(), ''),
      locale: safe(() => app.getLocale(), 'zh-CN'),
      timezone: safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone || '', ''),
    },
    cpu: {
      model: (cpus[0] && cpus[0].model) || '',
      cores: cpus.length,
      speed_mhz: (cpus[0] && cpus[0].speed) || 0,
      available_parallelism: safe(() => (os.availableParallelism ? os.availableParallelism() : cpus.length), cpus.length),
      details: cpus.map((c, i) => ({
        index: i,
        model: c.model || '',
        speed_mhz: c.speed || 0,
        times: c.times || null,
      })),
    },
    memory: {
      total_bytes: os.totalmem(),
      free_bytes: os.freemem(),
      used_bytes: Math.max(0, os.totalmem() - os.freemem()),
      used_percent: os.totalmem() ? round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100, 1) : 0,
    },
    displays: {
      count: displays.length,
      primary: primary && primary.size ? `${primary.size.width}x${primary.size.height} @${primary.scale_factor}x` : '',
      list: displays,
    },
    gpu: {
      summary: summarizeGpu(gpuRaw),
      raw: gpuRaw,
    },
    disk: readDiskInfo(dataDir),
    network: getNetworkDetails(),
    power: getPowerState(),
    runtime: collectRuntimeMetrics(),
    meta: {
      collector_version: COLLECTOR_VERSION,
      machine: safe(() => (os.machine ? os.machine() : ''), ''),
      username: safe(() => os.userInfo().username, ''),
      packaged: !!safe(() => app.isPackaged, false),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
      updated_at: new Date().toISOString(),
    },
  };
  return snapshot;
}

function buildDeviceInfo(snapshot) {
  const s = snapshot || {};
  const runtime = s.runtime || collectRuntimeMetrics();
  const osInfo = s.os || {};
  const appInfo = s.app || {};
  const cpu = s.cpu || {};
  const memory = s.memory || { total_bytes: os.totalmem(), free_bytes: os.freemem(), used_bytes: Math.max(0, os.totalmem() - os.freemem()), used_percent: 0 };
  const displays = s.displays || { count: 0, primary: '', list: [] };
  const network = Array.isArray(s.network) ? s.network : [];
  const gpuSummary = (s.gpu && s.gpu.summary) || null;
  const displayList = Array.isArray(displays.list) ? displays.list : [];
  const total = Number(memory.total_bytes) || os.totalmem();
  const free = Number(memory.free_bytes) || os.freemem();
  const used = Math.max(0, total - free);
  return {
    device_id: deviceId,
    app_version: appInfo.version || '',
    platform: process.platform,
    arch: process.arch,
    os_version: `${osInfo.type || os.type()} ${osInfo.release || os.release()} (${osInfo.version || ''})`.trim(),
    os_name: osInfo.type || '',
    os_release: osInfo.release || '',
    os_build: osInfo.version || '',
    hostname: osInfo.hostname || safe(() => os.hostname(), ''),
    cpu_model: cpu.model || '',
    cpu_cores: Number(cpu.cores) || 0,
    cpu_speed_mhz: Number(cpu.speed_mhz) || 0,
    total_memory: total,
    free_memory: free,
    used_memory: used,
    memory_used_percent: total ? round((used / total) * 100, 1) : 0,
    screen: displays.primary || '',
    display_count: Number(displays.count) || displayList.length,
    displays: displayList.map((d) => ({
      id: d.id,
      label: d.label,
      primary: !!d.primary,
      width: (d.size && d.size.width) || 0,
      height: (d.size && d.size.height) || 0,
      scale_factor: d.scale_factor || 1,
      rotation: d.rotation || 0,
      internal: !!d.internal,
    })),
    gpu: gpuSummary,
    disk: s.disk || null,
    network: {
      address_count: network.length,
      interfaces: [...new Set(network.map((x) => x.name).filter(Boolean))],
      addresses: network.map((x) => ({ name: x.name, address: x.address, family: x.family, internal: !!x.internal, cidr: x.cidr })),
    },
    power: s.power || null,
    locale: appInfo.locale || 'zh-CN',
    system_locale: appInfo.system_locale || '',
    preferred_languages: Array.isArray(appInfo.preferred_languages) ? appInfo.preferred_languages : [],
    timezone: osInfo.timezone || 'Asia/Shanghai',
    data_dir: appInfo.data_dir || opts.dataDir || '',
    runtime,
    meta: s.meta || {},
  };
}

function buildFullDeviceInfo(snapshot) {
  const s = snapshot || {};
  const dataDir = (s.app && s.app.data_dir) || opts.dataDir || '';
  let logFiles = [];
  try {
    logFiles = ['app.log', 'update-apply.log'].map((name) => {
      const file = path.join(dataDir, name);
      try {
        const st = fs.statSync(file);
        return { name, path: file, exists: true, size_bytes: st.size, modified_at: st.mtime.toISOString() };
      } catch (_) {
        return { name, path: file, exists: false };
      }
    });
  } catch (_) {}
  return {
    collected_at: s.collected_at || new Date().toISOString(),
    collector_version: COLLECTOR_VERSION,
    app: s.app || {},
    os: s.os || {},
    cpu: s.cpu || {},
    memory: s.memory || {},
    displays: s.displays || {},
    gpu: (s.gpu && s.gpu.raw) || (s.gpu && s.gpu.summary) || null,
    disk: s.disk || null,
    network: Array.isArray(s.network) ? s.network : [],
    power: s.power || null,
    runtime: s.runtime || collectRuntimeMetrics(),
    process_versions: process.versions,
    env: {
      NODE_ENV: process.env.NODE_ENV || '',
      PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE || '',
      OS: process.env.OS || '',
      SESSIONNAME: process.env.SESSIONNAME || '',
      ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE || '',
      LANG: process.env.LANG || '',
      TZ: process.env.TZ || '',
    },
    log_files: logFiles,
    meta: s.meta || {},
  };
}

function parseLogBlocks(text, cutoffMs) {
  const lines = String(text || '').split(/\r?\n/);
  const kept = [];
  let keepCurrent = false;
  for (const line of lines) {
    const m = /^\[([0-9]{4}-[0-9]{2}-[0-9]{2}T[^\]]+)\]/.exec(line);
    if (m) {
      const t = Date.parse(m[1]);
      keepCurrent = !isNaN(t) && t >= cutoffMs;
    }
    if (keepCurrent) kept.push(line);
  }
  return kept.join('\n').replace(/\n+$/, '');
}

function readRecentLogs(minutes = RECENT_LOG_MINUTES) {
  const mins = Number(minutes) > 0 ? Number(minutes) : RECENT_LOG_MINUTES;
  const cutoffMs = Date.now() - mins * 60 * 1000;
  const collectedAt = new Date().toISOString();
  const files = [];
  const sections = [];
  let remaining = MAX_LOG_BYTES;
  for (const name of ['app.log', 'update-apply.log']) {
    const file = path.join(opts.dataDir || '', name);
    try {
      if (!opts.dataDir) continue;
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      const readSize = Math.min(st.size, 2 * 1024 * 1024);
      let text = '';
      if (readSize > 0) {
        const fd = fs.openSync(file, 'r');
        try {
          const buf = Buffer.alloc(readSize);
          fs.readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize));
          text = buf.toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
        if (readSize < st.size) {
          const idx = text.indexOf('\n');
          if (idx >= 0) text = text.slice(idx + 1);
        }
      }
      let selected = parseLogBlocks(text, cutoffMs);
      let truncated = false;
      let selectedBytes = Buffer.byteLength(selected, 'utf8');
      if (selectedBytes > remaining) {
        truncated = true;
        const buf = Buffer.from(selected, 'utf8');
        const keptBuf = buf.slice(Math.max(0, buf.length - remaining));
        let sliced = keptBuf.toString('utf8');
        const nl = sliced.indexOf('\n');
        if (nl >= 0) sliced = sliced.slice(nl + 1);
        selected = sliced;
        selectedBytes = Buffer.byteLength(selected, 'utf8');
      }
      remaining = Math.max(0, remaining - selectedBytes);
      const lineCount = selected ? selected.split(/\r?\n/).length : 0;
      files.push({ name, size_bytes: st.size, lines: lineCount, included_bytes: selectedBytes, truncated });
      if (selected) sections.push(`----- ${name} -----\n${selected}`);
    } catch (e) {
      if (e && e.code !== 'ENOENT') files.push({ name, error: String((e && e.message) || e).slice(0, 160) });
    }
  }
  const header = `最近 ${mins} 分钟运行日志 | 截止 ${new Date(cutoffMs).toISOString()} | 采集 ${collectedAt}`;
  const text = [header, ...sections].join('\n');
  return {
    minutes: mins,
    cutoff: new Date(cutoffMs).toISOString(),
    collected_at: collectedAt,
    files,
    bytes: Buffer.byteLength(text, 'utf8'),
    text,
  };
}

function getInfo() {
  return {
    deviceId,
    deviceInfo,
    unread: state.unread,
    items: state.items,
    feedbacks: state.feedbacks,
    loading: state.loading,
    error: state.error,
    updatedAt: state.updatedAt,
    agreement: lastAgreementInfo || undefined,
  };
}

/* ---------------- 用户协议（云端下发 + 本地同意记录） ---------------- */

function agreementCacheFile() { return path.join(opts.dataDir || '', 'agreement-cache.json'); }
function agreementStateFile() { return path.join(opts.dataDir || '', 'agreement-state.json'); }

function normalizeAgreement(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const version = Number(raw.version);
  const content = String(raw.content || '');
  const title = String(raw.title || '').trim();
  if (!version || version < 1 || !title || !content.trim()) return null;
  return {
    doc_key: String(raw.doc_key || 'user_agreement'),
    title,
    version,
    content,
    updated_at: String(raw.updated_at || ''),
  };
}

function readAgreementCache() {
  if (agreementCache) return agreementCache;
  try {
    const cached = normalizeAgreement(JSON.parse(fs.readFileSync(agreementCacheFile(), 'utf8')));
    if (cached) agreementCache = cached;
  } catch (_) {}
  return agreementCache;
}

function loadAgreementState() {
  try {
    const s = JSON.parse(fs.readFileSync(agreementStateFile(), 'utf8'));
    return { version: Number(s && s.version) || 0, acceptedAt: String((s && s.acceptedAt) || '') };
  } catch (_) {
    return { version: 0, acceptedAt: '' };
  }
}

function saveAgreementState(version) {
  const data = { version: Number(version) || 0, acceptedAt: new Date().toISOString() };
  try { fs.writeFileSync(agreementStateFile(), JSON.stringify(data, null, 2), 'utf8'); } catch (e) { opts.log('[site] save agreement state failed: ' + ((e && e.message) || e)); }
  return data;
}

function publicAgreementInfo(ag, source) {
  const st = loadAgreementState();
  const version = Number(ag && ag.version) || 0;
  return {
    ...(ag || {}),
    source: source || 'cache',
    acceptedVersion: st.version,
    acceptedAt: st.acceptedAt,
    accepted: st.version === version && version > 0 && !!st.acceptedAt,
  };
}

async function getAgreement(force = false) {
  if (!force && lastAgreementInfo && agreementCheckedAt && Date.now() - agreementCheckedAt < 5000) return lastAgreementInfo;
  if (agreementBusy) return agreementBusy;
  agreementBusy = (async () => {
    const previous = readAgreementCache();
    const prevVersion = lastAgreementVersion || (previous && previous.version) || 0;
    try {
      const res = await requestJson('/api.php?action=agreement', { timeoutMs: 6000 });
      const norm = normalizeAgreement(res && res.agreement);
      if (!norm) throw new Error('用户协议数据格式无效');
      agreementCache = norm;
      agreementCheckedAt = Date.now();
      try { fs.writeFileSync(agreementCacheFile(), JSON.stringify(norm, null, 2), 'utf8'); } catch (_) {}
      lastAgreementVersion = norm.version;
      lastAgreementInfo = publicAgreementInfo(norm, 'cloud');
      if (prevVersion && prevVersion !== norm.version) {
        opts.log(`[site] agreement updated ${prevVersion} -> ${norm.version}`);
        emit();
      }
      return lastAgreementInfo;
    } catch (e) {
      opts.log('[site] agreement fetch failed: ' + ((e && e.message) || e));
      const cached = previous;
      if (cached) {
        agreementCheckedAt = Date.now();
        lastAgreementVersion = cached.version;
        lastAgreementInfo = publicAgreementInfo(cached, 'cache');
        return lastAgreementInfo;
      }
      const fallback = normalizeAgreement(DEFAULT_AGREEMENT);
      agreementCheckedAt = Date.now();
      lastAgreementVersion = fallback.version;
      lastAgreementInfo = publicAgreementInfo(fallback, 'builtin');
      return lastAgreementInfo;
    } finally {
      agreementBusy = null;
    }
  })();
  return agreementBusy;
}

function acceptAgreement(version) {
  const v = Number(version) || 0;
  if (!v) throw new Error('用户协议版本无效');
  saveAgreementState(v);
  opts.log(`[site] agreement accepted v${v}`);
  const current = readAgreementCache() || normalizeAgreement(DEFAULT_AGREEMENT);
  lastAgreementInfo = publicAgreementInfo(current, lastAgreementInfo ? lastAgreementInfo.source : 'cache');
  emit();
  return lastAgreementInfo;
}

function emit() {
  const info = getInfo();
  try { opts.onUpdate(info); } catch (_) {}
  return info;
}

async function refreshDeviceInfo() {
  let snapshot = null;
  try {
    snapshot = await gatherSnapshot();
    lastSnapshot = snapshot;
    deviceInfo = buildDeviceInfo(snapshot);
  } catch (e) {
    if (!deviceInfo) deviceInfo = buildDeviceInfo(lastSnapshot || {});
    opts.log('[site] collect device failed: ' + ((e && e.message) || e));
  }
  return deviceInfo;
}

async function registerDevice() {
  await refreshDeviceInfo();
  // 本次启动后的首次成功注册才累加使用次数，后续心跳不重复计数；首次失败时下次心跳会继续尝试。
  const useIncrement = !launchUsageReported;
  try {
    const res = await requestJson('/api.php?action=device', { method: 'POST', body: { ...deviceInfo, runtime: deviceInfo.runtime, meta: deviceInfo.meta, use_increment: useIncrement } });
    if (useIncrement) launchUsageReported = true;
    opts.log(`[site] device registered ${deviceId} v${deviceInfo.app_version || ''} rss=${(deviceInfo.runtime && deviceInfo.runtime.process_memory && deviceInfo.runtime.process_memory.rss) || 0} launches=${(res && res.launch_count) || '-'}`);
  } catch (e) {
    opts.log('[site] device register failed: ' + ((e && e.message) || e));
  }
  return deviceInfo;
}

function pendingFile() {
  return path.join(opts.dataDir || '', 'pending-feedback.json');
}

function readPending() {
  try { const a = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

function writePending(list) {
  try {
    if (!list.length) { fs.rmSync(pendingFile(), { force: true }); return; }
    fs.writeFileSync(pendingFile(), JSON.stringify(list.slice(-30), null, 2), 'utf8');
  } catch (_) {}
}

async function flushPendingFeedback() {
  const list = readPending();
  if (!list.length) return 0;
  let sent = 0;
  let rest = [];
  for (let i = 0; i < list.length; i++) {
    try {
      await requestJson('/api.php?action=feedback', { method: 'POST', body: list[i] });
      sent++;
    } catch (e) {
      rest = list.slice(i);
      break;
    }
  }
  writePending(rest);
  return sent;
}

async function submitFeedback(payload) {
  const wantFull = !!(payload && payload.sendFullDevice);
  const wantLogs = !!(payload && payload.sendRecentLogs);
  let snapshot = lastSnapshot;
  try {
    snapshot = await gatherSnapshot();
    lastSnapshot = snapshot;
    deviceInfo = buildDeviceInfo(snapshot);
  } catch (e) {
    if (!deviceInfo) deviceInfo = buildDeviceInfo(snapshot || {});
    opts.log('[site] collect device for feedback failed: ' + ((e && e.message) || e));
  }
  const baseInfo = { ...(deviceInfo || {}) };
  const fullDevice = wantFull ? buildFullDeviceInfo(snapshot || {}) : null;
  const logData = wantLogs ? readRecentLogs(RECENT_LOG_MINUTES) : null;
  const logsText = logData && logData.bytes > 0 ? logData.text : '';
  baseInfo.feedback_context = {
    full_device_attached: !!fullDevice,
    recent_logs_attached: !!logsText,
    recent_logs_minutes: logData ? logData.minutes : 0,
    logs_meta: logData ? { minutes: logData.minutes, cutoff: logData.cutoff, bytes: logData.bytes, files: logData.files } : null,
  };
  const body = {
    device_id: deviceId,
    type: ['bug', 'suggestion', 'other'].includes(payload && payload.type) ? payload.type : 'suggestion',
    title: String((payload && payload.title) || '').trim(),
    content: String((payload && payload.content) || '').trim(),
    contact: String((payload && payload.contact) || '').trim(),
    app_version: (deviceInfo && deviceInfo.app_version) || '',
    device_info: baseInfo,
    send_full_device: !!fullDevice,
    full_device: fullDevice || null,
    send_recent_logs: !!logsText,
    recent_logs: logsText,
  };
  if (body.content.length < 2) throw new Error('反馈内容至少 2 个字');
  const attached = [];
  if (body.send_full_device) attached.push('完整设备信息');
  if (body.send_recent_logs) attached.push(`最近 ${RECENT_LOG_MINUTES} 分钟日志（${logData.files.map((x) => x.name + ' ' + (x.lines || 0) + ' 行').join('、')}）`);
  try {
    const res = await requestJson('/api.php?action=feedback', { method: 'POST', body });
    opts.log(`[site] feedback submitted id=${res.id} full_device=${body.send_full_device} recent_logs=${body.send_recent_logs} log_bytes=${Buffer.byteLength(logsText, 'utf8')}`);
    await refreshNotifications(true);
    await refreshFeedbacks(true);
    return {
      id: res.id,
      queued: false,
      message: attached.length ? `反馈已提交，已附带${attached.join('、')}` : (res.message || '反馈已提交，感谢你的建议'),
      diagnostics: { full_device: body.send_full_device, recent_logs: body.send_recent_logs, log_bytes: Buffer.byteLength(logsText, 'utf8') },
    };
  } catch (e) {
    const list = readPending();
    list.push(body);
    writePending(list);
    opts.log('[site] feedback queued: ' + ((e && e.message) || e));
    return {
      id: 0,
      queued: true,
      message: '网络暂不可用，反馈已保存到本机，联网后会自动发送',
      diagnostics: { full_device: body.send_full_device, recent_logs: body.send_recent_logs, log_bytes: Buffer.byteLength(logsText, 'utf8') },
    };
  }
}

async function refreshNotifications(force = false) {
  if (!deviceId) return getInfo();
  if (notificationsBusy) return getInfo();
  const now = Date.now();
  if (!force && notificationsLoadedAt && now - notificationsLoadedAt < 5000) return getInfo();
  notificationsBusy = true;
  try {
    const r = await requestJson('/api.php?action=notifications&device_id=' + encodeURIComponent(deviceId));
    state.items = Array.isArray(r.items) ? r.items : [];
    state.unread = Number(r.unread) || 0;
    state.error = '';
    state.updatedAt = Date.now();
    notificationsLoadedAt = now;
    return emit();
  } catch (e) {
    state.error = (e && e.message) || '连接官网服务失败';
    return getInfo();
  } finally {
    notificationsBusy = false;
  }
}

async function refreshFeedbacks(force = false) {
  if (!deviceId) return getInfo();
  if (feedbackBusy) return getInfo();
  const now = Date.now();
  if (!force && feedbacksLoadedAt && now - feedbacksLoadedAt < 8000) return getInfo();
  feedbackBusy = true;
  try {
    const r = await requestJson('/api.php?action=feedback_list&device_id=' + encodeURIComponent(deviceId));
    state.feedbacks = Array.isArray(r.items) ? r.items : [];
    state.error = '';
    feedbacksLoadedAt = now;
    return emit();
  } catch (e) {
    state.error = (e && e.message) || '加载反馈记录失败';
    return getInfo();
  } finally {
    feedbackBusy = false;
  }
}

async function markRead(id) {
  if (!deviceId) return getInfo();
  try {
    await requestJson('/api.php?action=read', { method: 'POST', body: { device_id: deviceId, id: Number(id) || 0 } });
  } catch (e) {
    opts.log('[site] mark read failed: ' + ((e && e.message) || e));
    throw e;
  }
  return refreshNotifications(true);
}

async function repairNow() {
  const res = await recovery.repair({ dataDir: opts.dataDir });
  return res;
}

async function tick() {
  try {
    await flushPendingFeedback();
    await refreshNotifications(true);
    if (state.unread > 0 || feedbacksLoadedAt === 0) await refreshFeedbacks(true);
  } catch (_) {}
}

function init(config) {
  opts = { ...opts, ...(config || {}) };
  if (!opts.dataDir) return getInfo();
  deviceId = loadOrCreateDeviceId(opts.dataDir);
  // 启动后稍延迟注册，避免抢占首屏播放预取；注册时采集完整设备与运行数据
  setTimeout(() => { registerDevice().then(() => refreshNotifications(true)).catch(() => {}); }, 1800);
  setTimeout(() => { getAgreement(false).catch(() => {}); }, 1200);
  setTimeout(() => { tick().catch(() => {}); }, 6000);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => { registerDevice().then(() => flushPendingFeedback()).then(() => getAgreement(true)).catch(() => {}); }, 10 * 60 * 1000);
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => { tick().catch(() => {}); }, 60 * 1000);
  try { heartbeatTimer.unref && heartbeatTimer.unref(); pollTimer.unref && pollTimer.unref(); } catch (_) {}
  return getInfo();
}

function destroy() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

module.exports = {
  init,
  destroy,
  getInfo,
  refreshNotifications,
  refreshFeedbacks,
  submitFeedback,
  markRead,
  repairNow,
  registerDevice,
  getAgreement,
  acceptAgreement,
  getDeviceId: () => deviceId,
  getDeviceInfo: () => deviceInfo,
  // 测试/诊断辅助
  _collectDeviceInfo: async () => buildDeviceInfo(await gatherSnapshot()),
  _collectFullDeviceInfo: async () => buildFullDeviceInfo(await gatherSnapshot()),
  _readRecentLogs: (minutes) => readRecentLogs(minutes || RECENT_LOG_MINUTES),
  _setOpts: (patch) => { opts = { ...opts, ...(patch || {}) }; },
  _resetLaunchUsage: () => { launchUsageReported = false; },
};