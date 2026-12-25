// @ts-nocheck
'use strict';

/**
 * 官网云端服务：设备信息采集上报、一键反馈/建议、反馈回复与通知铃铛、启动修复入口。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { app, screen } = require('electron');
const recovery = require('./recovery');

const SITE_BASE = (process.env.HONGGUO_SITE_URL || 'https://hg.miyuku.dpdns.org').replace(/\/+$/, '');

let opts = { dataDir: '', log: () => {}, onUpdate: () => {}, getParentWindow: () => null };
let deviceId = '';
let deviceInfo = null;
let state = { items: [], unread: 0, feedbacks: [], loading: false, error: '', updatedAt: 0 };
let heartbeatTimer = null;
let pollTimer = null;
let notificationsBusy = false;
let feedbackBusy = false;
let feedbacksLoadedAt = 0;
let notificationsLoadedAt = 0;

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

function collectDeviceInfo() {
  const cpus = os.cpus() || [];
  let screenText = '';
  try {
    const d = screen.getPrimaryDisplay();
    const s = d.size || {};
    screenText = `${s.width || 0}x${s.height || 0} @${d.scaleFactor || 1}x`;
  } catch (_) {}
  let locale = 'zh-CN';
  try { locale = app.getLocale(); } catch (_) {}
  let tz = 'Asia/Shanghai';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch (_) {}
  let dataDir = opts.dataDir || '';
  try { if (!dataDir) dataDir = app.getPath('userData'); } catch (_) {}
  const meta = {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    v8: process.versions.v8,
    packaged: !!app.isPackaged,
    cpuSpeedMHz: cpus[0] && cpus[0].speed ? cpus[0].speed : 0,
    machine: (() => { try { return os.machine ? os.machine() : ''; } catch (_) { return ''; } })(),
    username: (() => { try { return os.userInfo().username; } catch (_) { return ''; } })(),
    updatedAt: new Date().toISOString(),
  };
  return {
    device_id: deviceId,
    app_version: (() => { try { return app.getVersion(); } catch (_) { return ''; } })(),
    platform: process.platform,
    arch: process.arch,
    os_version: `${os.type()} ${os.release()} (${os.version ? os.version() : ''})`.trim(),
    hostname: os.hostname(),
    cpu_model: (cpus[0] && cpus[0].model) || '',
    cpu_cores: cpus.length,
    total_memory: os.totalmem(),
    free_memory: os.freemem(),
    screen: screenText,
    locale,
    timezone: tz,
    data_dir: dataDir,
    meta,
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
  };
}

function emit() {
  const info = getInfo();
  try { opts.onUpdate(info); } catch (_) {}
  return info;
}

async function registerDevice() {
  deviceInfo = collectDeviceInfo();
  try {
    await requestJson('/api.php?action=device', { method: 'POST', body: { ...deviceInfo, meta: deviceInfo.meta } });
    opts.log('[site] device registered ' + deviceId);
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
  if (!deviceInfo) await registerDevice().catch(() => {});
  const body = {
    device_id: deviceId,
    type: ['bug', 'suggestion', 'other'].includes(payload && payload.type) ? payload.type : 'suggestion',
    title: String((payload && payload.title) || '').trim(),
    content: String((payload && payload.content) || '').trim(),
    contact: String((payload && payload.contact) || '').trim(),
    app_version: (deviceInfo && deviceInfo.app_version) || '',
    device_info: deviceInfo || {},
  };
  if (body.content.length < 2) throw new Error('反馈内容至少 2 个字');
  try {
    const res = await requestJson('/api.php?action=feedback', { method: 'POST', body });
    await refreshNotifications(true);
    await refreshFeedbacks(true);
    return { id: res.id, queued: false, message: res.message || '反馈已提交，感谢你的建议' };
  } catch (e) {
    const list = readPending();
    list.push(body);
    writePending(list);
    opts.log('[site] feedback queued: ' + ((e && e.message) || e));
    return { id: 0, queued: true, message: '网络暂不可用，反馈已保存到本机，联网后会自动发送' };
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
  deviceInfo = collectDeviceInfo();
  // 启动后稍延迟注册，避免抢占首屏播放预取
  setTimeout(() => { registerDevice().then(() => refreshNotifications(true)).catch(() => {}); }, 1800);
  setTimeout(() => { tick().catch(() => {}); }, 6000);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => { registerDevice().then(() => flushPendingFeedback()).catch(() => {}); }, 10 * 60 * 1000);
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
  getDeviceId: () => deviceId,
  getDeviceInfo: () => deviceInfo,
};