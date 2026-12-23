// @ts-nocheck
'use strict';

/**
 * 官网会话桥：用一个隐藏的官方同源页面承载官网安全 SDK（msToken / a_bogus 签名），
 * 主进程通过 executeJavaScript 在该页面上下文里调用已签名的 fetch：
 *   - /api/search/result    搜索短剧（分页）
 *   - /api/search/suggestion 搜索联想
 *   - /api/pc/profile       当前登录账号信息
 * 页面本身不可见、无 Node 权限、不参与主界面渲染；主界面仍是完全自绘的桌面 UI。
 */
const { BrowserWindow } = require('electron');
const { UA } = require('./api');

const ORIGIN = 'https://hongguoduanju.com';
const SEARCH_PAGE = ORIGIN + '/search';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function normalizeSearchDrama(it) {
  const vd = it && it.video_data;
  if (!vd || !vd.series_id) return null;
  const tags = Array.isArray(vd.category_list)
    ? vd.category_list
        .map((c) => (c && c.name ? String(c.name) : ''))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const epCnt = Number(vd.episode_cnt) || 0;
  const hot = vd.hot_score_data && typeof vd.hot_score_data === 'object' ? vd.hot_score_data : {};
  return {
    series_id: String(vd.series_id),
    name: String(vd.series_title || (it && it.name) || ''),
    cover: String(vd.series_cover || ''),
    intro: String(vd.series_intro || ''),
    tags,
    episode_cnt: epCnt,
    accessible: Number(vd.accessible_episode_cnt) || 0,
    pay_type: Number(vd.pay_type) || 0,
    rating: vd.rating === undefined ? null : vd.rating,
    hot_text: String(hot.text || ''),
    hot_score: Number(hot.score) || 0,
    right_text: String(vd.episode_right_text || (epCnt ? `全${epCnt}集` : '')),
    vid_list: Array.isArray(vd.vid_list) ? vd.vid_list : [],
  };
}

function cleanText(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

function safeNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeSeriesDetail(detail) {
  const d = detail && typeof detail === 'object' ? detail : {};
  const vidList = Array.isArray(d.vid_list)
    ? d.vid_list.map((x) => cleanText(x)).filter(Boolean)
    : [];
  const tags = Array.isArray(d.tags)
    ? d.tags.map((x) => cleanText(x)).filter(Boolean).slice(0, 8)
    : Array.isArray(d.category_list)
      ? d.category_list.map((c) => cleanText(c && c.name)).filter(Boolean).slice(0, 8)
      : [];
  const episodeCnt = Math.max(0, Math.floor(safeNum(d.episode_cnt, 0)), vidList.length);
  return {
    series_id: cleanText(d.series_id),
    name: cleanText(d.series_name || d.series_title || d.name || d.title),
    cover: cleanText(d.series_cover || d.series_cover_url || d.cover),
    intro: cleanText(d.series_intro || d.intro),
    tags,
    episode_cnt: episodeCnt,
    right_text: cleanText(d.episode_right_text || (episodeCnt ? `全${episodeCnt}集` : '')),
    vid_list: vidList,
  };
}

function normalizeShelfRecord(item) {
  const it = item && typeof item === 'object' ? item : {};
  const sid = cleanText(it.series_id || it.seriesId);
  const name = cleanText(it.series_title || it.series_name || it.name);
  if (!sid || !name) return null;
  return {
    series_id: sid,
    series_name: name,
    series_cover: cleanText(it.series_cover_url || it.series_cover || it.cover),
    series_intro: cleanText(it.series_intro || it.intro),
    episode_cnt: Math.max(0, Math.floor(safeNum(it.episode_cnt, 0))),
    right_text: cleanText(it.episode_right_text || ''),
    updated_at: Math.max(0, Math.floor(safeNum(it.update_time || it.updated_time || it.update_time_ms, 0))),
  };
}

function normalizeLikedRecord(item) {
  const it = item && typeof item === 'object' ? item : {};
  const rawDetail = it.series_detail || it.video_data || it.series || {};
  const detail = normalizeSeriesDetail(rawDetail);
  const sid = detail.series_id || cleanText(it.series_id);
  const name = detail.name || cleanText(it.series_title || it.series_name || it.name);
  if (!sid || !name) return null;
  const created = safeNum(it.create_time_ms || it.create_time, 0);
  return {
    series_id: sid,
    series_name: name,
    series_cover: detail.cover || cleanText(it.series_cover_url || it.series_cover),
    series_intro: detail.intro,
    tags: detail.tags,
    episode_cnt: detail.episode_cnt,
    right_text: detail.right_text,
    item_id: cleanText(it.item_id),
    liked_at: created > 1e12 ? Math.floor(created / 1000) : Math.max(0, Math.floor(created)),
  };
}

function normalizeWatchRecord(item) {
  const it = item && typeof item === 'object' ? item : {};
  const detail = normalizeSeriesDetail(it.series_detail);
  const sid = cleanText(it.series_id) || detail.series_id;
  const name = detail.name;
  if (!sid || !name) return null;
  const vids = detail.vid_list;
  const rawVid = cleanText(it.item_id);
  const found = vids.indexOf(rawVid);
  const clamped = !!it.clamped_to_max_episode || found < 0;
  const playableVid = clamped ? (vids.length ? vids[vids.length - 1] : rawVid) : rawVid;
  const watched = Math.floor(safeNum(it.watched_episode, 0));
  let episode = found >= 0 ? found + 1 : vids.length || 1;
  if (clamped) {
    episode = Number.isSafeInteger(watched) && watched > 0 ? watched : vids.length || 1;
  }
  const positionSec = Math.max(0, safeNum(it.current_play_position, 0) / 1000);
  const readSec = Math.max(0, Math.floor(safeNum(it.read_timestamp, 0)));
  return {
    series_id: sid,
    series_name: name,
    series_cover: detail.cover,
    series_intro: detail.intro,
    tags: detail.tags,
    episode_cnt: detail.episode_cnt,
    right_text: detail.right_text,
    item_id: playableVid,
    item_index: episode,
    progress: positionSec,
    duration: 0,
    updated_at: readSec * 1000,
    read_timestamp: readSec,
    clamped_to_max: clamped,
    series_detail: {
      series_id: sid,
      series_name: name,
      series_cover: detail.cover,
      series_intro: detail.intro,
      tags: detail.tags,
      episode_cnt: detail.episode_cnt,
      episode_right_text: detail.right_text,
      vid_list: vids,
    },
  };
}

class OfficialBridge {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.win = null;
    this.ready = false;
    this._ensurePromise = null;
    this.destroyed = false;
  }

  _create() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    this.ready = false;
    try {
      win.webContents.setUserAgent(UA);
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e, url) => {
        if (!String(url).startsWith(ORIGIN + '/')) e.preventDefault();
      });
    } catch (_) {}
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.ready = false;
      }
    });
    win.webContents.on('render-process-gone', () => {
      this.log('[official] hidden session renderer gone, will recreate on next use');
      if (this.win === win) {
        this.ready = false;
        try {
          win.destroy();
        } catch (_) {}
      }
    });
    return win;
  }

  async ensure() {
    if (this.destroyed) throw new Error('应用正在退出');
    if (this.win && !this.win.isDestroyed() && this.ready) return this.win;
    if (this._ensurePromise) return this._ensurePromise;
    this._ensurePromise = (async () => {
      const win = this._create();
      await win.loadURL(SEARCH_PAGE);
      await sleep(120);
      this.ready = true;
      return win;
    })()
      .catch((e) => {
        this.ready = false;
        try {
          if (this.win && !this.win.isDestroyed()) this.win.destroy();
        } catch (_) {}
        this.win = null;
        throw new Error('官方会话初始化失败，请检查网络连接');
      })
      .finally(() => {
        this._ensurePromise = null;
      });
    return this._ensurePromise;
  }

  async _rawFetch(pathname) {
    const win = await this.ensure();
    if (!win || win.isDestroyed()) throw new Error('官方会话不可用');
    const url = JSON.stringify(pathname);
    const script = `(async () => {
      try {
        const r = await fetch(${url}, {
          method: 'GET',
          credentials: 'include',
          headers: { 'X-Xs-From-Web': '1' }
        });
        const t = await r.text();
        let j = null;
        try { j = JSON.parse(t); } catch (_) {}
        return { status: r.status, json: j, text: t.slice(0, 300) };
      } catch (e) {
        return { status: 0, error: String((e && e.message) || e) };
      }
    })()`;
    return win.webContents.executeJavaScript(script, true);
  }

  async _fetchJson(pathname) {
    let last = null;
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this._rawFetch(pathname);
        last = res;
        if (res && res.status === 200 && res.json && typeof res.json === 'object') {
          return res.json;
        }
        if (res && res.status === 403) {
          const body = res.json || {};
          const code = String(body.code || body.error_code || body.error || '');
          if (/search_verification_required|verify|captcha/i.test(code)) {
            throw new Error('SEARCH_VERIFY_REQUIRED');
          }
          if (res.json && res.json.searchList) return res.json;
        }
        lastErr =
          (res && res.json && (res.json.message || res.json.error_msg || res.json.msg || res.json.error)) ||
          (res && res.status ? `HTTP ${res.status}` : res && res.error) ||
          '未知错误';
        // 444 为未带有效签名，通常是官方 SDK 尚未就绪，稍后重试
        if (res && res.status && res.status !== 444 && res.status < 500 && res.status !== 403) break;
      } catch (e) {
        if (e && e.message === 'SEARCH_VERIFY_REQUIRED') throw new Error('搜索触发了官网安全验证，请稍后重试或更换关键词');
        lastErr = (e && e.message) || String(e);
        if (/官方会话初始化失败/.test(lastErr)) throw e;
      }
      await sleep(450 + attempt * 550);
    }
    const msg = String(lastErr || '');
    if (/search_verification_required|verify|captcha/i.test(msg)) {
      throw new Error('搜索触发了官网安全验证，请稍后重试或更换关键词');
    }
    if (last && last.status === 444) throw new Error('搜索签名未通过，请稍后重试');
    throw new Error('搜索服务暂时不可用：' + (msg || '请检查网络后重试'));
  }

  async search(query, page = 1) {
    const q = String(query === undefined || query === null ? '' : query)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 60);
    if (!q) throw new Error('请输入搜索关键词');
    const p = Math.max(1, Math.min(999, parseInt(page, 10) || 1));
    const qs = new URLSearchParams({ query: q });
    if (p > 1) qs.set('page', String(p));
    const json = await this._fetchJson('/api/search/result?' + qs.toString());
    if (!json || !Array.isArray(json.searchList)) throw new Error('搜索返回数据异常');
    const items = json.searchList.map(normalizeSearchDrama).filter(Boolean);
    const total = Number(json.totalCount);
    const totalPages = Number(json.totalPages);
    return {
      query: q,
      items,
      total: Number.isFinite(total) ? total : items.length,
      pageNum: Number(json.pageNum) || p,
      totalPages: Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1,
      hasMore: !!json.hasMore,
    };
  }

  async suggest(query) {
    const q = String(query === undefined || query === null ? '' : query)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
    if (!q) return [];
    const json = await this._fetchJson('/api/search/suggestion?query=' + encodeURIComponent(q));
    const list = Array.isArray(json && json.suggestionList) ? json.suggestionList : [];
    return list
      .map((x) => {
        const name = String((x && x.name) || '').trim();
        const vd = x && x.video_data;
        return {
          name: name.slice(0, 60),
          keyword: String((x && x.keyword) || ''),
          word_type: String((x && x.word_type) || ''),
          series_id: vd && vd.series_id ? String(vd.series_id) : '',
          cover: vd && vd.series_cover ? String(vd.series_cover) : '',
        };
      })
      .filter((x) => x.name)
      .slice(0, 10);
  }

  async _fetchAccountJson(pathname) {
    let lastErr = '';
    let lastStatus = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      let res = null;
      try {
        res = await this._rawFetch(pathname);
      } catch (e) {
        lastErr = (e && e.message) || String(e);
        if (/官方会话初始化失败|应用正在退出/.test(lastErr)) throw e;
      }
      if (res) {
        lastStatus = Number(res.status) || 0;
        if (lastStatus === 200 && res.json && typeof res.json === 'object') return res.json;
        if (lastStatus === 401 || lastStatus === 403 || lastStatus === 444) {
          if (lastStatus === 401 || lastStatus === 403) {
            const body = res.json || {};
            const reason = String(body.reason || body.message || body.msg || '');
            if (lastStatus === 401 || body.code === 401 || /unauthenticated|not.?login|login.?required/i.test(reason)) {
              const err = new Error('登录态已失效，请重新登录红果账号');
              err.code = 'AUTH_REQUIRED';
              throw err;
            }
          }
          lastErr = lastStatus === 444 ? '官方签名尚未就绪' : `HTTP ${lastStatus}`;
        } else {
          lastErr =
            (res.json && (res.json.message || res.json.error_msg || res.json.msg || res.json.error)) ||
            (lastStatus ? `HTTP ${lastStatus}` : res.error) ||
            '未知错误';
        }
        if (lastStatus && lastStatus !== 444 && lastStatus >= 400 && lastStatus < 500 && lastStatus !== 401 && lastStatus !== 403) break;
      }
      await sleep(400 + attempt * 500);
    }
    if (lastStatus === 444) throw new Error('官网签名暂未就绪，请稍后重试');
    throw new Error('账号数据服务暂时不可用：' + (lastErr || '请检查网络后重试'));
  }

  async library(kind, options = {}) {
    const paths = {
      favorites: '/api/pc/bookshelf-list',
      likes: '/api/pc/liked-list',
      history: '/api/pc/watch-history',
    };
    const path = paths[kind];
    if (!path) throw new Error('不支持的账号数据类型');
    const offset = Math.max(0, Math.floor(safeNum(options.offset, 0)));
    const count = Math.max(1, Math.min(50, Math.floor(safeNum(options.count, 20))));
    const qs = new URLSearchParams({ offset: String(offset), count: String(count) });
    const json = await this._fetchAccountJson(`${path}?${qs.toString()}`);
    if (!json || json.isSuccess === false) {
      const reason = cleanText(json && json.reason) || cleanText(json && json.message);
      if (/unauthenticated|not.?login|login.?required/i.test(reason)) {
        const err = new Error('请先登录红果账号，再查看账号数据');
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
      throw new Error('账号数据读取失败' + (reason ? `：${reason}` : ''));
    }
    const data = json.data && typeof json.data === 'object' ? json.data : json;
    if (!Array.isArray(data.items)) throw new Error('账号数据返回格式异常');
    const mapper =
      kind === 'favorites' ? normalizeShelfRecord : kind === 'likes' ? normalizeLikedRecord : normalizeWatchRecord;
    const items = data.items.map(mapper).filter(Boolean);
    const hasMore = !!data.has_more;
    const nextOffset = Math.max(0, Math.floor(safeNum(data.next_offset, offset + data.items.length)));
    return {
      kind,
      items,
      hasMore,
      nextOffset: hasMore ? nextOffset : offset + data.items.length,
      unavailable: Math.max(0, Math.floor(safeNum(data.metadata_unavailable_count, 0))),
    };
  }

  async profile() {
    const json = await this._fetchJson('/api/pc/profile');
    const p = json && json.profile;
    if (!p || typeof p !== 'object') return null;
    const userId = p.userId !== undefined ? p.userId : p.user_id !== undefined ? p.user_id : p.uid !== undefined ? p.uid : p.id;
    const nickname = p.nickname || p.name || p.screen_name || p.user_name || '用户';
    const avatarUrl = p.avatarUrl || p.avatar_url || p.avatar || p.avatar_uri || '';
    return {
      userId: userId === undefined || userId === null ? '' : String(userId),
      nickname: String(nickname).slice(0, 40),
      avatarUrl: String(avatarUrl),
    };
  }

  reset() {
    this.ready = false;
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch (_) {}
    }
  }

  destroy() {
    this.destroyed = true;
    this.reset();
  }
}

module.exports = {
  OfficialBridge,
  normalizeSearchDrama,
  normalizeShelfRecord,
  normalizeLikedRecord,
  normalizeWatchRecord,
  SEARCH_PAGE,
};