// @ts-nocheck
'use strict';

/**
 * App 内容与创作者接口（主进程使用）。
 *
 * 数据源来自 vendor/hg/core/thl-sign.js 内嵌的官方便携签名器：
 *   - buildAccountRequest：创作者资料/作品/演职员、账号资料等
 *   - fetchAppDiscoveryRaw：App 书城分栏、搜索联想
 *
 * 这些接口只做只读查询；关注、账号收藏等写操作需要官方 App 登录态，
 * 未登录时由调用方给出提示，不伪造接口返回。
 */

const { portableApi } = require('../../vendor/hg/core/thl-sign');

function pickImageUrl(...urls) {
  const list = urls.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
  return list.find((u) => !/\.heic(\?|$)/i.test(u)) || list[0] || '';
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function cleanText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim();
}

function parseTagsFromCategorySchema(raw) {
  if (!raw) return [];
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(list)) return [];
    return list.map((x) => cleanText(x && x.name)).filter(Boolean).slice(0, 6);
  } catch (_) {
    return [];
  }
}

async function signedAccountFetch(action, payload = {}, { timeout = 15000 } = {}) {
  const req = await portableApi.buildAccountRequest(action, payload);
  let res;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const err = new Error('App 接口网络请求失败：' + ((e && e.message) || e));
    err.code = 'APP_NETWORK';
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`App 接口返回 HTTP ${res.status}`);
    err.code = `HTTP_${res.status}`;
    throw err;
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (_) {
    const err = new Error('App 接口返回了无法解析的数据');
    err.code = 'PARSE_ERROR';
    throw err;
  }
  const status = json && (json.status_code !== undefined ? json.status_code : json.code);
  if (status !== undefined && Number(status) !== 0) {
    const msg = cleanText(json.message || json.status_message || json.msg) || 'App 接口暂不可用';
    const err = new Error(msg);
    err.code = `APP_${status}`;
    if (Number(status) === 103006 || /未登录|not login/i.test(msg)) err.code = 'NOT_LOGGED_IN';
    throw err;
  }
  return json;
}

function normalizeCreator(raw, fallbackRole = '') {
  const base = (raw && raw.base_info) || raw || {};
  const relation = (raw && raw.user_relation) || {};
  const tag = (raw && raw.user_tag) || {};
  const subTitles = Array.isArray(tag.sub_title_list) ? tag.sub_title_list : [];
  const role = fallbackRole || (subTitles[0] && cleanText(subTitles[0].text)) || '创作者';
  const userId = String(base.user_id || raw.user_id || '');
  return {
    user_id: userId,
    name: cleanText(base.user_name) || '创作者',
    avatar: pickImageUrl(base.expand_user_avatar, base.user_avatar),
    description: cleanText(base.description),
    role,
    fans_num: relation.fans_num === undefined ? null : toNumber(relation.fans_num, 0),
    follow_user_num: relation.follow_user_num === undefined ? null : toNumber(relation.follow_user_num, 0),
    can_follow: relation.can_follow !== false,
    relation_type: toNumber(relation.relation_type, 0),
    is_blue_vip: !!tag.is_blue_vip,
    is_official: tag.is_official_cert === true || !!tag.is_blue_vip,
    creator_type: toNumber(tag.creator_type, 0),
  };
}

async function creatorList(seriesId) {
  const json = await signedAccountFetch('creatorList', { id: String(seriesId) });
  const data = (json && json.data) || {};
  const groups = [];
  const items = [];
  const seen = new Set();
  for (const group of data.main_creator_user_list || []) {
    if (!group) continue;
    const groupType = cleanText(group.group_type) || '主创';
    const list = [];
    for (const raw of group.ugc_user_infos || []) {
      const creator = normalizeCreator(raw, groupType);
      if (!creator.user_id || seen.has(creator.user_id)) continue;
      seen.add(creator.user_id);
      list.push(creator);
      items.push(creator);
    }
    if (list.length) groups.push({ role: groupType, items: list });
  }
  return { items, groups };
}

async function creatorProfile(userId) {
  const json = await signedAccountFetch('creatorProfile', { userId: String(userId) });
  const data = (json && json.data) || {};
  const raw = data.ugc_user;
  if (!raw) {
    const err = new Error('未找到该创作者');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const creator = normalizeCreator(raw);
  creator.bg_covers = Array.isArray(data.bg_covers) ? data.bg_covers.filter(Boolean) : [];
  creator.bg_color = cleanText(data.bg_color) || '';
  creator.identity_type = toNumber(data.identity_type, 0);
  creator.raw_tag = (raw.user_tag && raw.user_tag.sub_title_list) || [];
  return creator;
}

function normalizeWorkItem(entry) {
  const video = (entry && entry.video) || {};
  const common = video.common || {};
  const expand = video.expand || {};
  const stat = video.stat || {};
  const seriesId = String(video.video_id || common.video_id || '');
  if (!seriesId) return null;
  const subTitles = Array.isArray(expand.sub_title_list) ? expand.sub_title_list : [];
  const tags = subTitles
    .map((x) => cleanText(x && x.text))
    .filter((x) => x && !/^\d+\s*集$/.test(x))
    .slice(0, 5);
  const episodeCnt = toNumber(expand.episode_cnt, 0);
  const hot = toNumber(stat.hot, 0);
  return {
    series_id: seriesId,
    name: cleanText(common.title) || '未命名短剧',
    cover: pickImageUrl(common.cover),
    intro: cleanText(common.intro),
    tags,
    episode_cnt: episodeCnt,
    right_text: episodeCnt > 0 ? `全${episodeCnt}集` : '',
    heat_text: hot > 0 ? `${hot} 热度` : '',
    play_cnt: toNumber(stat.play_cnt, 0),
    followed_cnt: toNumber(stat.followed_cnt, 0),
  };
}

async function creatorWorks(userId, options = {}) {
  const payload = {
    userId: String(userId),
    count: Math.max(1, Math.min(50, toNumber(options.count, 20) || 20)),
    offset: Math.max(0, toNumber(options.offset, 0)),
  };
  if (options.cursor) payload.cursor = String(options.cursor);
  const json = await signedAccountFetch('creatorWorks', payload);
  const data = (json && json.data) || {};
  const info = data.common_list_info || {};
  const items = (data.data_list || []).map(normalizeWorkItem).filter(Boolean);
  return {
    items,
    has_more: info.has_more === true,
    next_cursor: typeof info.cursor === 'string' ? info.cursor : JSON.stringify(info.cursor || ''),
    total: toNumber(data.hightlight && data.hightlight.total, items.length),
  };
}

function normalizeDiscoveryVideo(video, sectionName) {
  if (!video || typeof video !== 'object') return null;
  const seriesId = String(video.series_id || video.book_id || '');
  if (!seriesId) return null;
  const tags = parseTagsFromCategorySchema(video.category_schema);
  const episodeCnt = toNumber(video.episode_cnt, 0);
  const score = cleanText(video.score);
  const recText = cleanText(video.rec_text);
  const playCnt = toNumber(video.play_cnt, 0);
  return {
    series_id: seriesId,
    name: cleanText(video.title) || '未命名短剧',
    cover: pickImageUrl(video.cover),
    intro: cleanText(video.video_desc),
    tags,
    episode_cnt: episodeCnt,
    right_text: episodeCnt > 0 ? `全${episodeCnt}集` : '',
    heat_text: recText,
    score_text: score ? `${score} 分` : '',
    play_cnt: playCnt,
    copyright: cleanText(video.copyright),
    module: sectionName || '',
    content_type: toNumber(video.content_type, 0),
    vertical: video.vertical === true,
  };
}

function collectDiscoveryCells(node, sectionName, out) {
  if (!node || typeof node !== 'object') return;
  const name = cleanText(node.cell_name) || sectionName || '';
  if (Array.isArray(node.video_data)) {
    for (const video of node.video_data) {
      const item = normalizeDiscoveryVideo(video, name);
      if (item) out.push(item);
    }
  }
  if (Array.isArray(node.cell_data)) {
    for (const child of node.cell_data) collectDiscoveryCells(child, name, out);
  }
}

async function discoverBookmall(tabType = '8') {
  const json = await portableApi.fetchAppDiscoveryRaw('/reading/bookapi/bookmall/tab/v', {
    aid: '8662',
    tab_type: String(tabType),
  });
  const data = (json && json.data) || {};
  const tabList = Array.isArray(data.tab_item) ? data.tab_item : [];
  const active = tabList.find((t) => t && String(t.tab_type) === String(tabType) && Array.isArray(t.cell_data));
  if (!active) {
    const err = new Error('App 书城分栏暂不可用');
    err.code = 'DISCOVERY_EMPTY';
    throw err;
  }
  const all = [];
  for (const cell of active.cell_data || []) collectDiscoveryCells(cell, '', all);
  const seen = new Set();
  const items = [];
  for (const item of all) {
    if (seen.has(item.series_id)) continue;
    seen.add(item.series_id);
    items.push(item);
  }
  return {
    tab_type: String(active.tab_type),
    title: cleanText(active.title) || 'App 找剧',
    items,
  };
}

async function appSuggest(query) {
  const q = cleanText(query);
  if (!q) return [];
  const json = await portableApi.fetchAppDiscoveryRaw('/reading/bookapi/search/suggest/v', { query: q });
  const data = (json && json.data) || {};
  const out = [];
  const seen = new Set();
  const add = (word) => {
    const text = cleanText(word).slice(0, 60);
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push(text);
  };
  for (const item of data.query_result_v2 || []) {
    add(item && (item.name || item.keyword));
    if (out.length >= 8) break;
  }
  if (out.length < 8) {
    for (const word of data.query_result || []) {
      add(word);
      if (out.length >= 8) break;
    }
  }
  return out;
}


/**
 * 拉取 App 弹幕，按 30 秒窗口分页合并。
 * 官网网页 /api/pc/danmaku 返回条数有限，这里作为补充源。
 */
async function fetchAppDanmaku(seriesId, itemId, durationSec) {
  const sid = String(seriesId || '');
  const vid = String(itemId || '');
  if (!/^\d{10,30}$/.test(sid) || !/^\d{10,30}$/.test(vid)) return [];
  const totalMs = Math.max(1000, Math.min(86400000, Math.round((Number(durationSec) || 60) * 1000)));
  const episodeId = `hongguo:${sid}:${vid}`;
  const starts = [];
  for (let t = 0; t < totalMs && starts.length < 12; t += 30000) starts.push(t);
  const out = [];
  const seen = new Set();
  let cursor = 0;
  const worker = async () => {
    while (cursor < starts.length) {
      const start = starts[cursor++];
      try {
        const page = await portableApi.fetchAppDanmakuPage(episodeId, start, totalMs);
        for (const it of (page && page.items) || []) {
          const key = it.id || `${it.timeMs}:${it.text}`;
          if (!it.text || seen.has(key)) continue;
          seen.add(key);
          out.push({ id: it.id || key, content: String(it.text).slice(0, 80), timeMs: Number(it.timeMs) || 0, color: it.color || '' });
        }
      } catch (_) {}
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

module.exports = {
  creatorList,
  creatorProfile,
  creatorWorks,
  discoverBookmall,
  appSuggest,
  fetchAppDanmaku,
  // 调试/测试用
  portableApi,
};