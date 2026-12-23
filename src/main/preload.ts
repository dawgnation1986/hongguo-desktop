// @ts-nocheck
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (res && res.ok === false) {
    const err = new Error((res.error && res.error.message) || '操作失败');
    err.code = (res.error && res.error.code) || 'ERROR';
    throw err;
  }
  return res ? res.data : undefined;
}

function subscribe(channel, cb) {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('hongguo', {
  api: {
    getFeed: (count, cursor) => call('api:feed', count, cursor),
    getDetail: (seriesId) => call('api:detail', seriesId),
    getEpisodes: (seriesId, options) => call('api:episodes', seriesId, options || {}),
    getPersonalized: () => call('api:personalized'),
    getRank: (board, page) => call('api:rank', board, page),
    getCategory: (route, page, sub) => call('api:category', route, page, sub),
    getCreators: (seriesId) => call('api:creators', seriesId),
    getCreatorProfile: (userId) => call('api:creatorProfile', userId),
    getCreatorWorks: (userId, options) => call('api:creatorWorks', userId, options),
    getBookmall: (tabType) => call('api:bookmall', tabType),
    getCover: (seriesId) => call('api:cover', seriesId),
    appSuggest: (query) => call('api:appSuggest', query),
    getComments: (args) => call('api:comments', args),
    getDanmaku: (args) => call('api:danmaku', args),
    search: (query, page) => call('api:search', query, page),
    suggest: (query) => call('api:suggest', query),
  },
  auth: {
    getProfile: () => call('auth:getProfile'),
    login: () => call('auth:login'),
    startQr: (options) => call('auth:startQr', options || {}),
    qrStatus: () => call('auth:qrStatus'),
    sendCode: (phone) => call('auth:sendCode', phone),
    submitCode: (phone, code) => call('auth:submitCode', phone, code),
    cancelLogin: () => call('auth:cancelLogin'),
    logout: () => call('auth:logout'),
    refresh: () => call('auth:refresh'),
    onUpdate: (cb) => subscribe('auth:update', cb),
  },
  account: {
    getFavorites: (options) => call('account:favorites', options || {}),
    getLikes: (options) => call('account:likes', options || {}),
    getHistory: (options) => call('account:history', options || {}),
    getSnapshot: (options) => call('account:snapshot', options || {}),
  },
  stream: {
    open: (args) => call('stream:open', args),
    prewarm: (args) => call('stream:prewarm', args),
    prewarmSeries: (args) => call('stream:prewarmSeries', args),
    close: (sessionId) => call('stream:close', sessionId),
  },
  history: {
    get: () => call('history:get'),
    upsert: (entry) => call('history:upsert', entry),
    remove: (seriesId) => call('history:remove', seriesId),
    clear: () => call('history:clear'),
    onUpdate: (cb) => subscribe('history:update', cb),
  },
  downloads: {
    list: () => call('downloads:list'),
    add: (args) => call('downloads:add', args),
    remove: (id) => call('downloads:remove', id),
    clearCompleted: () => call('downloads:clearCompleted'),
    openFolder: (id) => call('downloads:openFolder', id),
    openFile: (id) => call('downloads:openFile', id),
    onUpdate: (cb) => subscribe('downloads:update', cb),
  },
  settings: {
    get: () => call('settings:get'),
    set: (patch) => call('settings:set', patch),
  },
  favorites: {
    get: () => call('favorites:get'),
    add: (entry) => call('favorites:add', entry),
    remove: (seriesId) => call('favorites:remove', seriesId),
  },
  likes: {
    get: () => call('likes:get'),
    set: (entry, liked) => call('likes:set', { entry, liked }),
  },
  follows: {
    get: () => call('follows:get'),
    toggle: (creator) => call('follows:toggle', creator),
  },
  stats: {
    get: () => call('stats:get'),
    add: (seconds) => call('stats:add', seconds),
  },
  app: {
    info: () => call('app:info'),
    openDataDir: () => call('app:openDataDir'),
  },
  win: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximizeToggle: () => ipcRenderer.send('window:maximizeToggle'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => call('window:isMaximized'),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb),
  },
});