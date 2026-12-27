// @ts-nocheck
'use strict';

/**
 * 便携式本地存储：设置、观看历史、下载记录全部放在应用数据目录（默认在程序同级 data/）。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  definition: '720p',
  autoNext: true,
  preloadNext: true,
  danmaku: true,
  playbackRate: 1,
  volume: 0.8,
  theme: 'dark',
  ffmpegPath: '',
  danmakuSize: 'md',
  danmakuOpacity: 0.92,
  danmakuDensity: 'normal',
  closeAction: 'tray',
  autoUpdate: true,
  autoDownloadUpdate: true,
  updateChannel: 'auto',
  downloadLimitKB: 0,
  skipIntroSec: 0,
  skipOutroSec: 0,
  perSeriesMemory: true,
  mediaKeys: true,
};

function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.historyFile = path.join(dataDir, 'history.json');
    this.downloadsFile = path.join(dataDir, 'downloads.json');
    this.profileFile = path.join(dataDir, 'profile.json');
    this.favoritesFile = path.join(dataDir, 'favorites.json');
    this.statsFile = path.join(dataDir, 'stats.json');
    this.likesFile = path.join(dataDir, 'likes.json');
    this.followsFile = path.join(dataDir, 'follows.json');
    this.prefsFile = path.join(dataDir, 'series-prefs.json');
    this.watchChatFile = path.join(dataDir, 'watch-chat.json');
    this.accountCacheFile = path.join(dataDir, 'account-cache.json');
    this.settings = { ...DEFAULT_SETTINGS, ...(readJson(this.settingsFile, {}) || {}) };
    let h = readJson(this.historyFile, []);
    this.history = Array.isArray(h) ? h : [];
    let d = readJson(this.downloadsFile, []);
    this.downloads = Array.isArray(d) ? d.filter((t) => t && (t.status === 'done' || t.status === 'paused')) : [];
    const profile = readJson(this.profileFile, null);
    this.profile = profile && typeof profile === 'object' && (profile.nickname || profile.userId) ? profile : null;
    const favs = readJson(this.favoritesFile, []);
    this.favorites = Array.isArray(favs) ? favs.filter((f) => f && f.series_id) : [];
    const likes = readJson(this.likesFile, []);
    this.likes = Array.isArray(likes) ? likes.filter((x) => x && x.series_id) : [];
    const follows = readJson(this.followsFile, []);
    this.follows = Array.isArray(follows) ? follows.filter((x) => x && x.user_id) : [];
    this.accountCache = readJson(this.accountCacheFile, null);
    const sp = readJson(this.prefsFile, {});
    this.seriesPrefs = {};
    if (sp && typeof sp === 'object' && !Array.isArray(sp)) {
      for (const sid of Object.keys(sp)) {
        const e = sp[sid];
        if (!e || typeof e !== 'object') continue;
        const clean = { updated_at: Number(e.updated_at) || 0 };
        if (e.rate !== undefined && isFinite(Number(e.rate))) clean.rate = Math.min(3, Math.max(0.5, Number(e.rate)));
        if (e.volume !== undefined && isFinite(Number(e.volume))) clean.volume = Math.min(1, Math.max(0, Number(e.volume)));
        if (e.skipIntro !== undefined && isFinite(Number(e.skipIntro))) clean.skipIntro = Math.min(180, Math.max(0, Math.round(Number(e.skipIntro))));
        if (e.skipOutro !== undefined && isFinite(Number(e.skipOutro))) clean.skipOutro = Math.min(180, Math.max(0, Math.round(Number(e.skipOutro))));
        this.seriesPrefs[String(sid)] = clean;
      }
    }
    const wc = readJson(this.watchChatFile, {});
    this.watchChat = {};
    if (wc && typeof wc === 'object' && !Array.isArray(wc)) {
      for (const k of Object.keys(wc)) {
        const e = wc[k];
        if (e && typeof e === 'object' && Array.isArray(e.messages)) {
          this.watchChat[k] = { messages: e.messages.slice(-300), updated_at: Number(e.updated_at) || 0 };
        }
      }
    }
    const st = readJson(this.statsFile, null);
    this.stats = st && typeof st === 'object' && st.days && typeof st.days === 'object'
      ? { days: st.days, total: Number(st.total) || 0 }
      : { days: {}, total: 0 };
  }

  getProfile() {
    return this.profile ? { ...this.profile } : null;
  }

  setProfile(profile) {
    this.profile = profile && typeof profile === 'object' ? { ...profile } : null;
    try {
      if (this.profile) writeJson(this.profileFile, this.profile);
      else fs.rmSync(this.profileFile, { force: true });
    } catch (_) {}
    return this.getProfile();
  }

  getSettings() {
    return { ...this.settings };
  }

  setSettings(patch) {
    if (patch && typeof patch === 'object') {
      this.settings = { ...this.settings, ...patch };
      writeJson(this.settingsFile, this.settings);
    }
    return this.getSettings();
  }

  getHistory() {
    return [...this.history].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  }

  upsertHistory(entry) {
    if (!entry || !entry.series_id) return this.getHistory();
    const now = Date.now();
    const prev = this.history.find((h) => h.series_id === entry.series_id);
    const merged = {
      series_id: String(entry.series_id),
      series_name: entry.series_name || (prev && prev.series_name) || '',
      series_cover: entry.series_cover || (prev && prev.series_cover) || '',
      item_id: entry.item_id || (prev && prev.item_id) || '',
      item_index: Number(entry.item_index || (prev && prev.item_index) || 1),
      episode_total: Number(entry.episode_total || (prev && prev.episode_total) || 0),
      progress: Number(entry.progress) || 0,
      duration: Number(entry.duration) || 0,
      definition: entry.definition || (prev && prev.definition) || this.settings.definition,
      series_tags: Array.isArray(entry.series_tags) ? entry.series_tags.slice(0, 8) : (entry.series_tags ? prev && prev.series_tags || [] : (prev && prev.series_tags) || []),
      updated_at: now,
    };
    this.history = this.history.filter((h) => h.series_id !== merged.series_id);
    this.history.unshift(merged);
    this.history = this.history.slice(0, 80);
    writeJson(this.historyFile, this.history);
    return this.getHistory();
  }

  removeHistory(seriesId) {
    this.history = this.history.filter((h) => h.series_id !== seriesId);
    writeJson(this.historyFile, this.history);
    return this.getHistory();
  }

  clearHistory() {
    this.history = [];
    writeJson(this.historyFile, this.history);
    return [];
  }

  getFavorites() {
    return [...this.favorites].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  }

  addFavorite(entry) {
    if (!entry || !entry.series_id) return this.getFavorites();
    const sid = String(entry.series_id);
    const prev = this.favorites.find((f) => f.series_id === sid) || {};
    const merged = {
      series_id: sid,
      series_name: entry.series_name || prev.series_name || '',
      series_cover: entry.series_cover || prev.series_cover || '',
      intro: entry.intro || prev.intro || '',
      episode_cnt: Number(entry.episode_cnt || prev.episode_cnt || 0),
      tags: Array.isArray(entry.tags) ? entry.tags.slice(0, 8) : (prev.tags || []),
      right_text: entry.right_text || prev.right_text || '',
      folder: entry.folder !== undefined ? String(entry.folder || '').trim().slice(0, 30) : (prev.folder || ''),
      note: entry.note !== undefined ? String(entry.note || '').trim().slice(0, 200) : (prev.note || ''),
      updated_at: Date.now(),
    };
    this.favorites = this.favorites.filter((f) => f.series_id !== sid);
    this.favorites.unshift(merged);
    writeJson(this.favoritesFile, this.favorites);
    return this.getFavorites();
  }

  removeFavorite(seriesId) {
    this.favorites = this.favorites.filter((f) => f.series_id !== String(seriesId));
    writeJson(this.favoritesFile, this.favorites);
    return this.getFavorites();
  }

  setFavoriteMeta(seriesId, patch) {
    const sid = String(seriesId || '');
    const p = patch && typeof patch === 'object' ? patch : {};
    let changed = false;
    this.favorites = this.favorites.map((f) => {
      if (f.series_id !== sid) return f;
      changed = true;
      const next = { ...f };
      if (p.folder !== undefined) next.folder = String(p.folder || '').trim().slice(0, 30);
      if (p.note !== undefined) next.note = String(p.note || '').trim().slice(0, 200);
      return next;
    });
    if (changed) writeJson(this.favoritesFile, this.favorites);
    return this.getFavorites();
  }

  renameFavoriteFolder(from, to) {
    const src = String(from || '').trim();
    const dst = String(to || '').trim().slice(0, 30);
    if (!src) return this.getFavorites();
    let changed = false;
    this.favorites = this.favorites.map((f) => {
      if (String(f.folder || '').trim() !== src) return f;
      changed = true;
      const next = { ...f, folder: dst };
      if (!dst) delete next.folder;
      return next;
    });
    if (changed) writeJson(this.favoritesFile, this.favorites);
    return this.getFavorites();
  }

  exportBackup() {
    return {
      app: 'hongguo-desktop',
      kind: 'data-backup',
      schema: 1,
      exported_at: new Date().toISOString(),
      favorites: this.getFavorites(),
      history: this.getHistory(),
      likes: this.getLikes(),
      follows: this.getFollows(),
      stats: this.getStats(),
      downloads: this.getDownloads(),
      settings: this.getSettings(),
      series_prefs: { ...this.seriesPrefs },
    };
  }

  importBackup(data, options) {
    const mode = options && options.mode === 'replace' ? 'replace' : 'merge';
    const src = data && typeof data === 'object' ? data : {};
    const cleanList = (v, keys) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && keys(x)) : null);
    const mergeList = (cur, inc, keyFn, limit, normalize) => {
      if (!inc) return { list: cur, added: 0, updated: 0 };
      const map = new Map();
      if (mode === 'merge') for (const it of cur) map.set(keyFn(it), it);
      let added = 0, updated = 0;
      for (const raw of inc) {
        const key = keyFn(raw);
        if (!key) continue;
        const item = normalize ? normalize(raw) : raw;
        if (map.has(key)) updated++;
        else added++;
        map.set(key, item);
      }
      let list = Array.from(map.values());
      if (limit && list.length > limit) list = list.slice(0, limit);
      return { list, added, updated };
    };

    const favInc = cleanList(src.favorites, (x) => x.series_id);
    const favRes = mergeList(this.favorites, favInc, (x) => String(x.series_id || ''), 2000, (raw) => ({
      series_id: String(raw.series_id),
      series_name: String(raw.series_name || ''),
      series_cover: String(raw.series_cover || ''),
      intro: String(raw.intro || ''),
      episode_cnt: Number(raw.episode_cnt) || 0,
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 8) : [],
      right_text: String(raw.right_text || ''),
      folder: String(raw.folder || '').trim().slice(0, 30),
      note: String(raw.note || '').trim().slice(0, 200),
      updated_at: Number(raw.updated_at) || Date.now(),
    }));
    if (favInc) { this.favorites = favRes.list; writeJson(this.favoritesFile, this.favorites); }

    const histInc = cleanList(src.history, (x) => x.series_id);
    const histRes = mergeList(this.history, histInc, (x) => String(x.series_id || ''), 80, (raw) => ({
      series_id: String(raw.series_id),
      series_name: String(raw.series_name || ''),
      series_cover: String(raw.series_cover || ''),
      item_id: String(raw.item_id || ''),
      item_index: Number(raw.item_index) || 1,
      episode_total: Number(raw.episode_total) || 0,
      progress: Number(raw.progress) || 0,
      duration: Number(raw.duration) || 0,
      definition: String(raw.definition || this.settings.definition || '720p'),
      series_tags: Array.isArray(raw.series_tags) ? raw.series_tags.slice(0, 8) : [],
      updated_at: Number(raw.updated_at) || Date.now(),
    }));
    if (histInc) {
      this.history = histRes.list.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
      writeJson(this.historyFile, this.history);
    }

    const likeInc = cleanList(src.likes, (x) => x.series_id);
    const likeRes = mergeList(this.likes, likeInc, (x) => String(x.series_id || ''), 300, (raw) => ({
      series_id: String(raw.series_id),
      series_name: String(raw.series_name || ''),
      series_cover: String(raw.series_cover || ''),
      intro: String(raw.intro || ''),
      episode_cnt: Number(raw.episode_cnt) || 0,
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 8) : [],
      right_text: String(raw.right_text || ''),
      like_count: raw.like_count || '',
      liked_at: Number(raw.liked_at) || Date.now(),
    }));
    if (likeInc) { this.likes = likeRes.list; writeJson(this.likesFile, this.likes); }

    const followInc = cleanList(src.follows, (x) => x.user_id);
    const followRes = mergeList(this.follows, followInc, (x) => String(x.user_id || ''), 300, (raw) => ({
      user_id: String(raw.user_id),
      name: String(raw.name || '创作者'),
      avatar: String(raw.avatar || ''),
      role: String(raw.role || '创作者'),
      description: String(raw.description || ''),
      fans_num: raw.fans_num === undefined ? null : raw.fans_num,
      followed_at: Number(raw.followed_at) || Date.now(),
    }));
    if (followInc) { this.follows = followRes.list; writeJson(this.followsFile, this.follows); }

    const dlInc = cleanList(src.downloads, (x) => x.id);
    let downloadsUpdated = 0;
    if (dlInc) {
      const map = new Map();
      if (mode === 'merge') for (const it of this.downloads) map.set(String(it.id), it);
      for (const raw of dlInc) {
        if (!raw.id) continue;
        map.set(String(raw.id), { ...raw });
        downloadsUpdated++;
      }
      this.downloads = Array.from(map.values());
      writeJson(this.downloadsFile, this.downloads);
    }

    // 观看统计
    let statsDays = 0;
    if (src.stats && typeof src.stats === 'object' && src.stats.days && typeof src.stats.days === 'object') {
      const incDays = src.stats.days;
      const base = mode === 'replace' ? {} : { ...this.stats.days };
      for (const k of Object.keys(incDays)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
        const val = Math.max(0, Number(incDays[k]) || 0);
        base[k] = mode === 'replace' ? val : Math.max(Number(base[k]) || 0, val);
        if (val > 0) statsDays++;
      }
      const keys = Object.keys(base).sort();
      while (keys.length > 400) delete base[keys.shift()];
      const total = Math.round(keys.reduce((sum, k) => sum + (Number(base[k]) || 0), 0) * 10) / 10;
      this.stats = { days: base, total };
      writeJson(this.statsFile, this.stats);
    }

    // 设置：只接受已知布尔/字符串/数值项，避免坏字段写进 settings.json
    let settingsUpdated = 0;
    if (src.settings && typeof src.settings === 'object') {
      const base = mode === 'replace' ? { ...DEFAULT_SETTINGS } : { ...this.settings };
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (!(k in src.settings)) continue;
        const dv = DEFAULT_SETTINGS[k];
        const v = src.settings[k];
        if (typeof dv === 'boolean' && typeof v === 'boolean') base[k] = v;
        else if (typeof dv === 'number' && typeof v === 'number' && isFinite(v)) base[k] = v;
        else if (typeof dv === 'string' && typeof v === 'string') base[k] = v.slice(0, 260);
        else continue;
        settingsUpdated++;
      }
      this.settings = base;
      writeJson(this.settingsFile, this.settings);
    }

    // 按剧记忆（倍速/音量/跳过片头尾）
    let prefsImported = 0;
    if (src.series_prefs && typeof src.series_prefs === 'object' && !Array.isArray(src.series_prefs)) {
      const base = mode === 'replace' ? {} : { ...this.seriesPrefs };
      for (const sid of Object.keys(src.series_prefs)) {
        const e = src.series_prefs[sid];
        if (!e || typeof e !== 'object' || !sid) continue;
        const clean = { updated_at: Number(e.updated_at) || Date.now() };
        if (e.rate !== undefined && isFinite(Number(e.rate))) clean.rate = Math.min(3, Math.max(0.5, Number(e.rate)));
        if (e.volume !== undefined && isFinite(Number(e.volume))) clean.volume = Math.min(1, Math.max(0, Number(e.volume)));
        if (e.skipIntro !== undefined && isFinite(Number(e.skipIntro))) clean.skipIntro = Math.min(180, Math.max(0, Math.round(Number(e.skipIntro))));
        if (e.skipOutro !== undefined && isFinite(Number(e.skipOutro))) clean.skipOutro = Math.min(180, Math.max(0, Math.round(Number(e.skipOutro))));
        base[String(sid)] = mode === 'merge' && base[String(sid)] ? { ...base[String(sid)], ...clean } : clean;
        prefsImported++;
      }
      this.seriesPrefs = base;
      writeJson(this.prefsFile, this.seriesPrefs);
    }

    return {
      mode,
      counts: {
        favorites: favInc ? favInc.length : 0,
        history: histInc ? histInc.length : 0,
        likes: likeInc ? likeInc.length : 0,
        follows: followInc ? followInc.length : 0,
        downloads: downloadsUpdated,
        statsDays,
        settings: settingsUpdated,
        seriesPrefs: prefsImported,
      },
    };
  }


  getWatchChat(roomId) {
    const key = String(roomId || '');
    const entry = key && this.watchChat[key];
    return entry && Array.isArray(entry.messages) ? entry.messages.map((m) => ({ ...m })) : [];
  }

  appendWatchChat(roomId, messages) {
    const key = String(roomId || '');
    if (!key || !Array.isArray(messages) || !messages.length) return { stored: 0, added: 0 };
    const cur = this.watchChat[key] && Array.isArray(this.watchChat[key].messages) ? this.watchChat[key].messages : [];
    const map = new Map();
    for (const m of cur) if (m && m.id !== undefined) map.set(Number(m.id), m);
    let added = 0;
    for (const raw of messages) {
      if (!raw || raw.id === undefined || raw.id === null) continue;
      const id = Number(raw.id) || 0;
      if (!id || map.has(id)) continue;
      const isSys = raw.kind === 'system';
      map.set(id, {
        id,
        member_id: Number(raw.member_id) || 0,
        name: String(raw.name || (isSys ? '' : '成员')).slice(0, 40),
        role: raw.role === 'host' ? 'host' : 'guest',
        kind: isSys ? 'system' : 'chat',
        content: String(raw.content || '').slice(0, 500),
        created_at: String(raw.created_at || ''),
      });
      added++;
    }
    let list = Array.from(map.values()).sort((a, b) => a.id - b.id);
    if (list.length > 300) list = list.slice(-300);
    this.watchChat[key] = { messages: list, updated_at: Date.now() };
    const keys = Object.keys(this.watchChat).sort((a, b) => ((this.watchChat[b] || {}).updated_at || 0) - ((this.watchChat[a] || {}).updated_at || 0));
    for (const k of keys.slice(20)) delete this.watchChat[k];
    writeJson(this.watchChatFile, this.watchChat);
    return { stored: list.length, added };
  }

  getSeriesPrefs(seriesId) {
    const p = this.seriesPrefs[String(seriesId || '')];
    return p && typeof p === 'object' ? { ...p } : null;
  }

  setSeriesPref(seriesId, patch) {
    const sid = String(seriesId || '');
    if (!sid) return null;
    const prev = this.seriesPrefs[sid] && typeof this.seriesPrefs[sid] === 'object' ? this.seriesPrefs[sid] : {};
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = { ...prev };
    if (p.rate !== undefined && isFinite(Number(p.rate))) next.rate = Math.min(3, Math.max(0.5, Number(p.rate)));
    if (p.volume !== undefined && isFinite(Number(p.volume))) next.volume = Math.min(1, Math.max(0, Number(p.volume)));
    if (p.skipIntro !== undefined && isFinite(Number(p.skipIntro))) next.skipIntro = Math.min(180, Math.max(0, Math.round(Number(p.skipIntro))));
    if (p.skipOutro !== undefined && isFinite(Number(p.skipOutro))) next.skipOutro = Math.min(180, Math.max(0, Math.round(Number(p.skipOutro))));
    next.updated_at = Date.now();
    this.seriesPrefs[sid] = next;
    const keys = Object.keys(this.seriesPrefs).sort((a, b) => (this.seriesPrefs[b].updated_at || 0) - (this.seriesPrefs[a].updated_at || 0));
    for (const k of keys.slice(400)) delete this.seriesPrefs[k];
    writeJson(this.prefsFile, this.seriesPrefs);
    return { ...next };
  }

  getLikes() {
    return [...this.likes].sort((a, b) => (b.liked_at || 0) - (a.liked_at || 0));
  }

  setLike(entry, liked = true) {
    if (!entry || !entry.series_id) return this.getLikes();
    const sid = String(entry.series_id);
    const prev = this.likes.find((f) => f.series_id === sid) || {};
    if (!liked) {
      this.likes = this.likes.filter((f) => f.series_id !== sid);
      writeJson(this.likesFile, this.likes);
      return this.getLikes();
    }
    const was = !!(entry.liked);
    const merged = {
      series_id: sid,
      series_name: entry.series_name || prev.series_name || '',
      series_cover: entry.series_cover || prev.series_cover || '',
      intro: entry.intro || prev.intro || '',
      episode_cnt: Number(entry.episode_cnt || prev.episode_cnt || 0),
      tags: Array.isArray(entry.tags) ? entry.tags.slice(0, 8) : (prev.tags || []),
      right_text: entry.right_text || prev.right_text || '',
      like_count: entry.like_count || prev.like_count || '',
      liked_at: was ? Date.now() : (prev.liked_at || Date.now()),
    };
    this.likes = this.likes.filter((f) => f.series_id !== sid);
    this.likes.unshift(merged);
    this.likes = this.likes.slice(0, 300);
    writeJson(this.likesFile, this.likes);
    return this.getLikes();
  }

  getFollows() {
    return [...this.follows].sort((a, b) => (b.followed_at || 0) - (a.followed_at || 0));
  }

  toggleFollow(creator) {
    const uid = String((creator && creator.user_id) || '');
    if (!uid) return this.getFollows();
    const exists = this.follows.some((f) => String(f.user_id) === uid);
    if (exists) {
      this.follows = this.follows.filter((f) => String(f.user_id) !== uid);
    } else {
      this.follows.unshift({
        user_id: uid,
        name: creator.name || '创作者',
        avatar: creator.avatar || '',
        role: creator.role || '创作者',
        description: creator.description || '',
        fans_num: creator.fans_num === undefined ? null : creator.fans_num,
        followed_at: Date.now(),
      });
      this.follows = this.follows.slice(0, 300);
    }
    writeJson(this.followsFile, this.follows);
    return this.getFollows();
  }

  getAccountCache() {
    return this.accountCache && typeof this.accountCache === 'object' ? this.accountCache : null;
  }

  setAccountCache(snapshot) {
    this.accountCache = snapshot && typeof snapshot === 'object' ? snapshot : null;
    try {
      if (this.accountCache) writeJson(this.accountCacheFile, this.accountCache);
      else fs.rmSync(this.accountCacheFile, { force: true });
    } catch (_) {}
    return this.getAccountCache();
  }

  clearAccountCache() {
    this.accountCache = null;
    try { fs.rmSync(this.accountCacheFile, { force: true }); } catch (_) {}
  }

  getStats() {
    return { days: { ...this.stats.days }, total: Number(this.stats.total) || 0 };
  }

  addWatch(seconds) {
    const sec = Math.max(0, Math.min(120, Number(seconds) || 0));
    if (sec <= 0) return this.getStats();
    const key = todayKey();
    this.stats.days[key] = Math.round(((Number(this.stats.days[key]) || 0) + sec) * 10) / 10;
    this.stats.total = Math.round(((Number(this.stats.total) || 0) + sec) * 10) / 10;
    // 仅保留最近 400 天，避免文件无限增长
    const keys = Object.keys(this.stats.days).sort();
    while (keys.length > 400) {
      const k = keys.shift();
      delete this.stats.days[k];
    }
    writeJson(this.statsFile, this.stats);
    return this.getStats();
  }

  getDownloads() {
    return this.downloads.map((t) => ({ ...t }));
  }

  saveDownloads(tasks) {
    this.downloads = tasks
      .filter((t) => t && (t.status === 'done' || t.status === 'paused'))
      .map((t) => {
        const c = { ...t };
        delete c._pauseRequested;
        return c;
      });
    writeJson(this.downloadsFile, this.downloads);
  }
}

module.exports = { Store, DEFAULT_SETTINGS };