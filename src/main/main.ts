// @ts-nocheck
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, screen, globalShortcut, shell, Menu, session, Tray, nativeImage, Notification } = require('electron');
const { HongguoAPI } = require('./api');
const { Store } = require('./store');
const { StreamServer } = require('./stream');
const { DownloadManager } = require('./downloader');
const { OfficialBridge } = require('./official');
const { AuthManager } = require('./auth');
const appSdk = require('./app-sdk');
const appContent = require('./app-content');
const cloud = require('./cloud');
const updater = require('./updater');
const siteSync = require('./site-sync');
const watchSync = require('./watch-sync');
const watchH264 = require('./watch-h264');
const recovery = require('./recovery');
const followWatch = require('./follow-watch');
const { LanServer } = require('./lan-server');

const DATA_DIR = process.env.HONGGUO_DATA_DIR
  ? path.resolve(process.env.HONGGUO_DATA_DIR)
  : app.isPackaged
    ? path.join(path.dirname(app.getPath('exe')), 'data')
    : path.join(__dirname, '..', '..', 'data');

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (_) {}
// 所有 Chromium 缓存/会话也放进便携数据目录，不写系统盘
try {
  app.setPath('userData', path.join(DATA_DIR, 'runtime'));
} catch (_) {}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') app.setAppUserModelId('com.hongguo.desktop');
Menu.setApplicationMenu(null);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let store = null;
let api = null;
let streamServer = null;
let downloads = null;
let officialBridge = null;
let auth = null;
let cloudStatusCache = null;
let quitting = false;
let auxShutdown = false;
let tray = null;
let startupFeedPromise = null;
let updateTimer = null;
let lanServer = null;
const playCache = new Map();
const webStreamCache = new Map();
const coverCache = new Map();
let logStream = null;

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function ensureTray() {
  if (tray) return tray;
  try {
    let image = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png'));
    if (!image || image.isEmpty()) return null;
    if (process.platform === 'win32') image = image.resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip('红果短剧桌面版');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: showMainWindow },
      { type: 'separator' },
      { label: '退出红果短剧', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  } catch (e) {
    log('[tray] init failed: ' + ((e && e.message) || e));
    try { if (tray) tray.destroy(); } catch (_) {}
    tray = null;
    return null;
  }
  return tray;
}

function destroyTray() {
  if (!tray) return;
  try { tray.destroy(); } catch (_) {}
  tray = null;
}

function shutdownAux() {
  if (auxShutdown) return;
  auxShutdown = true;
  try {
    if (auth) auth.destroy();
  } catch (_) {}
  try {
    if (officialBridge) officialBridge.destroy();
  } catch (_) {}
  try {
    if (streamServer) streamServer.stop().catch(() => {});
  } catch (_) {}
}

function pruneWebStreamCache() {
  const now = Date.now();
  for (const [key, entry] of webStreamCache) {
    if (!entry.pending && now - entry.at > 10 * 60 * 1000) webStreamCache.delete(key);
  }
  while (webStreamCache.size > 8) {
    const oldest = webStreamCache.keys().next().value;
    webStreamCache.delete(oldest);
  }
}

/** 旧版官网 DASH/直链取流：合并并发请求并缓存已准备的会话，供启动预取与播放器复用。 */
function openWebStream(args) {
  const key = `${args.seriesId}:${args.itemId}:${args.definition || '720p'}`;
  const hit = webStreamCache.get(key);
  if (hit) {
    if (hit.pending) return hit.pending;
    if (hit.meta && Date.now() - hit.at < 10 * 60 * 1000) return Promise.resolve(hit.meta);
    webStreamCache.delete(key);
  }
  const pending = (async () => {
    const pi = await api.getPlayInfo(args);
    const meta = pi.legacy ? await streamServer.openLegacy(pi) : await streamServer.open(pi);
    playCache.set(key, { pi, at: Date.now() });
    return meta;
  })();
  webStreamCache.set(key, { pending, at: Date.now() });
  pending.then(
    (meta) => {
      const cur = webStreamCache.get(key);
      if (cur && cur.pending === pending) webStreamCache.set(key, { meta, at: Date.now() });
      pruneWebStreamCache();
    },
    () => {
      const cur = webStreamCache.get(key);
      if (cur && cur.pending === pending) webStreamCache.delete(key);
    }
  );
  return pending;
}

const episodesResolveInflight = new Map();
const episodesResolvedCache = new Map();

function fallbackEpisodesFromDetail(detail) {
  const series = detail && detail.series;
  const vids = series && Array.isArray(series.vid_list) ? series.vid_list.filter(Boolean) : [];
  if (!vids.length) return null;
  const total = Math.max(Number(series.episode_cnt) || 0, vids.length);
  const accRaw = Number(series.accessible) || 0;
  const playable = accRaw > 0 ? Math.min(accRaw, vids.length) : vids.length;
  const items = [];
  for (let i = 0; i < total; i++) {
    items.push({
      index: i + 1,
      episode_no: i + 1,
      item_id: i < playable ? String(vids[i]) : '',
      summary: '',
      cover: '',
      duration: 0,
    });
  }
  return { source: 'web-fallback', items, firstVid: String(vids[0]), fallback: true };
}

/**
 * 解析某部剧可播放分集：App 分集 → 官网分集 → 官网详情 vid_list 兜底。
 * 启动预取与渲染层首次 api:episodes 共用同一个在途 Promise，避免风控空响应时重复请求。
 */
function resolveEpisodesForPlay(seriesId, options = {}) {
  const sid = String(seriesId || '');
  if (!sid) return Promise.resolve({ items: [] });
  const force = !!(options && options.force);
  if (!force) {
    const cached = episodesResolvedCache.get(sid);
    if (cached && Date.now() - cached.at < 20000) return Promise.resolve(cached.result);
  }
  const key = sid + (force ? '|force' : '');
  const existing = episodesResolveInflight.get(key);
  if (existing) return existing;
  const task = (async () => {
    let appRes = null;
    const appP = appSdk.getEpisodes(sid, options || {})
      .then((full) => (full && Array.isArray(full.items) && full.items.length ? full : null))
      .catch((e) => {
        log(`[app-sdk] episodes failed for ${sid}: ${(e && e.message) || e}`);
        return null;
      });
    let webP = null;
    let detailP = null;
    const startFallback = () => {
      if (!webP) webP = api.getEpisodes(sid).then((w) => (w && Array.isArray(w.items) && w.items.length ? w : null)).catch(() => null);
      if (!detailP) detailP = api.getDetail(sid).catch(() => null);
    };
    // App 分集快时直接返回；超过 250ms 仍未返回则并行拉取官网分集与详情作为兜底
    const settledEarly = await Promise.race([
      appP.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 250)),
    ]);
    if (settledEarly) {
      appRes = await appP;
      if (appRes) return appRes;
    }
    startFallback();
    if (!settledEarly) appRes = await appP;
    if (appRes) return appRes;
    const webRes = await webP;
    if (webRes) return webRes;
    const detail = await detailP;
    const fallback = fallbackEpisodesFromDetail(detail);
    if (fallback) return fallback;
    return { items: [] };
  })();
  episodesResolveInflight.set(key, task);
  task.then(
    (result) => {
      episodesResolveInflight.delete(key);
      if (result && Array.isArray(result.items) && result.items.length) {
        episodesResolvedCache.set(sid, { result, at: Date.now() });
        if (episodesResolvedCache.size > 60) episodesResolvedCache.delete(episodesResolvedCache.keys().next().value);
      }
    },
    () => episodesResolveInflight.delete(key)
  );
  return task;
}

/**
 * 启动预取：解析首条推荐剧的首集并立即预热。
 * App 取流交给独立视频工作进程；官网 DASH/直链在本地流服务提前准备并缓存会话。
 */
async function prefetchStartupFirstEpisode(seriesId, definition, feed, item) {
  const resolved = await resolveEpisodesForPlay(seriesId);
  const first = resolved && Array.isArray(resolved.items) ? resolved.items.find((e) => e && e.item_id) : null;
  if (!first) return false;
  const itemId = String(first.item_id);
  if (!appSdk.isAppVid(itemId)) {
    try {
      const meta = await openWebStream({
        seriesId,
        itemId,
        definition,
        sessionId: (feed && feed.sessionId) || '',
        entryId: (item && item.entry_id) || '',
        duration: 0,
      });
      log(`[startup] prefetched web stream ${itemId} of ${seriesId}: ${meta && meta.mode}`);
      return true;
    } catch (e) {
      log(`[startup] web stream prefetch failed for ${seriesId}: ${(e && e.message) || e}`);
      return false;
    }
  }
  const ok = await appSdk.prewarm(itemId, definition);
  log(`[startup] prefetched first episode ${itemId} of ${seriesId}: ${ok}`);
  return ok;
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  try {
    if (!logStream) {
      let ready = false;
      try { ready = fs.statSync(DATA_DIR).isDirectory(); } catch (_) {}
      if (ready) {
        logStream = fs.createWriteStream(path.join(DATA_DIR, 'app.log'), { flags: 'a' });
        logStream.on('error', () => { try { logStream.destroy(); } catch (_) {} logStream = null; });
      }
    }
    if (logStream) logStream.write(line + '\n');
  } catch (_) {}
  if (!app.isPackaged) console.log(line);
}

function sendToAll(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      const message = (e && e.message) || String(e);
      const code = (e && e.code) || 'ERROR';
      log(`[ipc] ${channel} failed: ${message} (${code})`);
      const error: any = { message, code };
      if (e && e.roster) error.roster = e.roster;
      return { ok: false, error };
    }
  });
}


let personalizedCache = { at: 0, key: '', data: null };

function seedKeywords() {
  const tags = [];
  const titles = [];
  const push = (entry) => {
    if (!entry) return;
    for (const t of entry.tags || entry.series_tags || []) {
      const v = String(t || '').trim();
      if (v && !tags.includes(v)) tags.push(v);
    }
    const title = String(entry.series_name || entry.name || '').trim();
    if (title && !titles.includes(title)) titles.push(title);
  };
  for (const x of store.getFavorites()) push(x);
  for (const x of store.getLikes()) push(x);
  for (const x of store.getHistory().slice(0, 30)) push(x);
  const followedNames = new Set(store.getFollows().map((f) => String(f.name || '')));
  const tokens = new Set();
  for (const title of titles) {
    const clean = title.replace(/[\s：:，。！？!?《》【】()（）]+/g, '');
    for (let i = 0; i + 1 < clean.length && i < 18; i++) {
      const g = clean.slice(i, i + 2);
      if (!/^[0-9a-zA-Z]+$/.test(g)) tokens.add(g);
    }
  }
  return {
    tags: tags.slice(0, 24),
    titles: titles.slice(0, 24),
    tokens: [...tokens].slice(0, 40),
    followedNames,
    seen: new Set([...store.getFavorites(), ...store.getLikes(), ...store.getHistory()].map((x) => String(x.series_id || ''))),
  };
}

async function personalizedRecommendations() {
  const seeds = seedKeywords();
  const key = JSON.stringify([seeds.tags.slice(0, 12), seeds.titles.slice(0, 12)]);
  if (personalizedCache.data && personalizedCache.key === key && Date.now() - personalizedCache.at < 5 * 60 * 1000) {
    return personalizedCache.data;
  }
  const hasSeed = seeds.tags.length || seeds.titles.length || seeds.followedNames.size;
  if (!hasSeed) {
    const data = { items: [], basis: '收藏、点赞或观看几部短剧后，这里会优先推荐同题材内容', seeds: 0 };
    personalizedCache = { at: Date.now(), key, data };
    return data;
  }
  let pool = [];
  try {
    const feed = await api.getFeed(24);
    pool = pool.concat(feed.items || []);
  } catch (e) {
    log('[personalized] feed failed: ' + ((e && e.message) || e));
  }
  const byId = new Map();
  for (const it of pool) {
    if (!it || !it.series_id) continue;
    if (seeds.seen.has(String(it.series_id))) continue;
    if (!byId.has(String(it.series_id))) byId.set(String(it.series_id), it);
  }
  const scored = [];
  for (const it of byId.values()) {
    const tags = (it.tags || []).map((x) => String(x));
    const name = String(it.name || '');
    const intro = String(it.intro || '');
    let score = 0;
    for (const tag of seeds.tags) {
      if (tags.some((t) => t === tag || t.includes(tag) || tag.includes(t))) score += 6;
      if (name.includes(tag)) score += 3;
    }
    for (const token of seeds.tokens) {
      if (name.includes(token)) score += 2;
      else if (intro.includes(token)) score += 0.6;
    }
    for (const cname of seeds.followedNames) {
      if (cname && (name.includes(cname) || intro.includes(cname))) score += 2;
    }
    if (score > 0) scored.push({ ...it, _score: score });
  }
  scored.sort((a, b) => b._score - a._score);
  const items = scored.slice(0, 12).map(({ _score, ...it }) => it);
  const data = {
    items,
    basis: items.length ? `根据你收藏、点赞与观看记录中的 ${[...new Set(seeds.tags)].slice(0, 3).join('、') || '题材偏好'} 生成` : '暂时没有找到更多同题材内容，可以多收藏几部再试',
    seeds: seeds.tags.length + seeds.titles.length,
  };
  personalizedCache = { at: Date.now(), key, data };
  return data;
}

let cloudLinkTask = null;

function linkCloudSession(profile, options = {}) {
  if (cloudLinkTask) return cloudLinkTask;
  cloudLinkTask = (async () => {
    try {
      // 短信登录由账号服务直接建立 App 会话，没有官网 Cookie；
      // 只要已有会话属于同一账号，直接复用，不能用空 Cookie 再验证一遍。
      try {
        const existing = await cloud.status();
        if (existing && existing.signedIn && profile && String((existing.account && existing.account.id) || '') === String(profile.userId || '')) {
          cloudStatusCache = existing;
          sendToAll('cloud:update', existing);
          return existing;
        }
      } catch (_) {}
      const st = await cloud.adoptWebSession(api.cookieHeader, {
        autoEnable: options.autoEnable !== false,
        force: !!options.force,
        accountId: profile && profile.userId,
      });
      cloudStatusCache = st;
      sendToAll('cloud:update', st);
      if (st && st.signedIn) log('[cloud] account session linked');
      return st;
    } catch (e) {
      log('[cloud] session link failed: ' + ((e && e.message) || e));
      const failed = { signedIn: false, account: null, error: (e && e.message) || '账号云端会话建立失败' };
      cloudStatusCache = failed;
      sendToAll('cloud:update', failed);
      return failed;
    } finally {
      cloudLinkTask = null;
    }
  })();
  return cloudLinkTask;
}

async function ensureCloudSession(options = {}) {
  const profile = store.getProfile();
  if (!profile || !(profile.userId || profile.nickname)) return { signedIn: false, account: null };
  if (!options.refresh && cloudStatusCache && cloudStatusCache.signedIn
      && String((cloudStatusCache.account && cloudStatusCache.account.id) || '') === String(profile.userId || '')) {
    return cloudStatusCache;
  }
  if (cloudLinkTask) {
    const pending = await cloudLinkTask;
    if (pending && pending.signedIn) return pending;
  }
  try {
    let st = await cloud.status();
    if (st.signedIn && profile.userId
        && String((st.account && st.account.id) || '') === String(profile.userId)) {
      cloudStatusCache = st;
      return st;
    }
    return await linkCloudSession(profile, { force: !!st.signedIn, autoEnable: options.autoEnable !== false });
  } catch (e) {
    log('[cloud] status failed: ' + ((e && e.message) || e));
    return { signedIn: false, account: null, error: (e && e.message) || '账号云端会话建立失败' };
  }
}

async function cloudLibrary(kind, options = {}) {
  const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
  const count = Math.max(1, Math.min(50, Math.floor(Number(options.count) || 20)));
  if (kind === 'favorites') {
    const res = await cloud.favorites();
    if (!res || !res.signedIn) throw Object.assign(new Error('请先登录红果账号，再查看账号数据'), { code: 'AUTH_REQUIRED' });
    const items = (res.results || []).map((r) => ({
      series_id: String(r.series_id || ''),
      series_name: r.series_title || r.series_name || '',
      series_cover: r.cover || r.series_cover || '',
      series_intro: r.intro || r.series_intro || '',
      episode_cnt: Number(r.total || r.episode_cnt) || 0,
      right_text: '',
      updated_at: Number(r.collectedAt || r.updated_at) || 0,
    })).filter((r) => r.series_id && r.series_name);
    return { kind, items, hasMore: false, nextOffset: items.length, unavailable: 0 };
  }
  if (kind === 'history') {
    const res = await cloud.history(!!(options && options.force));
    if (!res || !res.signedIn) throw Object.assign(new Error('请先登录红果账号，再查看账号数据'), { code: 'AUTH_REQUIRED' });
    const items = (res.results || []).map((r) => ({
      series_id: String(r.series_id || ''),
      series_name: r.series_title || r.series_name || '',
      series_cover: r.cover || r.series_cover || '',
      series_intro: '',
      episode_cnt: Number(r.total) || 0,
      right_text: '',
      item_id: String(r.episode_id || r.item_id || ''),
      item_index: Number(r.vid_index) || 1,
      progress: Number(r.currentTime) || 0,
      duration: Number(r.duration) || 0,
      updated_at: Number(r.updatedAt || r.updated_at) || 0,
    })).filter((r) => r.series_id && r.series_name);
    return { kind, items, hasMore: false, nextOffset: items.length, unavailable: 0 };
  }
  if (kind === 'likes') {
    const res = await cloud.getLikes({ offset });
    if (!res || !res.signedIn) throw Object.assign(new Error('请先登录红果账号，再查看账号数据'), { code: 'AUTH_REQUIRED' });
    const items = (res.items || []).map((r) => ({
      series_id: String(r.series_id || ''),
      series_name: r.series_title || r.series_name || '',
      series_cover: r.cover || r.series_cover || '',
      series_intro: r.intro || r.series_intro || '',
      episode_cnt: Number(r.total) || 0,
      right_text: '',
      tags: [],
      item_id: '',
      liked_at: 0,
    })).filter((r) => r.series_id && r.series_name);
    return { kind, items, hasMore: !!res.hasMore, nextOffset: Number(res.nextOffset) || items.length, unavailable: 0 };
  }
  throw new Error('不支持的账号数据类型');
}

async function accountLibrary(kind, options = {}) {
  const profile = store.getProfile();
  if (profile && (profile.userId || profile.nickname)) {
    try {
      const st = await cloud.status();
      if (st && st.signedIn) return await cloudLibrary(kind, options);
    } catch (_) {}
  }
  return officialBridge.library(kind, options);
}

async function accountSnapshot(options = {}) {
  const profile = store.getProfile();
  if (!profile || !(profile.userId || profile.nickname)) return { loggedIn: false, favorites: null, likes: null, history: null };
  const cached = store.getAccountCache();
  const force = !!(options && options.force);
  if (!force && cached && cached.syncedAt && Date.now() - Number(cached.syncedAt) < 5 * 60 * 1000) {
    return { ...cached, loggedIn: true, cached: true };
  }
  const kinds = ['favorites', 'likes', 'history'];
  const results = await Promise.allSettled(kinds.map((kind) => accountLibrary(kind, { offset: 0, count: 20, force })));
  const next = { ...(cached || {}) };
  const failed = [];
  kinds.forEach((kind, i) => {
    if (results[i].status === 'fulfilled') next[kind] = results[i].value;
    else failed.push({ kind, message: (results[i].reason && results[i].reason.message) || '同步失败' });
  });
  if (failed.length && !kinds.some((k, i) => results[i].status === 'fulfilled')) {
    if (cached) return { ...cached, loggedIn: true, cached: true, offline: true, failed };
    throw new Error(failed[0] ? failed[0].message : '账号同步失败');
  }
  next.syncedAt = Date.now();
  next.loggedIn = true;
  next.failed = failed;
  store.setAccountCache(next);
  return next;
}

let miniState = null;
let miniWindowSize = { width: 420, height: 316 };
const MINI_MIN_W = 320;
const MINI_MIN_H = 200;
const MINI_MAX_W = 1280;
const MINI_MAX_H = 900;
const MAIN_MIN_W = 1120;
const MAIN_MIN_H = 720;

function clampMiniSize(width, height) {
  return {
    width: Math.max(MINI_MIN_W, Math.min(MINI_MAX_W, Math.round(Number(width) || miniWindowSize.width))),
    height: Math.max(MINI_MIN_H, Math.min(MINI_MAX_H, Math.round(Number(height) || miniWindowSize.height))),
  };
}

/** 小窗拖拽调整大小：只改宽高，保持左上角位置不动 */
function resizeMiniWindow(width, height) {
  const w = mainWindow;
  if (!w || w.isDestroyed() || !miniState) return false;
  const size = clampMiniSize(width, height);
  const b = w.getBounds();
  w.setBounds({ x: b.x, y: b.y, width: size.width, height: size.height });
  miniWindowSize = { width: size.width, height: size.height };
  return true;
}

/** 置顶小窗：记住主窗口原始位置大小与置顶状态，缩成右上角悬浮小窗；再次调用恢复原样 */
function setMiniWindow(on) {
  const w = mainWindow;
  if (!w || w.isDestroyed()) return false;
  if (on) {
    if (miniState) return true;
    const b = w.getBounds();
    miniState = { bounds: b, resizable: w.isResizable(), maximized: w.isMaximized() };
    if (w.isMaximized()) {
      try { w.unmaximize(); } catch (_) {}
    }
    try { w.setMinimumSize(MINI_MIN_W, MINI_MIN_H); } catch (_) {}
    try { w.setResizable(true); } catch (_) {}
    try { w.setAlwaysOnTop(true, 'floating'); } catch (_) { try { w.setAlwaysOnTop(true); } catch (_) {} }
    const W = miniWindowSize.width;
    const H = miniWindowSize.height;
    let x = b.x + Math.max(0, b.width - W - 24);
    let y = b.y + 24;
    try {
      const area = screen.getDisplayMatching(b).workArea;
      x = Math.min(Math.max(area.x + 8, x), area.x + area.width - W - 8);
      y = Math.min(Math.max(area.y + 8, y), area.y + area.height - H - 8);
    } catch (_) {}
    w.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
    return true;
  }
  if (!miniState) return false;
  const s = miniState;
  miniState = null;
  try {
    const cur = w.getBounds();
    if (cur && cur.width >= MINI_MIN_W && cur.height >= MINI_MIN_H) {
      const size = clampMiniSize(cur.width, cur.height);
      miniWindowSize = { width: size.width, height: size.height };
    }
  } catch (_) {}
  try { w.setAlwaysOnTop(false); } catch (_) {}
  try { w.setMinimumSize(MAIN_MIN_W, MAIN_MIN_H); } catch (_) {}
  try { w.setResizable(s.resizable !== false); } catch (_) {}
  if (s.bounds && s.bounds.width >= 200 && s.bounds.height >= 200) {
    try { w.setBounds(s.bounds); } catch (_) {}
  }
  if (s.maximized) {
    try { w.maximize(); } catch (_) {}
  }
  try { w.show(); w.focus(); } catch (_) {}
  return true;
}

let mediaKeysOn = false;
const MEDIA_KEY_MAP = { MediaPlayPause: 'playpause', MediaNextTrack: 'next', MediaPreviousTrack: 'prev' };

/** 仅在播放页注册媒体键，离开播放页立即释放，避免抢占其他播放器 */
function setMediaKeys(on) {
  const want = !!on;
  if (want === mediaKeysOn) return { active: mediaKeysOn, ok: true };
  let ok = true;
  if (want) {
    for (const acc of Object.keys(MEDIA_KEY_MAP)) {
      try {
        const r = globalShortcut.register(acc, () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('media:key', MEDIA_KEY_MAP[acc]);
        });
        if (r === false) ok = false;
      } catch (_) { ok = false; }
    }
    mediaKeysOn = true;
  } else {
    try { for (const acc of Object.keys(MEDIA_KEY_MAP)) globalShortcut.unregister(acc); } catch (_) {}
    mediaKeysOn = false;
  }
  return { active: mediaKeysOn, ok };
}

function dirBytes(dir) {
  let total = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of entries) {
    if (!e || e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += dirBytes(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    } catch (_) {}
  }
  return total;
}

function storageTargets() {
  return [
    { key: 'downloads', label: '已下载的视频', path: path.join(DATA_DIR, 'downloads'), cleanable: false, desc: '离线保存的标准 MP4，不会被自动清理' },
    { key: 'tmp', label: '下载临时与断点文件', path: path.join(DATA_DIR, 'tmp'), cleanable: true, desc: '下载中断保留的断点目录，失败任务重试时用来续传' },
    { key: 'stream', label: '视频流缓存', path: path.join(DATA_DIR, 'stream-cache'), cleanable: true, desc: '取流解密产生的临时分片，清理后播放按需重新生成' },
    { key: 'episodes', label: '分集数据缓存', path: path.join(DATA_DIR, 'episodes-cache'), cleanable: true, desc: '分集列表缓存，清理后下次打开自动重新拉取' },
    { key: 'watchH264', label: '放映厅转码成品', path: path.join(DATA_DIR, 'watch-h264'), cleanable: true, desc: '多人影院转码后跨房间复用的 MP4，清理后按需重新转码' },
  ];
}

function storageUsage() {
  const items = storageTargets().map((it) => {
    const bytes = dirBytes(it.path);
    return { key: it.key, label: it.label, desc: it.desc, cleanable: !!it.cleanable, bytes, exists: bytes > 0 };
  });
  const total = items.reduce((sum, i) => sum + i.bytes, 0);
  let activeDownloads = 0;
  try {
    if (downloads) activeDownloads = downloads.list().filter((t) => ['queued', 'fetching', 'downloading', 'muxing'].includes(t.status)).length;
  } catch (_) {}
  return { items, total, activeDownloads };
}

function cleanStorage(target) {
  const it = storageTargets().find((x) => x.key === target && x.cleanable);
  if (!it) throw new Error('不支持清理该目录');
  if (target === 'tmp' && downloads) {
    const active = downloads.list().filter((x) => ['queued', 'fetching', 'downloading', 'muxing'].includes(x.status)).length;
    if (active > 0) throw new Error('有下载任务进行中，请等待完成或移除任务后再清理临时文件');
  }
  const before = dirBytes(it.path);
  try {
    fs.rmSync(it.path, { recursive: true, force: true });
  } catch (e) {
    throw new Error('清理失败：' + ((e && e.message) || '文件可能正被占用'));
  }
  try { fs.mkdirSync(it.path, { recursive: true }); } catch (_) {}
  const freed = Math.max(0, before - dirBytes(it.path));
  log(`[storage] clean ${target} freed=${freed}`);
  return { key: target, freed, usage: storageUsage() };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1120,
    minHeight: 720,
    frame: false,
    show: false,
    backgroundColor: '#0b0c10',
    title: '红果短剧桌面版',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('maximize', () => sendToAll('window:maximized', true));
  mainWindow.on('unmaximize', () => sendToAll('window:maximized', false));
  mainWindow.on('close', (e) => {
    if (quitting) return;
    const settings = store ? store.getSettings() : {};
    if (settings.closeAction !== 'exit') {
      const t = ensureTray();
      if (t) {
        e.preventDefault();
        mainWindow.hide();
      }
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    // 隐藏的官网搜索/登录窗口不是用户可见窗口，主窗口关闭时一并清理并退出，避免后台残留
    shutdownAux();
    if (!quitting) app.quit();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    log(`[startup] renderer load failed (${code} ${desc}) ${url || ''}`);
    recovery.showStartupError(new Error(`界面加载失败（${code} ${desc}）`), { dataDir: DATA_DIR, installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : '' });
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log('[startup] renderer process gone: ' + JSON.stringify(details || {}));
    if (details && details.reason !== 'clean-exit') {
      recovery.showStartupError(new Error(`渲染进程异常退出（${details.reason || 'unknown'}）`), { dataDir: DATA_DIR, installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : '' });
    }
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function registerIpc() {
  const winFrom = (event) => BrowserWindow.fromWebContents(event.sender);

  ipcMain.on('window:minimize', (e) => {
    const w = winFrom(e);
    if (w) w.minimize();
  });
  ipcMain.on('window:maximizeToggle', (e) => {
    const w = winFrom(e);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  ipcMain.on('window:close', (e) => {
    const w = winFrom(e);
    if (w) w.close();
  });
  handle('window:isMaximized', () => (mainWindow ? mainWindow.isMaximized() : false));
  handle('win:setMini', (on) => setMiniWindow(!!on));
  handle('win:resizeMini', (args) => resizeMiniWindow(args && args.width, args && args.height));
  handle('win:miniSize', () => ({ ...miniWindowSize, active: !!miniState }));
  handle('media:setKeys', (on) => setMediaKeys(!!on));

  handle('app:quit', () => {
    quitting = true;
    setTimeout(() => app.quit(), 50);
    return { ok: true };
  });
  handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: DATA_DIR,
    platform: process.platform,
    streamPort: streamServer ? streamServer.port : 0,
  }));
  handle('app:openDataDir', async () => {
    await shell.openPath(DATA_DIR);
    return true;
  });

  handle('api:feed', async (count, cursor) => {
    const c = cursor || {};
    const hasCursor = c && c.sessionId && c.requestId;
    if (!hasCursor && startupFeedPromise) {
      const p = startupFeedPromise;
      startupFeedPromise = null;
      try {
        const feed = await p;
        if (feed && Array.isArray(feed.items) && feed.items.length) {
          log(`[startup] feed cache hit: first=${feed.items[0] && feed.items[0].series_id} count=${feed.items.length}`);
          return feed;
        }
      } catch (_) {}
    }
    return api.getFeed(count || 10, c);
  });
  handle('api:creators', (seriesId) => appContent.creatorList(seriesId));
  handle('api:creatorProfile', (userId) => appContent.creatorProfile(userId));
  handle('api:creatorWorks', (userId, options) => appContent.creatorWorks(userId, options || {}));
  handle('api:bookmall', (tabType) => appContent.discoverBookmall(tabType || '8'));
  handle('api:appSuggest', (query) => appContent.appSuggest(query));
  handle('api:cover', async (seriesId) => {
    const sid = String(seriesId || '');
    if (!sid) return '';
    const cached = coverCache.get(sid);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.cover;
    try {
      const detail = await api.getDetail(sid);
      const cover = (detail && detail.series && detail.series.cover) || '';
      coverCache.set(sid, { cover, at: Date.now() });
      return cover;
    } catch (e) {
      return '';
    }
  });
  handle('api:detail', (seriesId) => api.getDetail(seriesId));
  handle('api:episodes', async (seriesId, options) => resolveEpisodesForPlay(seriesId, options || {}));
  handle('api:rank', (board, page) => api.getRank(board || 'hot-drama', page || 1));
  handle('api:category', (route, page, sub) => api.getCategory(route || 'real-drama', page || 1, sub || ''));
  handle('api:comments', (args) => api.getComments(args || {}));
  handle('api:danmaku', async (args) => {
    const a = args || {};
    const [web, app] = await Promise.all([
      api.getDanmaku(a).catch(() => []),
      appContent.fetchAppDanmaku(a.seriesId, a.itemId, a.duration).catch(() => []),
    ]);
    const seen = new Set();
    const merged = [];
    for (const d of [...(web || []), ...(app || [])]) {
      if (!d || !d.content) continue;
      const key = d.id || `${d.timeMs}:${d.content}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(d);
    }
    merged.sort((x, y) => (x.timeMs || 0) - (y.timeMs || 0));
    return merged.slice(0, 900);
  });
  handle('api:personalized', () => personalizedRecommendations());
  handle('api:search', (query, page) => officialBridge.search(query, page));
  handle('api:suggest', (query) => officialBridge.suggest(query));

  handle('auth:getProfile', () => store.getProfile());
  handle('auth:login', () => auth.startQr());
  handle('auth:startQr', (options) => auth.startQr(options || {}));
  handle('auth:qrStatus', () => auth.qrStatus());
  handle('auth:sendCode', (phone) => auth.sendCode(phone));
  handle('auth:submitCode', (phone, code) => auth.submitCode(phone, code));
  handle('auth:cancelLogin', () => auth.cancelLogin());
  handle('auth:logout', () => auth.logout());
  handle('auth:refresh', () => auth.refreshProfile());
  handle('account:favorites', (options) => accountLibrary('favorites', options || {}));
  handle('account:likes', (options) => accountLibrary('likes', options || {}));
  handle('account:history', (options) => accountLibrary('history', options || {}));
  handle('account:snapshot', (options) => accountSnapshot(options || {}));

  handle('cloud:status', async () => {
    const st = await ensureCloudSession({ refresh: true });
    cloudStatusCache = st;
    return st;
  });
  handle('cloud:setProgressSync', async (enabled) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) throw new Error('请先登录红果账号');
    const next = await cloud.setProgressSync(!!enabled);
    cloudStatusCache = next;
    sendToAll('cloud:update', next);
    return next;
  });
  handle('cloud:reportProgress', async (payload) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, queued: false, needLogin: true };
    return cloud.reportProgress(payload || {});
  });
  handle('cloud:uploadLocalHistory', async () => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) throw new Error('请先登录红果账号');
    const profile = store.getProfile();
    return cloud.uploadLocalHistory(profile && profile.userId, store.getHistory());
  });
  handle('cloud:history', async (options) => {
    await ensureCloudSession();
    return cloud.history(!!(options && options.refresh));
  });
  handle('cloud:deleteHistory', async (seriesIds) => {
    await ensureCloudSession();
    return cloud.deleteHistory(seriesIds);
  });
  handle('cloud:favorites', async () => {
    await ensureCloudSession();
    return cloud.favorites();
  });
  handle('cloud:favoriteFolder', async (args) => {
    await ensureCloudSession();
    return cloud.favoriteFolder(args && args.folderId, (args && args.folderName) || '');
  });
  handle('cloud:setFavorite', async (args) => {
    await ensureCloudSession();
    return cloud.setFavorite(args && args.seriesId, !(args && args.favorite === false));
  });
  handle('cloud:moveFavorite', async (args) => {
    await ensureCloudSession();
    return cloud.moveFavorite(args || {});
  });
  handle('cloud:createFolder', async (name) => {
    await ensureCloudSession();
    return cloud.createFolder(name);
  });
  handle('cloud:renameFolder', async (args) => {
    await ensureCloudSession();
    return cloud.renameFolder(args && args.folderId, args && args.name);
  });
  handle('cloud:deleteFolders', async (folderIds) => {
    await ensureCloudSession();
    return cloud.deleteFolders(folderIds);
  });
  handle('cloud:getLikes', async (options) => {
    await ensureCloudSession();
    return cloud.getLikes(options || {});
  });
  handle('cloud:setLike', async (args) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, needLogin: true };
    return cloud.setLike(args || {});
  });
  handle('cloud:setFollow', async (args) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, needLogin: true };
    return cloud.setFollow(args || {});
  });
  handle('cloud:getReservations', async (options) => {
    await ensureCloudSession();
    return cloud.getReservations(options || {});
  });
  handle('cloud:setReservation', async (args) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, needLogin: true };
    return cloud.setReservation(args || {});
  });
  handle('cloud:deleteReservations', async (itemIds) => {
    await ensureCloudSession();
    return cloud.deleteReservations(itemIds);
  });
  handle('cloud:publishInteraction', async (args) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, needLogin: true };
    return cloud.publishInteraction(args || {});
  });
  handle('cloud:likeInteraction', async (args) => {
    const st = await ensureCloudSession();
    if (!st || !st.signedIn) return { success: false, needLogin: true };
    return cloud.likeInteraction(args || {});
  });
  handle('cloud:deleteInteraction', async (args) => {
    await ensureCloudSession();
    return cloud.deleteInteraction(args || {});
  });

  handle('stream:open', async (args) => {
    if (appSdk.isAppVid(args.itemId)) {
      const info = await appSdk.preparePlayback(args.itemId, args.definition, {
        durationHint: args.duration || 0,
      });
      // 与启动预取/预加载共享同一个解析任务时，补回本次播放请求携带的时长兜底
      const meta = info && !Number(info.duration) && Number(args.duration) ? { ...info, duration: Number(args.duration) } : info;
      return await streamServer.openLocalFile(meta.filePath, meta);
    }
    return await openWebStream(args);
  });
  handle('stream:prewarm', async (args) => {
    if (!args || !appSdk.isAppVid(args.itemId)) return false;
    try {
      return await appSdk.prewarm(args.itemId, args.definition || '720p');
    } catch (e) {
      log(`[prewarm] ${args.itemId} failed: ${(e && e.message) || e}`);
      return false;
    }
  });
  handle('stream:prewarmSeries', async (args) => {
    if (!args || !args.seriesId) return false;
    try {
      return await appSdk.prewarmSeries(args.seriesId, args.definition || '720p', Number(args.index) || 0);
    } catch (e) {
      log(`[prewarmSeries] ${args.seriesId} failed: ${(e && e.message) || e}`);
      return false;
    }
  });
  handle('stream:close', (sessionId) => {
    for (const [key, entry] of webStreamCache) {
      if (entry && entry.meta && entry.meta.sessionId === sessionId) webStreamCache.delete(key);
    }
    streamServer.closeSession(sessionId);
    return true;
  });

  handle('history:get', () => store.getHistory());
  handle('history:upsert', (entry) => {
    const list = store.upsertHistory(entry);
    sendToAll('history:update', list);
    return list;
  });
  handle('history:remove', (seriesId) => {
    const list = store.removeHistory(seriesId);
    sendToAll('history:update', list);
    return list;
  });
  handle('history:clear', () => {
    const list = store.clearHistory();
    sendToAll('history:update', list);
    return list;
  });

  handle('downloads:list', () => downloads.list());
  handle('downloads:add', (args) => {
    if (appSdk.isAppVid(args.itemId)) {
      return downloads.add({ ...args, playInfo: null });
    }
    const cacheKey = `${args.seriesId}:${args.itemId}:${args.definition}`;
    let playInfo = args.playInfo || null;
    const cached = playCache.get(cacheKey);
    if (!playInfo && cached && Date.now() - cached.at < 15 * 60 * 1000) playInfo = cached.pi;
    return downloads.add({ ...args, playInfo });
  });
  handle('downloads:remove', (id) => downloads.remove(id));
  handle('downloads:retry', (id) => downloads.retry(id));
  handle('downloads:pause', (id) => downloads.pause(id));
  handle('downloads:resume', (id) => downloads.resume(id));
  handle('downloads:clearCompleted', () => downloads.clearCompleted());
  handle('downloads:openDir', async () => {
    const dir = path.join(DATA_DIR, 'downloads');
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
    return true;
  });
  handle('storage:usage', () => storageUsage());
  handle('storage:clean', (target) => cleanStorage(String(target || '')));
  handle('downloads:openFolder', (id) => {
    const task = downloads.list().find((t) => t.id === id);
    if (!task || !task.filePath) throw new Error('文件不存在');
    if (!fs.existsSync(task.filePath)) throw new Error('文件已被移动或删除');
    shell.showItemInFolder(task.filePath);
    return true;
  });
  handle('downloads:openFile', async (id) => {
    const task = downloads.list().find((t) => t.id === id);
    if (!task || !task.filePath) throw new Error('文件不存在');
    if (!fs.existsSync(task.filePath)) throw new Error('文件已被移动或删除');
    const err = await shell.openPath(task.filePath);
    if (err) throw new Error(err);
    return true;
  });

  handle('settings:get', () => store.getSettings());
  handle('settings:set', (patch) => {
    const saved = store.setSettings(patch);
    if (patch && patch.closeAction === 'exit') destroyTray();
    if (patch && patch.updateChannel !== undefined) updater.configure({ updateChannel: saved.updateChannel });
    return saved;
  });

  handle('site:info', () => siteSync.getInfo());
  handle('site:notifications', (force) => siteSync.refreshNotifications(!!force));
  handle('site:feedbackList', (force) => siteSync.refreshFeedbacks(!!force));
  handle('site:submitFeedback', (payload) => siteSync.submitFeedback(payload || {}));
  handle('site:markRead', (id) => siteSync.markRead(id));
  handle('site:agreement', (force) => siteSync.getAgreement(!!force));
  handle('site:acceptAgreement', (version) => siteSync.acceptAgreement(Number(version) || 0));
  handle('site:repair', async () => {
    const res = await siteSync.repairNow();
    if (res && res.ok) {
      setTimeout(() => {
        quitting = true;
        app.quit();
      }, 900);
    }
    return res;
  });

  handle('watch:create', (payload) => watchSync.create(payload || {}));
  handle('watch:info', (payload) => watchSync.info(payload || {}));
  handle('watch:join', (payload) => watchSync.join(payload || {}));
  handle('watch:poll', (payload) => watchSync.poll(payload || {}));
  handle('watch:state', (payload) => watchSync.state(payload || {}));
  handle('watch:hostAsset', (payload) => watchSync.hostAsset(payload || {}));
  handle('watch:h264Prepare', (payload) => watchH264.enqueue(payload || {}));
  handle('watch:appAsset', (vid, quality) => appSdk.resolvePlayAsset(vid, quality || '720p'));
  handle('watch:chat', (payload) => watchSync.chat(payload || {}));
  handle('watch:signal', (payload) => watchSync.signal(payload || {}));
  handle('watch:leave', (payload) => watchSync.leave(payload || {}));
  handle('watch:kick', (payload) => watchSync.kick(payload || {}));
  handle('watch:close', (payload) => watchSync.close(payload || {}));
  handle('watch:refreshInvite', (payload) => watchSync.refreshInvite(payload || {}));
  handle('watch:records', (payload) => watchSync.records(payload || {}));
  handle('watch:getRecords', () => watchSync.getRecords());
  handle('watch:saveRecord', (record) => watchSync.saveRecord(record || {}));
  handle('watch:removeRecord', (roomId) => watchSync.removeRecord(roomId));
  handle('watch:getChat', (payload) => store.getWatchChat(payload && payload.room_id));
  handle('watch:appendChat', (payload) => store.appendWatchChat(payload && payload.room_id, payload && payload.messages));

  handle('mobile:open', async () => {
    if (!lanServer) {
      lanServer = new LanServer({
        assetsDir: path.join(__dirname, '..', 'renderer', 'mobile'),
        getDownloads: () => (downloads ? downloads.list() : []),
        getDownloadTask: (id) => (downloads ? downloads.list().find((t) => String(t.id) === String(id)) : null),
        onCommand: (cmd) => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mobile:command', cmd);
        },
        log,
      });
    }
    return lanServer.start();
  });
  handle('mobile:close', () => {
    if (lanServer) {
      lanServer.stop();
      lanServer = null;
    }
    return true;
  });
  ipcMain.on('mobile:pushState', (_e, st) => {
    if (lanServer) lanServer.setPlayerState(st || {});
  });
  handle('app:openExternal', async (url) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new Error('仅支持打开网页链接');
    await shell.openExternal(target);
    return true;
  });

  handle('update:status', () => updater.getStatus());
  handle('update:check', async (options) => {
    const o = options || {};
    return updater.check({ silent: !!o.silent, autoDownload: !!o.autoDownload });
  });
  handle('update:download', async () => updater.download());
  handle('update:apply', async () => {
    const res = await updater.apply();
    setTimeout(() => {
      quitting = true;
      app.quit();
    }, 900);
    return res;
  });

  handle('favorites:get', () => store.getFavorites());
  handle('favorites:add', (entry) => store.addFavorite(entry));
  handle('favorites:remove', (seriesId) => store.removeFavorite(seriesId));
  handle('favorites:setMeta', (args) => {
    const a = args || {};
    return store.setFavoriteMeta(a.seriesId, { folder: a.folder, note: a.note });
  });
  handle('favorites:renameFolder', (args) => {
    const a = args || {};
    return store.renameFavoriteFolder(a.from, a.to);
  });

  handle('prefs:getSeries', (seriesId) => store.getSeriesPrefs(seriesId));
  handle('prefs:setSeries', (args) => {
    const a = args || {};
    return store.setSeriesPref(a.seriesId, a.patch || {});
  });

  handle('data:exportBackup', async () => {
    const payload = store.exportBackup();
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const res = await dialog.showSaveDialog(win, {
      title: '导出数据备份',
      defaultPath: path.join(DATA_DIR, `hongguo-backup-${stamp}.json`),
      filters: [{ name: 'JSON 备份', extensions: ['json'] }],
    });
    if (!res || res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return {
      ok: true,
      path: res.filePath,
      counts: {
        favorites: payload.favorites.length,
        history: payload.history.length,
        likes: payload.likes.length,
        follows: payload.follows.length,
      },
    };
  });

  handle('data:importBackup', async (args) => {
    const mode = args && args.mode === 'replace' ? 'replace' : 'merge';
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const res = await dialog.showOpenDialog(win, {
      title: '导入数据备份',
      properties: ['openFile'],
      filters: [{ name: 'JSON 备份', extensions: ['json'] }],
    });
    if (!res || res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    } catch (e) {
      throw new Error('备份文件不是有效的 JSON：' + ((e && e.message) || '解析失败'));
    }
    if (!parsed || parsed.kind !== 'data-backup') throw new Error('这不是红果桌面版导出的备份文件');
    const out = store.importBackup(parsed, { mode });
    log(`[backup] import mode=${mode} from=${res.filePaths[0]} counts=${JSON.stringify(out.counts)}`);
    return { ok: true, mode, path: res.filePaths[0], counts: out.counts };
  });

  handle('follow:list', () => followWatch.list());
  handle('follow:markRead', (id) => followWatch.markRead(id));
  handle('follow:clearRead', () => followWatch.clearRead());
  handle('follow:check', async (options) => {
    const res = await followWatch.check(options || {});
    const st = followWatch.list();
    try { sendToAll('follow:update', st); } catch (_) {}
    return { ...st, checked: res.checked || 0, updated: res.updated || 0, errors: res.errors || [], skipped: !!res.skipped, busy: !!res.busy };
  });

  handle('likes:get', () => store.getLikes());
  handle('likes:set', (args) => {
    const a = args || {};
    return store.setLike(a.entry || {}, a.liked !== false);
  });
  handle('follows:get', () => store.getFollows());
  handle('follows:toggle', (creator) => store.toggleFollow(creator || {}));

  handle('stats:get', () => store.getStats());
  handle('stats:add', (seconds) => store.addWatch(seconds));
}

process.on('uncaughtException', (err) => {
  log('[fatal] uncaughtException: ' + (err && err.stack ? err.stack : err));
  if (!app.isReady() || !mainWindow) {
    try {
      recovery.showStartupError(err, { dataDir: DATA_DIR, installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : (process.env.HONGGUO_UPDATE_INSTALL_DIR || '') });
    } catch (_) {}
  }
});
process.on('unhandledRejection', (err) => {
  log('[warn] unhandledRejection: ' + (err && err.stack ? err.stack : err));
});

app.on('second-instance', () => {
  showMainWindow();
});

function cleanupUpdateLeftovers() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const installDir = path.dirname(app.getPath('exe'));
  let tries = 0;
  const removeOldExe = () => {
    tries++;
    try {
      for (const name of fs.readdirSync(installDir)) {
        if (/\.old-\d+$/.test(name)) {
          try { fs.rmSync(path.join(installDir, name), { force: true }); } catch (_) {}
        }
      }
    } catch (_) {}
    try {
      const resDir = path.join(installDir, 'resources');
      for (const name of fs.readdirSync(resDir)) {
        if (name.includes('.hgnew-')) { try { fs.rmSync(path.join(resDir, name), { force: true }); } catch (_) {} }
      }
    } catch (_) {}
    if (tries < 8) setTimeout(removeOldExe, 1200);
  };
  setTimeout(removeOldExe, 2200);
  setTimeout(() => {
    try { fs.rmSync(path.join(installDir, '.hg-update-tmp'), { recursive: true, force: true }); } catch (_) {}
  }, 8000);
}

app.whenReady().then(async () => {
  try {
    log(`[startup] version=${app.getVersion()} packaged=${app.isPackaged} exe=${app.getPath('exe')}`);
    cleanupUpdateLeftovers();
    store = new Store(DATA_DIR);
    api = new HongguoAPI({ dataDir: DATA_DIR });
    const workerPath = path.join(__dirname, '..', '..', 'assets', 'decrypt-worker.txt');
    appSdk.init(DATA_DIR);
    // 独立视频工作进程：取流/下载/解密离开主线程，并在进程启动时各自预热播放设备身份
    const workersStarted = appSdk.startVideoWorkers(DATA_DIR, { log });
    if (!workersStarted) {
      appSdk.warmPlaybackDevice().catch((e) => log('[app-sdk] playback device warmup failed: ' + (e && e.message)));
    }
    const packagedInstallDir = app.isPackaged ? path.dirname(app.getPath('exe')) : (process.env.HONGGUO_UPDATE_INSTALL_DIR || '');
    updater.init({
      dataDir: DATA_DIR,
      log,
      onStatus: (st) => sendToAll('update:status', st),
      currentVersion: app.getVersion(),
      installDir: packagedInstallDir,
      exeName: app.isPackaged ? path.basename(app.getPath('exe')) : 'HongGuoDesktop.exe',
      platform: process.platform,
      updateChannel: (store.getSettings() || {}).updateChannel || 'auto',
    });
    streamServer = new StreamServer({ workerPath, log });
    await streamServer.start();
    followWatch.init({
      dataDir: DATA_DIR,
      store,
      api,
      log,
      notify: (n) => {
        try {
          if (!Notification.isSupported()) return;
          const nt = new Notification({ title: n.title || '片单更新', body: `${n.body || ''}　点击查看` });
          nt.on('click', () => {
            try {
              if (mainWindow) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.show();
                mainWindow.focus();
                mainWindow.webContents.send('follow:open', { seriesId: n.seriesId, noticeId: n.id });
              }
            } catch (_) {}
          });
          nt.show();
        } catch (_) {}
      },
    });
    downloads = new DownloadManager({
      api,
      appSdk,
      dataDir: DATA_DIR,
      workerPath,
      store,
      onUpdate: (list) => sendToAll('downloads:update', list),
      log,
    });
    officialBridge = new OfficialBridge({ log });
    cloud.init(DATA_DIR, {
      log,
      onProgress: (progress) => {
        if (cloudStatusCache) {
          cloudStatusCache = {
            ...cloudStatusCache,
            progress: { pending: progress.pending || 0, uploading: !!progress.uploading, lastUpload: progress.lastUpload || null },
            syncEnabled: progress.enabled !== undefined ? !!progress.enabled : cloudStatusCache.syncEnabled,
          };
        }
        sendToAll('cloud:progress', progress);
      },
    });
    auth = new AuthManager({
      api,
      store,
      bridge: officialBridge,
      log,
      getParentWindow: () => mainWindow,
      onUpdate: (profile) => sendToAll('auth:update', profile),
      onLoginSuccess: (profile) => linkCloudSession(profile, { force: true }),
      onLogout: () => {
        cloudStatusCache = null;
        return cloud.logout().catch(() => {}).then(() => sendToAll('cloud:update', { signedIn: false, account: null }));
      },
    });
    recovery.init({
      dataDir: DATA_DIR,
      installDir: packagedInstallDir,
      log,
    });
    watchSync.init({ getDeviceId: () => siteSync.getDeviceId(), dataDir: DATA_DIR });
    watchH264.init({ appSdk, watchSync, appRoot: path.join(__dirname, '..', '..'), dataDir: DATA_DIR, log });
  siteSync.init({
      dataDir: DATA_DIR,
      log,
      onUpdate: (info) => sendToAll('site:update', info),
    });
    registerIpc();
    createWindow();
    // 启动即开始预取首条推荐流与首集视频数据，与窗口渲染并行；渲染层首次 api:feed 复用同一请求
    const warmDef = ['720p', '480p', '360p'].includes(store.getSettings().definition) ? store.getSettings().definition : '720p';
    startupFeedPromise = api.getFeed(10, {}).then((feed) => {
      const first = feed && Array.isArray(feed.items) ? feed.items[0] : null;
      if (first && first.series_id) {
        log(`[startup] feed prefetch first=${first.series_id} count=${feed.items.length}`);
        prefetchStartupFirstEpisode(String(first.series_id), warmDef, feed, first).catch(() => {});
      }
      return feed;
    }).catch((e) => {
      log('[startup] feed prefetch failed: ' + ((e && e.message) || e));
      return null;
    });
    // 延迟自动检测更新，避免抢占启动阶段带宽与上游请求
    updateTimer = setTimeout(() => {
      updateTimer = null;
      try {
        const st = store.getSettings();
        if (st.autoUpdate !== false) {
          updater.check({ silent: true, autoDownload: st.autoDownloadUpdate !== false }).catch(() => {});
        }
      } catch (_) {}
    }, 4500);
    // 旧版升级上来的登录态：自动用现有 Cookie 建立可写的账号云端会话
    if (store.getProfile()) {
      ensureCloudSession()
        .then((st) => sendToAll('cloud:update', st))
        .catch(() => {});
    }
    // 预热 cookie 与隐藏官网会话（用于搜索签名/账号信息，不阻塞窗口显示）
    api.ensureCookie().catch(() => {});
    session.defaultSession.cookies
      .get({ domain: 'hongguoduanju.com' })
      .then((list) => {
        if (list && list.length) api.importCookies(list);
      })
      .catch(() => {});
    officialBridge
      .ensure()
      .then(() => {
        if (store.getProfile()) return auth.refreshProfile();
      })
      .catch((e) => log('[official] warmup failed: ' + (e && e.message)));
    log(`app ready, dataDir=${DATA_DIR}, streamPort=${streamServer.port}`);
  } catch (e) {
    log('startup failed: ' + (e && e.stack ? e.stack : e));
    try {
      recovery.showStartupError(e, {
        dataDir: DATA_DIR,
        installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : (process.env.HONGGUO_UPDATE_INSTALL_DIR || ''),
      });
    } catch (err) {
      log('show startup error failed: ' + err);
      app.quit();
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  if (updateTimer) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
  try { if (lanServer) { lanServer.stop(); lanServer = null; } } catch (_) {}
  try { globalShortcut.unregisterAll(); } catch (_) {}
  try { appSdk.stopVideoWorkers(); } catch (_) {}
  try { watchH264.stop(); } catch (_) {}
  try { siteSync.destroy(); } catch (_) {}
  destroyTray();
  shutdownAux();
});

module.exports = { DATA_DIR };