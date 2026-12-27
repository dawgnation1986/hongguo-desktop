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
  cloud: {
    status: () => call('cloud:status'),
    setProgressSync: (enabled) => call('cloud:setProgressSync', !!enabled),
    reportProgress: (payload) => call('cloud:reportProgress', payload || {}),
    uploadLocalHistory: () => call('cloud:uploadLocalHistory'),
    history: (options) => call('cloud:history', options || {}),
    deleteHistory: (seriesIds) => call('cloud:deleteHistory', seriesIds),
    favorites: () => call('cloud:favorites'),
    favoriteFolder: (folderId, folderName) => call('cloud:favoriteFolder', { folderId, folderName }),
    setFavorite: (seriesId, favorite) => call('cloud:setFavorite', { seriesId, favorite: favorite !== false }),
    moveFavorite: (options) => call('cloud:moveFavorite', options || {}),
    createFolder: (name) => call('cloud:createFolder', name),
    renameFolder: (folderId, name) => call('cloud:renameFolder', { folderId, name }),
    deleteFolders: (folderIds) => call('cloud:deleteFolders', folderIds),
    getLikes: (options) => call('cloud:getLikes', options || {}),
    setLike: (args) => call('cloud:setLike', args || {}),
    setFollow: (args) => call('cloud:setFollow', args || {}),
    getReservations: (options) => call('cloud:getReservations', options || {}),
    setReservation: (args) => call('cloud:setReservation', args || {}),
    deleteReservations: (itemIds) => call('cloud:deleteReservations', itemIds),
    publishInteraction: (args) => call('cloud:publishInteraction', args || {}),
    likeInteraction: (args) => call('cloud:likeInteraction', args || {}),
    deleteInteraction: (args) => call('cloud:deleteInteraction', args || {}),
    onUpdate: (cb) => subscribe('cloud:update', cb),
    onProgress: (cb) => subscribe('cloud:progress', cb),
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
    retry: (id) => call('downloads:retry', id),
    pause: (id) => call('downloads:pause', id),
    resume: (id) => call('downloads:resume', id),
    clearCompleted: () => call('downloads:clearCompleted'),
    openDir: () => call('downloads:openDir'),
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
    setMeta: (seriesId, patch) => call('favorites:setMeta', { seriesId, ...(patch || {}) }),
    renameFolder: (from, to) => call('favorites:renameFolder', { from, to }),
  },
  data: {
    exportBackup: () => call('data:exportBackup'),
    importBackup: (mode) => call('data:importBackup', { mode: mode === 'replace' ? 'replace' : 'merge' }),
  },
  storage: {
    usage: () => call('storage:usage'),
    clean: (target) => call('storage:clean', String(target || '')),
  },
  prefs: {
    getSeries: (seriesId) => call('prefs:getSeries', seriesId),
    setSeries: (seriesId, patch) => call('prefs:setSeries', { seriesId, patch: patch || {} }),
  },
  media: {
    setKeys: (on) => call('media:setKeys', !!on),
    onKey: (cb) => subscribe('media:key', cb),
  },
  follow: {
    list: () => call('follow:list'),
    check: (options) => call('follow:check', options || {}),
    markRead: (id) => call('follow:markRead', id),
    clearRead: () => call('follow:clearRead'),
    onUpdate: (cb) => subscribe('follow:update', cb),
    onOpen: (cb) => subscribe('follow:open', cb),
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
    openExternal: (url) => call('app:openExternal', url),
    quit: () => call('app:quit'),
  },
  watch: {
    // 返回主进程原始结果包 { ok, data | error }，由渲染层解包，避免跨 contextBridge 丢失 error.code/roster
    create: (payload) => ipcRenderer.invoke('watch:create', payload || {}),
    info: (payload) => ipcRenderer.invoke('watch:info', payload || {}),
    join: (payload) => ipcRenderer.invoke('watch:join', payload || {}),
    poll: (payload) => ipcRenderer.invoke('watch:poll', payload || {}),
    state: (payload) => ipcRenderer.invoke('watch:state', payload || {}),
    hostAsset: (payload) => ipcRenderer.invoke('watch:hostAsset', payload || {}),
    h264Prepare: (payload) => call('watch:h264Prepare', payload || {}),
    appAsset: (vid, quality) => call('watch:appAsset', String(vid || ''), quality || '720p'),
    chat: (payload) => ipcRenderer.invoke('watch:chat', payload || {}),
    signal: (payload) => ipcRenderer.invoke('watch:signal', payload || {}),
    leave: (payload) => ipcRenderer.invoke('watch:leave', payload || {}),
    kick: (payload) => ipcRenderer.invoke('watch:kick', payload || {}),
    close: (payload) => ipcRenderer.invoke('watch:close', payload || {}),
    refreshInvite: (payload) => ipcRenderer.invoke('watch:refreshInvite', payload || {}),
    records: (payload) => ipcRenderer.invoke('watch:records', payload || {}),
    getRecords: () => ipcRenderer.invoke('watch:getRecords'),
    saveRecord: (record) => ipcRenderer.invoke('watch:saveRecord', record || {}),
    removeRecord: (roomId) => ipcRenderer.invoke('watch:removeRecord', roomId),
    getChat: (roomId) => call('watch:getChat', { room_id: Number(roomId) || 0 }),
    appendChat: (roomId, messages) => call('watch:appendChat', { room_id: Number(roomId) || 0, messages: messages || [] }),
  },
  mobile: {
    open: () => call('mobile:open'),
    close: () => call('mobile:close'),
    pushState: (state) => ipcRenderer.send('mobile:pushState', state || {}),
    onCommand: (cb) => subscribe('mobile:command', cb),
  },
  update: {
    status: () => call('update:status'),
    check: (options) => call('update:check', options || {}),
    download: () => call('update:download'),
    apply: () => call('update:apply'),
    onStatus: (cb) => subscribe('update:status', cb),
  },
  site: {
    info: () => call('site:info'),
    notifications: (force) => call('site:notifications', !!force),
    feedbackList: (force) => call('site:feedbackList', !!force),
    submitFeedback: (payload) => call('site:submitFeedback', payload || {}),
    markRead: (id) => call('site:markRead', Number(id) || 0),
    agreement: (force) => call('site:agreement', !!force),
    acceptAgreement: (version) => call('site:acceptAgreement', Number(version) || 0),
    repair: () => call('site:repair'),
    onUpdate: (cb) => subscribe('site:update', cb),
  },
  win: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximizeToggle: () => ipcRenderer.send('window:maximizeToggle'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => call('window:isMaximized'),
    setMini: (on) => call('win:setMini', !!on),
    resizeMini: (width, height) => call('win:resizeMini', { width, height }),
    miniSize: () => call('win:miniSize'),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb),
  },
});