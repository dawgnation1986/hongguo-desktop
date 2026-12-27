// @ts-nocheck
'use strict';

/**
 * 追更提醒：对本机片单与最近观看记录里的剧，定期比对分集数量；
 * 出现新集时弹系统通知并写入本地通知列表（通知中心顶部展示），点击跳详情页。
 * 只提醒，不做自动下载。数据存 data/follow-watch.json。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CHECK_GAP_MS = 3 * 60 * 60 * 1000; // 同一部剧两次检查的最小间隔
const MIN_ROUND_GAP_MS = 20 * 60 * 1000; // 两轮检查之间的最小间隔（force 不受限）
const MAX_SERIES_PER_RUN = 24;
const MAX_NOTICES = 40;
const TRACK_EXPIRE_MS = 30 * 24 * 60 * 60 * 1000;

let opts = { dataDir: '', store: null, api: null, notify: null, log: () => {} };
let state = { tracked: {}, notices: [], lastCheckAt: 0 };
let running = false;

function stateFile() {
  return path.join(opts.dataDir || process.cwd(), 'follow-watch.json');
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (j && typeof j === 'object') {
      state = {
        tracked: j.tracked && typeof j.tracked === 'object' ? j.tracked : {},
        notices: Array.isArray(j.notices) ? j.notices : [],
        lastCheckAt: Number(j.lastCheckAt) || 0,
      };
    }
  } catch (_) {}
}

function save() {
  try {
    const f = stateFile();
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, f);
  } catch (e) {
    try { opts.log('[follow] save failed: ' + e.message); } catch (_) {}
  }
}

function init(config = {}) {
  opts = { ...opts, ...(config || {}) };
  load();
}

function list() {
  const notices = state.notices.map((n) => ({ ...n }));
  return {
    notices,
    unread: notices.filter((n) => !n.read).length,
    lastCheckAt: state.lastCheckAt,
    trackedCount: Object.keys(state.tracked).length,
  };
}

function markRead(id) {
  const target = String(id || '');
  if (!target || target === '0') {
    state.notices.forEach((n) => { n.read = true; });
  } else {
    const n = state.notices.find((x) => String(x.id) === target);
    if (n) n.read = true;
  }
  save();
  return list();
}

// 清除本地已读追更提醒记录（不动追踪基线）
function clearRead() {
  state.notices = state.notices.filter((n) => !n.read);
  save();
  return list();
}

function collectSeries() {
  const out = new Map();
  let favs = [];
  let hist = [];
  try { favs = (opts.store && opts.store.getFavorites()) || []; } catch (_) {}
  try { hist = (opts.store && opts.store.getHistory()) || []; } catch (_) {}
  for (const f of favs) {
    const sid = String((f && f.series_id) || '');
    if (!sid) continue;
    out.set(sid, { seriesId: sid, name: f.series_name || '', cover: f.series_cover || '', source: 'favorite' });
  }
  for (const h of hist.slice(0, 20)) {
    const sid = String((h && h.series_id) || '');
    if (!sid || out.has(sid)) continue;
    out.set(sid, { seriesId: sid, name: h.series_name || '', cover: h.series_cover || '', source: 'history' });
  }
  return [...out.values()];
}

async function check({ force = false } = {}) {
  if (running) return { busy: true, ...list() };
  const now = Date.now();
  if (!force && state.lastCheckAt && now - state.lastCheckAt < MIN_ROUND_GAP_MS) {
    return { skipped: true, ...list() };
  }
  if (!opts.api || typeof opts.api.getEpisodes !== 'function') return list();
  running = true;
  let checked = 0;
  let updated = 0;
  const errors = [];
  try {
    const seriesList = collectSeries().slice(0, MAX_SERIES_PER_RUN);
    const alive = new Set(seriesList.map((s) => s.seriesId));
    for (const sid of Object.keys(state.tracked)) {
      if (!alive.has(sid) && now - (Number(state.tracked[sid].lastSeenAt) || 0) > TRACK_EXPIRE_MS) delete state.tracked[sid];
    }
    for (const s of seriesList) {
      const prev = state.tracked[s.seriesId];
      const doneAt = Number(prev && prev.checkedAt) || 0;
      if (!force && prev && doneAt && now - doneAt < CHECK_GAP_MS) {
        prev.lastSeenAt = now;
        continue;
      }
      try {
        const eps = await opts.api.getEpisodes(s.seriesId);
        const total = Array.isArray(eps && eps.items) ? eps.items.length : 0;
        checked++;
        if (total <= 0) {
          errors.push(s.seriesId + ': 无分集数据');
          if (!prev) state.tracked[s.seriesId] = { seriesId: s.seriesId, name: s.name || '', cover: s.cover || '', count: 0, checkedAt: 0, lastSeenAt: now };
          continue;
        }
        if (!prev) {
          // 第一次见到这部剧：只记基线，不提醒
          state.tracked[s.seriesId] = { seriesId: s.seriesId, name: s.name || '', cover: s.cover || '', count: total, checkedAt: now, lastSeenAt: now };
        } else if (Number(prev.count) <= 0) {
          prev.count = total;
          prev.checkedAt = now;
          prev.lastSeenAt = now;
        } else {
          if (s.name) prev.name = s.name;
          if (s.cover) prev.cover = s.cover;
          prev.lastSeenAt = now;
          prev.checkedAt = now;
          if (total > Number(prev.count)) {
            const added = total - Number(prev.count);
            prev.count = total;
            const notice = {
              id: crypto.randomUUID(),
              kind: 'follow',
              seriesId: s.seriesId,
              name: prev.name || s.name || '',
              title: `《${prev.name || s.name || '片单剧集'}》更新了`,
              body: `新增 ${added} 集，现在共 ${total} 集`,
              createdAt: now,
              read: false,
            };
            state.notices.unshift(notice);
            state.notices = state.notices.slice(0, MAX_NOTICES);
            updated++;
            try {
              if (typeof opts.notify === 'function') opts.notify({ ...notice, cover: prev.cover || s.cover || '' });
            } catch (_) {}
          } else if (total < Number(prev.count)) {
            // 下架/回退时静默校准，避免下次上新误报成更多
            prev.count = total;
          }
        }
      } catch (e) {
        errors.push(s.seriesId + ': ' + ((e && e.message) || e));
      }
    }
    state.lastCheckAt = now;
    save();
    try {
      opts.log(`[follow] checked=${checked} updated=${updated} tracked=${Object.keys(state.tracked).length} notices=${state.notices.length}${errors.length ? ' errors=' + errors.length : ''}`);
    } catch (_) {}
    return { ...list(), checked, updated, errors: errors.slice(0, 5) };
  } finally {
    running = false;
  }
}

module.exports = { init, list, markRead, clearRead, check, collectSeries };
