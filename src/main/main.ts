// @ts-nocheck
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, shell, Menu, session } = require('electron');
const { HongguoAPI } = require('./api');
const { Store } = require('./store');
const { StreamServer } = require('./stream');
const { DownloadManager } = require('./downloader');
const { OfficialBridge } = require('./official');
const { AuthManager } = require('./auth');
const appSdk = require('./app-sdk');
const appContent = require('./app-content');
const cloud = require('./cloud');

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
const playCache = new Map();
const coverCache = new Map();
let logStream = null;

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

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  try {
    if (!logStream) logStream = fs.createWriteStream(path.join(DATA_DIR, 'app.log'), { flags: 'a' });
    logStream.write(line + '\n');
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
      return { ok: false, error: { message, code } };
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

async function accountSnapshot(options = {}) {
  const profile = store.getProfile();
  if (!profile || !(profile.userId || profile.nickname)) return { loggedIn: false, favorites: null, likes: null, history: null };
  const cached = store.getAccountCache();
  const force = !!(options && options.force);
  if (!force && cached && cached.syncedAt && Date.now() - Number(cached.syncedAt) < 5 * 60 * 1000) {
    return { ...cached, loggedIn: true, cached: true };
  }
  const kinds = ['favorites', 'likes', 'history'];
  const results = await Promise.allSettled(kinds.map((kind) => officialBridge.library(kind, { offset: 0, count: 20 })));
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
  mainWindow.on('closed', () => {
    mainWindow = null;
    // 隐藏的官网搜索/登录窗口不是用户可见窗口，主窗口关闭时一并清理并退出，避免后台残留
    shutdownAux();
    if (!quitting) app.quit();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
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

  handle('api:feed', (count, cursor) => api.getFeed(count || 10, cursor || {}));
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
  handle('api:episodes', async (seriesId, options) => {
    try {
      const full = await appSdk.getEpisodes(seriesId, options || {});
      if (full && full.items && full.items.length) return full;
    } catch (e) {
      log(`[app-sdk] episodes failed for ${seriesId}: ${(e && e.message) || e}`);
    }
    return api.getEpisodes(seriesId);
  });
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
  handle('account:favorites', (options) => officialBridge.library('favorites', options || {}));
  handle('account:likes', (options) => officialBridge.library('likes', options || {}));
  handle('account:history', (options) => officialBridge.library('history', options || {}));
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
      return await streamServer.openLocalFile(info.filePath, info);
    }
    const pi = await api.getPlayInfo(args);
    const meta = pi.legacy ? await streamServer.openLegacy(pi) : await streamServer.open(pi);
    playCache.set(`${args.seriesId}:${args.itemId}:${args.definition}`, { pi, at: Date.now() });
    return meta;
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
  handle('downloads:clearCompleted', () => downloads.clearCompleted());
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
  handle('settings:set', (patch) => store.setSettings(patch));

  handle('favorites:get', () => store.getFavorites());
  handle('favorites:add', (entry) => store.addFavorite(entry));
  handle('favorites:remove', (seriesId) => store.removeFavorite(seriesId));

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

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  try {
    store = new Store(DATA_DIR);
    api = new HongguoAPI({ dataDir: DATA_DIR });
    const workerPath = path.join(__dirname, '..', '..', 'assets', 'decrypt-worker.txt');
    appSdk.init(DATA_DIR);
    // 播放设备注册约需 1 秒，与窗口创建/首页加载并行预热，首集起播不再等待
    appSdk.warmPlaybackDevice().catch((e) => log('[app-sdk] playback device warmup failed: ' + (e && e.message)));
    streamServer = new StreamServer({ workerPath, log });
    await streamServer.start();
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
    registerIpc();
    createWindow();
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
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  shutdownAux();
});

module.exports = { DATA_DIR };