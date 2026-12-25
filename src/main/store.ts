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
    this.accountCacheFile = path.join(dataDir, 'account-cache.json');
    this.settings = { ...DEFAULT_SETTINGS, ...(readJson(this.settingsFile, {}) || {}) };
    let h = readJson(this.historyFile, []);
    this.history = Array.isArray(h) ? h : [];
    let d = readJson(this.downloadsFile, []);
    this.downloads = Array.isArray(d) ? d.filter((t) => t && t.status === 'done') : [];
    const profile = readJson(this.profileFile, null);
    this.profile = profile && typeof profile === 'object' && (profile.nickname || profile.userId) ? profile : null;
    const favs = readJson(this.favoritesFile, []);
    this.favorites = Array.isArray(favs) ? favs.filter((f) => f && f.series_id) : [];
    const likes = readJson(this.likesFile, []);
    this.likes = Array.isArray(likes) ? likes.filter((x) => x && x.series_id) : [];
    const follows = readJson(this.followsFile, []);
    this.follows = Array.isArray(follows) ? follows.filter((x) => x && x.user_id) : [];
    this.accountCache = readJson(this.accountCacheFile, null);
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
    this.downloads = tasks.filter((t) => t && t.status === 'done').map((t) => ({ ...t }));
    writeJson(this.downloadsFile, this.downloads);
  }
}

module.exports = { Store, DEFAULT_SETTINGS };