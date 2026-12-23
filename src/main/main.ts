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
  handle('api:episodes', async (seriesId) => {
    try {
      const full = await appSdk.getEpisodes(seriesId);
      if (full && full.items && full.items.length) return full;
    } catch (e) {
      log(`[app-sdk] episodes failed for ${seriesId}: ${(e && e.message) || e}`);
    }
    return api.getEpisodes(seriesId);
  });
  handle('api:rank', (board, page) => api.getRank(board || 'hot-drama', page || 1));
  handle('api:category', (route, page, sub) => api.getCategory(route || 'real-drama', page || 1, sub || ''));
  handle('api:comments', (args) => api.getComments(args || {}));
  handle('api:danmaku', (args) => api.getDanmaku(args || {}));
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
    auth = new AuthManager({
      api,
      store,
      bridge: officialBridge,
      log,
      getParentWindow: () => mainWindow,
      onUpdate: (profile) => sendToAll('auth:update', profile),
    });
    registerIpc();
    createWindow();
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