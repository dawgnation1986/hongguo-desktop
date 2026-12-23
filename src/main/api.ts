// @ts-nocheck
'use strict';

/**
 * 红果短剧 Web 接口客户端（主进程使用）
 * 统一处理：ttwid cookie、公共参数、错误归一化、SSR 页面数据解析。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ORIGIN = 'https://hongguoduanju.com';
const AID = '8662';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class ApiError extends Error {
  constructor(message, code = 'UNKNOWN', status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pickText(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 8);
}

function normalizeSeriesCard(src) {
  const d = src && src.detail ? src.detail : src || {};
  return {
    entry_id: src && src.entry_id ? src.entry_id : '',
    series_id: String(d.series_id || src.series_id || src.seriesId || src.id || ''),
    name: pickText(d.series_name, src.series_name, src.title, src.name),
    cover: pickText(d.series_cover, src.series_cover, src.cover),
    intro: pickText(d.series_intro, src.series_intro, src.description, src.intro),
    tags: normalizeTags(d.tags || src.tags),
    episode_cnt: Number(d.episode_cnt || src.episode_cnt || src.episodeCount || 0),
    accessible: Number(d.accessible_episode_cnt || src.accessible_episode_cnt || src.openEpisodeCount || 0),
    pay_type: Number(d.pay_type || src.pay_type || 0),
    right_text: pickText(d.episode_right_text, src.episode_right_text, src.statusTags && src.statusTags.join(' ')) ||
      (d.episode_cnt ? `全${d.episode_cnt}集` : ''),
    vid_list: Array.isArray(d.vid_list) ? d.vid_list : Array.isArray(src.episodeVids) ? src.episodeVids : [],
  };
}

function extractRouterData(html) {
  const marker = '_ROUTER_DATA = ';
  const idx = html.indexOf(marker);
  if (idx < 0) throw new ApiError('页面数据解析失败（_ROUTER_DATA 不存在）', 'PARSE_ERROR');
  const start = html.indexOf('{', idx + marker.length);
  if (start < 0) throw new ApiError('页面数据解析失败', 'PARSE_ERROR');
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch (e) {
          throw new ApiError('页面数据 JSON 解析失败: ' + e.message, 'PARSE_ERROR');
        }
      }
    }
  }
  throw new ApiError('页面数据解析失败（括号未闭合）', 'PARSE_ERROR');
}

class HongguoAPI {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.cookieFile = path.join(dataDir, 'cookie.json');
    this.jar = new Map();
    this._cookieReady = null;
    try {
      const saved = JSON.parse(fs.readFileSync(this.cookieFile, 'utf8'));
      if (saved && typeof saved.cookie === 'string') {
        for (const part of saved.cookie.split(';')) {
          const i = part.indexOf('=');
          if (i > 0) this.jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
        }
      }
    } catch (_) {}
  }

  get cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  saveCookies() {
    try {
      fs.writeFileSync(this.cookieFile, JSON.stringify({ cookie: this.cookieHeader, updatedAt: Date.now() }));
    } catch (_) {}
  }

  setCookie(name, value) {
    if (!name) return;
    this.jar.set(String(name), String(value === undefined || value === null ? '' : value));
    this.saveCookies();
  }

  importCookies(cookies) {
    let changed = false;
    for (const c of cookies || []) {
      if (!c || !c.name) continue;
      this.jar.set(String(c.name), String(c.value === undefined || c.value === null ? '' : c.value));
      changed = true;
    }
    if (changed) this.saveCookies();
  }

  clearAllCookies() {
    this.jar.clear();
    try {
      fs.rmSync(this.cookieFile, { force: true });
    } catch (_) {}
  }

  captureCookies(res) {
    let changed = false;
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of list) {
      const kv = sc.split(';')[0];
      const i = kv.indexOf('=');
      if (i > 0) {
        this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
        changed = true;
      }
    }
    if (changed) this.saveCookies();
  }

  async ensureCookie(force = false) {
    if (!force && this.jar.has('ttwid')) return;
    if (this._cookieReady) return this._cookieReady;
    this._cookieReady = (async () => {
      try {
        const res = await fetch(ORIGIN + '/', {
          headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
          signal: AbortSignal.timeout(15000),
        });
        this.captureCookies(res);
        await res.arrayBuffer().catch(() => {});
      } catch (_) {
      } finally {
        this._cookieReady = null;
      }
    })();
    return this._cookieReady;
  }

  async request(pathname, { method = 'GET', body, accept = 'json', timeout = 20000, retries = 1 } = {}) {
    await this.ensureCookie();
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const headers = {
          'User-Agent': UA,
          Referer: ORIGIN + '/',
          Origin: ORIGIN,
          Accept: accept === 'json' ? 'application/json, text/plain, */*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'X-Xs-From-Web': '1',
        };
        if (accept === 'json') headers['Content-Type'] = 'application/json';
        if (this.cookieHeader) headers.Cookie = this.cookieHeader;
        const res = await fetch(ORIGIN + pathname, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeout),
        });
        this.captureCookies(res);
        const text = await res.text();
        if (!res.ok) {
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch (_) {}
          const code = pickText(parsed && (parsed.error || parsed.reason || parsed.error_code), 'HTTP_' + res.status);
          const msg = pickText(
            parsed && (parsed.error_msg || parsed.message || parsed.msg || parsed.error || parsed.reason),
            text.slice(0, 160)
          );
          throw new ApiError(msg || `HTTP ${res.status}`, code, res.status);
        }
        if (accept === 'json') {
          try {
            return JSON.parse(text);
          } catch (e) {
            throw new ApiError('接口返回非 JSON 数据', 'PARSE_ERROR', res.status);
          }
        }
        return text;
      } catch (e) {
        lastErr = e;
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) break;
        if (attempt < retries) await sleep(500 + attempt * 600);
      }
    }
    throw lastErr || new ApiError('请求失败', 'NETWORK');
  }

  async getFeed(count = 10, cursor = {}) {
    const hasCursor = cursor && cursor.sessionId && cursor.requestId;
    const body = hasCursor
      ? { action: 'load_more', session_id: String(cursor.sessionId), request_id: String(cursor.requestId), count }
      : { action: 'initial', request_id: crypto.randomUUID(), count };
    const json = await this.request(`/api/home/feed/?aid=${AID}`, {
      method: 'POST',
      body,
      timeout: 20000,
    });
    if (json.error_code !== 'OK' || !Array.isArray(json.items)) {
      // 续页游标失效时自动重新开一轮推荐，避免视频流卡死在末尾
      if (hasCursor) return this.getFeed(count);
      throw new ApiError(pickText(json.error_msg, json.reason, '推荐流获取失败'), json.error_code || 'FEED_ERROR');
    }
    const items = json.items
      .filter((it) => it && it.detail && it.detail.series_id)
      .map((it) => ({ ...normalizeSeriesCard(it), entry_id: it.entry_id || it.recommend_group_id || '' }));
    return {
      sessionId: json.session_id || '',
      requestId: json.request_id || '',
      hasMore: !!json.has_more,
      items,
    };
  }

  async getDetail(seriesId) {
    const html = await this.request(`/detail?series_id=${encodeURIComponent(seriesId)}`, {
      accept: 'text',
      timeout: 30000,
    });
    const data = extractRouterData(html);
    const dp = data.loaderData && data.loaderData.detail_page;
    if (!dp || !dp.seriesDetail) throw new ApiError('详情数据不存在', 'PARSE_ERROR');
    const sd = dp.seriesDetail;
    const social = dp.seriesSocialInfo || {};
    const reviews = (social.reviews && social.reviews.reviews) || [];

    let recommendations = [];
    try {
      const rec = await this.request(`/api/detail/recommendations?aid=${AID}&series_id=${encodeURIComponent(seriesId)}`, {
        timeout: 15000,
      });
      if (Array.isArray(rec.videoList)) {
        recommendations = rec.videoList.map(normalizeSeriesCard).filter((x) => x.series_id);
      }
    } catch (_) {}

    return {
      series: {
        ...normalizeSeriesCard(sd),
        record_number: sd.record_number || '',
        first_visible_time: sd.first_visible_time || '',
        rating: social.rating !== undefined ? social.rating : null,
        like_count: social.series_like_count || '',
        favorite_count: social.series_favorite_count || '',
        hot_text: (social.hot_score_data && social.hot_score_data.text) || '',
        celebrities: Array.isArray(sd.celebrities) ? sd.celebrities.slice(0, 12) : [],
        reviews: reviews.slice(0, 6).map((r) => ({
          user_name: r.user_name || '匿名用户',
          user_avatar: r.user_avatar || '',
          rating: r.rating || 0,
          digg_count: r.digg_count || '0',
          content: r.content || '',
          create_time: Number(r.create_time || 0),
        })),
      },
      recommendations,
    };
  }

  async getEpisodes(seriesId) {
    const json = await this.request(
      `/api/player/episode-summaries?aid=${AID}&series_id=${encodeURIComponent(seriesId)}&scope=all`,
      { timeout: 30000 }
    );
    const list = Array.isArray(json.episodeSummaries) ? json.episodeSummaries : [];
    return {
      firstVid: json.firstVid || '',
      items: list.map((e, i) => ({
        index: i + 1,
        episode_no: Number(e.episode_no || i + 1),
        item_id: e.item_id || '',
        summary: e.summary || '',
        cover: e.cover_url || '',
        duration: e.duration_seconds ? Number(e.duration_seconds) : 0,
      })),
    };
  }

  normalizePlayInfo(pi) {
    if (!pi || !pi.main_url || !pi.player_access_key) {
      throw new ApiError('未获取到播放地址', 'NO_PLAY_INFO');
    }
    const audio = pi.audio || {};
    return {
      vid: pi.vid || '',
      kid: pi.kid || '',
      mainUrl: pi.main_url,
      backupUrl: pi.backup_url || '',
      key: pi.player_access_key,
      definition: pi.definition || '',
      format: pi.format || 'dash',
      codecType: pi.codec_type || 'h264',
      width: Number(pi.width) || 0,
      height: Number(pi.height) || 0,
      duration: Number(pi.duration) || 0,
      size: Number(pi.size) || 0,
      bitrate: Number(pi.bitrate) || 0,
      initRange: pi.init_range || '',
      indexRange: pi.index_range || '',
      firstMoofRange: pi.first_moof_range || '',
      expiresAt: Number(pi.expires_at) || 0,
      audio: {
        mainUrl: audio.main_url || '',
        backupUrl: audio.backup_url || '',
        key: audio.player_access_key || pi.player_access_key,
        initRange: audio.init_range || '',
        indexRange: audio.index_range || '',
        size: Number(audio.size) || 0,
        bitrate: Number(audio.bitrate) || 0,
        duration: Number(audio.duration || pi.duration) || 0,
        expiresAt: Number(audio.expires_at) || 0,
      },
    };
  }

  normalizeLegacyPlayInfo(pi) {
    const url = String((pi && pi.main_url) || '');
    const width = Number(pi && pi.width) || 0;
    const height = Number(pi && pi.height) || 0;
    const duration = Number(pi && pi.duration) || 0;
    if (!url || !/^https?:\/\//i.test(url) || width <= 0 || height <= 0 || duration <= 0) {
      throw new ApiError('未获取到播放地址', 'NO_PLAY_INFO');
    }
    const def = height >= 1080 ? '1080p' : height >= 720 ? '720p' : height >= 480 ? '480p' : '360p';
    return {
      legacy: true,
      mode: 'legacy',
      vid: pi.vid || '',
      kid: pi.kid || '',
      mainUrl: url,
      backupUrl: '',
      key: '',
      definition: def,
      format: 'mp4',
      codecType: 'h264',
      width,
      height,
      duration,
      size: 0,
      bitrate: 0,
      initRange: '',
      indexRange: '',
      firstMoofRange: '',
      expiresAt: Number(pi.url_expire) || 0,
      audio: null,
    };
  }

  async getPlayInfo({ seriesId, itemId, definition = '720p', sessionId, entryId }) {
    let lastErr = null;
    const parseResponse = (json) => {
      if (json && json.play_info) return this.normalizePlayInfo(json.play_info);
      if (json && json.legacy_play_info) return this.normalizeLegacyPlayInfo(json.legacy_play_info);
      return null;
    };
    const requestProtected = async (def) => {
      const json = await this.request(`/api/video/protected/play-info/?aid=${AID}`, {
        method: 'POST',
        body: { series_id: String(seriesId), item_id: itemId, definition: def },
        timeout: 20000,
      });
      const parsed = parseResponse(json);
      if (parsed) return parsed;
      throw new ApiError(pickText(json.error, json.error_msg, '该集暂不可播放'), json.error || 'NO_PLAY_INFO');
    };
    try {
      return await requestProtected(definition);
    } catch (e) {
      lastErr = e;
    }

    // 部分老剧/旧资源只提供 720p（legacy 直链），低清晰度档位会返回资源不可用，自动回退 720p
    if (definition !== '720p') {
      try {
        return await requestProtected('720p');
      } catch (e) {
        lastErr = e;
      }
    }

    // 试看集可用首页 feed 上下文再试一次（部分剧集 feed 通道可播）
    if (sessionId && entryId) {
      try {
        const json = await this.request(`/api/home/feed/play-info/?aid=${AID}`, {
          method: 'POST',
          body: { session_id: sessionId, entry_id: entryId, series_id: String(seriesId), item_id: itemId, definition },
          timeout: 20000,
        });
        const parsed = parseResponse(json);
        if (parsed) return parsed;
      } catch (_) {}
    }
    throw lastErr || new ApiError('该集暂不可播放', 'PLAY_UNAVAILABLE');
  }

  async getRank(board = 'hot-drama', page = 1) {
    const q = page > 1 ? `?page=${page}` : '';
    const html = await this.request(`/rank/${encodeURIComponent(board)}${q}`, { accept: 'text', timeout: 30000 });
    const data = extractRouterData(html);
    const ld = data.loaderData || {};
    const key = Object.keys(ld).find((k) => k.startsWith('rank_') && k.endsWith('/page'));
    const pageData = key ? ld[key] : null;
    if (!pageData || !pageData.content) throw new ApiError('榜单数据解析失败', 'PARSE_ERROR');
    const content = pageData.content;
    const items = (content.rankList || []).map((r) => ({
      rank: Number(r.rank || 0),
      series_id: String(r.seriesId || r.id || ''),
      name: r.title || r.name || '',
      cover: r.cover || '',
      tags: Array.isArray(r.tags) ? r.tags : [],
      heat_text: r.heatText || r.primaryMetricText || '',
      score_text: r.scoreText || '',
      status_tags: Array.isArray(r.statusTags) ? r.statusTags : [],
      episode_cnt: Number(r.episodeCount || 0),
      description: r.description || '',
      is_paid: !!r.isPaid,
    })).filter((x) => x.series_id);
    return {
      board,
      title: (pageData.seo && pageData.seo.h1) || '热播榜',
      updatedText: pageData.updatedText || '',
      pageNum: Number(pageData.pageNum || page),
      items,
    };
  }

  async getCategory(route = 'real-drama', page = 1, sub = '') {
    const pathPart = `/category/${encodeURIComponent(route)}${sub ? '/' + encodeURIComponent(sub) : ''}`;
    const q = page > 1 ? `?page=${page}` : '';
    const html = await this.request(pathPart + q, { accept: 'text', timeout: 30000 });
    const data = extractRouterData(html);
    const pageData = data.loaderData && data.loaderData['category_$'];
    if (!pageData) throw new ApiError('分类数据解析失败', 'PARSE_ERROR');
    const selectors = [];
    for (const row of pageData.selectorList || []) {
      for (const it of row.items || []) {
        selectors.push({ slug: it.selector_item_id, name: it.show_name });
      }
    }
    const items = (pageData.recommendList || [])
      .map((x) => ({
        ...normalizeSeriesCard(x),
        rating: x.rating !== undefined ? x.rating : null,
        hot_text: (x.hot_score_data && x.hot_score_data.text) || '',
      }))
      .filter((x) => x.series_id);
    const pag = pageData.pagination || {};
    return {
      route,
      sub,
      title: (pageData.seo && pageData.seo.h1) || '分类浏览',
      selectors,
      items,
      pageNum: Number(pag.pageNum || page),
      pageSize: Number(pag.pageSize || items.length || 24),
      total: Number(pag.total || 0),
      totalPages: Number(pag.totalPages || 1),
    };
  }

  async getComments({ seriesId, itemId, offset = 0, count = 20, scope = 'series' }) {
    const isEpisode = scope === 'episode' && itemId;
    const qs = new URLSearchParams({
      aid: AID,
      series_id: String(seriesId),
      group_id: String(seriesId),
      scope: isEpisode ? 'episode' : 'series',
      offset: String(offset),
      count: String(count),
    });
    if (isEpisode) qs.set('item_id', itemId);
    const json = await this.request(`/api/pc/comments?${qs.toString()}`, { timeout: 15000 });
    return json.data || { items: [], total_count: '0', has_more: false, next_offset: 0 };
  }

  async getDanmaku({ seriesId, itemId, duration }) {
    const dur = Math.max(1, Math.round(Number(duration) || 60));
    const fetchWindow = async (start, end) => {
      const qs = new URLSearchParams({
        aid: AID,
        series_id: String(seriesId),
        item_id: itemId,
        start_time: String(start),
        end_time: String(end),
        video_duration: String(dur),
        count: '50',
        offset: '0',
      });
      const json = await this.request(`/api/pc/danmaku?${qs.toString()}`, { timeout: 12000 });
      const items = (json.data && json.data.items) || [];
      return items.map((d) => ({
        id: d.id || '',
        content: String(d.content || '').slice(0, 60),
        timeMs: Number(d.offset_time_ms || 0),
        color: typeof d.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(d.color) ? d.color : '',
      }));
    };
    const seen = new Set();
    const out = [];
    const add = (list) => {
      for (const d of list) {
        const key = d.id || `${d.timeMs}:${d.content}`;
        if (!d.content || seen.has(key)) continue;
        seen.add(key);
        out.push(d);
      }
    };
    try {
      add(await fetchWindow(0, Math.min(60, dur)));
    } catch (_) {}
    if (dur > 64) {
      try {
        add(await fetchWindow(64, dur));
      } catch (_) {}
    }
    out.sort((a, b) => a.timeMs - b.timeMs);
    return out;
  }
}

module.exports = { HongguoAPI, ApiError, ORIGIN, UA, AID, extractRouterData };