// @ts-nocheck
/* 红果短剧桌面版 - 渲染进程主逻辑（自绘 UI + 路由 + 播放器控制） */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const ICON = (name) => (window.ICONS && window.ICONS[name]) || '';

  // 纯函数工具已抽到 util.ts（window.HGUtil），这里解构保持调用点不变
  const {
    esc,
    fmtTime,
    fmtSize,
    fmtSiteTime,
    fmtCount,
    dateKeyLocal,
    fmtWatchDuration,
    watchStatsSummary,
    friendlyPlayError,
  } = window.HGUtil || {};
  // 封面/卡片等通用 UI 片段已抽到 ui.ts（window.HGUI）
  const { imgUrl, coverTag, tagsHTML, seriesCard } = window.HGUI || {};

  function resolveTheme(themeOverride) {
    const t = themeOverride || state.themePreview || (state.settings && state.settings.theme) || 'dark';
    if (t === 'system') {
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'warm';
      } catch (_) {
        return 'dark';
      }
    }
    return ['dark', 'warm', 'card'].includes(t) ? t : 'dark';
  }

  function applyTheme(themeOverride) {
    const resolved = resolveTheme(themeOverride);
    document.body.dataset.theme = resolved;
    document.body.dataset.themeSetting = themeOverride || state.themePreview || (state.settings && state.settings.theme) || 'dark';
  }

  function clearThemePreview() {
    if (!state.themePreview) return;
    state.themePreview = null;
    applyTheme();
  }

  async function flushWatchStats() {
    if (!state.pendingWatchSec || state.pendingWatchSec < 0.5) return;
    const sec = Math.min(120, state.pendingWatchSec);
    state.pendingWatchSec = 0;
    try {
      state.stats = await window.hongguo.stats.add(sec);
    } catch (_) {}
  }

  // 用 getter 延迟取 state：此时 state 还没完成初始化
  if (window.HGUI && typeof window.HGUI.init === 'function') {
    window.HGUI.init({
      get state() {
        return state;
      },
      icon: ICON,
    });
  }

  const BOARDS = [
    { key: 'hot-drama', label: '热播榜' },
    { key: 'hot-real-drama', label: '真人热播' },
    { key: 'hot-comic-drama', label: '漫剧热播' },
    { key: 'hot-ai-drama', label: 'AI 剧热播' },
    { key: 'new-drama', label: '新剧榜' },
    { key: 'must-watch-drama', label: '必看榜' },
    { key: 'hot-search-drama', label: '热搜榜' },
  ];

  const CHANNELS = [
    { key: 'real-drama', label: '真人剧' },
    { key: 'comic-drama', label: '漫剧' },
    { key: 'ai-drama', label: 'AI 剧' },
    { key: 'comic', label: '漫画' },
  ];

  const HOT_WORDS = ['穿越', '重生', '逆袭', '霸总', '甜宠', '复仇', '年代', '古装', '悬疑', '家庭', '民国', '脑洞'];

  const PAGE_TITLES = {
    shorts: '沉浸刷剧',
    home: '首页推荐',
    watch: '多人影院',
    discover: 'App 发现',
    search: '搜索短剧',
    rank: '热播榜',
    category: '分类浏览',
    detail: '剧集详情',
    player: '正在播放',
    history: '观看记录',
    favorites: '我的片单',
    downloads: '下载管理',
    creator: '创作者主页',
    me: '我的主页',
    settings: '设置',
  };

  const EP_PAGE_SIZE = 30;

  function episodeRangeLabel(start, total) {
    const end = Math.min(total, start + EP_PAGE_SIZE);
    return `${start + 1}-${end}`;
  }

  function clampEpisodeRange(start, total) {
    if (total <= EP_PAGE_SIZE) return 0;
    const maxStart = Math.floor((total - 1) / EP_PAGE_SIZE) * EP_PAGE_SIZE;
    const n = Math.floor((Number(start) || 0) / EP_PAGE_SIZE) * EP_PAGE_SIZE;
    return Math.max(0, Math.min(maxStart, n));
  }

  function rangeTabsHTML(total, activeStart, action) {
    if (total <= EP_PAGE_SIZE) return '';
    const tabs = [];
    for (let start = 0; start < total; start += EP_PAGE_SIZE) {
      tabs.push(`<button class="range-tab ${start === activeStart ? 'active' : ''}" data-action="${action}" data-start="${start}">${episodeRangeLabel(start, total)}</button>`);
    }
    return `<div class="range-tabs">${tabs.join('')}</div>`;
  }

  function newAccountSlot() {
    return {
      items: [],
      loaded: false,
      loading: false,
      error: '',
      moreError: '',
      code: '',
      hasMore: false,
      nextOffset: 0,
      unavailable: 0,
      token: 0,
    };
  }

  function isLoggedIn() {
    const p = state.profile;
    return !!(p && (p.nickname || p.userId));
  }

  function applyCloudStatus(st) {
    const next = st && typeof st === 'object' ? st : {};
    state.cloud = {
      ...state.cloud,
      signedIn: !!next.signedIn,
      syncEnabled: !!next.syncEnabled,
      progress: next.progress ? { ...state.cloud.progress, ...next.progress } : state.cloud.progress,
      error: next.error || '',
      busy: false,
    };
    if (state.page === 'me') renderMe();
  }

  async function refreshCloudStatus() {
    if (!isLoggedIn()) {
      applyCloudStatus({ signedIn: false, syncEnabled: false });
      return state.cloud;
    }
    try {
      const st = await window.hongguo.cloud.status();
      applyCloudStatus(st);
      return state.cloud;
    } catch (e) {
      state.cloud = { ...state.cloud, signedIn: false, error: (e && e.message) || '云端会话不可用', busy: false };
      return state.cloud;
    }
  }

  function firstVideoIdFor(sid) {
    const detail = state.currentDetail && String(state.currentDetail.series && state.currentDetail.series.series_id) === String(sid)
      ? state.currentDetail : null;
    const eps = (detail && detail.episodes) || [];
    return eps[0] && eps[0].item_id ? String(eps[0].item_id) : '';
  }

  async function syncCloudWrite(label, task) {
    if (!isLoggedIn()) return null;
    try {
      const res = await task();
      if (res && res.needLogin) {
        state.cloud.signedIn = false;
        showToast(`已保存到本机，云端${label}需要重新登录账号`, 'info');
        return res;
      }
      if (res && res.success === false && res.error) {
        showToast(`已保存到本机，云端${label}未确认：${res.error}`, 'info');
      }
      return res;
    } catch (e) {
      showToast(`已保存到本机，云端${label}失败：${(e && e.message) || '请稍后重试'}`, 'info');
      return null;
    }
  }

  const state = {
    page: '',
    params: {},
    stack: [],
    viewToken: 0,
    settings: {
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
      downloadLimitKB: 0,
      skipIntroSec: 0,
      skipOutroSec: 0,
      perSeriesMemory: true,
      mediaKeys: true,
    },
    update: {
      phase: 'idle',
      currentVersion: '',
      latestVersion: '',
      notes: '',
      progress: 0,
      downloaded: 0,
      total: 0,
      speed: 0,
      mirror: '',
      error: '',
      plan: null,
      canApply: false,
      auto: false,
    },
    settingsSection: 'playback',
    settingsDraft: null,
    settingsFeedbackTab: 'feedback',
    themePreview: null,
    site: { deviceId: '', deviceInfo: null, unread: 0, items: [], feedbacks: [], loading: false, error: '' },
    follow: { notices: [], unread: 0, lastCheckAt: 0 },
    agreement: { version: 0, title: '', content: '', updated_at: '', acceptedVersion: 0, accepted: false, acceptedAt: '', source: '' },
    agreementModal: null as any,
    updateDialogVersion: '',
    updateDismissedVersion: '',
    siteDetail: null as any,
    appInfo: { version: '1.0.0', dataDir: '', platform: '' },
    history: [],
    favorites: [],
    likes: [],
    follows: [],
    personalized: null,
    personalizedLoading: false,
    accountSyncAt: 0,
    accountSyncOffline: false,
    favoritesTab: 'local',
    historyTab: 'local',
    accountLib: {
      favorites: newAccountSlot(),
      likes: newAccountSlot(),
      history: newAccountSlot(),
    },
    stats: { days: {}, total: 0 },
    downloads: [],
    profile: null,
    cloud: {
      signedIn: false,
      syncEnabled: false,
      progress: { pending: 0, uploading: false, lastUpload: null },
      error: '',
      busy: false,
    },
    homeChannel: 'recommend',
    homeCatPage: 1,
    homeCatCache: new Map(),
    detailRangeStart: 0,
    pendingWatchSec: 0,
    lastWatchTick: 0,
    authBusy: false,
    loginModal: null,
    feed: null,
    feedEntries: new Map(),
    homeFeedLoading: false,
    cache: { detail: new Map(), episodes: new Map(), rank: new Map(), category: new Map(), search: new Map() },
    detailPrewarmTried: new Set(),
    searchTotalPages: 1,
    suggestItems: [],
    suggestIndex: -1,
    suggestToken: 0,
    rankBoard: 'hot-drama',
    rankPage: 1,
    catRoute: 'real-drama',
    catSub: '',
    catPage: 1,
    currentDetail: null,
    watch: {
      room: null as any,
      roomId: 0,
      series: null as any,
      role: '',
      token: '',
      memberId: 0,
      memberName: '',
      code: '',
      password: '',
      inviteUrl: '',
      inviteToken: '',
      members: [] as any[],
      messages: [] as any[],
      lastMessageId: 0,
      pollTimer: null as any,
      hostTimer: null as any,
      pollBusy: false,
      chatSending: false,
      notice: '',
      tab: 'create',
      inPlayer: false,
      pendingSideRoom: false,
      error: '',
      connError: '',
      hostPushTimer: null as any,
      hostPushBusy: false,
      hostPushPending: false,
      hostLastPush: 0,
      hostAssets: { pushed: new Map<string, { at: number; ok: boolean }>(), inflight: new Set<string>(), h264: new Set<string>(), h264Current: new Map<string, number>(), codec: new Map<string, string>(), lastScan: 0 },
      guest: { lastSeq: 0, lastPlaying: null as any, lastIndex: -1, lastApplyAt: 0, pendingSeek: 0, applying: false },
      rtc: { peers: new Map(), captureStream: null as any, needsBroadcast: false, supported: !!(window as any).RTCPeerConnection, lastError: '', lastErrorAt: 0 },
      create: {
        query: '', searchLoading: false, searchItems: [] as any[], picks: [] as any[], picksLoading: false, picksLoaded: false,
        selected: null as any, selectedBase: null as any, episodes: [] as any[], epIndex: 0, episodesLoading: false,
        hostName: '', title: '', noPassword: true, password: '', maxMembers: 6, rosterText: '', creating: false, error: '',
      },
      join: { input: '', loading: false, info: null as any, password: '', name: '', error: '', joining: false, lookupCode: '', lookupInvite: '' },
      records: [] as any[],
      localRecords: [] as any[],
      recordsLoading: false,
      restoreBusy: false,
    },
    player: null,
    msePlayer: null,
    danmakuLayer: null,
    playerTimer: null,
    loadingDrag: false,
    modalConfirm: null,
    modalText: null,
    modalFavSid: '',
    favView: { folder: 'all', query: '', sort: 'recent' },
    seriesPrefCache: {},
    miniWindow: false,
    mobileUrl: '',
    storageUsage: null,
    shorts: null,
    creator: null,
    discoverTab: '8',
    discoverCache: new Map(),
    detailCastCache: new Map(),
  };

  const els = {};

  /* ---------------- 通用 UI ---------------- */

  function injectIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
      el.innerHTML = ICON(el.dataset.icon);
    });
  }

  function setView(html) {
    const view = els.view;
    view.classList.remove('hidden');
    els.playerView.classList.add('hidden');
    if (els.shortsView) els.shortsView.classList.add('hidden');
    view.innerHTML = html;
    injectIcons(view);
    view.scrollTop = 0;
  }

  function renderLoadingBlock(text = '正在加载…') {
    return `<div class="loading-block"><span class="spinner"></span><span>${esc(text)}</span></div>`;
  }

  function skeletonPage(text = '正在加载…') {
    const cards = Array.from({ length: 10 })
      .map(() => '<div class="skeleton-card"><div class="sk-cover"></div><div class="sk-line"></div><div class="sk-line short"></div></div>')
      .join('');
    return `<div class="page-wrap">
      <div class="sk-head"><div class="sk-line title"></div><div class="sk-line short"></div></div>
      <div class="sk-hero"></div>
      <div class="card-grid">${cards}</div>
      <div class="loading-tip"><span class="spinner small"></span>${esc(text)}</div>
    </div>`;
  }

  function renderError(message) {
    setView(`<div class="error-state">
      <div class="err-ico">${ICON('alert')}</div>
      <div class="err-title">加载失败</div>
      <div class="err-msg">${esc(message || '未知错误')}</div>
      <button class="btn primary" data-action="retry">${ICON('refresh')}<span>重试</span></button>
    </div>`);
  }

  function emptyState(icon, title, desc, actionLabel, action) {
    return `<div class="empty-state">
      <div class="empty-ico">${ICON(icon)}</div>
      <div class="empty-title">${esc(title)}</div>
      <div class="empty-desc">${esc(desc)}</div>
      ${actionLabel ? `<button class="btn primary" data-action="${esc(action)}">${esc(actionLabel)}</button>` : ''}
    </div>`;
  }

  function showToast(message, type = 'info') {
    const root = $('#toast-root');
    const life = type === 'error' ? 4200 : 3000;
    const dedupeMessage = String(message).replace(/\d+\s*秒/g, 'N秒');
    const key = `${type}:${dedupeMessage}`;
    const existing = Array.from(root.children).find((n) => n.dataset.toastKey === key);
    if (existing) {
      clearTimeout(existing._hideTimer);
      clearTimeout(existing._removeTimer);
      existing.classList.add('show');
      existing._hideTimer = setTimeout(() => {
        existing.classList.remove('show');
        existing._removeTimer = setTimeout(() => existing.remove(), 260);
      }, life);
      return;
    }
    while (root.children.length >= 3) root.firstElementChild.remove();
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.dataset.toastKey = key;
    const ico = type === 'error' ? ICON('alert') : type === 'success' ? ICON('check') : ICON('info');
    node.innerHTML = `<span class="toast-ico">${ico}</span><span class="toast-msg">${esc(message)}</span>`;
    root.appendChild(node);
    requestAnimationFrame(() => node.classList.add('show'));
    node._hideTimer = setTimeout(() => {
      node.classList.remove('show');
      node._removeTimer = setTimeout(() => node.remove(), 260);
    }, life);
  }

  async function copyText(text) {
    const value = String(text || '');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function diagnosticSummaryText() {
    const u = state.update || {};
    const ag = state.agreement || {};
    const updateLine = `${u.phase || 'idle'}${u.latestVersion ? `（最新 v${u.latestVersion}）` : ''}${u.error ? ` - ${u.error}` : ''}`;
    return [
      '红果短剧桌面版诊断摘要',
      `客户端版本: v${state.appInfo.version || '未知'}`,
      `运行平台: ${state.appInfo.platform || 'unknown'}`,
      `设备 ID: ${(state.site && state.site.deviceId) || '未注册'}`,
      `数据目录: ${state.appInfo.dataDir || '未知'}`,
      `更新状态: ${updateLine}`,
      `用户协议: ${ag.version ? `v${ag.version} ${ag.accepted ? '已同意' : '待重新同意'}` : '尚未获取'}`,
    ].join('\n');
  }

  async function getSeriesData(seriesId, force = false) {
    if (!force && state.cache.detail.has(seriesId) && state.cache.episodes.has(seriesId)) {
      return { detail: state.cache.detail.get(seriesId), episodes: state.cache.episodes.get(seriesId) };
    }
    const [detail, episodes] = await Promise.all([
      window.hongguo.api.getDetail(seriesId),
      window.hongguo.api.getEpisodes(seriesId, force ? { force: true } : {}),
    ]);
    if (!episodes.items || !episodes.items.length) {
      const fallback = buildFallbackEpisodes(detail.series);
      if (fallback.length) {
        episodes.items = fallback;
        episodes.firstVid = episodes.firstVid || fallback[0].item_id;
        episodes.fallback = true;
      }
    }
    if (episodes.source === 'app' && episodes.items && episodes.items.length) {
      const wasLimited = Number(detail.series.accessible) > 0 && Number(detail.series.accessible) < episodes.items.length;
      detail.series.accessible = episodes.items.length;
      if (episodes.episode_cnt && episodes.episode_cnt > Number(detail.series.episode_cnt || 0)) {
        detail.series.episode_cnt = episodes.episode_cnt;
      }
      if (wasLimited) detail.series.right_text = `全${detail.series.episode_cnt || episodes.items.length}集`;
    }
    const episodeItems = episodes.items || [];
    const episodesComplete = episodeItems.length > 0 && episodeItems.every((e) => e && e.item_id);
    state.cache.detail.set(seriesId, detail);
    // 不缓存缺 item_id 的网页试看占位集，避免一次 App 接口限流把整个会话锁死在“前 5 集”
    if (episodes.source === 'app' || episodesComplete) state.cache.episodes.set(seriesId, episodes);
    else state.cache.episodes.delete(seriesId);
    return { detail, episodes };
  }

  // 部分新剧（2026 备案、SSR 未启用 episodeSummaries）官网只返回试看 vid_list 与总集数，
  // 这里用详情里的 vid_list 生成选集占位：有 vid 的前几集可播放，其余显示为受限集。
  function buildFallbackEpisodes(series) {
    const vids = Array.isArray(series && series.vid_list) ? series.vid_list.filter(Boolean) : [];
    const total = Math.max(Number(series && series.episode_cnt) || 0, vids.length);
    if (!vids.length || total <= 0) return [];
    const accRaw = Number(series && series.accessible) || 0;
    const playable = accRaw > 0 ? Math.min(accRaw, vids.length) : vids.length;
    const items = [];
    for (let i = 0; i < total; i++) {
      items.push({
        index: i + 1,
        episode_no: i + 1,
        item_id: i < playable ? String(vids[i]) : '',
        summary: '',
        cover: '',
        duration: 0,
      });
    }
    return items;
  }

  function freeCountFor(series, episodes) {
    if (!episodes || !episodes.length) return 0;
    if (episodes.every((e) => e && e.item_id)) return episodes.length;
    const acc = Number(series && series.accessible) || 0;
    let limit = acc > 0 ? Math.min(acc, episodes.length) : episodes.length;
    // 如果选集尾部存在缺少 item_id 的占位集，可播放范围不能超过连续有 item_id 的前缀
    let prefix = 0;
    while (prefix < episodes.length && episodes[prefix].item_id) prefix++;
    if (prefix < episodes.length) limit = Math.min(limit, prefix);
    return Math.max(0, limit);
  }

  function showRestrictedToast(epNo, freeCount, temporary = false) {
    if (temporary) showToast(`第 ${epNo} 集暂未获取到完整分集，点击“重新获取完整分集”重试`, 'info');
    else if (freeCount > 0) showToast(`第 ${epNo} 集为受限内容，官网网页端当前仅开放前 ${freeCount} 集`, 'info');
    else showToast('该剧当前暂无可播放的分集', 'info');
  }

  /* ---------------- 导航 ---------------- */

  function updateChrome() {
    const title = PAGE_TITLES[state.page] || '红果短剧';
    els.titlebarName.textContent = state.page === 'player' ? '红果短剧 · 正在播放' : `红果短剧 · ${title}`;
    const navKey = state.page === 'detail' ? '' : state.page;
    $$('.nav-item[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === navKey));
    const watchNav = $('.nav-item[data-nav="watch"]');
    if (watchNav) watchNav.classList.toggle('has-room', !!(state.watch && state.watch.room));
  }

  function navigate(name, params = {}, { push = true } = {}) {
    if (state.page === 'settings' && name !== 'settings') clearThemePreview();
    if (state.page === 'player' && name !== 'player') leavePlayer();
    if (state.page === 'shorts' && name !== 'shorts') leaveShorts();
    if (push && state.page && state.page !== name) {
      state.stack.push({ name: state.page, params: { ...state.params } });
    }
    state.page = name;
    state.params = params || {};
    updateChrome();
    renderPage();
  }

  function navigateRoot(name) {
    if (state.page === 'settings' && name !== 'settings') clearThemePreview();
    if (state.page === 'player') leavePlayer();
    if (state.page === 'shorts' && name !== 'shorts') leaveShorts();
    state.stack = [];
    state.page = name;
    state.params = {};
    updateChrome();
    renderPage();
  }

  function goBack() {
    const prev = state.stack.pop();
    if (state.page === 'settings') clearThemePreview();
    if (state.page === 'player') leavePlayer();
    if (state.page === 'shorts' && (!prev || prev.name !== 'shorts')) leaveShorts();
    if (prev) {
      state.page = prev.name;
      state.params = prev.params || {};
      updateChrome();
      renderPage();
    } else {
      navigateRoot('home');
    }
  }

  function renderPage() {
    const page = state.page;
    if (page === 'shorts') return enterShorts();
    if (page === 'home') return renderHome();
    if (page === 'watch') return renderWatchPage();
    if (page === 'discover') return renderDiscover();
    if (page === 'search') return renderSearch();
    if (page === 'rank') return renderRank();
    if (page === 'category') return renderCategory();
    if (page === 'detail') return renderDetail(state.params.seriesId, state.params);
    if (page === 'creator') return renderCreator(state.params.userId, state.params);
    if (page === 'history') return renderHistory();
    if (page === 'favorites') return renderFavorites();
    if (page === 'downloads') return renderDownloads();
    if (page === 'me') return renderMe();
    if (page === 'settings') return renderSettings();
    if (page === 'player') return enterPlayer();
    return renderHome();
  }

  /* ---------------- 首页 ---------------- */

  const HOME_TABS = [
    { key: 'recommend', label: '推荐' },
    { key: 'real-drama', label: '真人剧' },
    { key: 'comic-drama', label: '漫剧' },
  ];

  function homeTabsHTML(active) {
    return `<div class="pill-tabs home-tabs">${HOME_TABS.map(
      (t) => `<button class="pill ${t.key === active ? 'active' : ''}" data-action="home-channel" data-channel="${t.key}">${t.label}</button>`
    ).join('')}</div>`;
  }

  async function renderHome(force = false) {
    const token = ++state.viewToken;
    const channel = state.homeChannel || 'recommend';
    if (channel === 'recommend') {
      if (state.feed && !force) {
        renderHomeContent();
        return;
      }
      setView(skeletonPage(force ? '正在为你换一批…' : '正在加载推荐…'));
      try {
        const feed = await window.hongguo.api.getFeed(10);
        if (token !== state.viewToken || state.page !== 'home' || state.homeChannel !== 'recommend') return;
        state.feed = feed;
        for (const it of feed.items) state.feedEntries.set(it.series_id, it);
        renderHomeContent();
      } catch (e) {
        if (token !== state.viewToken || state.page !== 'home') return;
        renderError(e.message || '推荐加载失败');
      }
      return;
    }
    const page = state.homeCatPage || 1;
    const key = `${channel}:${page}`;
    if (!force && state.homeCatCache.has(key)) {
      renderHomeChannelContent(state.homeCatCache.get(key), channel, page);
      return;
    }
    setView(`<div class="page-wrap home-page">
      <div class="page-head"><div><h1 class="page-title">${channel === 'real-drama' ? '真人剧' : '漫剧'}</h1><p class="page-sub">按剧种浏览，点击即可选集播放</p></div></div>
      ${homeTabsHTML(channel)}
      ${renderLoadingBlock('正在加载剧集…')}
    </div>`);
    try {
      const data = await window.hongguo.api.getCategory(channel, page);
      if (token !== state.viewToken || state.page !== 'home') return;
      state.homeCatCache.set(key, data);
      renderHomeChannelContent(data, channel, page);
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'home') return;
      renderError(e.message || '加载失败');
    }
  }

  function renderHomeChannelContent(data, channel, page) {
    const items = (data && data.items) || [];
    const totalPages = Math.max(1, Number(data && data.totalPages) || 1);
    if (!items.length) {
      setView(`<div class="page-wrap home-page">
        <div class="page-head"><div><h1 class="page-title">${channel === 'real-drama' ? '真人剧' : '漫剧'}</h1><p class="page-sub">按剧种浏览，点击即可选集播放</p></div></div>
        ${homeTabsHTML(channel)}
        ${emptyState('film', '这个频道暂时没有内容', '试试切换其他频道或稍后刷新', '重新加载', 'retry')}
      </div>`);
      return;
    }
    const pagination = totalPages > 1
      ? `<div class="pager-row">
          <button class="btn small ghost" data-action="home-cat-prev" ${page <= 1 ? 'disabled' : ''}>${ICON('prev')}<span>上一页</span></button>
          <span class="pager-text">第 ${page} / ${totalPages} 页</span>
          <button class="btn small ghost" data-action="home-cat-next" ${page >= totalPages ? 'disabled' : ''}><span>下一页</span>${ICON('next')}</button>
        </div>`
      : '';
    setView(`<div class="page-wrap home-page">
      <div class="page-head"><div><h1 class="page-title">${channel === 'real-drama' ? '真人剧' : '漫剧'}</h1><p class="page-sub">按剧种浏览，点击即可选集播放</p></div></div>
      ${homeTabsHTML(channel)}
      <section class="section">
        <div class="section-head"><h2>${channel === 'real-drama' ? '真人剧' : '漫剧'}精选</h2><span class="section-sub">共 ${data.total || items.length} 部</span></div>
        <div class="card-grid">${items.map(seriesCard).join('')}</div>
      </section>
      ${pagination}
    </div>`);
  }

  async function loadPersonalized(force = false) {
    if (state.personalizedLoading) return;
    if (!force && state.personalized) return;
    state.personalizedLoading = true;
    try {
      const data = await window.hongguo.api.getPersonalized();
      state.personalized = data && typeof data === 'object' ? data : { items: [], basis: '' };
    } catch (e) {
      state.personalized = { items: [], basis: '个性化推荐暂时不可用，稍后再试' };
    } finally {
      state.personalizedLoading = false;
    }
    if (state.page === 'home' && state.homeChannel === 'recommend') renderHomeContent();
  }

  function renderHomeContent() {
    const feed = state.feed;
    if (!feed || !feed.items.length) {
      setView(emptyState('film', '暂时没有推荐内容', '稍后再试一次吧', '重新加载', 'retry'));
      return;
    }
    const hero = feed.items[0];
    const rest = feed.items.slice(1);
    const history = combinedHistoryEntries(8).filter((h) => h.series_cover).slice(0, 4);
    if (isLoggedIn()) {
      const hs = state.accountLib.history;
      if (!hs.loaded && !hs.loading && !hs.error) setTimeout(() => loadAccountLibrary('history'), 0);
    }
    const continueHTML = history.length
      ? `<section class="section">
          <div class="section-head"><h2>继续观看</h2><span class="section-sub">接着上次的进度</span></div>
          <div class="continue-row">${history
            .map((h) => {
              const pct = h.duration > 0 ? Math.min(100, (h.progress / h.duration) * 100) : 0;
              const epNo = Math.max(1, Number(h.item_index) || 1);
              return `<div class="continue-card" data-action="resume-latest" data-series-id="${esc(h.series_id)}" title="继续第 ${epNo} 集">
                <div class="cc-cover">${coverTag(h.series_cover, 'cc-img')}<span class="cc-ep">第 ${epNo} 集</span></div>
                <div class="cc-info">
                  <div class="cc-title">${esc(h.series_name)}</div>
                  <div class="cc-sub">看到 ${fmtTime(h.progress)}${h.duration ? ` / ${fmtTime(h.duration)}` : ''}</div>
                  <div class="cc-bar"><div class="cc-bar-in" style="width:${pct.toFixed(1)}%"></div></div>
                </div>
                <div class="cc-play">${ICON('play')}</div>
              </div>`;
            })
            .join('')}</div>
        </section>`
      : '';

    const hasSeed = state.favorites.length + state.likes.length + state.history.length + state.follows.length > 0;
    if (hasSeed && !state.personalized && !state.personalizedLoading) setTimeout(() => loadPersonalized(false), 40);
    const personalized = state.personalized;
    const personalizedHTML = personalized && personalized.items && personalized.items.length
      ? `<section class="section home-personalized">
          <div class="section-head"><h2>根据你的收藏与观看推荐</h2><span class="section-sub">${esc(personalized.basis || '为你挑选的同题材短剧')}</span></div>
          <div class="card-grid library-grid">${personalized.items.slice(0, 12).map(seriesCard).join('')}</div>
        </section>`
      : personalized && hasSeed && personalized.basis
        ? `<section class="section home-personalized"><div class="section-head"><h2>根据你的收藏与观看推荐</h2><span class="section-sub">${esc(personalized.basis)}</span></div></section>`
        : '';

    const heroHTML = `<div class="hero">
      ${coverTag(hero.cover, 'hero-bg')}
      <div class="hero-shade"></div>
      <div class="hero-inner">
        <div class="hero-info">
          <div class="hero-kicker"><span class="k-dot"></span>今日热推</div>
          <h1 class="hero-title">${esc(hero.name)}</h1>
          <div class="hero-tags">
            ${hero.right_text ? `<span class="chip strong">${esc(hero.right_text)}</span>` : ''}
            ${tagsHTML(hero.tags, 4)}
          </div>
          <p class="hero-intro">${esc(hero.intro || '')}</p>
          <div class="hero-actions">
            <button class="btn primary lg" data-action="hero-play" data-series-id="${esc(hero.series_id)}">${ICON('play')}<span>立即播放</span></button>
            <button class="btn ghost lg" data-action="open-detail" data-series-id="${esc(hero.series_id)}">${ICON('info')}<span>查看详情</span></button>
          </div>
        </div>
        <div class="hero-poster" data-action="open-detail" data-series-id="${esc(hero.series_id)}">${coverTag(hero.cover, 'hero-poster-img')}</div>
      </div>
    </div>`;

    setView(`<div class="page-wrap home-page">
      <div class="page-head">
        <div>
          <h1 class="page-title">首页推荐</h1>
          <p class="page-sub">实时推荐，发现下一部好看的短剧</p>
        </div>
        <button class="btn ghost" id="btn-refresh-feed" data-action="refresh-feed">${ICON('refresh')}<span>换一批</span></button>
      </div>
      ${homeTabsHTML('recommend')}
      ${heroHTML}
      ${continueHTML}
      ${personalizedHTML}
      <section class="section home-feed-section">
        <div class="section-head"><h2>为你推荐</h2><span class="section-sub" id="home-feed-count">已加载 ${feed.items.length} 部</span></div>
        <div class="card-grid library-grid" id="home-rec-grid">${rest.map(seriesCard).join('')}</div>
        <div class="auto-load-tip" id="home-feed-foot">${
          feed.hasMore === false
            ? '<span>本组推荐已加载完，可点右上角换一批</span>'
            : `<span class="spinner small"></span><span>${state.homeFeedLoading ? '正在加载更多…' : '继续下滑自动加载'}</span>`
        }</div>
      </section>
    </div>`);
    setTimeout(scheduleAutoLoadCheck, 60);
  }

  async function loadMoreHomeFeed() {
    const feed = state.feed;
    if (!feed || state.homeFeedLoading || feed.hasMore === false) return false;
    state.homeFeedLoading = true;
    let ok = false;
    const foot = $('#home-feed-foot');
    if (foot) foot.innerHTML = '<span class="spinner small"></span><span>正在加载更多…</span>';
    try {
      const cursor = feed.sessionId && feed.requestId ? { sessionId: feed.sessionId, requestId: feed.requestId } : {};
      const data = await window.hongguo.api.getFeed(10, cursor);
      if (state.page !== 'home' || state.homeChannel !== 'recommend' || state.feed !== feed) return false;
      const seen = new Set(feed.items.map((x) => String(x.series_id)));
      const additions = [];
      for (const it of data.items || []) {
        const sid = String((it && it.series_id) || '');
        if (!sid || seen.has(sid)) continue;
        seen.add(sid);
        additions.push(it);
        state.feedEntries.set(sid, it);
      }
      feed.items.push(...additions);
      feed.sessionId = data.sessionId || feed.sessionId || '';
      feed.requestId = data.requestId || feed.requestId || '';
      feed.hasMore = data.hasMore !== false;
      const grid = $('#home-rec-grid');
      if (grid && additions.length) {
        const holder = document.createElement('div');
        holder.innerHTML = additions.map((it) => seriesCard(it)).join('');
        const frag = document.createDocumentFragment();
        while (holder.firstElementChild) frag.appendChild(holder.firstElementChild);
        grid.appendChild(frag);
      }
      const count = $('#home-feed-count');
      if (count) count.textContent = `已加载 ${feed.items.length} 部`;
      const footNow = $('#home-feed-foot');
      if (footNow) {
        footNow.innerHTML = feed.hasMore === false
          ? '<span>本组推荐已加载完，可点右上角换一批</span>'
          : '<span class="spinner small"></span><span>继续下滑自动加载</span>';
      }
      ok = true;
      return additions.length > 0;
    } catch (e) {
      if (state.page === 'home' && state.homeChannel === 'recommend') {
        showToast(friendlyPlayError(e) || '推荐加载失败', 'error');
        const footNow = $('#home-feed-foot');
        if (footNow) footNow.innerHTML = '<span>加载失败，继续下滑可重试</span>';
      }
      return false;
    } finally {
      state.homeFeedLoading = false;
      if (ok) scheduleAutoLoadCheck();
    }
  }

  /* ---------------- 沉浸刷剧（抖音式上下滑视频流） ---------------- */

  const SHORTS_TABS = [
    { key: 'recommend', label: '推荐' },
    { key: 'real-drama', label: '真人剧' },
    { key: 'comic-drama', label: '漫剧' },
    { key: 'ai-drama', label: 'AI 剧' },
  ];
  const SHORTS_PAGE_SIZE = 10;

  function shortsTabLabel(channel) {
    const t = SHORTS_TABS.find((x) => x.key === channel);
    return t ? t.label : '推荐';
  }

  function shortsEnsureState() {
    if (!state.shorts) {
      state.shorts = {
        channel: 'recommend',
        channels: new Map(),
        activeIndex: 0,
        msePlayer: null,
        videoEl: null,
        loadToken: 0,
        dataToken: 0,
        watchTimer: null,
        castCache: new Map(),
        castPending: new Map(),
        commentsOpen: false,
        commentsWasPlaying: false,
        commentsToken: 0,
        wheelLockUntil: 0,
        scrollLockUntil: 0,
        muted: false,
        shortsClickTimer: null,
        prewarmTried: new Set(),
        positions: new Map(),
        resumeTargets: new Map(),
        activeSeriesId: '',
        activeItemId: '',
      };
    }
    return state.shorts;
  }

  function shortsChannelState(channel) {
    const S = shortsEnsureState();
    if (!S.channels.has(channel)) {
      S.channels.set(channel, {
        items: [],
        seen: new Set(),
        index: 0,
        cursor: { sessionId: '', requestId: '', hasMore: false },
        page: 0,
        totalPages: 1,
        hasMore: true,
        done: false,
        loading: false,
      });
    }
    return S.channels.get(channel);
  }

  function shortsAvatarHTML(creator, cls = '') {
    if (creator && creator.avatar) {
      return `<img class="${cls}" src="${esc(imgUrl(creator.avatar))}" alt="" loading="lazy" draggable="false" />`;
    }
    return `<span class="${cls} short-avatar-ph">${ICON(creator ? 'user' : 'film')}</span>`;
  }

  function shortsCardHTML(item, idx, cs) {
    const S = shortsEnsureState();
    const cached = S.castCache.get(item.series_id);
    const creator = (cached && cached.creator) || null;
    const userId = creator ? creator.user_id : '';
    const creatorName = creator ? creator.name : item.name;
    const creatorRole = creator ? creator.role : '短剧';
    const bg = item.cover ? imgUrl(item.cover) : '';
    const tags = (Array.isArray(item.tags) ? item.tags : [])
      .map((t) => String(typeof t === 'string' ? t : (t && (t.name || t.tag_name)) || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' · ');
    const metaParts = [];
    if (tags) metaParts.push(tags);
    if (item.episode_cnt) metaParts.push(`全 ${item.episode_cnt} 集`);
    else if (item.right_text) metaParts.push(item.right_text);
    const meta = metaParts.join(' · ');
    const isFav = state.favorites.some((f) => String(f.series_id) === String(item.series_id));
    const isLiked = state.likes.some((f) => String(f.series_id) === String(item.series_id));
    const hist = state.history.find((h) => String(h.series_id) === String(item.series_id) && h.progress > 2);
    const badgeText = hist ? `看过第 ${hist.item_index} 集 · 试看第 1 集` : '第 1 集 · 自动试看';
    return `<section class="short-card ${idx === (cs.index || 0) ? 'active' : ''}" data-index="${idx}" data-series-id="${esc(item.series_id)}" data-user-id="${esc(userId)}" data-state="idle">
      <div class="short-stage">
        <div class="short-bg"${bg ? ` style="background-image:url('${esc(bg)}')"` : ''}></div>
        <div class="short-bg-shade"></div>
        <video class="short-video" playsinline preload="none" muted></video>
        <div class="short-top-grad"></div>
        <div class="short-bottom-grad"></div>
        <div class="short-loading">
          <span class="spinner"></span>
          <span class="short-loading-text">准备试看…</span>
        </div>
        <div class="short-center-play">${ICON('play')}</div>
        <div class="short-badge">${esc(badgeText)}</div>
        <div class="short-info">
          <button class="short-creator" type="button" data-action="short-creator" data-series-id="${esc(item.series_id)}" data-user-id="${esc(userId)}">
            <span class="short-avatar">${shortsAvatarHTML(creator)}</span>
            <span class="short-creator-text">
              <span class="short-creator-name">${esc(creatorName)}</span>
              <span class="short-creator-role">${esc(creatorRole)} · 点击看主页</span>
            </span>
          </button>
          <h2 class="short-title"><button class="short-title-link" type="button" data-action="short-detail" data-series-id="${esc(item.series_id)}" title="查看《${esc(item.name)}》主页">${esc(item.name)}</button></h2>
          <div class="short-meta">${esc(meta || '红果短剧')}</div>
          ${item.intro ? `<p class="short-intro">${esc(String(item.intro).slice(0, 92))}</p>` : ''}
          <div class="short-cta-row">
            <button class="short-cta ghost" type="button" data-action="short-detail" data-series-id="${esc(item.series_id)}">${ICON('film')}<span>选集 / 详情</span></button>
            <button class="short-cta primary" type="button" data-action="short-play-full" data-series-id="${esc(item.series_id)}">${ICON('play')}<span>全集播放</span></button>
          </div>
        </div>
        <div class="short-side">
          <button class="short-act" type="button" data-action="short-creator" data-series-id="${esc(item.series_id)}" data-user-id="${esc(userId)}" title="打开创作者主页">
            <span class="short-act-ico short-side-avatar">${shortsAvatarHTML(creator)}</span>
            <span class="short-act-label">主页</span>
          </button>
          <button class="short-act short-like-btn ${isLiked ? 'active' : ''}" type="button" data-action="short-like" data-series-id="${esc(item.series_id)}" title="点赞">
            <span class="short-act-ico">${ICON('heart')}</span>
            <span class="short-act-label">${isLiked ? '已点赞' : '点赞'}</span>
          </button>
          <button class="short-act short-fav-btn ${isFav ? 'active' : ''}" type="button" data-action="short-fav" data-series-id="${esc(item.series_id)}" title="收藏">
            <span class="short-act-ico">${ICON('star')}</span>
            <span class="short-act-label">${isFav ? '已收藏' : '收藏'}</span>
          </button>
          <button class="short-act" type="button" data-action="short-comments" data-series-id="${esc(item.series_id)}" title="查看评论">
            <span class="short-act-ico">${ICON('comment')}</span>
            <span class="short-act-label">评论</span>
          </button>
          <button class="short-act" type="button" data-action="short-mute" title="静音/有声">
            <span class="short-act-ico short-mute-ico">${ICON(S.muted ? 'mute' : 'volume')}</span>
            <span class="short-act-label">${S.muted ? '已静音' : '声音'}</span>
          </button>
          <button class="short-act" type="button" data-action="short-playpause" title="暂停/继续">
            <span class="short-act-ico">${ICON('pause')}</span>
            <span class="short-act-label">暂停</span>
          </button>
          <button class="short-act" type="button" data-action="short-fullscreen" data-series-id="${esc(item.series_id)}" title="全屏进入这部短剧播放">
            <span class="short-act-ico">${ICON('fullscreen')}</span>
            <span class="short-act-label">全屏</span>
          </button>
        </div>
        <div class="short-progress"><div class="short-progress-in"></div></div>
      </div>
    </section>`;
  }

  function renderShortsShell() {
    const S = shortsEnsureState();
    els.shortsView.innerHTML = `<div class="shorts-shell">
      <div class="shorts-topbar">
        <div class="shorts-tabs">${SHORTS_TABS.map(
          (t) => `<button class="shorts-tab ${t.key === S.channel ? 'active' : ''}" type="button" data-action="shorts-channel" data-channel="${t.key}">${t.label}</button>`
        ).join('')}</div>
        <div class="shorts-top-actions">
          <button class="shorts-mini-btn" type="button" data-action="shorts-refresh" title="换一批">${ICON('refresh')}<span>换一批</span></button>
          <button class="shorts-mini-btn" type="button" data-action="shorts-exit" title="返回经典首页">${ICON('back')}<span>返回首页</span></button>
        </div>
      </div>
      <div class="shorts-track" id="shorts-track"></div>
      <div class="shorts-comments hidden" id="shorts-comments"></div>
    </div>`;
    const track = $('#shorts-track');
    if (track) {
      track.addEventListener('scroll', () => {
        const S2 = shortsEnsureState();
        if (Date.now() < S2.scrollLockUntil) return;
        if (S2._scrollTimer) clearTimeout(S2._scrollTimer);
        S2._scrollTimer = setTimeout(() => {
          if (state.page !== 'shorts') return;
          const tr = $('#shorts-track');
          if (!tr || Date.now() < S2.scrollLockUntil) return;
          const cs = shortsChannelState(S2.channel);
          const idx = Math.round(tr.scrollTop / Math.max(1, tr.clientHeight));
          if (idx >= 0 && idx < cs.items.length && idx !== cs.index) shortsActivate(idx, { load: true });
        }, 140);
      });
    }
  }

  function renderShortsLoading(channel, text) {
    const track = $('#shorts-track');
    if (!track) return;
    track.innerHTML = `<section class="short-card short-card-loading active">
      <div class="short-stage">
        <div class="short-bg"></div>
        <div class="short-loading"><span class="spinner"></span><span class="short-loading-text">${esc(text || '正在加载…')}</span></div>
      </div>
    </section>`;
    track.scrollTop = 0;
  }

  function appendShortsNewCards(channel, fromIndex) {
    const S = shortsEnsureState();
    if (state.page !== 'shorts' || S.channel !== channel) return;
    const track = $('#shorts-track');
    if (!track || track.querySelector('.short-card-loading')) return;
    const cs = shortsChannelState(channel);
    if (fromIndex >= cs.items.length) return;
    const frag = document.createDocumentFragment();
    for (let i = fromIndex; i < cs.items.length; i++) {
      const holder = document.createElement('div');
      holder.innerHTML = shortsCardHTML(cs.items[i], i, cs);
      const node = holder.firstElementChild;
      if (node) frag.appendChild(node);
    }
    track.appendChild(frag);
    $$('.short-card', track).forEach((c, i) => c.classList.toggle('active', i === cs.index));
    if (cs.index === 0 && fromIndex === 1) {
      const first = track.querySelector('.short-card[data-index="0"]');
      if (first) first.classList.add('active');
    }
  }

  async function loadMoreShorts(channel) {
    const cs = shortsChannelState(channel);
    if (cs.loading) return false;
    if (cs.done) return false;
    cs.loading = true;
    const before = cs.items.length;
    try {
      if (channel === 'recommend') {
        let attempts = 0;
        let added = 0;
        while (attempts < 3 && added === 0) {
          attempts++;
          const hasCursor = cs.cursor.sessionId && cs.cursor.requestId;
          const data = await window.hongguo.api.getFeed(SHORTS_PAGE_SIZE, hasCursor ? { sessionId: cs.cursor.sessionId, requestId: cs.cursor.requestId } : {});
          const hasMore = data.hasMore !== false;
          cs.cursor = { sessionId: data.sessionId || '', requestId: data.requestId || '', hasMore };
          for (const it of data.items || []) {
            const sid = String((it && it.series_id) || '');
            if (!sid || cs.seen.has(sid)) continue;
            cs.seen.add(sid);
            cs.items.push(it);
            state.feedEntries.set(sid, it);
            added++;
          }
          if (!hasMore) {
            // 当前推荐会话取尽后，下一轮换新会话，保持可以一直往下刷
            cs.cursor = { sessionId: '', requestId: '', hasMore: false };
          }
        }
        cs.done = false;
      } else {
        const nextPage = (cs.page || 0) + 1;
        const data = await window.hongguo.api.getCategory(channel, nextPage);
        cs.page = nextPage;
        cs.totalPages = Math.max(1, Number(data.totalPages) || 1);
        for (const it of data.items || []) {
          const sid = String((it && it.series_id) || '');
          if (!sid || cs.seen.has(sid)) continue;
          cs.seen.add(sid);
          cs.items.push(it);
          state.feedEntries.set(sid, it);
        }
        cs.done = nextPage >= cs.totalPages || !(data.items || []).length;
      }
      if (cs.items.length > before) appendShortsNewCards(channel, before);
      return true;
    } catch (e) {
      showToast(friendlyPlayError(e) || '视频流加载失败', 'error');
      return false;
    } finally {
      cs.loading = false;
    }
  }

  function destroyShortsPlayer() {
    const S = shortsEnsureState();
    if (S.videoEl && S.activeSeriesId) {
      try {
        const t = Number(S.videoEl.currentTime) || 0;
        const d = Number(S.videoEl.duration) || 0;
        if (t > 0.2) {
          S.positions.set(String(S.activeSeriesId), {
            itemId: String(S.activeItemId || ''),
            time: d > 0 && t >= d - 0.8 ? 0 : t,
            duration: d,
            updatedAt: Date.now(),
          });
        }
      } catch (_) {}
    }
    S.activeSeriesId = '';
    S.activeItemId = '';
    if (S.msePlayer) {
      try {
        S.msePlayer.destroy();
      } catch (_) {}
      S.msePlayer = null;
    }
    if (S.videoEl) {
      try {
        S.videoEl.pause();
        S.videoEl.removeAttribute('src');
        S.videoEl.load();
      } catch (_) {}
      S.videoEl = null;
    }
  }

  function setShortCardState(card, status, text) {
    if (!card) return;
    card.dataset.state = status;
    const box = card.querySelector('.short-loading');
    if (!box) return;
    if (status === 'loading' || status === 'buffering') {
      box.classList.remove('hidden', 'error');
      box.innerHTML = `<span class="spinner"></span><span class="short-loading-text">${esc(text || '缓冲中…')}</span>`;
    } else if (status === 'error') {
      box.classList.remove('hidden');
      box.classList.add('error');
      box.innerHTML = `<span class="short-loading-ico">${ICON('alert')}</span><span class="short-loading-text">${esc(text || '试看加载失败')}</span><button class="short-retry" type="button" data-action="short-retry">${ICON('refresh')}<span>重试</span></button>`;
    } else {
      box.classList.add('hidden');
      box.classList.remove('error');
    }
  }

  function applyShortsVideoFit(video, card) {
    if (!video || !card) return;
    const stage = card.querySelector('.short-stage');
    if (!stage) return;
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    const cw = stage.clientWidth || 0;
    const ch = stage.clientHeight || 0;
    if (!vw || !vh || !cw || !ch) return;
    const rV = vw / vh;
    const rC = cw / ch;
    const crop = rV > rC ? 1 - rC / rV : 1 - rV / rC;
    const cover = crop <= 0.12;
    video.classList.toggle('fit-cover', cover);
    video.classList.toggle('fit-contain', !cover);
    card.dataset.fit = cover ? 'cover' : 'contain';
  }

  function updateShortPlayUI(card, playing) {
    if (!card) return;
    card.classList.toggle('is-paused', !playing);
    const btn = card.querySelector('.short-act[data-action="short-playpause"]');
    if (!btn) return;
    const ico = btn.querySelector('.short-act-ico');
    if (ico) ico.innerHTML = ICON(playing ? 'pause' : 'play');
    const lab = btn.querySelector('.short-act-label');
    if (lab) lab.textContent = playing ? '暂停' : '播放';
  }

  function updateShortsMuteUI() {
    const S = shortsEnsureState();
    $$('.short-mute-ico', els.shortsView).forEach((ico) => {
      ico.innerHTML = ICON(S.muted ? 'mute' : 'volume');
    });
    $$('.short-act[data-action="short-mute"] .short-act-label', els.shortsView).forEach((lab) => {
      lab.textContent = S.muted ? '已静音' : '声音';
    });
  }

  function prewarmShortsNeighbor(cs, item) {
    const S = shortsEnsureState();
    if (!S || state.settings.preloadNext === false) return;
    const nextItem = cs && cs.items ? cs.items[cs.index + 1] : null;
    const sid = nextItem && String(nextItem.series_id || '');
    if (!sid) return;
    const definition = ['720p', '480p', '360p'].includes(state.settings.definition) ? state.settings.definition : '720p';
    const key = `${sid}:${definition}:0`;
    if (S.prewarmTried.has(key)) return;
    S.prewarmTried.add(key);
    window.hongguo.stream
      .prewarmSeries({ seriesId: sid, definition, index: 0 })
      .catch(() => {});
  }

  async function resolveShortsFirstEpisode(item) {
    const sid = String(item.series_id || '');
    if (!sid) throw new Error('缺少剧集标识');
    let episodesObj = state.cache.episodes.get(sid);
    if (!episodesObj || !Array.isArray(episodesObj.items) || !episodesObj.items.length) {
      episodesObj = await window.hongguo.api.getEpisodes(sid);
      const itemsNow = (episodesObj && episodesObj.items) || [];
      const completeNow = itemsNow.length > 0 && itemsNow.every((e) => e && e.item_id);
      if (completeNow) {
        state.cache.episodes.set(sid, episodesObj);
      }
    }
    let items = (episodesObj && episodesObj.items) || [];
    if (!items.length) {
      // 极少数新剧 App 分集为空，此时才回退到官网详情 + 详情 vid_list
      const data = await getSeriesData(sid, true);
      items = (data && data.episodes && data.episodes.items) || [];
      return { episodes: items, data };
    }
    return { episodes: items, data: null };
  }

  function startShortsCurrent(token, card, cs) {
    const S = shortsEnsureState();
    const item = cs.items[cs.index];
    if (!item || !card) return;
    const video = card.querySelector('video');
    if (!video) return;
    (async () => {
      setShortCardState(card, 'loading', '正在准备试看…');
      let episodes = [];
      let fallbackData = null;
      let prewarmed = false;
      try {
        const resolved = await resolveShortsFirstEpisode(item);
        episodes = resolved.episodes || [];
        fallbackData = resolved.data || null;
        if (!episodes.length) {
          setShortCardState(card, 'error', '该剧暂无可试看分集');
          return;
        }
        const sidKey = String(item.series_id);
        const resumeOverride = S.resumeTargets ? S.resumeTargets.get(sidKey) : null;
        let targetIdx = 0;
        let resumeTime = 0;
        if (resumeOverride) {
          if (S.resumeTargets) S.resumeTargets.delete(sidKey);
          const foundIdx = episodes.findIndex((e) => String((e && e.item_id) || '') === String(resumeOverride.itemId || ''));
          targetIdx = foundIdx >= 0 ? foundIdx : Math.max(0, Math.min(Number(resumeOverride.index) || 0, episodes.length - 1));
          resumeTime = Math.max(0, Number(resumeOverride.progress) || 0);
        }
        const ep = episodes[targetIdx] || episodes[0];
        if (!ep || !ep.item_id) {
          setShortCardState(card, 'error', '该剧暂无可试看分集');
          return;
        }
        if (token !== S.loadToken || state.page !== 'shorts') return;
        if (!resumeOverride) {
          const savedPos = S.positions.get(sidKey);
          if (savedPos && String(savedPos.itemId || '') === String(ep.item_id || '') && Number(savedPos.time) > 0.5) {
            const savedDur = Number(savedPos.duration) || 0;
            const savedTime = Number(savedPos.time) || 0;
            resumeTime = savedDur > 0 && savedTime >= savedDur - 0.8 ? 0 : savedTime;
          }
        }
        S.activeSeriesId = sidKey;
        S.activeItemId = String(ep.item_id || '');
        const badgeEl = card.querySelector('.short-badge');
        if (badgeEl) badgeEl.textContent = (targetIdx > 0 || resumeTime > 1) ? `第 ${targetIdx + 1} 集 · 自动续播` : '第 1 集 · 自动试看';
        if (fallbackData && fallbackData.detail && fallbackData.detail.series) {
          if (fallbackData.detail.series.name) {
            const titleEl = card.querySelector('.short-title');
            if (titleEl) titleEl.textContent = fallbackData.detail.series.name;
          }
          if (fallbackData.detail.series.intro) {
            const introEl = card.querySelector('.short-intro');
            if (!introEl) {
              const info = card.querySelector('.short-info');
              const metaEl = card.querySelector('.short-meta');
              if (info && metaEl) {
                const p = document.createElement('p');
                p.className = 'short-intro';
                p.textContent = String(fallbackData.detail.series.intro).slice(0, 92);
                metaEl.insertAdjacentElement('afterend', p);
              }
            }
          }
        }
        const player = new window.MsePlayer(video, {
          onStatus: (status, text) => {
            if (token !== S.loadToken || state.page !== 'shorts') return;
            if (status === 'loading' || status === 'buffering') {
              setShortCardState(card, status, text || '缓冲中…');
            } else if (status === 'error') {
              setShortCardState(card, 'error', text || '播放失败');
            } else if (status === 'playing' || status === 'ready') {
              setShortCardState(card, 'playing', '');
              updateShortPlayUI(card, true);
              applyShortsVideoFit(video, card);
              if (!prewarmed) {
                prewarmed = true;
                prewarmShortsNeighbor(cs, item);
                // 起播成功后再在后台补齐详情，避免详情请求与首集取流/解密争抢网络
                if (!state.cache.detail.has(String(item.series_id))) {
                  setTimeout(() => {
                    if (token !== S.loadToken || state.page !== 'shorts') return;
                    getSeriesData(item.series_id)
                      .then((data) => {
                        const series = data && data.detail && data.detail.series;
                        if (!series) return;
                        const titleEl = card.querySelector('.short-title');
                        if (titleEl && series.name) titleEl.textContent = series.name;
                      })
                      .catch(() => {});
                  }, 400);
                }
              }
            } else if (status === 'paused') {
              setShortCardState(card, 'paused', '');
              updateShortPlayUI(card, false);
            } else if (status === 'idle') {
              setShortCardState(card, 'idle', '');
            }
          },
          onMeta: () => {
            if (token === S.loadToken) applyShortsVideoFit(video, card);
          },
          onError: (err) => {
            if (token !== S.loadToken) return;
            setShortCardState(card, 'error', friendlyPlayError(err));
          },
          onReady: () => {
            if (token === S.loadToken) applyShortsVideoFit(video, card);
          },
        });
        S.msePlayer = player;
        S.videoEl = video;
        video.muted = !!S.muted;
        video.volume = Math.min(1, Math.max(0, Number(state.settings.volume) || 0.8));
        video.playbackRate = Math.min(3, Math.max(0.5, Number(state.settings.playbackRate) || 1));
        video.addEventListener('loadedmetadata', () => applyShortsVideoFit(video, card), { once: true });
        video.addEventListener('timeupdate', () => {
          if (token !== S.loadToken) return;
          const dur = Number(video.duration) || 0;
          const cur = Number(video.currentTime) || 0;
          const ratio = dur > 0 ? Math.min(1, cur / dur) : 0;
          const bar = card.querySelector('.short-progress-in');
          if (bar) bar.style.width = `${(ratio * 100).toFixed(1)}%`;
          if (S.activeSeriesId === sidKey) {
            S.positions.set(sidKey, {
              itemId: String(ep.item_id || ''),
              time: dur > 0 && cur >= dur - 0.8 ? 0 : cur,
              duration: dur,
              updatedAt: Date.now(),
            });
          }
        });
        video.addEventListener('play', () => {
          if (token === S.loadToken) updateShortPlayUI(card, true);
        });
        video.addEventListener('pause', () => {
          if (token === S.loadToken) updateShortPlayUI(card, false);
        });
        player.load({
          seriesId: item.series_id,
          itemId: ep.item_id,
          definition: state.settings.definition,
          sessionId: cs.cursor && cs.cursor.sessionId ? cs.cursor.sessionId : '',
          entryId: item.entry_id || '',
          startTime: resumeTime,
          autoplay: true,
          duration: ep.duration || 0,
        });
        loadShortsCast(item.series_id);
      } catch (e) {
        if (token !== S.loadToken || state.page !== 'shorts') return;
        setShortCardState(card, 'error', friendlyPlayError(e));
      }
    })();
  }

  function shortsActivate(index, { load = true } = {}) {
    const S = shortsEnsureState();
    const channel = S.channel;
    const cs = shortsChannelState(channel);
    const track = $('#shorts-track');
    if (!track || !cs.items.length) return;
    const idx = Math.max(0, Math.min(Number(index) || 0, cs.items.length - 1));
    cs.index = idx;
    S.activeIndex = idx;
    const cards = $$('.short-card', track);
    cards.forEach((c, i) => c.classList.toggle('active', i === idx));
    if (!load) return;
    destroyShortsPlayer();
    const token = ++S.loadToken;
    closeShortsComments(false);
    const card = track.querySelector(`.short-card[data-index="${idx}"]`);
    updateShortPlayUI(card, true);
    startShortsCurrent(token, card, cs);
    if (idx >= cs.items.length - 3) loadMoreShorts(channel);
  }

  function shortsGoIndex(target) {
    const S = shortsEnsureState();
    const cs = shortsChannelState(S.channel);
    const track = $('#shorts-track');
    if (!track || !cs.items.length) return;
    const idx = Math.max(0, Math.min(Number(target) || 0, cs.items.length - 1));
    if (idx === cs.index && S.msePlayer) return;
    if (idx === cs.index && !S.msePlayer) {
      shortsActivate(idx, { load: true });
      return;
    }
    S.scrollLockUntil = Date.now() + 560;
    track.scrollTo({ top: idx * track.clientHeight, behavior: 'smooth' });
    shortsActivate(idx, { load: true });
    if (idx >= cs.items.length - 3) loadMoreShorts(S.channel);
  }

  function updateShortsFavButtons(seriesId) {
    const fav = state.favorites.some((f) => String(f.series_id) === String(seriesId));
    $$('.short-card', els.shortsView).forEach((card) => {
      if (String(card.dataset.seriesId) !== String(seriesId)) return;
      const btn = card.querySelector('[data-action="short-fav"]');
      if (!btn) return;
      btn.classList.toggle('active', fav);
      const lab = btn.querySelector('.short-act-label');
      if (lab) lab.textContent = fav ? '已收藏' : '收藏';
      const ico = btn.querySelector('.short-act-ico');
      if (ico) ico.innerHTML = ICON('star');
    });
  }

  async function toggleShortFavorite(seriesId) {
    const sid = String(seriesId);
    const S = shortsEnsureState();
    const exists = state.favorites.some((f) => String(f.series_id) === sid);
    try {
      if (exists) {
        state.favorites = await window.hongguo.favorites.remove(sid);
        showToast('已移出我的片单', 'info');
      } else {
        let item = null;
        for (const cs of S.channels.values()) {
          item = cs.items.find((x) => String(x.series_id) === sid);
          if (item) break;
        }
        if (!item) item = state.feedEntries.get(sid) || null;
        if (!item && state.currentDetail && String(state.currentDetail.series.series_id) === sid) {
          item = {
            series_id: sid,
            name: state.currentDetail.series.name,
            cover: state.currentDetail.series.cover,
            intro: state.currentDetail.series.intro,
            episode_cnt: state.currentDetail.series.episode_cnt,
            tags: state.currentDetail.series.tags,
            right_text: state.currentDetail.series.right_text,
          };
        }
        if (!item) throw new Error('找不到这部剧的信息');
        state.favorites = await window.hongguo.favorites.add({
          series_id: sid,
          series_name: item.name || '未命名短剧',
          series_cover: item.cover || '',
          intro: item.intro || '',
          episode_cnt: Number(item.episode_cnt || 0),
          tags: item.tags || [],
          right_text: item.right_text || '',
        });
        showToast('已加入我的片单', 'success');
      }
      updateShortsFavButtons(sid);
      if (isLoggedIn()) {
        syncCloudWrite('收藏', () => window.hongguo.cloud.setFavorite(sid, !exists));
      }
    } catch (e) {
      showToast((e && e.message) || '收藏操作失败', 'error');
    }
  }

  function seriesMetaFor(sid) {
    const id = String(sid || '');
    const detail = state.currentDetail && String(state.currentDetail.series.series_id) === id ? state.currentDetail.series : null;
    if (detail) return detail;
    for (const item of state.feedEntries.values()) if (String(item.series_id) === id) return item;
    const S = shortsEnsureState();
    for (const cs of S.channels.values()) {
      const found = cs.items.find((x) => String(x.series_id) === id);
      if (found) return found;
    }
    return null;
  }

  function updateLikeButtons(seriesId) {
    const sid = String(seriesId);
    const liked = state.likes.some((f) => String(f.series_id) === sid);
    $$('[data-action="toggle-like"]').forEach((btn) => {
      if (String(btn.dataset.seriesId || '') !== sid) return;
      btn.classList.toggle('active', liked);
      const label = btn.querySelector('span:last-child');
      if (label) label.textContent = liked ? '已点赞' : '点赞';
      const ico = btn.querySelector('.ico');
      if (ico) ico.innerHTML = ICON('heart');
    });
    $$('.short-card', els.shortsView).forEach((card) => {
      if (String(card.dataset.seriesId) !== sid) return;
      const btn = card.querySelector('[data-action="short-like"]');
      if (!btn) return;
      btn.classList.toggle('active', liked);
      const lab = btn.querySelector('.short-act-label');
      if (lab) lab.textContent = liked ? '已点赞' : '点赞';
      if (liked) {
        btn.classList.remove('pop');
        void btn.offsetWidth;
        btn.classList.add('pop');
      }
    });
    if (state.page === 'player' && state.player && String(state.player.series.series_id || '') === sid) syncPlayerRailState(state.player);
  }

  async function toggleLikeSeries(seriesId) {
    const sid = String(seriesId || '');
    if (!sid) return;
    const exists = state.likes.some((f) => String(f.series_id) === sid);
    const meta = seriesMetaFor(sid) || {};
    const entry = {
      series_id: sid,
      series_name: meta.name || meta.series_name || '未命名短剧',
      series_cover: meta.cover || meta.series_cover || '',
      intro: meta.intro || '',
      episode_cnt: Number(meta.episode_cnt || 0),
      tags: meta.tags || [],
      right_text: meta.right_text || '',
      like_count: meta.like_count || '',
    };
    try {
      state.likes = await window.hongguo.likes.set(entry, !exists);
      state.personalized = null;
      updateLikeButtons(sid);
      showToast(exists ? '已取消点赞' : '已点赞，会用于为你推荐', exists ? 'info' : 'success');
      if (isLoggedIn()) {
        syncCloudWrite('点赞', () => window.hongguo.cloud.setLike({ seriesId: sid, videoId: firstVideoIdFor(sid), liked: !exists }));
      }
      if (state.page === 'favorites') renderFavorites();
    } catch (e) {
      showToast((e && e.message) || '点赞操作失败', 'error');
    }
  }

  async function toggleShortLike(seriesId) {
    await toggleLikeSeries(seriesId);
  }

  function applyShortsCastToCards(seriesId, data) {
    const creator = data && data.creator;
    if (!creator) return;
    $$('.short-card', els.shortsView).forEach((card) => {
      if (String(card.dataset.seriesId) !== String(seriesId)) return;
      card.dataset.userId = creator.user_id || '';
      const creatorBtn = card.querySelector('.short-creator');
      if (creatorBtn) {
        creatorBtn.dataset.userId = creator.user_id || '';
        const nameEl = creatorBtn.querySelector('.short-creator-name');
        if (nameEl) nameEl.textContent = creator.name || '创作者';
        const roleEl = creatorBtn.querySelector('.short-creator-role');
        if (roleEl) roleEl.textContent = `${creator.role || '主创'} · 点击看主页`;
        const av = creatorBtn.querySelector('.short-avatar');
        if (av) av.innerHTML = shortsAvatarHTML(creator);
      }
      const sideBtn = card.querySelector('.short-act[data-action="short-creator"]');
      if (sideBtn) {
        sideBtn.dataset.userId = creator.user_id || '';
        const av = sideBtn.querySelector('.short-side-avatar');
        if (av) av.innerHTML = shortsAvatarHTML(creator);
      }
    });
  }

  function loadShortsCast(seriesId) {
    const S = shortsEnsureState();
    const sid = String(seriesId || '');
    if (!sid) return;
    if (S.castCache.has(sid)) {
      applyShortsCastToCards(sid, S.castCache.get(sid));
      return;
    }
    if (S.castPending.has(sid)) return;
    const p = window.hongguo.api
      .getCreators(sid)
      .then((res) => {
        const list = (res && res.items) || [];
        const creator = list.find((x) => /主演|演员|主创|导演/.test(x.role || '')) || list[0] || null;
        const data = { creator, list };
        S.castCache.set(sid, data);
        S.castPending.delete(sid);
        applyShortsCastToCards(sid, data);
        return data;
      })
      .catch(() => {
        S.castPending.delete(sid);
        return null;
      });
    S.castPending.set(sid, p);
  }

  function formatCommentTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n * 1000);
    const p = (x) => String(x).padStart(2, '0');
    const now = new Date();
    if (d.getFullYear() === now.getFullYear()) return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  async function openShortsComments(seriesId) {
    const S = shortsEnsureState();
    const root = $('#shorts-comments');
    if (!root) return;
    const v = S.videoEl;
    S.commentsWasPlaying = !!(v && !v.paused && !v.ended);
    if (S.commentsWasPlaying) {
      try { v.pause(); } catch (_) {}
    }
    S.commentsOpen = true;
    const token = ++S.commentsToken;
    root.classList.remove('hidden');
    root.innerHTML = `<div class="shorts-comments-mask" data-action="shorts-comments-close"></div>
      <div class="shorts-comments-panel">
        <div class="sc-head">
          <h3>评论</h3>
          <button class="sc-close" type="button" data-action="shorts-comments-close" title="关闭">${ICON('close')}</button>
        </div>
        <div class="sc-body" id="shorts-comments-body">${renderLoadingBlock('正在加载评论…')}</div>
      </div>`;
    let data;
    try {
      data = await window.hongguo.api.getComments({ seriesId: String(seriesId), offset: 0, count: 30, scope: 'series' });
    } catch (e) {
      if (token !== S.commentsToken) return;
      const body = $('#shorts-comments-body');
      if (body) body.innerHTML = emptyState('comment', '评论加载失败', friendlyPlayError(e), '', '');
      return;
    }
    if (token !== S.commentsToken) return;
    const items = (data && data.items) || [];
    const total = Number((data && data.total_count) || items.length) || items.length;
    const panel = root.querySelector('.shorts-comments-panel');
    if (panel) {
      const h = panel.querySelector('.sc-head h3');
      if (h) h.innerHTML = `评论 <span>${esc(String(total))}</span>`;
    }
    const body = $('#shorts-comments-body');
    if (!body) return;
    if (!items.length) {
      body.innerHTML = `<div class="sc-empty">还没有评论，去剧集详情看看吧</div>`;
      return;
    }
    body.innerHTML = `<div class="sc-list">${items
      .map((c) => {
        const avatar = c.user_avatar ? `<img class="sc-avatar" src="${esc(imgUrl(c.user_avatar))}" alt="" loading="lazy" />` : `<span class="sc-avatar ph">${ICON('user')}</span>`;
        return `<div class="sc-item">
          ${avatar}
          <div class="sc-item-main">
            <div class="sc-item-top"><span class="sc-name">${esc(c.user_name || '用户')}</span><span class="sc-time">${esc(formatCommentTime(c.create_time))}</span></div>
            <p class="sc-content">${esc(c.content || '')}</p>
            <div class="sc-item-foot">${c.digg_count ? `<span>赞 ${esc(String(c.digg_count))}</span>` : ''}${c.reply_count ? `<span>回复 ${esc(String(c.reply_count))}</span>` : ''}</div>
          </div>
        </div>`;
      })
      .join('')}</div>`;
    // 抽屉内部滚动，不触发外层轨迹滚动
    body.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  function closeShortsComments(resume = true) {
    const S = shortsEnsureState();
    const root = $('#shorts-comments');
    if (!root) return;
    S.commentsOpen = false;
    S.commentsToken++;
    root.classList.add('hidden');
    root.innerHTML = '';
    if (resume && S.commentsWasPlaying && S.videoEl) {
      try { S.videoEl.play().catch(() => {}); } catch (_) {}
    }
    S.commentsWasPlaying = false;
  }

  function toggleShortPlay() {
    const S = shortsEnsureState();
    const v = S.videoEl;
    if (!v || !S.msePlayer) return;
    if (v.paused || v.ended) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }

  function toggleShortMute() {
    const S = shortsEnsureState();
    S.muted = !S.muted;
    if (S.videoEl) S.videoEl.muted = S.muted;
    updateShortsMuteUI();
    showToast(S.muted ? '已静音' : '已恢复声音', 'info');
  }

  function startShortsWatchTimer() {
    const S = shortsEnsureState();
    if (S.watchTimer) clearInterval(S.watchTimer);
    S.watchTimer = setInterval(() => {
      if (state.page !== 'shorts') return;
      const v = S.videoEl;
      if (v && !v.paused && !v.ended && v.readyState > 2) {
        state.pendingWatchSec += 1;
        if (state.pendingWatchSec >= 5) flushWatchStats();
      }
    }, 1000);
  }

  function stopShortsWatchTimer() {
    const S = state.shorts;
    if (!S) return;
    if (S.watchTimer) {
      clearInterval(S.watchTimer);
      S.watchTimer = null;
    }
    flushWatchStats();
  }

  function leaveShorts() {
    const S = state.shorts;
    if (!S) return;
    stopShortsWatchTimer();
    destroyShortsPlayer();
    if (S.shortsClickTimer) {
      clearTimeout(S.shortsClickTimer);
      S.shortsClickTimer = null;
    }
    S.commentsOpen = false;
    S.commentsWasPlaying = false;
    if (els.shortsView) {
      els.shortsView.classList.add('hidden');
      els.shortsView.innerHTML = '';
    }
    els.view.classList.remove('hidden');
  }

  async function ensureShortsLoaded(channel) {
    const S = shortsEnsureState();
    const cs = shortsChannelState(channel);
    const token = ++S.dataToken;
    await loadMoreShorts(channel);
    if (state.page !== 'shorts' || S.channel !== channel || token !== S.dataToken) return;
    if (cs.items.length) {
      renderShortsTrack(channel);
    } else {
      renderShortsLoading(channel, '暂时没有可刷的短剧，点击「换一批」重试');
    }
  }

  function renderShortsTrack(channel) {
    const S = shortsEnsureState();
    const cs = shortsChannelState(channel);
    const track = $('#shorts-track');
    if (!track) return;
    destroyShortsPlayer();
    closeShortsComments(false);
    if (!cs.items.length) return;
    track.innerHTML = cs.items.map((item, idx) => shortsCardHTML(item, idx, cs)).join('');
    const idx = Math.max(0, Math.min(Number(cs.index) || 0, cs.items.length - 1));
    requestAnimationFrame(() => {
      if (state.page !== 'shorts' || S.channel !== channel) return;
      const tr = $('#shorts-track');
      if (!tr) return;
      S.scrollLockUntil = Date.now() + 120;
      tr.scrollTop = idx * tr.clientHeight;
      shortsActivate(idx, { load: true });
    });
  }

  function enterShorts() {
    const S = shortsEnsureState();
    els.view.classList.add('hidden');
    els.playerView.classList.add('hidden');
    els.shortsView.classList.remove('hidden');
    renderShortsShell();
    startShortsWatchTimer();
    const channel = S.channel;
    const cs = shortsChannelState(channel);
    if (cs.items.length) {
      renderShortsTrack(channel);
    } else {
      renderShortsLoading(channel, `正在加载${shortsTabLabel(channel)}…`);
      ensureShortsLoaded(channel);
    }
  }

  function switchShortsChannel(channel) {
    const S = shortsEnsureState();
    if (!SHORTS_TABS.some((t) => t.key === channel)) return;
    if (S.channel === channel) return;
    S.channel = channel;
    S.activeIndex = 0;
    destroyShortsPlayer();
    closeShortsComments(false);
    $$('.shorts-tab', els.shortsView).forEach((b) => b.classList.toggle('active', b.dataset.channel === channel));
    const cs = shortsChannelState(channel);
    if (cs.items.length) {
      renderShortsTrack(channel);
    } else {
      renderShortsLoading(channel, `正在加载${shortsTabLabel(channel)}…`);
      ensureShortsLoaded(channel);
    }
  }

  function refreshShorts() {
    const S = shortsEnsureState();
    const channel = S.channel;
    const cs = shortsChannelState(channel);
    destroyShortsPlayer();
    closeShortsComments(false);
    cs.items = [];
    cs.seen = new Set();
    cs.index = 0;
    cs.cursor = { sessionId: '', requestId: '', hasMore: false };
    cs.page = 0;
    cs.totalPages = 1;
    cs.done = false;
    cs.loading = false;
    renderShortsLoading(channel, `正在换一批${shortsTabLabel(channel)}…`);
    ensureShortsLoaded(channel);
  }

  function shortPreviewPosition(seriesId) {
    const S = shortsEnsureState();
    const sid = String(seriesId || '');
    if (!sid) return null;
    let time = 0;
    let itemId = '';
    if (S.videoEl && S.activeSeriesId === sid) {
      time = Number(S.videoEl.currentTime) || 0;
      itemId = String(S.activeItemId || '');
    } else {
      const saved = S.positions.get(sid);
      if (saved) {
        time = Number(saved.time) || 0;
        itemId = String(saved.itemId || '');
      }
    }
    if (time <= 0.5) return null;
    return { time, itemId };
  }

  function requestShortsPlayerFullscreen() {
    try {
      if (!document.fullscreenElement && els.playerStage && els.playerStage.requestFullscreen) {
        const r = els.playerStage.requestFullscreen();
        if (r && typeof r.catch === 'function') r.catch(() => {});
      }
    } catch (_) {}
  }

  async function openShortPlayback(seriesId, fullscreen = false) {
    const S = shortsEnsureState();
    const sid = String(seriesId || activeShortSeriesId());
    if (!sid) return;
    const preview = shortPreviewPosition(sid);
    const cs = shortsChannelState(S.channel);
    const item = cs.items.find((x) => String(x.series_id) === sid) || cs.items[cs.index] || null;
    const cachedEpisodes = state.cache.episodes.get(sid);
    const episodes = cachedEpisodes && Array.isArray(cachedEpisodes.items) ? cachedEpisodes.items : [];
    const cachedDetail = state.cache.detail.get(sid);
    const series =
      (cachedDetail && cachedDetail.series) || {
        series_id: sid,
        name: (item && item.name) || '',
        cover: (item && item.cover) || '',
        intro: (item && item.intro) || '',
        tags: (item && item.tags) || [],
        episode_cnt: Number(item && item.episode_cnt) || 0,
        right_text: (item && item.right_text) || '',
      };
    const resolveTarget = (eps) => {
      let idx = 0;
      let startTime = 0;
      if (preview && eps[0] && String(eps[0].item_id || '') === String(preview.itemId || '')) {
        idx = 0;
        startTime = preview.time;
      } else {
        const rec = pickLatestResumeRecord(sid);
        if (rec) {
          const found = eps.findIndex((e) => String(e.item_id || '') === String(rec.item_id || ''));
          idx = found >= 0 ? found : Math.max(0, Math.min((Number(rec.item_index) || 1) - 1, eps.length - 1));
          startTime = Math.max(0, Number(rec.progress) || 0);
        }
      }
      return { idx, startTime };
    };
    if (episodes.length) {
      const { idx, startTime } = resolveTarget(episodes);
      openPlayer({
        series,
        episodes,
        index: idx,
        startTime,
        autoplay: true,
        definition: state.settings.definition,
        entry: state.feedEntries.get(sid),
        expandSide: !fullscreen,
      });
      if (fullscreen) requestShortsPlayerFullscreen();
      return;
    }
    try {
      const data = await getSeriesData(sid);
      const list = (data && data.episodes && data.episodes.items) || [];
      if (!list.length) {
        showToast('该剧暂无分集信息', 'error');
        return;
      }
      const { idx, startTime } = resolveTarget(list);
      await openPlayer({
        series: data.detail.series,
        episodes: list,
        index: idx,
        startTime,
        autoplay: true,
        definition: state.settings.definition,
        entry: state.feedEntries.get(sid),
        expandSide: !fullscreen,
      });
      if (fullscreen) setTimeout(requestShortsPlayerFullscreen, 80);
    } catch (e) {
      showToast(friendlyPlayError(e), 'error');
    }
  }

  async function openShortFull(seriesId) {
    await openShortPlayback(seriesId, false);
  }

  async function openShortFullscreen(seriesId) {
    await openShortPlayback(seriesId, true);
  }

  // 历史 / 收藏 / 点赞点击后直接进入沉浸式短剧播放控件（右侧互动栏 + 底部剧集信息）
  async function openSeriesInShorts(seriesId, record = null) {
    const sid = String(seriesId || '');
    if (!sid) return false;
    try {
      const { detail, episodes } = await getSeriesData(sid);
      const list = (episodes && episodes.items) || [];
      if (!list.length) {
        showToast('该剧暂无分集信息', 'error');
        return false;
      }
      const series = (detail && detail.series) || { series_id: sid };
      let targetIdx = 0;
      let startTime = 0;
      if (record) {
        const found = list.findIndex((e) => String((e && e.item_id) || '') === String(record.item_id || ''));
        targetIdx = found >= 0 ? found : Math.max(0, Math.min((Number(record.item_index) || 1) - 1, list.length - 1));
        startTime = Math.max(0, Number(record.progress) || 0);
      }
      const target = list[targetIdx] || list[0];
      if (!target || !target.item_id) {
        showRestrictedToast(targetIdx + 1, freeCountFor(series, list), true);
        return false;
      }
      const total = Number(series.episode_cnt) || Number((record && record.episode_cnt) || 0) || 0;
      const item = {
        series_id: sid,
        name: series.name || (record && record.series_name) || '红果短剧',
        cover: series.cover || (record && record.series_cover) || '',
        intro: series.intro || '',
        tags: Array.isArray(series.tags) ? series.tags : [],
        episode_cnt: total,
        right_text: series.right_text || (total ? `全${total}集` : ''),
        entry_id: (state.feedEntries.get(sid) && state.feedEntries.get(sid).entry_id) || '',
      };
      const S = shortsEnsureState();
      S.channel = 'recommend';
      const cs = shortsChannelState('recommend');
      cs.items = cs.items.filter((x) => String(x.series_id) !== sid);
      cs.items.unshift(item);
      cs.index = 0;
      S.activeIndex = 0;
      cs.seen.add(sid);
      state.feedEntries.set(sid, item);
      if (record) S.resumeTargets.set(sid, { itemId: String(record.item_id || ''), index: targetIdx, progress: startTime });
      else S.resumeTargets.delete(sid);
      if (state.page === 'shorts') {
        renderShortsTrack(S.channel);
      } else {
        navigate('shorts', { seriesId: sid });
      }
      return true;
    } catch (e) {
      showToast(friendlyPlayError(e), 'error');
      return false;
    }
  }

  function activeShortSeriesId() {
    const S = shortsEnsureState();
    const cs = shortsChannelState(S.channel);
    const item = cs.items[cs.index];
    return item ? String(item.series_id) : '';
  }

  /* ---------------- 榜单 ---------------- */

  async function renderRank() {
    const board = state.rankBoard;
    const page = state.rankPage;
    const token = ++state.viewToken;
    const key = `${board}:${page}`;
    const cached = state.cache.rank.get(key);
    if (cached) {
      renderRankContent(cached);
      return;
    }
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">热播榜</h1><p class="page-sub">实时榜单，发现正在热播的短剧</p></div></div>
      <div class="pill-tabs">${BOARDS.map((b) => `<button class="pill ${b.key === board ? 'active' : ''}" data-action="rank-board" data-board="${b.key}">${b.label}</button>`).join('')}</div>
      ${renderLoadingBlock('正在获取榜单…')}
    </div>`);
    try {
      const data = await window.hongguo.api.getRank(board, page);
      if (token !== state.viewToken || state.page !== 'rank') return;
      state.cache.rank.set(key, data);
      renderRankContent(data);
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'rank') return;
      renderError(e.message || '榜单加载失败');
    }
  }

  function renderRankContent(data) {
    const board = state.rankBoard;
    const rows = data.items
      .map((it) => {
        const top = it.rank <= 3;
        return `<div class="rank-row" data-action="open-detail" data-series-id="${esc(it.series_id)}">
          <div class="rank-no ${top ? 'top' : ''}">${String(it.rank).padStart(2, '0')}</div>
          <div class="rank-cover">${coverTag(it.cover, 'rank-img')}<span class="rank-play">${ICON('play')}</span></div>
          <div class="rank-info">
            <div class="rank-title-line"><span class="rank-title">${esc(it.name)}</span>${it.status_tags.map((t) => `<span class="chip strong">${esc(t)}</span>`).join('')}</div>
            <div class="rank-tags">${it.tags.slice(0, 5).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>
            <p class="rank-desc">${esc(it.description || '')}</p>
            <div class="rank-stats">
              ${it.heat_text ? `<span>${ICON('spark')}${esc(it.heat_text)}</span>` : ''}
              ${it.score_text ? `<span>${ICON('star')}${esc(it.score_text)}</span>` : ''}
              ${it.episode_cnt ? `<span>${ICON('film')}全 ${it.episode_cnt} 集</span>` : ''}
            </div>
          </div>
          <div class="rank-arrow">${ICON('chevron-right')}</div>
        </div>`;
      })
      .join('');
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">热播榜</h1><p class="page-sub">实时榜单，发现正在热播的短剧</p></div></div>
      <div class="pill-tabs">${BOARDS.map((b) => `<button class="pill ${b.key === board ? 'active' : ''}" data-action="rank-board" data-board="${b.key}">${b.label}</button>`).join('')}</div>
      ${data.updatedText ? `<div class="rank-updated">${ICON('clock')}<span>${esc(data.updatedText)}</span></div>` : ''}
      <div class="rank-list">${rows || renderLoadingBlock('暂无榜单数据')}</div>
      <div class="pager">
        <button class="page-btn" data-action="rank-prev" ${state.rankPage <= 1 ? 'disabled' : ''}>${ICON('chevron-left')}<span>上一页</span></button>
        <span class="page-ind">第 ${state.rankPage} 页</span>
        <button class="page-btn" data-action="rank-next" ${data.items.length < 10 ? 'disabled' : ''}><span>下一页</span>${ICON('chevron-right')}</button>
      </div>
    </div>`);
  }

  /* ---------------- 分类 ---------------- */

  async function renderCategory() {
    const route = state.catRoute;
    const sub = state.catSub;
    const page = state.catPage;
    const token = ++state.viewToken;
    const key = `${route}|${sub}|${page}`;
    const cached = state.cache.category.get(key);
    if (cached) {
      renderCategoryContent(cached);
      return;
    }
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">分类浏览</h1><p class="page-sub">按频道与题材筛选短剧</p></div></div>
      <div class="pill-tabs">${CHANNELS.map((c) => `<button class="pill ${c.key === route ? 'active' : ''}" data-action="cat-channel" data-route="${c.key}">${c.label}</button>`).join('')}</div>
      ${renderLoadingBlock('正在获取分类…')}
    </div>`);
    try {
      const data = await window.hongguo.api.getCategory(route, page, sub);
      if (token !== state.viewToken || state.page !== 'category') return;
      state.cache.category.set(key, data);
      renderCategoryContent(data);
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'category') return;
      renderError(e.message || '分类加载失败');
    }
  }

  function renderCategoryContent(data) {
    const route = state.catRoute;
    const sub = state.catSub;
    const chips = [`<button class="chip-btn ${!sub ? 'active' : ''}" data-action="cat-genre" data-slug="">全部</button>`]
      .concat(
        data.selectors.map(
          (s) => `<button class="chip-btn ${sub === s.slug ? 'active' : ''}" data-action="cat-genre" data-slug="${esc(s.slug)}">${esc(s.name)}</button>`
        )
      )
      .join('');
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">分类浏览</h1><p class="page-sub">按频道与题材筛选短剧</p></div></div>
      <div class="pill-tabs">${CHANNELS.map((c) => `<button class="pill ${c.key === route ? 'active' : ''}" data-action="cat-channel" data-route="${c.key}">${c.label}</button>`).join('')}</div>
      <div class="chip-row">${chips}</div>
      <div class="cat-meta"><span class="cat-meta-title">${esc(data.title)}</span><span>共 ${data.total || data.items.length} 部 · 第 ${data.pageNum}/${data.totalPages} 页</span></div>
      <div class="card-grid">${data.items.map(seriesCard).join('')}</div>
      ${data.items.length ? '' : renderLoadingBlock('这个分类下暂时没有内容')}
      <div class="pager">
        <button class="page-btn" data-action="cat-prev" ${data.pageNum <= 1 ? 'disabled' : ''}>${ICON('chevron-left')}<span>上一页</span></button>
        <span class="page-ind">第 ${data.pageNum} / ${data.totalPages} 页</span>
        <button class="page-btn" data-action="cat-next" ${data.pageNum >= data.totalPages ? 'disabled' : ''}><span>下一页</span>${ICON('chevron-right')}</button>
      </div>
    </div>`);
  }

  /* ---------------- 搜索 ---------------- */

  function friendlySearchError(err) {
    const m = (err && err.message) || String(err || '');
    if (/验证|verify|captcha/i.test(m)) return '搜索触发了官网安全验证，请稍后重试或更换关键词';
    if (/签名|444/i.test(m)) return '搜索签名校验失败，请稍后重试';
    if (/网络|初始化|timeout|fetch|不可用/i.test(m)) return '搜索服务暂时不可用，请检查网络连接后重试';
    return m || '搜索失败';
  }

  function syncSearchInput(value) {
    const inp = els.searchInput;
    if (!inp) return;
    inp.value = value === undefined || value === null ? '' : String(value);
    if (els.searchClear) els.searchClear.classList.toggle('hidden', !inp.value);
  }

  function hideSearchDropdown() {
    clearTimeout(scheduleSuggest._timer);
    state.suggestToken++;
    state.suggestItems = [];
    state.suggestIndex = -1;
    if (els.searchDropdown) {
      els.searchDropdown.classList.add('hidden');
      els.searchDropdown.innerHTML = '';
    }
  }

  const SEARCH_HISTORY_KEY = 'hg_search_history_v1';
  const SEARCH_TOPICS = ['都市爱情', '古装', '玄幻', '悬疑探案', '家庭温情', '年代', '逆袭', '脑洞', '真人剧', '漫剧', 'AI剧'];

  function getSearchHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x.trim()).slice(0, 12) : [];
    } catch (_) {
      return [];
    }
  }

  function pushSearchHistory(value) {
    const word = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!word) return;
    const list = [word, ...getSearchHistory().filter((x) => x !== word)].slice(0, 12);
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list)); } catch (_) {}
  }

  function clearSearchHistory() {
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (_) {}
  }

  function searchHistoryHtml() {
    const list = getSearchHistory();
    if (!list.length) return '';
    return `<div class="search-hot search-hist">
        <div class="search-hot-title search-hist-head"><span>搜索历史</span><button class="search-hist-clear" data-action="search-hist-clear" title="清空搜索历史">${ICON('trash')}<span>清空</span></button></div>
        <div class="chip-row">${list.map((w) => `<button class="chip-btn hist" data-action="search-word" data-word="${esc(w)}">${esc(w)}</button>`).join('')}</div>
      </div>`;
  }

  function renderSearchDropdown() {
    if (!els.searchDropdown || !els.searchInput) return;
    const items = state.suggestItems || [];
    if (!items.length) {
      const q = els.searchInput.value.trim();
      if (!q) {
        const hist = getSearchHistory();
        if (!hist.length) {
          hideSearchDropdown();
          return;
        }
        els.searchDropdown.innerHTML = `<div class="sd-note">最近搜索</div>` + hist
          .map((w) => `<div class="sd-item" data-query="${esc(w)}"><span class="sd-ico">${ICON('history')}</span><span class="sd-name">${esc(w)}</span></div>`)
          .join('');
        els.searchDropdown.classList.remove('hidden');
        return;
      }
      els.searchDropdown.innerHTML = `<div class="sd-note">按 Enter 搜索“${esc(q)}”</div>`;
      els.searchDropdown.classList.remove('hidden');
      return;
    }
    els.searchDropdown.innerHTML = items
      .map((it, i) => {
        const tag = it.word_type === 'common_query' ? '<span class="sd-tag">搜索词</span>' : it.series_id ? '<span class="sd-tag">短剧</span>' : '';
        return `<div class="sd-item ${i === state.suggestIndex ? 'active' : ''}" data-index="${i}" data-query="${esc(it.name)}">
          <span class="sd-ico">${ICON('search')}</span>
          <span class="sd-name">${esc(it.name)}</span>
          ${tag}
        </div>`;
      })
      .join('');
    els.searchDropdown.classList.remove('hidden');
  }

  function scheduleSuggest() {
    const q = els.searchInput ? els.searchInput.value.trim() : '';
    if (els.searchClear) els.searchClear.classList.toggle('hidden', !els.searchInput.value);
    clearTimeout(scheduleSuggest._timer);
    if (!q) {
      state.suggestToken++;
      state.suggestItems = [];
      renderSearchDropdown();
      return;
    }
    scheduleSuggest._timer = setTimeout(() => {
      const token = ++state.suggestToken;
      const cur = els.searchInput ? els.searchInput.value.trim() : '';
      if (!cur) return;
      let siteList = [];
      let appList = [];
      const mergeLists = () => {
        const list = siteList.slice();
        const seen = new Set(list.map((it) => String((it && it.name) || '').trim()).filter(Boolean));
        for (const word of appList) {
          const text = String(word || '').trim();
          if (!text || seen.has(text)) continue;
          seen.add(text);
          list.push({ name: text, word_type: 'common_query' });
          if (list.length >= 12) break;
        }
        return list;
      };
      const paint = () => {
        if (token !== state.suggestToken) return;
        const now = els.searchInput ? els.searchInput.value.trim() : '';
        if (!now) return;
        state.suggestItems = mergeLists();
        state.suggestIndex = -1;
        renderSearchDropdown();
      };
      // App 联想通常更快，先到先展示；官网结果稍后到达再合并刷新
      window.hongguo.api
        .appSuggest(cur)
        .catch(() => [])
        .then((list) => {
          if (token !== state.suggestToken) return;
          appList = Array.isArray(list) ? list : [];
          paint();
        });
      window.hongguo.api
        .suggest(cur)
        .catch(() => [])
        .then((list) => {
          if (token !== state.suggestToken) return;
          siteList = Array.isArray(list) ? list : [];
          paint();
        });
    }, 170);
  }

  function submitGlobalSearch(value) {
    const q = String(value === undefined || value === null ? (els.searchInput ? els.searchInput.value : '') : value)
      .trim()
      .replace(/\s+/g, ' ');
    if (!q) {
      showToast('请输入搜索关键词', 'info');
      if (els.searchInput) els.searchInput.focus();
      return;
    }
    pushSearchHistory(q);
    hideSearchDropdown();
    syncSearchInput(q);
    try {
      if (els.searchInput) els.searchInput.blur();
    } catch (_) {}
    state.cache.search.delete(`${q}|1`);
    goSearch(q, 1);
  }

  function goSearch(query, page = 1) {
    const q = String(query || '').trim();
    if (!q) return;
    pushSearchHistory(q);
    const p = Math.max(1, parseInt(page, 10) || 1);
    if (state.page === 'search') {
      state.params = { query: q, page: p };
      updateChrome();
      renderSearch();
      return;
    }
    if (state.page === 'player') {
      leavePlayer();
      state.stack = [];
      state.page = 'search';
      state.params = { query: q, page: p };
      updateChrome();
      renderSearch();
      return;
    }
    navigate('search', { query: q, page: p });
  }

  function renderSearchLanding() {
    syncSearchInput('');
    setView(`<div class="page-wrap">
      <div class="search-hero">
        <div class="search-hero-ico">${ICON('search')}</div>
        <h1 class="page-title">搜索短剧</h1>
        <p class="page-sub">输入剧名、演员或关键词，搜索结果直接来自红果短剧官网，支持实时联想与分页。</p>
      </div>
      ${searchHistoryHtml()}
      <div class="search-hot">
        <div class="search-hot-title">热门搜索</div>
        <div class="chip-row">${HOT_WORDS.map((w) => `<button class="chip-btn" data-action="search-word" data-word="${esc(w)}">${esc(w)}</button>`).join('')}</div>
      </div>
      <div class="search-hot">
        <div class="search-hot-title">按题材找剧</div>
        <div class="chip-row">${SEARCH_TOPICS.map((w) => `<button class="chip-btn" data-action="search-word" data-word="${esc(w)}">${esc(w)}</button>`).join('')}</div>
      </div>
    </div>`);
    requestAnimationFrame(() => {
      if (els.searchInput) {
        try {
          els.searchInput.focus();
        } catch (_) {}
      }
    });
  }

  async function renderSearch() {
    const q = String((state.params && state.params.query) || '').trim();
    const page = Math.max(1, parseInt(state.params && state.params.page, 10) || 1);
    syncSearchInput(q);
    if (!q) {
      renderSearchLanding();
      return;
    }
    const token = ++state.viewToken;
    const key = `${q}|${page}`;
    const cached = state.cache.search.get(key);
    if (cached) {
      renderSearchContent(cached);
      return;
    }
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">搜索短剧</h1><p class="page-sub">正在搜索“${esc(q)}”…</p></div></div>
      ${renderLoadingBlock('正在通过官网安全会话请求搜索结果…')}
    </div>`);
    try {
      const data = await window.hongguo.api.search(q, page);
      if (token !== state.viewToken || state.page !== 'search') return;
      state.cache.search.set(key, data);
      renderSearchContent(data);
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'search') return;
      state.searchTotalPages = 1;
      setView(`<div class="page-wrap">
        <div class="page-head"><div><h1 class="page-title">搜索短剧</h1><p class="page-sub">“${esc(q)}”</p></div></div>
        <div class="search-empty-wrap">${emptyState('alert', '搜索失败', friendlySearchError(e), '重试', 'search-retry')}</div>
        <div class="search-hot">
          <div class="search-hot-title">快捷搜索</div>
          <div class="chip-row">${HOT_WORDS.map((w) => `<button class="chip-btn" data-action="search-word" data-word="${esc(w)}">${esc(w)}</button>`).join('')}</div>
        </div>
      </div>`);
    }
  }

  function renderSearchContent(data) {
    const q = data.query || (state.params && state.params.query) || '';
    const items = Array.isArray(data.items) ? data.items : [];
    const total = Number(data.total);
    const pageNum = Number(data.pageNum) || Number(state.params && state.params.page) || 1;
    const totalPages = Math.max(1, Number(data.totalPages) || 1);
    state.searchTotalPages = totalPages;
    const hotHTML = `<div class="search-hot">
        <div class="search-hot-title">快捷搜索</div>
        <div class="chip-row">${HOT_WORDS.map((w) => `<button class="chip-btn" data-action="search-word" data-word="${esc(w)}">${esc(w)}</button>`).join('')}</div>
      </div>`;
    if (!items.length) {
      setView(`<div class="page-wrap">
        <div class="page-head"><div><h1 class="page-title">搜索短剧</h1><p class="page-sub">“${esc(q)}” 共找到 0 部短剧</p></div></div>
        <div class="search-empty-wrap">${emptyState('search', '没有找到相关短剧', '换一个更短的关键词试试，或者检查有没有错别字。', '', '')}</div>
        ${hotHTML}
      </div>`);
      return;
    }
    setView(`<div class="page-wrap">
      <div class="page-head"><div><h1 class="page-title">搜索短剧</h1><p class="page-sub">关键词“${esc(q)}”的搜索结果</p></div></div>
      <div class="search-result-summary"><span class="summary-ico">${ICON('search')}</span><span>“${esc(q)}” 共找到 <b>${Number.isFinite(total) ? total : items.length}</b> 部相关短剧</span></div>
      <div class="card-grid">${items.map(seriesCard).join('')}</div>
      <div class="pager">
        <button class="page-btn" data-action="search-prev" ${pageNum <= 1 ? 'disabled' : ''}>${ICON('chevron-left')}<span>上一页</span></button>
        <span class="page-ind">第 ${pageNum} / ${totalPages} 页</span>
        <button class="page-btn" data-action="search-next" ${pageNum >= totalPages || !data.hasMore ? 'disabled' : ''}><span>下一页</span>${ICON('chevron-right')}</button>
      </div>
    </div>`);
  }

  /* ---------------- 账号 ---------------- */

  function renderAccountSlot() {
    const root = els.accountSlot;
    if (!root) return;
    const p = state.profile;
    if (p && (p.nickname || p.userId)) {
      const nickname = String(p.nickname || '用户');
      const initial = nickname.trim().slice(0, 1) || '用';
      root.innerHTML = `<div class="account-user">
        <button class="account-main" type="button" data-action="account-me" title="打开个人主页" aria-label="打开个人主页">
          <span class="account-avatar-wrap">
            <span>${esc(initial)}</span>
            ${p.avatarUrl ? `<img src="${esc(imgUrl(p.avatarUrl))}" alt="" loading="lazy" draggable="false" />` : ''}
          </span>
          <span class="account-info">
            <span class="account-name" title="${esc(nickname)}">${esc(nickname)}</span>
            <span class="account-sub">已登录 · 我的主页</span>
          </span>
        </button>
        <button class="account-logout" type="button" data-action="auth-logout" title="退出登录" aria-label="退出登录">${ICON('logout')}</button>
      </div>`;
    } else {
      root.innerHTML = `<button class="nav-item account-login" type="button" data-action="auth-login" ${state.authBusy ? 'disabled' : ''}>
        <span class="nav-ico">${ICON('user')}</span>
        <span class="nav-label">登录账号</span>
      </button>`;
    }
  }

  /* ---------------- 自绘登录弹窗 ---------------- */

  const LOGIN_PHONE_RE = /^1[3-9]\d{9}$/;

  function loginMessageHTML(lm) {
    if (!lm) return '';
    if (lm.error) return `<div class="login-msg error" id="login-message">${esc(lm.error)}</div>`;
    if (lm.info) return `<div class="login-msg info" id="login-message">${esc(lm.info)}</div>`;
    return '<div class="login-msg" id="login-message"></div>';
  }

  function loginQrInnerHTML(lm) {
    if (!lm || lm.qrLoading) {
      return `<div class="login-qr-loading"><span class="spinner"></span><span>正在生成登录二维码…</span></div>`;
    }
    if (lm.qrError) {
      return `<div class="login-qr-error">
        <span class="login-qr-err-ico">${ICON('alert')}</span>
        <span>${esc(lm.qrError)}</span>
        <button class="login-link" type="button" data-action="login-refresh-qr">重新加载二维码</button>
      </div>`;
    }
    if (!lm.qrDataUrl) {
      return `<div class="login-qr-loading"><span class="spinner"></span><span>正在获取登录二维码…</span></div>`;
    }
    return `<div class="login-qr-box"><img id="login-qr-img" src="${lm.qrDataUrl}" alt="红果短剧登录二维码" draggable="false" /></div>
      <div class="login-qr-hint" id="login-qr-hint">${esc(lm.hint || '打开红果短剧 App，在「我的」右上角找到扫一扫')}</div>
      <button class="login-link" type="button" data-action="login-refresh-qr">刷新二维码</button>`;
  }

  function renderLoginModal() {
    const lm = state.loginModal;
    if (!lm) return;
    const root = $('#modal-root');
    if (!root) return;
    const sendLabel = lm.countdown > 0 ? `${lm.countdown}s 后重发` : lm.busySend ? '发送中…' : '获取验证码';
    root.innerHTML = `<div class="modal-mask login-mask" data-action="modal-mask">
      <div class="login-modal" role="dialog" aria-modal="true" aria-label="登录红果短剧">
        <div class="login-head">
          <div class="login-brand">
            <img class="login-brand-logo" src="../../assets/icon.png" alt="" draggable="false" />
            <div class="login-brand-copy">
              <h2>登录红果短剧</h2>
              <p>同步收藏、喜欢与观看记录</p>
            </div>
          </div>
          <button class="login-close" type="button" data-action="login-close" title="关闭" aria-label="关闭">${ICON('close')}</button>
        </div>
        <div class="login-tabs" role="tablist">
          <button class="login-tab ${lm.tab === 'sms' ? 'active' : ''}" type="button" role="tab" data-action="login-tab" data-tab="sms">验证码登录</button>
          <button class="login-tab ${lm.tab === 'qr' ? 'active' : ''}" type="button" role="tab" data-action="login-tab" data-tab="qr">扫码登录</button>
        </div>
        <div class="login-panel ${lm.tab === 'sms' ? 'active' : ''}" data-panel="sms">
          <div class="login-field">
            <span class="login-prefix">+86</span>
            <input id="login-phone-input" type="tel" inputmode="numeric" maxlength="11" autocomplete="off" placeholder="请输入手机号" value="${esc(lm.phone || '')}" />
          </div>
          <div class="login-field">
            <input id="login-code-input" type="text" inputmode="numeric" maxlength="8" autocomplete="one-time-code" placeholder="请输入验证码" value="${esc(lm.code || '')}" />
            <button class="login-code-btn" id="login-send-code" type="button" data-action="login-send-code" ${lm.busySend || lm.countdown > 0 ? 'disabled' : ''}>${esc(sendLabel)}</button>
          </div>
          <button class="login-submit" id="login-submit-btn" type="button" data-action="login-submit" ${lm.busySubmit ? 'disabled' : ''}>${lm.busySubmit ? '登录中…' : '登录'}</button>
          ${loginMessageHTML(lm)}
          <p class="login-agree">登录即代表同意用户协议和隐私政策，收藏、点赞、关注与观看进度会同步到红果账号</p>
        </div>
        <div class="login-panel ${lm.tab === 'qr' ? 'active' : ''}" data-panel="qr">
          <div class="login-qr-panel" id="login-qr-panel">${loginQrInnerHTML(lm)}</div>
          <div class="login-qr-tip">使用红果短剧 App 扫一扫，在手机上确认后自动登录</div>
          ${loginMessageHTML(lm)}
          <p class="login-agree">登录即代表同意用户协议和隐私政策，收藏、点赞、关注与观看进度会同步到红果账号</p>
        </div>
      </div>
    </div>`;
    injectIcons(root);
    const phoneInput = $('#login-phone-input');
    const codeInput = $('#login-code-input');
    if (phoneInput && lm.tab === 'sms') {
      setTimeout(() => {
        try {
          (lm.phone ? codeInput : phoneInput).focus({ preventScroll: true });
        } catch (_) {}
      }, 0);
    }
  }

  function syncLoginTabDom() {
    const lm = state.loginModal;
    if (!lm) return;
    $$('.login-tab', $('#modal-root')).forEach((b) => b.classList.toggle('active', b.dataset.tab === lm.tab));
    $$('.login-panel', $('#modal-root')).forEach((p) => p.classList.toggle('active', p.dataset.panel === lm.tab));
    if (lm.tab === 'sms') {
      const input = $('#login-phone-input');
      if (input) {
        try { (lm.phone ? $('#login-code-input') : input).focus({ preventScroll: true }); } catch (_) {}
      }
    }
  }

  function syncLoginQrDom() {
    const lm = state.loginModal;
    if (!lm) return;
    const box = $('#login-qr-panel');
    if (!box) return;
    box.innerHTML = loginQrInnerHTML(lm);
    injectIcons(box);
  }

  function syncLoginMessageDom() {
    const lm = state.loginModal;
    if (!lm) return;
    $$('.login-msg', $('#modal-root')).forEach((node) => {
      if (lm.error) {
        node.textContent = lm.error;
        node.className = 'login-msg error';
      } else if (lm.info) {
        node.textContent = lm.info;
        node.className = 'login-msg info';
      } else {
        node.textContent = '';
        node.className = 'login-msg';
      }
    });
  }

  function syncLoginButtonsDom() {
    const lm = state.loginModal;
    if (!lm) return;
    const sendBtn = $('#login-send-code');
    if (sendBtn) {
      sendBtn.disabled = !!(lm.busySend || lm.countdown > 0);
      sendBtn.textContent = lm.countdown > 0 ? `${lm.countdown}s 后重发` : lm.busySend ? '发送中…' : '获取验证码';
    }
    const submitBtn = $('#login-submit-btn');
    if (submitBtn) {
      submitBtn.disabled = !!lm.busySubmit;
      submitBtn.textContent = lm.busySubmit ? '登录中…' : '登录';
    }
  }

  function stopLoginTimers() {
    const lm = state.loginModal;
    if (!lm) return;
    if (lm.qrPoll) {
      clearInterval(lm.qrPoll);
      lm.qrPoll = null;
    }
    if (lm.countdownTimer) {
      clearInterval(lm.countdownTimer);
      lm.countdownTimer = null;
    }
  }

  function startLoginQrPoll() {
    const lm = state.loginModal;
    if (!lm) return;
    if (lm.qrPoll) clearInterval(lm.qrPoll);
    lm.qrPoll = setInterval(async () => {
      const cur = state.loginModal;
      if (!cur) return;
      try {
        const st = await window.hongguo.auth.qrStatus();
        if (state.loginModal !== cur) return;
        if (!st || st.active === false) return;
        let changed = false;
        if (st.qrDataUrl && st.qrDataUrl !== cur.qrDataUrl) {
          cur.qrDataUrl = st.qrDataUrl;
          cur.qrLoading = false;
          cur.qrError = '';
          changed = true;
        }
        if ((st.hint || '') !== (cur.hint || '')) {
          cur.hint = st.hint || '';
          changed = true;
        }
        if (changed) syncLoginQrDom();
      } catch (_) {}
    }, 1400);
  }

  async function startLoginQr(fresh = false) {
    const lm = state.loginModal;
    if (!lm || lm.qrBusy) return;
    lm.qrBusy = true;
    lm.qrLoading = true;
    lm.qrError = '';
    lm.qrDataUrl = '';
    syncLoginQrDom();
    try {
      const res = await window.hongguo.auth.startQr({ fresh: !!fresh });
      if (state.loginModal !== lm) return;
      if (res && res.error) {
        lm.qrError = res.error;
        lm.qrLoading = false;
      } else {
        lm.qrDataUrl = (res && res.qrDataUrl) || '';
        lm.hint = (res && res.hint) || '';
        lm.qrLoading = false;
        lm.qrError = lm.qrDataUrl ? '' : '登录二维码加载失败，请点击重新加载';
      }
      syncLoginQrDom();
      if (lm.qrDataUrl) startLoginQrPoll();
    } catch (e) {
      if (state.loginModal === lm) {
        lm.qrError = (e && e.message) || '登录二维码加载失败';
        lm.qrLoading = false;
        syncLoginQrDom();
      }
    } finally {
      lm.qrBusy = false;
    }
  }

  function startLoginCountdown(seconds = 60) {
    const lm = state.loginModal;
    if (!lm) return;
    lm.countdown = Math.max(1, Math.round(Number(seconds) || 60));
    if (lm.countdownTimer) clearInterval(lm.countdownTimer);
    syncLoginButtonsDom();
    lm.countdownTimer = setInterval(() => {
      const cur = state.loginModal;
      if (!cur) return;
      cur.countdown = Math.max(0, cur.countdown - 1);
      syncLoginButtonsDom();
      if (cur.countdown <= 0) {
        clearInterval(cur.countdownTimer);
        cur.countdownTimer = null;
      }
    }, 1000);
  }

  async function loginSendCode() {
    const lm = state.loginModal;
    if (!lm || lm.busySend || lm.countdown > 0) return;
    const phone = String((lm.phone || '')).replace(/\D/g, '').slice(0, 11);
    lm.phone = phone;
    const phoneInput = $('#login-phone-input');
    if (phoneInput) phoneInput.value = phone;
    if (!LOGIN_PHONE_RE.test(phone)) {
      lm.error = '请输入正确的 11 位手机号';
      lm.info = '';
      syncLoginMessageDom();
      return;
    }
    lm.busySend = true;
    lm.error = '';
    lm.info = '';
    syncLoginMessageDom();
    syncLoginButtonsDom();
    try {
      const res = await window.hongguo.auth.sendCode(phone);
      if (state.loginModal !== lm) return;
      if (res && res.ok) {
        lm.info = res.message || '验证码已发送，请查收短信';
        lm.error = '';
        startLoginCountdown(Number(res.retryAfter) || 60);
        const codeInput = $('#login-code-input');
        if (codeInput) {
          try { codeInput.focus({ preventScroll: true }); } catch (_) {}
        }
      } else {
        lm.error = (res && res.message) || '验证码发送失败，请稍后重试';
        lm.info = '';
      }
      syncLoginMessageDom();
    } catch (e) {
      if (state.loginModal === lm) {
        lm.error = (e && e.message) || '验证码发送失败，请稍后重试';
        lm.info = '';
        syncLoginMessageDom();
      }
    } finally {
      lm.busySend = false;
      syncLoginButtonsDom();
    }
  }

  async function loginSubmit() {
    const lm = state.loginModal;
    if (!lm || lm.busySubmit) return;
    const phone = String((lm.phone || '')).replace(/\D/g, '').slice(0, 11);
    const code = String((lm.code || '')).replace(/\D/g, '').slice(0, 8);
    lm.phone = phone;
    lm.code = code;
    const phoneInput = $('#login-phone-input');
    const codeInput = $('#login-code-input');
    if (phoneInput) phoneInput.value = phone;
    if (codeInput) codeInput.value = code;
    if (!LOGIN_PHONE_RE.test(phone)) {
      lm.error = '请输入正确的 11 位手机号';
      lm.info = '';
      syncLoginMessageDom();
      return;
    }
    if (!/^\d{4,8}$/.test(code)) {
      lm.error = '请输入收到的短信验证码';
      lm.info = '';
      syncLoginMessageDom();
      return;
    }
    lm.busySubmit = true;
    lm.error = '';
    lm.info = '';
    syncLoginMessageDom();
    syncLoginButtonsDom();
    try {
      const res = await window.hongguo.auth.submitCode(phone, code);
      if (state.loginModal !== lm) return;
      if (res && res.ok) {
        if (res.profile) {
          applyAuthProfile(res.profile, { notify: true });
          closeModal();
        } else {
          lm.info = res.message || '登录确认中，请在手机上完成验证…';
          lm.error = '';
          syncLoginMessageDom();
        }
      } else {
        lm.error = (res && res.message) || '登录失败，请检查验证码后重试';
        lm.info = '';
        syncLoginMessageDom();
      }
    } catch (e) {
      if (state.loginModal === lm) {
        lm.error = (e && e.message) || '登录失败，请稍后重试';
        lm.info = '';
        syncLoginMessageDom();
      }
    } finally {
      if (state.loginModal === lm) {
        lm.busySubmit = false;
        syncLoginButtonsDom();
      }
    }
  }

  function openLoginModal() {
    if (isLoggedIn()) return;
    if (state.loginModal) return;
    state.loginModal = {
      tab: 'sms',
      phone: '',
      code: '',
      error: '',
      info: '',
      busySend: false,
      busySubmit: false,
      countdown: 0,
      countdownTimer: null,
      qrBusy: false,
      qrLoading: false,
      qrError: '',
      qrDataUrl: '',
      hint: '',
      qrPoll: null,
    };
    renderLoginModal();
    // 提前准备二维码，切到扫码登录时可立即显示
    startLoginQr(false);
  }

  function doLogin() {
    openLoginModal();
  }

  function doLogout() {
    if (state.authBusy) return;
    confirmDialog({
      title: '退出登录',
      text: '确定要退出当前红果账号吗？本地观看记录和已下载文件不会受影响。',
      confirmText: '退出登录',
      danger: true,
      onConfirm: async () => {
        try {
          await window.hongguo.auth.logout();
          state.profile = null;
          resetAccountLibrary();
          state.favoritesTab = 'local';
          state.historyTab = 'local';
          closeModal();
          renderAccountSlot();
          showToast('已退出登录', 'success');
          if (state.page === 'detail') renderPage();
          if (state.page === 'me') renderMe();
          if (state.page === 'favorites') renderFavorites();
          if (state.page === 'history') renderHistory();
        } catch (e) {
          showToast((e && e.message) || '退出登录失败，请稍后重试', 'error');
        }
      },
    });
  }

  /* ---------------- 详情 ---------------- */

  function applyAuthProfile(profile, options = {}) {
    const prev = state.profile;
    const prevLogged = isLoggedIn();
    const prevId = prev && prev.userId ? String(prev.userId) : '';
    const next = profile || null;
    const nextId = next && next.userId ? String(next.userId) : '';
    const nowLogged = !!(next && (next.nickname || next.userId));
    state.profile = next;
    if (!nowLogged || !prevLogged || (prevId && nextId && prevId !== nextId)) {
      resetAccountLibrary();
      if (nowLogged) {
        state.favoritesTab = 'account-favorites';
        state.historyTab = 'account-history';
      } else {
        state.favoritesTab = 'local';
        state.historyTab = 'local';
      }
    }
    state.authBusy = false;
    renderAccountSlot();
    if (nowLogged && (!prevLogged || (prevId && nextId && prevId !== nextId))) {
      setTimeout(() => { syncAccountSnapshot(false, { silent: true }); }, 80);
      setTimeout(() => { refreshCloudStatus(); }, 300);
    }
    if (!nowLogged) state.cloud = { ...state.cloud, signedIn: false, syncEnabled: false, busy: false };
    if (state.loginModal && nowLogged) {
      closeModal();
      if (options.notify !== false) showToast(`登录成功：${(next && next.nickname) || '已登录'}`, 'success');
    }
    if (state.page === 'detail') renderPage();
    else if (state.page === 'me') renderMe();
    else if (state.page === 'favorites') renderFavorites();
    else if (state.page === 'history') renderHistory();
    else if (state.page === 'home') renderHomeContent();
  }

  async function renderDetail(seriesId, params = {}) {
    const token = ++state.viewToken;
    if (!seriesId) {
      navigateRoot('home');
      return;
    }
    if (state.detailSeriesId !== seriesId) {
      state.detailSeriesId = seriesId;
      const prevResume = state.history.find((h) => String(h.series_id) === String(seriesId) && h.progress > 2);
      state.detailRangeStart = prevResume ? Math.floor((Math.max(1, prevResume.item_index) - 1) / EP_PAGE_SIZE) * EP_PAGE_SIZE : 0;
    }
    setView(`<div class="page-wrap">${renderLoadingBlock('正在加载剧集详情…')}</div>`);
    try {
      const { detail, episodes } = await getSeriesData(seriesId, params.force);
      if (token !== state.viewToken || state.page !== 'detail') return;
      state.currentDetail = { series: detail.series, recommendations: detail.recommendations || [], episodes: episodes.items };
      renderDetailContent();
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'detail') return;
      renderError(e.message || '详情加载失败');
    }
  }

  function renderDetailContent() {
    const ctx = state.currentDetail;
    if (!ctx) return;
    const s = ctx.series;
    const eps = ctx.episodes;
    const freeCount = freeCountFor(s, eps);
    const episodesIncomplete = eps.some((ep) => ep && !ep.item_id);
    const resume = state.history.find((h) => h.series_id === s.series_id && h.progress > 2);
    const startEp = resume ? Math.min(Math.max(1, resume.item_index), eps.length || 1) : 1;
    const ratings = s.rating !== null && s.rating !== undefined ? Number(s.rating).toFixed(1) : '';
    const rangeStart = clampEpisodeRange(state.detailRangeStart, eps.length);
    state.detailRangeStart = rangeStart;
    const visibleEps = eps.slice(rangeStart, rangeStart + EP_PAGE_SIZE);

    const epButtons = eps.length
      ? visibleEps
          .map((ep, i) => {
            const idx = rangeStart + i;
            const n = idx + 1;
            const locked = n > freeCount || !ep.item_id;
            return `<button class="ep-btn ${locked ? 'locked' : ''}" data-action="ep-click" data-ep-index="${idx}" title="第 ${n} 集${locked ? '（受限）' : ''}">
              <span>${n}</span>${locked ? `<i class="ep-lock">${ICON('lock')}</i>` : ''}
            </button>`;
          })
          .join('')
      : '<div class="muted">暂无分集信息</div>';
    const detailRangeTabs = rangeTabsHTML(eps.length, rangeStart, 'detail-range');

    const isFav = state.favorites.some((f) => String(f.series_id) === String(s.series_id));
    const isLiked = state.likes.some((f) => String(f.series_id) === String(s.series_id));
    const reviewsHTML = (s.reviews || []).length
      ? `<section class="section">
          <div class="section-head"><h2>热门剧评</h2><span class="section-sub">${s.reviews.length} 条精选</span></div>
          <div class="review-grid">${s.reviews
            .map(
              (r) => `<div class="review-card">
                <div class="review-head">
                  ${r.user_avatar ? `<img class="review-avatar" src="${esc(imgUrl(r.user_avatar))}" alt="" />` : `<span class="review-avatar ph"></span>`}
                  <div class="review-user"><div class="review-name">${esc(r.user_name)}</div><div class="review-star">${ICON('star')}${r.rating ? r.rating + ' 分' : '推荐'}</div></div>
                  <div class="review-digg">赞 ${esc(r.digg_count)}</div>
                </div>
                <p class="review-text">${esc(r.content)}</p>
              </div>`
            )
            .join('')}</div>
        </section>`
      : '';

    const recHTML = (ctx.recommendations || []).length
      ? `<section class="section">
          <div class="section-head"><h2>猜你想看</h2></div>
          <div class="card-grid">${ctx.recommendations.slice(0, 12).map(seriesCard).join('')}</div>
        </section>`
      : '';

    setView(`<div class="detail-page">
      <div class="detail-backdrop">${coverTag(s.cover, 'detail-bg')}</div>
      <div class="detail-scroll">
        <div class="detail-topbar"><button class="btn subtle" data-action="back">${ICON('back')}<span>返回</span></button></div>
        <div class="detail-head">
          <div class="detail-cover">${coverTag(s.cover, 'detail-cover-img')}<span class="dc-badge">${esc(s.right_text || '')}</span></div>
          <div class="detail-info">
            <h1 class="detail-title">${esc(s.name)}</h1>
            <div class="detail-meta-row">
              ${ratings ? `<span class="score-badge">${ICON('star')}${ratings} 分</span>` : ''}
              ${s.right_text ? `<span class="meta-pill">${esc(s.right_text)}</span>` : ''}
              ${s.hot_text ? `<span class="meta-pill">${esc(s.hot_text)}</span>` : ''}
              ${s.like_count ? `<span class="meta-plain">${fmtCount(s.like_count)} 点赞</span>` : ''}
            </div>
            <div class="detail-tags">${tagsHTML(s.tags, 8)}</div>
            <p class="detail-intro">${esc(s.intro || '暂无简介')}</p>
            <div class="detail-actions">
              <button class="btn primary lg" data-action="detail-play" data-ep-index="${startEp - 1}">${ICON('play')}<span>${
                resume ? `继续第 ${startEp} 集 · ${fmtTime(resume.progress)}` : '播放第 1 集'
              }</span></button>
              ${
                resume && startEp !== 1
                  ? `<button class="btn ghost lg" data-action="detail-play" data-ep-index="0">${ICON('film')}<span>从第 1 集开始</span></button>`
                  : ''
              }
              <button class="btn ghost lg like-btn ${isLiked ? 'active' : ''}" data-action="toggle-like" data-series-id="${esc(s.series_id)}"><span class="ico">${ICON('heart')}</span><span>${isLiked ? '已点赞' : '点赞'}</span></button>
              <button class="btn ghost lg fav-btn ${isFav ? 'active' : ''}" data-action="toggle-fav" data-series-id="${esc(s.series_id)}">${ICON(isFav ? 'check' : 'star')}<span>${isFav ? '已收藏' : '收藏'}</span></button>
            </div>
            <div class="detail-facts">
              <span>共 ${s.episode_cnt || eps.length} 集</span>
              ${freeCount ? `<span>${freeCount < eps.length ? `前 ${freeCount} 集可试看` : `全 ${freeCount} 集可播放`}</span>` : ''}
              ${s.record_number ? `<span>${esc(s.record_number)}</span>` : ''}
            </div>
          </div>
        </div>

        <section class="section detail-cast-section">
          <div class="section-head"><h2>演职员</h2><span class="section-sub">点击主创可进入个人主页</span></div>
          <div class="detail-cast" id="detail-cast">${
            state.detailCastCache.has(String(s.series_id))
              ? renderCastItems(state.detailCastCache.get(String(s.series_id)))
              : renderLoadingBlock('正在加载演职员…')
          }</div>
        </section>

        <section class="section detail-ep-section">
          <div class="section-head"><h2>选集</h2><span class="section-sub">${
            episodesIncomplete
              ? `完整分集接口这次未返回数据，当前仅前 ${freeCount} 集可播放`
              : `共 ${eps.length} 集${freeCount < eps.length ? (freeCount > 0 ? `，官网网页端仅开放前 ${freeCount} 集` : '，当前无可播放分集') : '，均已开放'}`
          }</span></div>
          ${detailRangeTabs}
          <div class="episode-grid">${epButtons}</div>
          ${
            episodesIncomplete
              ? `<div class="side-ep-note side-ep-note-action">${ICON('info')}<span>App 完整分集这次没有返回，当前显示官网试看的前 ${freeCount} 集；通常稍后重试即可恢复。</span><button class="btn small ghost" data-action="detail-refresh-episodes" data-series-id="${esc(s.series_id)}">${ICON('refresh')}<span>重新获取完整分集</span></button></div>`
              : ''
          }
          <div class="ep-summary-box" id="detail-ep-summary">${renderEpSummaryInner(rangeStart)}</div>
        </section>

        ${reviewsHTML}
        ${recHTML}
      </div>
    </div>`);
    if (!state.detailCastCache.has(String(s.series_id))) loadDetailCast(s.series_id);
    prewarmDetailCurrent(s.series_id, eps, startEp - 1);
  }

  /** 详情页打开后后台预解密当前续播/首集：点“播放”时通常直接命中缓存。 */
  function prewarmDetailCurrent(seriesId, episodes, index) {
    if (!seriesId || !Array.isArray(episodes) || state.settings.preloadNext === false) return;
    const ep = episodes[Math.max(0, Math.min(Number(index) || 0, episodes.length - 1))];
    if (!ep || !ep.item_id) return;
    const definition = ['720p', '480p', '360p'].includes(state.settings.definition) ? state.settings.definition : '720p';
    const key = `${ep.item_id}:${definition}`;
    if (state.detailPrewarmTried.has(key)) return;
    state.detailPrewarmTried.add(key);
    window.hongguo.stream.prewarm({ itemId: String(ep.item_id), definition }).catch(() => {});
  }

  function updateFavoriteButtons(seriesId) {
    const fav = state.favorites.some((f) => String(f.series_id) === String(seriesId));
    $$('[data-action="toggle-fav"]').forEach((btn) => {
      if (String(btn.dataset.seriesId) !== String(seriesId)) return;
      btn.classList.toggle('active', fav);
      btn.innerHTML = `${ICON(fav ? 'check' : 'star')}<span>${fav ? '已收藏' : '收藏'}</span>`;
    });
    if (state.page === 'player' && state.player && String(state.player.series.series_id || '') === String(seriesId)) syncPlayerRailState(state.player);
  }

  async function toggleFavoriteSeries(seriesId) {
    const sid = String(seriesId);
    const exists = state.favorites.some((f) => String(f.series_id) === sid);
    try {
      if (exists) {
        state.favorites = await window.hongguo.favorites.remove(sid);
        showToast('已移出我的片单', 'info');
      } else {
        const s = (state.currentDetail && String(state.currentDetail.series.series_id) === sid && state.currentDetail.series) || {};
        const item = state.feedEntries.get(sid) || {};
        state.favorites = await window.hongguo.favorites.add({
          series_id: sid,
          series_name: s.name || item.name || '未命名短剧',
          series_cover: s.cover || item.cover || '',
          intro: s.intro || item.intro || '',
          episode_cnt: Number(s.episode_cnt || item.episode_cnt || 0),
          tags: s.tags || item.tags || [],
          right_text: s.right_text || item.right_text || '',
        });
        showToast('已加入我的片单', 'success');
      }
      state.personalized = null;
      updateFavoriteButtons(sid);
      if (isLoggedIn()) {
        syncCloudWrite('收藏', () => window.hongguo.cloud.setFavorite(sid, !exists));
      }
      if (state.page === 'favorites') renderFavorites();
    } catch (e) {
      showToast((e && e.message) || '收藏操作失败', 'error');
    }
  }

  function renderEpSummaryInner(index) {
    const ctx = state.currentDetail;
    if (!ctx) return '';
    const ep = ctx.episodes[index];
    if (!ep) return '';
    return `<div class="es-label">${ICON('film')}<span>第 ${index + 1} 集剧情</span></div><p class="es-text">${esc(ep.summary || '暂无剧情简介')}</p>`;
  }

  function updateEpSummary(index) {
    const el = $('#detail-ep-summary');
    if (el) el.innerHTML = renderEpSummaryInner(index);
  }

  async function refreshPlayerEpisodes() {
    const p = state.player;
    if (!p) return;
    const sid = String(p.series.series_id || '');
    if (!sid) return;
    const curEp = p.episodes[p.index];
    const curItemId = curEp && curEp.item_id ? String(curEp.item_id) : '';
    showToast('正在重新获取完整分集…', 'info');
    try {
      const { detail, episodes } = await getSeriesData(sid, true);
      if (state.player !== p) return;
      const items = (episodes && episodes.items) || [];
      if (!items.length) {
        showToast('仍未获取到分集，请稍后再试', 'error');
        return;
      }
      p.series = { ...p.series, ...(detail.series || {}) };
      p.episodes = items;
      if (curItemId) {
        const same = items.findIndex((e) => String(e.item_id || '') === curItemId);
        p.index = same >= 0 ? same : Math.min(p.index, items.length - 1);
      } else {
        p.index = Math.min(p.index, items.length - 1);
      }
      p.epRangeStart = clampEpisodeRange(p.index, items.length);
      populatePlayerHeader();
      renderSidePanel();
      const available = freeCountFor(p.series, p.episodes);
      if (available >= items.length) showToast(`已恢复完整分集（共 ${items.length} 集）`, 'success');
      else showToast(`完整分集接口仍受限，当前可播放前 ${available} 集，请稍后再试`, 'error');
    } catch (e) {
      showToast((e && e.message) || '重新获取完整分集失败', 'error');
    }
  }

  async function refreshDetailEpisodes() {
    const ctx = state.currentDetail;
    const sid = String((ctx && ctx.series && ctx.series.series_id) || state.detailSeriesId || '');
    if (!sid) return;
    showToast('正在重新获取完整分集…', 'info');
    try {
      const { detail, episodes } = await getSeriesData(sid, true);
      if (state.page !== 'detail' || String(state.detailSeriesId) !== sid) return;
      state.currentDetail = { series: detail.series, recommendations: detail.recommendations || [], episodes: episodes.items || [] };
      renderDetailContent();
      const available = freeCountFor(detail.series, episodes.items || []);
      if (episodes.items && episodes.items.length && available >= episodes.items.length) {
        showToast(`已恢复完整分集（共 ${episodes.items.length} 集）`, 'success');
      } else {
        showToast('完整分集接口仍未返回，请稍后再试', 'error');
      }
    } catch (e) {
      showToast((e && e.message) || '重新获取完整分集失败', 'error');
    }
  }

  async function playFromDetail(epIndex, startTime = 0) {
    const ctx = state.currentDetail;
    if (!ctx) return;
    const eps = ctx.episodes;
    if (!eps.length) {
      showToast('该剧暂无分集信息', 'error');
      return;
    }
    const idx = Math.max(0, Math.min(Number(epIndex) || 0, eps.length - 1));
    const freeCount = freeCountFor(ctx.series, eps);
    if (!eps[idx].item_id || (idx + 1 > freeCount && !startTime)) {
      showRestrictedToast(idx + 1, freeCount, !eps[idx].item_id);
      return;
    }
    await openPlayer({
      series: ctx.series,
      episodes: eps,
      index: idx,
      startTime,
      definition: state.settings.definition,
      entry: state.feedEntries.get(ctx.series.series_id),
    });
  }

  async function openCardSeries(seriesId, epIndex = 0, startTime = 0) {
    try {
      const { detail, episodes } = await getSeriesData(seriesId);
      if (!episodes.items.length) {
        showToast('该剧暂无分集信息', 'error');
        return;
      }
      const idx = Math.max(0, Math.min(epIndex, episodes.items.length - 1));
      const freeCount = freeCountFor(detail.series, episodes.items);
      if (!episodes.items[idx].item_id || (idx + 1 > freeCount && !startTime)) {
        showRestrictedToast(idx + 1, freeCount, !episodes.items[idx].item_id);
        return;
      }
      await openPlayer({
        series: detail.series,
        episodes: episodes.items,
        index: idx,
        startTime,
        definition: state.settings.definition,
        entry: state.feedEntries.get(seriesId),
      });
    } catch (e) {
      showToast(friendlyPlayError(e), 'error');
    }
  }

  async function playHistoryEntry(seriesId, entry) {
    if (!entry) return false;
    try {
      const { detail, episodes } = await getSeriesData(seriesId);
      if (!episodes.items.length) {
        showToast('该剧暂无分集信息', 'error');
        return false;
      }
      let idx = episodes.items.findIndex((e) => String(e.item_id) === String(entry.item_id || ''));
      if (idx < 0) idx = Math.max(0, Math.min((Number(entry.item_index) || 1) - 1, episodes.items.length - 1));
      await openPlayer({
        series: detail.series,
        episodes: episodes.items,
        index: idx,
        startTime: Number(entry.progress) || 0,
        definition: entry.definition || state.settings.definition,
        entry: state.feedEntries.get(seriesId),
      });
      return true;
    } catch (e) {
      showToast(friendlyPlayError(e), 'error');
      return false;
    }
  }

  async function continueHistoryEntry(seriesId) {
    const entry = state.history.find((h) => String(h.series_id) === String(seriesId));
    if (!entry) return;
    await openSeriesInShorts(seriesId, entry);
  }

  async function continueAccountHistoryEntry(seriesId) {
    const slot = state.accountLib.history;
    const entry = (slot.items || []).find((h) => String(h.series_id) === String(seriesId));
    if (!entry) return;
    await openSeriesInShorts(seriesId, entry);
  }

  function accountHistoryRecord(seriesId) {
    const sid = String(seriesId || '');
    if (!sid) return null;
    const slot = state.accountLib.history;
    if (!slot || !slot.loaded || slot.error) return null;
    const hit = (slot.items || []).find((h) => String(h.series_id) === sid);
    return hit || null;
  }

  function localHistoryRecord(seriesId) {
    const sid = String(seriesId || '');
    if (!sid) return null;
    return (state.history || []).find((h) => String(h.series_id) === sid) || null;
  }

  function pickLatestResumeRecord(seriesId) {
    const sid = String(seriesId || '');
    const candidates = [];
    const acc = accountHistoryRecord(sid);
    const loc = localHistoryRecord(sid);
    if (acc) {
      candidates.push({
        ...acc,
        resume_source: 'account',
        resume_ts: Math.max(0, Number(acc.updated_at) || 0),
      });
    }
    if (loc) {
      candidates.push({
        ...loc,
        resume_source: 'local',
        resume_ts: Math.max(0, Number(loc.updated_at) || 0),
      });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.resume_ts - a.resume_ts);
    return candidates[0];
  }

  function combinedHistoryEntries(limit = 0) {
    const map = new Map();
    const put = (rec, source) => {
      if (!rec || !rec.series_id) return;
      const sid = String(rec.series_id);
      const item = {
        ...rec,
        series_id: sid,
        resume_source: source,
        resume_ts: Math.max(0, Number(rec.updated_at) || 0),
      };
      const prev = map.get(sid);
      if (!prev || item.resume_ts >= prev.resume_ts) map.set(sid, item);
    };
    for (const h of state.history || []) put(h, 'local');
    if (isLoggedIn()) {
      const slot = state.accountLib.history;
      if (slot && slot.loaded && !slot.error) {
        for (const h of slot.items || []) put(h, 'account');
      }
    }
    const list = Array.from(map.values()).sort((a, b) => b.resume_ts - a.resume_ts);
    return limit > 0 ? list.slice(0, limit) : list;
  }

  async function ensureHistoryForSeries(seriesId) {
    if (!isLoggedIn()) return;
    const sid = String(seriesId || '');
    if (!sid) return;
    const slot = state.accountLib.history;
    const waitIdle = async () => {
      const started = Date.now();
      while (slot.loading && Date.now() - started < 9000) {
        await new Promise((r) => setTimeout(r, 70));
      }
    };
    await waitIdle();
    if (!slot.loaded && !slot.error) {
      await loadAccountLibrary('history');
      await waitIdle();
    }
    let extra = 0;
    while (
      slot.loaded &&
      slot.hasMore &&
      !slot.error &&
      !slot.moreError &&
      extra < 3 &&
      !(slot.items || []).some((x) => String(x.series_id) === sid)
    ) {
      await loadAccountLibrary('history', { more: true });
      await waitIdle();
      extra++;
    }
  }

  async function resumeSeriesFromLibrary(seriesId) {
    const sid = String(seriesId || '');
    if (!sid || state.resumeBusy === sid) return;
    state.resumeBusy = sid;
    try {
      if (isLoggedIn()) {
        const slot = state.accountLib.history;
        const missingHere = !slot.loaded || !accountHistoryRecord(sid);
        if (missingHere && slot.hasMore && !slot.loading && slot.loaded) showToast('正在同步上次观看进度…', 'info');
        await ensureHistoryForSeries(sid);
      }
      const record = pickLatestResumeRecord(sid);
      await openSeriesInShorts(sid, record || null);
    } finally {
      if (state.resumeBusy === sid) state.resumeBusy = '';
    }
  }

  /* ---------------- 创作者主页 / App 发现 / 我的主页 ---------------- */

  const DISCOVER_TABS = [
    { key: '8', label: '找剧', icon: 'discover' },
    { key: '38', label: '真人剧', icon: 'film' },
    { key: '32', label: '漫剧', icon: 'spark' },
  ];

  function creatorAvatarHTML(creator, cls = 'creator-avatar') {
    if (creator && creator.avatar) {
      return `<img class="${cls}" src="${esc(imgUrl(creator.avatar))}" alt="" loading="lazy" draggable="false" />`;
    }
    return `<span class="${cls} short-avatar-ph">${ICON('user')}</span>`;
  }

  function creatorBadgesHTML(p) {
    const badges = [];
    if (p.is_official) badges.push('<span class="creator-badge official">官方认证</span>');
    if (p.is_blue_vip) badges.push('<span class="creator-badge vip">蓝 V</span>');
    if (p.role) badges.push(`<span class="chip">${esc(p.role)}</span>`);
    return badges.join('');
  }

  async function renderCreator(userId, params = {}) {
    const token = ++state.viewToken;
    const uid = String(userId || '');
    if (!uid) {
      navigateRoot('home');
      return;
    }
    setView(`<div class="page-wrap creator-loading">${renderLoadingBlock('正在加载创作者主页…')}</div>`);
    try {
      const [profile, works] = await Promise.all([
        window.hongguo.api.getCreatorProfile(uid),
        window.hongguo.api.getCreatorWorks(uid, { count: 20, offset: 0 }),
      ]);
      if (token !== state.viewToken || state.page !== 'creator') return;
      state.creator = {
        userId: uid,
        profile,
        works: works.items || [],
        cursor: works.next_cursor || '',
        hasMore: !!works.has_more,
        total: Number(works.total) || (works.items || []).length,
        loadingMore: false,
      };
      renderCreatorContent();
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'creator') return;
      const fallback = params.name ? `「${params.name}」` : '该创作者';
      setView(`<div class="error-state">
        <div class="err-ico">${ICON('alert')}</div>
        <div class="err-title">创作者主页加载失败</div>
        <div class="err-msg">${esc(`${fallback}的主页暂时无法打开：${(e && e.message) || '未知错误'}`)}</div>
        <div class="err-actions">
          <button class="btn primary" data-action="retry">${ICON('refresh')}<span>重试</span></button>
          <button class="btn ghost" data-action="back">${ICON('back')}<span>返回</span></button>
        </div>
      </div>`);
    }
  }

  function renderCreatorContent(keepScroll = false) {
    const ctx = state.creator;
    if (!ctx) return;
    const p = ctx.profile || {};
    const works = ctx.works || [];
    const scrollTop = els.view.scrollTop;
    const bg = (p.bg_covers && p.bg_covers[0]) || (works[0] && works[0].cover) || '';
    const bgSeriesId = works[0] ? works[0].series_id : '';
    const fans = p.fans_num === null || p.fans_num === undefined ? '—' : fmtCount(p.fans_num);
    const follows = p.follow_user_num === null || p.follow_user_num === undefined ? '—' : fmtCount(p.follow_user_num);
    const workTotal = ctx.total || works.length;
    const followed = state.follows.some((f) => String(f.user_id) === String(ctx.userId));
    const worksHTML = works.length
      ? `<div class="card-grid">${works.map((item) => seriesCard(item)).join('')}</div>`
      : emptyState('film', '暂无公开作品', '该创作者还没有公开展示的短剧作品', '', '');
    setView(`<div class="creator-page">
      <div class="creator-hero">
        <div class="creator-hero-bg">${bg ? coverTag(bg, 'creator-bg', bgSeriesId) : ''}</div>
        <div class="creator-hero-shade"></div>
        <div class="creator-topbar">
          <button class="btn subtle" data-action="back">${ICON('back')}<span>返回</span></button>
        </div>
        <div class="creator-head">
          <div class="creator-avatar-wrap">${creatorAvatarHTML(p)}</div>
          <div class="creator-main">
            <h1 class="creator-name">${esc(p.name || '创作者')}</h1>
            <div class="creator-tag-row">${creatorBadgesHTML(p)}</div>
            <p class="creator-desc">${esc(p.description || '这位创作者还没有填写简介。')}</p>
            <div class="creator-stats">
              <div class="cstat"><b>${esc(fans)}</b><span>粉丝</span></div>
              <div class="cstat"><b>${esc(follows)}</b><span>关注</span></div>
              <div class="cstat"><b>${esc(fmtCount(workTotal))}</b><span>作品</span></div>
            </div>
          </div>
          <div class="creator-actions">
            <button class="btn ${followed ? 'ghost' : 'primary'} lg follow-btn ${followed ? 'active' : ''}" data-action="creator-follow" data-user-id="${esc(ctx.userId)}">${ICON(followed ? 'check' : 'heart')}<span>${followed ? '已关注' : '关注'}</span></button>
            <button class="btn ghost lg" data-action="creator-refresh">${ICON('refresh')}<span>刷新</span></button>
          </div>
        </div>
      </div>
      <div class="creator-body">
        <section class="section">
          <div class="section-head">
            <h2>全部作品</h2>
            <span class="section-sub">共 ${esc(String(workTotal))} 部</span>
          </div>
          ${worksHTML}
          ${ctx.hasMore ? `<div class="load-more-wrap"><button class="btn ghost" data-action="creator-more" ${ctx.loadingMore ? 'disabled' : ''}>${ICON('refresh')}<span>${ctx.loadingMore ? '正在加载…' : '加载更多作品'}</span></button></div>` : ''}
        </section>
      </div>
    </div>`);
    if (keepScroll) els.view.scrollTop = scrollTop;
  }

  async function loadMoreCreatorWorks() {
    const ctx = state.creator;
    if (!ctx || ctx.loadingMore || !ctx.hasMore) return;
    ctx.loadingMore = true;
    renderCreatorContent(true);
    try {
      const res = await window.hongguo.api.getCreatorWorks(ctx.userId, {
        count: 20,
        offset: ctx.works.length,
        cursor: ctx.cursor || undefined,
      });
      const seen = new Set(ctx.works.map((w) => String(w.series_id)));
      for (const it of res.items || []) {
        if (!it || !it.series_id || seen.has(String(it.series_id))) continue;
        seen.add(String(it.series_id));
        ctx.works.push(it);
      }
      ctx.cursor = res.next_cursor || '';
      ctx.hasMore = !!res.has_more && (res.items || []).length > 0;
      ctx.total = Number(res.total) || ctx.total || ctx.works.length;
      ctx.loadingMore = false;
      if (state.page === 'creator') renderCreatorContent(true);
    } catch (e) {
      ctx.loadingMore = false;
      if (state.page === 'creator') renderCreatorContent(true);
      showToast((e && e.message) || '更多作品加载失败', 'error');
    }
  }

  function discoverTabsHTML(active) {
    return `<div class="pill-tabs discover-tabs">${DISCOVER_TABS.map(
      (t) => `<button class="pill ${t.key === active ? 'active' : ''}" type="button" data-action="discover-tab" data-tab="${t.key}">${t.label}</button>`
    ).join('')}</div>`;
  }

  function discoverShellHTML(tab, body) {
    return `<div class="page-wrap discover-page">
      <div class="page-head">
        <div>
          <div class="page-eyebrow">HONGGUO APP</div>
          <h1 class="page-title">App 发现</h1>
          <p class="page-sub">同步红果短剧 App 书城的找剧、真人剧与漫剧栏目，封面与内容来自 App 接口</p>
        </div>
        <div class="page-actions">
          <button class="btn ghost" type="button" data-action="discover-refresh">${ICON('refresh')}<span>刷新</span></button>
        </div>
      </div>
      ${discoverTabsHTML(tab)}
      <div id="discover-body">${body}</div>
    </div>`;
  }

  async function renderDiscover(force = false) {
    const token = ++state.viewToken;
    const tab = state.discoverTab || '8';
    if (!force && state.discoverCache.has(tab)) {
      renderDiscoverContent();
      return;
    }
    setView(discoverShellHTML(tab, `<div class="loading-block"><span class="spinner"></span><span>正在加载 App 书城…</span></div>`));
    try {
      const data = await window.hongguo.api.getBookmall(tab);
      if (token !== state.viewToken || state.page !== 'discover' || state.discoverTab !== tab) return;
      state.discoverCache.set(tab, data);
      renderDiscoverContent();
    } catch (e) {
      if (token !== state.viewToken || state.page !== 'discover' || state.discoverTab !== tab) return;
      setView(
        discoverShellHTML(
          tab,
          `<div class="error-state compact">
            <div class="err-ico">${ICON('alert')}</div>
            <div class="err-title">App 发现加载失败</div>
            <div class="err-msg">${esc((e && e.message) || '未知错误')}</div>
            <button class="btn primary" data-action="discover-refresh">${ICON('refresh')}<span>重试</span></button>
          </div>`
        )
      );
    }
  }

  function renderDiscoverContent() {
    const tab = state.discoverTab || '8';
    const data = state.discoverCache.get(tab);
    if (!data) {
      renderDiscover(true);
      return;
    }
    const items = data.items || [];
    let body = '';
    if (!items.length) {
      body = emptyState('film', '当前栏目暂无内容', 'App 书城这次没有返回可展示的短剧，可以刷新或切换栏目看看', '刷新', 'discover-refresh');
    } else {
      const groups = new Map();
      for (const item of items) {
        const key = item.module || '精选推荐';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
      if (groups.size > 1) {
        body = Array.from(groups.entries())
          .map(
            ([name, list]) => `<section class="section discover-section">
              <div class="section-head"><h2>${esc(name)}</h2><span class="section-sub">${list.length} 部</span></div>
              <div class="card-grid">${list.map((item) => seriesCard(item)).join('')}</div>
            </section>`
          )
          .join('');
      } else {
        body = `<section class="section"><div class="section-head"><h2>${esc(data.title || '精选推荐')}</h2><span class="section-sub">${items.length} 部</span></div><div class="card-grid">${items.map((item) => seriesCard(item)).join('')}</div></section>`;
      }
    }
    setView(discoverShellHTML(tab, body));
  }

  function updateCloudSyncUI() {
    const syncOn = !!(state.cloud.signedIn && state.cloud.syncEnabled);
    const btn = $('[data-action="cloud-toggle-sync"]');
    if (btn) {
      btn.classList.toggle('active', syncOn);
      const label = btn.querySelector('[data-cloud-sync-label]');
      if (label) label.textContent = syncOn ? '云端进度：已开启' : '开启云端进度同步';
    }
    const prog = $('[data-cloud-progress-text]');
    if (prog) {
      prog.textContent = state.cloud.progress.uploading
        ? '正在回传观看进度…'
        : state.cloud.progress.pending > 0
          ? `${state.cloud.progress.pending} 条进度待回传`
          : syncOn ? '云端进度同步已开启' : '云端进度同步未开启';
    }
    const chip = $('#cloud-sync-chip');
    if (chip) chip.lastChild.textContent = state.cloud.progress.uploading ? '同步中' : syncOn ? '云端双向同步' : '账号云端未开启';
    const uploadBtn = $('[data-action="cloud-upload-history"]');
    if (uploadBtn) uploadBtn.disabled = !syncOn;
  }

  function renderMe() {
    const p = state.profile;
    const logged = isLoggedIn();
    const st = watchStatsSummary(state.stats);
    const initial = logged ? String(p.nickname || '用').trim().slice(0, 1) || '用' : '访';
    const avatarHTML =
      logged && p.avatarUrl
        ? `<img src="${esc(imgUrl(p.avatarUrl))}" alt="" loading="lazy" draggable="false" /><span>${esc(initial)}</span>`
        : `<span>${esc(initial)}</span>`;
    const favAcc = state.accountLib.favorites;
    const likeAcc = state.accountLib.likes;
    const hisAcc = state.accountLib.history;
    const accKinds = ['favorites', 'likes', 'history'];
    const accSlots = { favorites: favAcc, likes: likeAcc, history: hisAcc };
    const anyLoading = accKinds.some((k) => accSlots[k].loading);
    const allAccLoaded = accKinds.every((k) => accSlots[k].loaded);
    const anyAccError = accKinds.some((k) => !!accSlots[k].error);
    const cloudOn = !!state.cloud.signedIn;
    const cloudSyncOn = cloudOn && !!state.cloud.syncEnabled;
    const cloudProgressText = state.cloud.progress.uploading
      ? '正在回传观看进度…'
      : state.cloud.progress.pending > 0
        ? `${state.cloud.progress.pending} 条进度待回传`
        : cloudSyncOn
          ? '云端进度同步已开启'
          : cloudOn
            ? '云端进度同步未开启'
            : '登录后建立账号云端会话';
    const accSummary = !logged
      ? '登录后读取红果账号的收藏、喜欢与观看历史'
      : anyAccError && !allAccLoaded
        ? '部分账号数据读取失败，可点开重试或重新登录'
        : allAccLoaded
          ? `${state.accountSyncOffline ? '当前显示上次缓存的账号数据' : '收藏、喜欢、关注与观看进度已与红果账号双向同步'}${state.accountSyncAt ? ` · ${new Date(state.accountSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : ''}`
          : '正在同步官网账号数据…';

    const accCard = (target, icon, title, slot) => {
      let count = '—';
      let sub = '点击查看';
      let stateClass = '';
      if (slot.loading && !slot.loaded) {
        count = '…';
        sub = '正在读取官网数据…';
        stateClass = 'loading';
      } else if (slot.loaded) {
        count = `${slot.items.length}${slot.hasMore ? '+' : ''}`;
        sub =
          target === 'history'
            ? slot.items.length
              ? `已加载 ${slot.items.length} 部${slot.hasMore ? '，可继续加载' : ''}`
              : '暂无账号观看历史'
            : target === 'likes'
              ? slot.items.length
                ? `已加载 ${slot.items.length} 部${slot.hasMore ? '，可继续加载' : ''}`
                : '暂无账号喜欢'
              : slot.items.length
                ? `已加载 ${slot.items.length} 部${slot.hasMore ? '，可继续加载' : ''}`
                : '暂无账号收藏';
        stateClass = 'ready';
      } else if (slot.error) {
        count = '—';
        sub = slot.code === 'AUTH_REQUIRED' || /登录/.test(slot.error) ? '登录态已失效，点开重新登录' : '读取失败，点开重试';
        stateClass = 'error';
      }
      return `<button class="me-acc-card ${stateClass}" type="button" data-action="me-open-account" data-target="${target}" title="打开${esc(title)}">
        <span class="me-acc-top">
          <span class="me-acc-ico me-acc-ico-${target}">${ICON(icon)}</span>
          <span class="me-acc-arrow">${ICON('chevron-right')}</span>
        </span>
        <span class="me-acc-count">${esc(count)}</span>
        <span class="me-acc-title">${esc(title)}</span>
        <span class="me-acc-sub">${esc(sub)}</span>
      </button>`;
    };

    const statItems = [
      { icon: 'clock', value: fmtWatchDuration(st.todaySec), label: '今日观看' },
      { icon: 'history', value: fmtWatchDuration(st.weekSec), label: '近 7 天' },
      { icon: 'play', value: fmtWatchDuration(st.totalSec), label: '累计观看' },
      { icon: 'spark', value: `${st.streak} 天`, label: '连续观看' },
    ];

    const activeDl = (state.downloads || []).filter((d) => ['queued', 'fetching', 'downloading', 'muxing'].includes(d.status)).length;
    const dlSub = activeDl
      ? `${activeDl} 个进行中 · 共 ${state.downloads.length} 个任务`
      : state.downloads.length
        ? `共 ${state.downloads.length} 个任务`
        : '暂无下载任务';
    const recent = combinedHistoryEntries(3);
    const recentHTML = recent.length
      ? `<div class="me-recent-grid">${recent
          .map((h) => {
            const pct = h.duration > 0 ? Math.min(100, (h.progress / h.duration) * 100) : 0;
            const epNo = Math.max(1, Number(h.item_index) || 1);
            return `<button class="me-recent-card" type="button" data-action="resume-latest" data-series-id="${esc(h.series_id)}" title="继续播放 ${esc(h.series_name)}">
              <span class="me-recent-cover">${coverTag(h.series_cover, 'me-recent-img')}<span class="me-recent-ep">第 ${epNo} 集</span><span class="me-recent-play">${ICON('play')}</span></span>
              <span class="me-recent-info">
                <b class="me-recent-title">${esc(h.series_name)}</b>
                <span class="me-recent-sub">第 ${epNo} 集 · ${h.resume_source === 'account' ? '账号进度' : '本机进度'} · 看到 ${fmtTime(h.progress)}</span>
                <span class="me-recent-bar"><i style="width:${pct.toFixed(1)}%"></i></span>
                <span class="me-recent-cta"><span>继续播放</span>${ICON('chevron-right')}</span>
              </span>
            </button>`;
          })
          .join('')}</div>`
      : `<div class="me-recent-empty">
          <span class="me-recent-empty-ico">${ICON('play')}</span>
          <div class="me-recent-empty-text"><b>还没有最近观看</b><span>开始播放任意短剧后，这里会显示续播入口。</span></div>
          <button class="btn primary small" type="button" data-action="me-nav" data-page="shorts">去刷剧</button>
        </div>`;

    setView(`<div class="page-wrap me-page">
      <div class="page-head me-page-head">
        <div>
          <h1 class="page-title">我的主页</h1>
          <p class="page-sub">管理账号同步、本机片单与观看记录</p>
        </div>
      </div>

      <section class="me-hero me-hero-v2${logged ? '' : ' guest'}">
        <div class="me-hero-glow me-hero-glow-a"></div>
        <div class="me-hero-glow me-hero-glow-b"></div>
        <div class="me-hero-main">
          <div class="me-avatar-wrap">
            <div class="me-avatar">${avatarHTML}</div>
            <span class="me-avatar-dot${logged ? ' on' : ''}" title="${logged ? '已登录红果账号' : '未登录'}"></span>
          </div>
          <div class="me-identity">
            <div class="me-name-row">
              <span class="me-name">${logged ? esc(p.nickname || '红果用户') : '本地访客'}</span>
              <span class="me-badge${logged ? ' on' : ' guest'}">${logged ? `${ICON('check')}<span>已登录</span>` : '<span>未登录</span>'}</span>
            </div>
            <div class="me-handle">${logged ? '红果账号' : '登录红果账号，同步收藏、喜欢与观看历史'}</div>
            <div class="me-sub">${logged ? '收藏、点赞、关注与观看进度会同步到红果账号，本机同时保留一份数据。' : '未登录时，观看记录、片单与下载都保存在本机。'}</div>
          </div>
          <div class="me-actions">
            ${
              logged
                ? `<button class="btn ghost cloud-sync-btn${cloudSyncOn ? ' active' : ''}" type="button" data-action="cloud-toggle-sync" ${state.cloud.busy ? 'disabled' : ''}>${ICON(cloudSyncOn ? 'check' : 'refresh')}<span data-cloud-sync-label>${cloudSyncOn ? '云端进度：已开启' : '开启云端进度同步'}</span></button>
                   <button class="btn ghost" type="button" data-action="me-refresh-account" ${anyLoading ? 'disabled' : ''}>${ICON('refresh')}<span>${anyLoading ? '同步中…' : '刷新账号数据'}</span></button>
                   <button class="btn ghost" type="button" data-action="auth-logout">${ICON('logout')}<span>退出登录</span></button>`
                : `<button class="btn primary" type="button" data-action="auth-login" ${state.authBusy ? 'disabled' : ''}>${ICON('user')}<span>登录账号</span></button>`
            }
          </div>
        </div>
        <div class="me-stat-strip" title="本机观看统计，仅保存在此电脑">
          ${statItems
            .map(
              (it) => `<div class="me-stat-cell">
                <span class="me-stat-icon">${ICON(it.icon)}</span>
                <span class="me-stat-copy"><b>${esc(it.value)}</b><span>${esc(it.label)}</span></span>
              </div>`
            )
            .join('')}
        </div>
      </section>

      <section class="section me-section">
        <div class="section-head me-section-head">
          <div class="me-sec-title">
            <h2>红果账号</h2>
            <span class="section-sub">${esc(accSummary)}</span>
          </div>
          ${logged ? `<span id="cloud-sync-chip" class="me-sync-chip${anyLoading || state.cloud.progress.uploading ? ' syncing' : ''}"><i></i>${anyLoading || state.cloud.progress.uploading ? '同步中' : state.accountSyncOffline ? '离线缓存' : cloudSyncOn ? '云端双向同步' : '账号云端未开启'}</span>` : ''}
        </div>
        ${
          logged
            ? `<div class="me-acc-grid">
                ${accCard('favorites', 'star', '账号收藏', favAcc)}
                ${accCard('likes', 'heart', '账号喜欢', likeAcc)}
                ${accCard('history', 'history', '账号观看历史', hisAcc)}
              </div>
              <div class="me-cloud-bar">
                <span class="me-cloud-bar-text">${ICON('refresh')}<span data-cloud-progress-text>${esc(cloudProgressText)}</span></span>
                <button class="btn small ghost" type="button" data-action="cloud-upload-history" ${!cloudSyncOn ? 'disabled' : ''}>${ICON('arrowup')}<span>补传本机历史</span></button>
              </div>
            ` : `<div class="me-login-card">
                <span class="me-login-art">
                  <span>${ICON('star')}</span><span>${ICON('heart')}</span><span>${ICON('history')}</span>
                </span>
                <div class="me-login-text">
                  <b>登录后查看你的红果收藏、喜欢与观看历史</b>
                  <span>使用手机验证码或红果 App 扫码登录，收藏、点赞、关注与观看进度可直接同步到红果账号。</span>
                </div>
                <button class="btn primary" type="button" data-action="auth-login" ${state.authBusy ? 'disabled' : ''}>${ICON('user')}<span>登录账号</span></button>
              </div>`
        }
      </section>

      ${
        state.follows.length
          ? `<section class="section me-follow-section">
              <div class="section-head me-section-head">
                <div class="me-sec-title"><h2>我的关注</h2><span class="section-sub">本机已关注 ${state.follows.length} 位创作者 · 点击进入主页</span></div>
              </div>
              <div class="me-follow-grid">${state.follows
                .map(
                  (f) => `<div class="me-follow-card" data-action="open-creator" data-user-id="${esc(f.user_id)}" data-name="${esc(f.name || '')}" role="button" tabindex="0">
                    <span class="me-follow-avatar">${f.avatar ? `<img src="${esc(imgUrl(f.avatar))}" alt="" loading="lazy" />` : ICON('user')}</span>
                    <span class="me-follow-info"><b>${esc(f.name || '创作者')}</b><span>${esc(f.role || '创作者')}${f.fans_num !== null && f.fans_num !== undefined ? ` · ${fmtCount(f.fans_num)} 粉丝` : ''}</span></span>
                    <button class="btn small ghost" type="button" data-action="follow-remove" data-user-id="${esc(f.user_id)}">已关注</button>
                  </div>`
                )
                .join('')}</div>
            </section>`
          : ''
      }

      <div class="me-lower">
        <section class="me-panel me-local-panel">
          <div class="me-panel-head">
            <h2>本机与设置</h2>
            <span>仅保存在此电脑</span>
          </div>
          <div class="me-menu">
            <button class="me-menu-btn" type="button" data-action="me-open-local" data-page="favorites">
              <span class="me-menu-ico">${ICON('star')}</span>
              <span class="me-menu-text"><b>本机片单</b><span>${state.favorites.length ? `${state.favorites.length} 部已收藏` : '还没有本机收藏'}</span></span>
              <span class="me-menu-arrow">${ICON('chevron-right')}</span>
            </button>
            <button class="me-menu-btn" type="button" data-action="me-open-local" data-page="favorites" data-tab="local-likes">
              <span class="me-menu-ico">${ICON('heart')}</span>
              <span class="me-menu-text"><b>本机点赞</b><span>${state.likes.length ? `${state.likes.length} 部已点赞 · 参与个性化推荐` : '还没有本机点赞'}</span></span>
              <span class="me-menu-arrow">${ICON('chevron-right')}</span>
            </button>
            <button class="me-menu-btn" type="button" data-action="me-open-local" data-page="history">
              <span class="me-menu-ico">${ICON('history')}</span>
              <span class="me-menu-text"><b>本机观看记录</b><span>${state.history.length ? `${state.history.length} 部 · 继续上次进度` : '暂无本机观看记录'}</span></span>
              <span class="me-menu-arrow">${ICON('chevron-right')}</span>
            </button>
            <button class="me-menu-btn" type="button" data-action="me-nav" data-page="downloads">
              <span class="me-menu-ico">${ICON('download')}</span>
              <span class="me-menu-text"><b>下载管理</b><span>${esc(dlSub)}</span></span>
              <span class="me-menu-arrow">${ICON('chevron-right')}</span>
            </button>
            <button class="me-menu-btn" type="button" data-action="settings">
              <span class="me-menu-ico">${ICON('settings')}</span>
              <span class="me-menu-text"><b>软件设置</b><span>播放、外观与存储</span></span>
              <span class="me-menu-arrow">${ICON('chevron-right')}</span>
            </button>
          </div>
        </section>

        <section class="me-panel me-recent-panel">
          <div class="me-panel-head">
            <h2>最近观看</h2>
            ${
              state.history.length
                ? `<button class="me-link-btn" type="button" data-action="me-open-local" data-page="history"><span>查看全部</span>${ICON('chevron-right')}</button>`
                : '<span>本机播放进度</span>'
            }
          </div>
          ${recentHTML}
        </section>
      </div>
    </div>`);

    if (logged) {
      for (const kind of accKinds) {
        const slot = state.accountLib[kind];
        if (!slot.loaded && !slot.loading && !slot.error) setTimeout(() => loadAccountLibrary(kind), 0);
      }
    }
  }

  function renderCastItems(list) {
    if (!list || !list.length) return '<div class="muted cast-empty">暂无演职员信息</div>';
    return list
      .map(
        (c) => `<button class="cast-card" type="button" data-action="open-creator" data-user-id="${esc(c.user_id)}" data-name="${esc(c.name)}" title="查看 ${esc(c.name)} 的主页">
          <span class="cast-avatar">${c.avatar ? `<img class="cast-avatar-img" src="${esc(imgUrl(c.avatar))}" alt="" loading="lazy" draggable="false" />` : `<span class="cast-avatar-ph">${ICON('user')}</span>`}</span>
          <span class="cast-info">
            <span class="cast-name">${esc(c.name)}</span>
            <span class="cast-role">${esc(c.role || '主创')}</span>
          </span>
          <span class="cast-arrow">${ICON('chevron-right')}</span>
        </button>`
      )
      .join('');
  }

  function updateDetailCast(seriesId, list) {
    if (state.page !== 'detail' || String(state.params.seriesId) !== String(seriesId)) return;
    const box = $('#detail-cast');
    if (box) box.innerHTML = renderCastItems(list);
  }

  function loadDetailCast(seriesId) {
    const key = String(seriesId || '');
    if (!key) return;
    if (state.detailCastCache.has(key)) {
      updateDetailCast(key, state.detailCastCache.get(key));
      return;
    }
    window.hongguo.api
      .getCreators(key)
      .then((res) => {
        const items = (res && res.items) || [];
        state.detailCastCache.set(key, items);
        updateDetailCast(key, items);
      })
      .catch(() => {
        state.detailCastCache.set(key, []);
        updateDetailCast(key, []);
      });
  }

  /* ---------------- 红果账号收藏 / 喜欢 / 观看历史 ---------------- */

  let autoLoadCheckScheduled = false;

  function viewNearBottom() {
    const v = els.view;
    if (!v || v.classList.contains('hidden')) return false;
    return v.scrollTop + v.clientHeight >= v.scrollHeight - 280;
  }

  function scheduleAutoLoadCheck() {
    if (autoLoadCheckScheduled) return;
    autoLoadCheckScheduled = true;
    setTimeout(() => {
      autoLoadCheckScheduled = false;
      autoLoadOnScroll();
    }, 90);
  }

  function autoLoadOnScroll() {
    if (!viewNearBottom()) return;
    if (state.page === 'home' && (state.homeChannel || 'recommend') === 'recommend') {
      loadMoreHomeFeed();
      return;
    }
    if (state.page === 'favorites' && isLoggedIn()) {
      const kind = state.favoritesTab === 'account-likes' ? 'likes' : state.favoritesTab === 'account-favorites' ? 'favorites' : '';
      if (!kind) return;
      const slot = state.accountLib[kind];
      if (slot && slot.loaded && slot.hasMore && !slot.loading && !slot.moreError) loadAccountLibrary(kind, { more: true });
      return;
    }
    if (state.page === 'history' && isLoggedIn() && state.historyTab === 'account-history') {
      const slot = state.accountLib.history;
      if (slot && slot.loaded && slot.hasMore && !slot.loading && !slot.moreError) loadAccountLibrary('history', { more: true });
    }
  }

  function resetAccountLibrary() {
    state.accountLib = {
      favorites: newAccountSlot(),
      likes: newAccountSlot(),
      history: newAccountSlot(),
    };
  }

  function rerenderAccountViews() {
    const page = state.page;
    const y = els.view ? els.view.scrollTop : 0;
    if (page === 'favorites') renderFavorites();
    else if (page === 'history') renderHistory();
    else if (page === 'me') renderMe();
    else if (page === 'home') renderHomeContent();
    if (els.view && page === state.page) els.view.scrollTop = y;
    scheduleAutoLoadCheck();
  }

  function fmtAccountTime(ms) {
    const n = Number(ms);
    if (!n || !Number.isFinite(n)) return '';
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return d.getFullYear() === now.getFullYear() ? `${mm}-${dd} ${hh}:${mi}` : `${d.getFullYear()}-${mm}-${dd}`;
  }

  function accountErrorHTML(kind, slot) {
    const auth = slot.code === 'AUTH_REQUIRED' || /登录态已失效|请先登录红果账号|重新登录红果账号/.test(String(slot.error || ''));
    return `<div class="error-state compact account-error">
      <div class="err-ico">${ICON(auth ? 'user' : 'alert')}</div>
      <div class="err-title">${auth ? '需要重新登录红果账号' : '账号数据加载失败'}</div>
      <div class="err-msg">${esc(slot.error || '请稍后重试')}</div>
      <div class="account-error-actions">
        ${auth ? `<button class="btn primary" type="button" data-action="auth-login">${ICON('user')}<span>重新登录</span></button>` : ''}
        <button class="btn ghost" type="button" data-action="account-refresh" data-kind="${esc(kind)}">${ICON('refresh')}<span>重试</span></button>
      </div>
    </div>`;
  }

  function accountFooterHTML(kind, slot) {
    if (!slot.loaded) return '';
    const bits = [];
    if (slot.moreError) {
      bits.push(`<div class="account-more-error"><span>${esc(slot.moreError)}</span><button class="btn small ghost" type="button" data-action="account-more" data-kind="${esc(kind)}">重试</button></div>`);
    } else if (slot.hasMore) {
      bits.push(`<div class="auto-load-tip${slot.loading ? ' loading' : ''}" data-auto-more="${esc(kind)}">
        <span class="spinner small"></span><span>${slot.loading ? '正在加载更多…' : '继续下滑自动加载'}</span>
      </div>`);
    } else if (slot.items.length) {
      bits.push('<div class="account-end-note">已显示全部内容</div>');
    }
    if (slot.unavailable > 0) {
      bits.push(`<div class="account-end-note">另有 ${slot.unavailable} 条内容资料暂不可用</div>`);
    }
    return bits.length ? `<div class="account-list-foot">${bits.join('')}</div>` : '';
  }


  async function syncAccountSnapshot(force = false, options = {}) {
    if (!isLoggedIn()) return null;
    try {
      const snap = await window.hongguo.account.getSnapshot({ force });
      if (!snap || !snap.loggedIn) return null;
      const kinds = ['favorites', 'likes', 'history'];
      let changed = false;
      for (const kind of kinds) {
        const data = snap[kind];
        if (!data || !Array.isArray(data.items)) continue;
        const slot = state.accountLib[kind];
        if (!slot || slot.loading) continue;
        slot.items = data.items;
        slot.loaded = true;
        slot.hasMore = !!data.hasMore;
        slot.nextOffset = Number(data.nextOffset) || data.items.length;
        slot.unavailable = Number(data.unavailable) || 0;
        slot.error = '';
        slot.moreError = '';
        slot.code = '';
        changed = true;
      }
      state.accountSyncAt = Number(snap.syncedAt) || Date.now();
      state.accountSyncOffline = !!snap.offline;
      if (changed) {
        rerenderAccountViews();
        if (state.page === 'home') {
          const feed = state.feed;
          if (feed) renderHomeContent();
        }
      }
      return snap;
    } catch (e) {
      state.accountSyncOffline = true;
      if (!options.silent) showToast((e && e.message) || '账号同步失败，请稍后重试', 'error');
      return null;
    }
  }

  async function syncAccountSnapshotQuiet() {
    if (!isLoggedIn()) return;
    const snap = await window.hongguo.account.getSnapshot({ force: false }).catch(() => null);
    if (!snap || !snap.loggedIn) return;
    const kinds = ['favorites', 'likes', 'history'];
    for (const kind of kinds) {
      const data = snap[kind];
      if (!data || !Array.isArray(data.items)) continue;
      const slot = state.accountLib[kind];
      if (!slot || slot.loading) continue;
      slot.items = data.items;
      slot.loaded = true;
      slot.hasMore = !!data.hasMore;
      slot.nextOffset = Number(data.nextOffset) || data.items.length;
      slot.unavailable = Number(data.unavailable) || 0;
      slot.error = '';
    }
    state.accountSyncAt = Number(snap.syncedAt) || Date.now();
    state.accountSyncOffline = !!snap.offline;
  }

  async function loadAccountLibrary(kind, options = {}) {
    const slot = state.accountLib[kind];
    if (!slot || !isLoggedIn() || slot.loading) return;
    if (options.more) {
      if (!slot.loaded || !slot.hasMore) return;
    } else if (slot.loaded && !options.force) {
      return;
    }
    if (!options.more && options.force) {
      slot.items = [];
      slot.loaded = false;
      slot.hasMore = false;
      slot.nextOffset = 0;
      slot.unavailable = 0;
    }
    slot.loading = true;
    slot.error = '';
    slot.moreError = '';
    slot.code = '';
    const token = ++slot.token;
    rerenderAccountViews();
    try {
      const apiFn =
        kind === 'history'
          ? window.hongguo.account.getHistory
          : kind === 'likes'
            ? window.hongguo.account.getLikes
            : window.hongguo.account.getFavorites;
      const offset = options.more ? slot.nextOffset : 0;
      const res = await apiFn({ offset, count: 20 });
      if (token !== slot.token) return;
      const incoming = Array.isArray(res && res.items) ? res.items : [];
      const seen = new Set((options.more ? slot.items : []).map((x) => String(x.series_id)));
      if (!options.more) slot.items = [];
      for (const item of incoming) {
        if (!item || !item.series_id) continue;
        const key = String(item.series_id);
        if (seen.has(key)) continue;
        seen.add(key);
        slot.items.push(item);
      }
      slot.loaded = true;
      slot.hasMore = !!(res && res.hasMore);
      slot.nextOffset = Number(res && res.nextOffset) || 0;
      slot.unavailable = Number(res && res.unavailable) || 0;
      slot.error = '';
      slot.moreError = '';
      slot.code = '';
    } catch (e) {
      if (token !== slot.token) return;
      const msg = (e && e.message) || '账号数据加载失败';
      if (options.more && slot.items.length) {
        slot.moreError = msg;
      } else {
        slot.error = msg;
        slot.code = (e && e.code) || (/登录态已失效|请先登录红果账号|重新登录红果账号/.test(msg) ? 'AUTH_REQUIRED' : '');
        slot.loaded = false;
        slot.items = [];
      }
    } finally {
      if (token === slot.token) {
        slot.loading = false;
        rerenderAccountViews();
      }
    }
  }

  /* ---------------- 历史记录 ---------------- */

  function accountHistoryCardHTML(h) {
    const ep = Math.max(1, Math.floor(Number(h.item_index) || 1));
    const pos = Number(h.progress) || 0;
    const time = fmtAccountTime(h.updated_at);
    const local = localHistoryRecord(h.series_id);
    const dur = Math.max(Number(h.duration) || 0, local ? Number(local.duration) || 0 : 0);
    const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
    const posText = pos > 0.5 ? `第 ${ep} 集 · 看到 ${fmtTime(pos)}${dur > 0 ? ` / ${fmtTime(dur)}` : ''}` : `第 ${ep} 集 · 从本集开头继续`;
    return `<div class="history-card account-history-card">
      <div class="hc-cover" data-action="account-history-play" data-series-id="${esc(h.series_id)}">
        ${coverTag(h.series_cover, 'hc-img')}
        <span class="hc-ep">第 ${ep} 集</span>
        <span class="hc-play">${ICON('play')}</span>
      </div>
      <div class="hc-info">
        <div class="hc-title" title="${esc(h.series_name)}">${esc(h.series_name)}</div>
        <div class="hc-progress-text">${esc(posText)}${h.clamped_to_max ? ' · 已到当前最大集数' : ''}</div>
        ${dur > 0 ? `<div class="hc-bar"><div class="hc-bar-in" style="width:${pct.toFixed(1)}%"></div></div>` : ''}
        <div class="hc-meta"><span class="account-readonly-tag">红果账号</span>${time ? `<span class="hc-time">${esc(time)}</span>` : ''}</div>
        <div class="hc-actions">
          <button class="btn small primary" data-action="account-history-play" data-series-id="${esc(h.series_id)}">${ICON('play')}<span>继续第 ${ep} 集</span></button>
        </div>
      </div>
    </div>`;
  }

  function renderHistory() {
    const list = state.history;
    const logged = isLoggedIn();
    const tab = logged && state.historyTab === 'account-history' ? 'account-history' : 'local';
    const acc = state.accountLib.history;
    const accCount = acc.loaded ? `${acc.items.length}${acc.hasMore ? '+' : ''}` : acc.loading ? '…' : '';
    const tabsHTML = logged
      ? `<div class="pill-tabs account-tabs">
          <button class="pill ${tab === 'account-history' ? 'active' : ''}" type="button" data-action="history-tab" data-tab="account-history">账号观看历史${accCount ? ` (${accCount})` : ''}</button>
          <button class="pill ${tab === 'local' ? 'active' : ''}" type="button" data-action="history-tab" data-tab="local">本机记录 (${list.length})</button>
        </div>
        <div class="account-source-note">账号观看历史来自红果官网登录账号，仅读取展示，不会修改官网记录；本机播放进度仍按本机单独保存。</div>`
      : '';

    if (tab === 'account-history') {
      let body = '';
      if (acc.error) {
        body = accountErrorHTML('history', acc);
      } else if (!acc.loaded) {
        if (!acc.loading) setTimeout(() => loadAccountLibrary('history'), 0);
        body = renderLoadingBlock('正在读取红果账号观看历史…');
      } else if (!acc.items.length) {
        body = `<div class="empty-state">
          <div class="empty-ico">${ICON('history')}</div>
          <div class="empty-title">账号观看历史为空</div>
          <div class="empty-desc">在红果短剧 App 或官网观看过的剧集，会同步显示在这里。</div>
          <button class="btn primary" type="button" data-action="account-refresh" data-kind="history">${ICON('refresh')}<span>刷新</span></button>
        </div>`;
      } else {
        body = `<div class="history-grid">${acc.items.map(accountHistoryCardHTML).join('')}</div>${accountFooterHTML('history', acc)}`;
      }
      setView(`<div class="page-wrap">
        <div class="page-head">
          <div>
            <h1 class="page-title">观看记录</h1>
            <p class="page-sub">${acc.loaded ? `红果账号同步 · 已加载 ${acc.items.length} 部${acc.hasMore ? '，继续下滑自动加载' : ''}` : '红果账号同步 · 读取中'}</p>
          </div>
          <button class="btn ghost" type="button" data-action="account-refresh" data-kind="history" ${acc.loading ? 'disabled' : ''}>${ICON('refresh')}<span>刷新</span></button>
        </div>
        ${tabsHTML}
        ${body}
      </div>`);
      return;
    }

    const content = list.length
      ? `<div class="history-grid">${list
          .map((h) => {
            const pct = h.duration > 0 ? Math.min(100, (h.progress / h.duration) * 100) : 0;
            const epNo = Math.max(1, Number(h.item_index) || 1);
            const updated = fmtAccountTime(h.updated_at);
            return `<div class="history-card">
              <div class="hc-cover" data-action="history-play" data-series-id="${esc(h.series_id)}">
                ${coverTag(h.series_cover, 'hc-img')}
                <span class="hc-ep">第 ${epNo} 集</span>
                <span class="hc-play">${ICON('play')}</span>
              </div>
              <div class="hc-info">
                <div class="hc-title" title="${esc(h.series_name)}">${esc(h.series_name)}</div>
                <div class="hc-progress-text">第 ${epNo} 集 · 看到 ${fmtTime(h.progress)}${h.duration ? ` / ${fmtTime(h.duration)}` : ''}</div>
                <div class="hc-bar"><div class="hc-bar-in" style="width:${pct.toFixed(1)}%"></div></div>
                <div class="hc-meta">${updated ? `<span class="hc-time">${esc(updated)}</span>` : '<span class="hc-time">本机记录</span>'}</div>
                <div class="hc-actions">
                  <button class="btn small primary" data-action="history-play" data-series-id="${esc(h.series_id)}">${ICON('play')}<span>继续第 ${epNo} 集</span></button>
                  <button class="btn small ghost" data-action="history-remove" data-series-id="${esc(h.series_id)}">${ICON('trash')}<span>删除</span></button>
                </div>
              </div>
            </div>`;
          })
          .join('')}</div>`
      : emptyState('history', '还没有观看记录', '播放任意一集后，这里会自动保存进度', '去首页看看', 'go-home');

    setView(`<div class="page-wrap">
      <div class="page-head">
        <div><h1 class="page-title">观看记录</h1><p class="page-sub">${list.length ? `本机共 ${list.length} 部，进度自动保存在本地` : '本地保存，不上传'}</p></div>
        ${list.length ? `<button class="btn ghost" data-action="history-clear">${ICON('trash')}<span>清空记录</span></button>` : ''}
      </div>
      ${tabsHTML}
      ${content}
    </div>`);
  }

  /* ---------------- 片单分组 / 备注 / 筛选 ---------------- */

  function favViewState() {
    if (!state.favView || typeof state.favView !== 'object') state.favView = { folder: 'all', query: '', sort: 'recent' };
    const v = state.favView;
    if (!v.folder) v.folder = 'all';
    if (typeof v.query !== 'string') v.query = '';
    if (v.sort !== 'name' && v.sort !== 'folder') v.sort = 'recent';
    return v;
  }

  function favFolderNames(list) {
    const seen = [];
    for (const f of list || []) {
      const name = String((f && f.folder) || '').trim();
      if (name && !seen.includes(name)) seen.push(name);
    }
    seen.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    return seen;
  }

  function filterFavorites(list, view) {
    const v = view || favViewState();
    const kw = String(v.query || '').trim().toLowerCase();
    const picked = (list || []).filter((f) => {
      const folder = String((f && f.folder) || '').trim();
      if (v.folder === '__none') { if (folder) return false; }
      else if (v.folder !== 'all' && folder !== v.folder) return false;
      if (kw) {
        const hay = `${f.series_name || ''} ${(f.tags || []).join(' ')} ${folder} ${f.note || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    const byRecent = (a, b) => (b.updated_at || 0) - (a.updated_at || 0);
    if (v.sort === 'name') return picked.slice().sort((a, b) => String(a.series_name || '').localeCompare(String(b.series_name || ''), 'zh-Hans-CN') || byRecent(a, b));
    if (v.sort === 'folder') return picked.slice().sort((a, b) => String(a.folder || '').localeCompare(String(b.folder || ''), 'zh-Hans-CN') || byRecent(a, b));
    return picked.slice().sort(byRecent);
  }

  function applyFavFilterDom() {
    const v = favViewState();
    const kw = String(v.query || '').trim().toLowerCase();
    let shown = 0;
    $$('.fav-grid .card[data-fav-key]').forEach((el) => {
      const ok = !kw || String(el.dataset.favHay || '').includes(kw);
      el.classList.toggle('fav-hidden', !ok);
      if (ok) shown++;
    });
    const count = $('#fav-shown-count');
    if (count) count.textContent = kw ? `筛选出 ${shown} 部` : '';
    const empty = $('#fav-empty-filter');
    if (empty) empty.classList.toggle('hidden', !!(kw && shown > 0));
  }

  async function setFavMeta(seriesId, patch) {
    try {
      state.favorites = await window.hongguo.favorites.setMeta(seriesId, patch || {});
      if (state.page === 'favorites') renderFavorites();
    } catch (err) {
      showToast((err && err.message) || '保存失败，请稍后重试', 'error');
    }
  }

  function openTextDialog(options) {
    const o = options || {};
    state.modalText = typeof o.onOk === 'function' ? o.onOk : null;
    const root = $('#modal-root');
    if (!root) return;
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small" role="dialog" aria-modal="true" aria-label="${esc(o.title || '输入')}">
        <div class="modal-head"><h2>${esc(o.title || '')}</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          ${o.label ? `<label class="modal-field-label" for="modal-text-input">${esc(o.label)}</label>` : ''}
          <input class="form-input" id="modal-text-input" type="text" maxlength="${Number(o.maxlength) || 100}" placeholder="${esc(o.placeholder || '')}" value="${esc(o.value || '')}" autocomplete="off" />
        </div>
        <div class="modal-foot">
          <button class="btn ghost" type="button" data-action="modal-close">取消</button>
          <button class="btn primary" type="button" data-action="modal-text-ok">${esc(o.confirmText || '保存')}</button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
    const input = $('#modal-text-input');
    if (input) { try { input.focus(); input.select(); } catch (_) {} }
  }

  function openFolderDialog(seriesId) {
    const f = (state.favorites || []).find((x) => String(x.series_id) === String(seriesId));
    if (!f) return;
    const folders = favFolderNames(state.favorites || []);
    const cur = String(f.folder || '').trim();
    state.modalFavSid = String(seriesId);
    state.modalConfirm = null;
    state.modalText = null;
    const root = $('#modal-root');
    if (!root) return;
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small" role="dialog" aria-modal="true" aria-label="设置分组">
        <div class="modal-head"><h2>设置分组</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          <p class="confirm-text">《${esc(f.series_name || '这部短剧')}》当前：${cur ? `「${esc(cur)}」` : '未分组'}</p>
          <div class="fav-folder-picks">
            <button class="chip-btn ${!cur ? 'active' : ''}" type="button" data-action="fav-folder-set" data-folder="">未分组</button>
            ${folders.map((n) => `<button class="chip-btn ${cur === n ? 'active' : ''}" type="button" data-action="fav-folder-set" data-folder="${esc(n)}">${esc(n)}</button>`).join('')}
          </div>
          <label class="modal-field-label" for="fav-new-folder-input">新建分组并移入</label>
          <div class="fav-new-folder">
            <input class="form-input" id="fav-new-folder-input" type="text" maxlength="30" placeholder="例如：甜宠 / 等更新 / 值得重刷" autocomplete="off" />
            <button class="btn ghost" type="button" data-action="fav-folder-new-ok">创建并移入</button>
          </div>
        </div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">取消</button></div>
      </div>
    </div>`;
    injectIcons(root);
    const input = $('#fav-new-folder-input');
    if (input) { try { input.focus(); } catch (_) {} }
  }

  function renderFavorites() {
    const localList = state.favorites || [];
    const localLikes = state.likes || [];
    const logged = isLoggedIn();
    const validTabs = ['account-favorites', 'account-likes', 'local', 'local-likes'];
    const tab = validTabs.includes(state.favoritesTab) ? state.favoritesTab : 'local';
    const favAcc = state.accountLib.favorites;
    const likeAcc = state.accountLib.likes;
    const countLabel = (slot) => (slot.loaded ? `${slot.items.length}${slot.hasMore ? '+' : ''}` : slot.loading ? '…' : '');
    const tabsHTML = `<div class="pill-tabs account-tabs">
          ${logged ? `<button class="pill ${tab === 'account-favorites' ? 'active' : ''}" type="button" data-action="favorites-tab" data-tab="account-favorites">账号收藏${countLabel(favAcc) ? ` (${countLabel(favAcc)})` : ''}</button>
          <button class="pill ${tab === 'account-likes' ? 'active' : ''}" type="button" data-action="favorites-tab" data-tab="account-likes">账号喜欢${countLabel(likeAcc) ? ` (${countLabel(likeAcc)})` : ''}</button>` : ''}
          <button class="pill ${tab === 'local' ? 'active' : ''}" type="button" data-action="favorites-tab" data-tab="local">本机片单 (${localList.length})</button>
          <button class="pill ${tab === 'local-likes' ? 'active' : ''}" type="button" data-action="favorites-tab" data-tab="local-likes">本机点赞 (${localLikes.length})</button>
        </div>
        ${logged ? '<div class="account-source-note">红果账号收藏、喜欢、关注与观看进度支持双向同步；本机片单与本机记录同时保留在此电脑。</div>' : '<div class="account-source-note">本机片单与本机点赞保存在此电脑，并用于个性化推荐。</div>'}`;

    if (tab === 'account-favorites' || tab === 'account-likes') {
      const kind = tab === 'account-likes' ? 'likes' : 'favorites';
      const slot = state.accountLib[kind];
      const title = kind === 'likes' ? '账号喜欢' : '账号收藏';
      let body = '';
      if (slot.error) {
        body = accountErrorHTML(kind, slot);
      } else if (!slot.loaded) {
        if (!slot.loading) setTimeout(() => loadAccountLibrary(kind), 0);
        body = renderLoadingBlock(`正在读取红果账号${title.slice(2)}…`);
      } else if (!slot.items.length) {
        body = `<div class="empty-state">
          <div class="empty-ico">${ICON(kind === 'likes' ? 'heart' : 'star')}</div>
          <div class="empty-title">账号${title.slice(2)}为空</div>
          <div class="empty-desc">在红果短剧 App 或官网${kind === 'likes' ? '点赞' : '收藏'}的短剧，会同步显示在这里。</div>
          <button class="btn primary" type="button" data-action="account-refresh" data-kind="${kind}">${ICON('refresh')}<span>刷新</span></button>
        </div>`;
      } else {
        const cards = slot.items.map((f) =>
          seriesCard(
            {
              series_id: f.series_id,
              name: f.series_name,
              cover: f.series_cover || '',
              tags: f.tags || [],
              right_text: f.right_text || (f.episode_cnt ? `全${f.episode_cnt}集` : ''),
            },
            { resumeDirect: true, resume: pickLatestResumeRecord(f.series_id) }
          )
        );
        body = `<div class="card-grid library-grid">${cards.join('')}</div>${accountFooterHTML(kind, slot)}`;
      }
      if (isLoggedIn()) {
        const hs = state.accountLib.history;
        if (!hs.loaded && !hs.loading && !hs.error) setTimeout(() => loadAccountLibrary('history'), 0);
      }
      setView(`<div class="page-wrap">
        <div class="page-head">
          <div>
            <h1 class="page-title">我的片单</h1>
            <p class="page-sub">${slot.loaded ? `红果账号${title.slice(2)} · 已加载 ${slot.items.length} 部${slot.hasMore ? '，继续下滑自动加载' : ''}` : `红果账号${title.slice(2)} · 同步中`}</p>
          </div>
          <button class="btn ghost" type="button" data-action="account-refresh" data-kind="${kind}" ${slot.loading ? 'disabled' : ''}>${ICON('refresh')}<span>刷新</span></button>
        </div>
        ${tabsHTML}
        ${body}
      </div>`);
      return;
    }

    if (tab === 'local-likes') {
      if (isLoggedIn()) {
        const hs = state.accountLib.history;
        if (!hs.loaded && !hs.loading && !hs.error) setTimeout(() => loadAccountLibrary('history'), 0);
      }
      const likeCards = localLikes.map((f) =>
        seriesCard(
          {
            series_id: f.series_id,
            name: f.series_name,
            cover: f.series_cover || '',
            tags: f.tags || [],
            right_text: f.right_text || '',
          },
          { removeLike: true, resumeDirect: true, resume: pickLatestResumeRecord(f.series_id) }
        )
      );
      setView(`<div class="page-wrap">
        <div class="page-head">
          <div><h1 class="page-title">我的片单</h1><p class="page-sub">${localLikes.length ? `本机共点赞 ${localLikes.length} 部短剧，点击卡片直接续播；点赞与收藏会参与个性化推荐` : '点赞过的短剧会出现在这里，并用于个性化推荐'}</p></div>
        </div>
        ${tabsHTML}
        ${
          localLikes.length
            ? `<div class="card-grid library-grid">${likeCards.join('')}</div>`
            : emptyState('heart', '还没有点赞', '在沉浸刷剧或详情页点击“点赞”，就会出现在这里', '去刷剧', 'shorts')
        }
      </div>`);
      return;
    }

    if (isLoggedIn()) {
      const hs = state.accountLib.history;
      if (!hs.loaded && !hs.loading && !hs.error) setTimeout(() => loadAccountLibrary('history'), 0);
    }
    const favView = favViewState();
    const folders = favFolderNames(localList);
    if (favView.folder !== 'all' && favView.folder !== '__none' && !folders.includes(favView.folder)) favView.folder = 'all';
    const shownList = filterFavorites(localList, favView);
    const ungrouped = localList.filter((f) => !String(f.folder || '').trim()).length;
    const folderCount = (name) => localList.filter((f) => String(f.folder || '').trim() === name).length;
    const cards = shownList.map((f) => {
      const folder = String(f.folder || '').trim();
      const hay = `${f.series_name || ''} ${(f.tags || []).join(' ')} ${folder} ${f.note || ''}`.toLowerCase();
      return seriesCard(
        {
          series_id: f.series_id,
          name: f.series_name,
          cover: f.series_cover || '',
          tags: f.tags || [],
          right_text: f.right_text || '',
          folder,
          note: f.note || '',
        },
        { removeFav: true, resumeDirect: true, resume: pickLatestResumeRecord(f.series_id), favTools: true, favHay: hay }
      );
    });
    const kw = String(favView.query || '').trim();
    const toolbarHTML = localList.length ? `<div class="fav-toolbar">
        <div class="fav-folders">
          <button class="chip-btn ${favView.folder === 'all' ? 'active' : ''}" type="button" data-action="fav-folder" data-folder="all">全部 (${localList.length})</button>
          ${ungrouped || folders.length ? `<button class="chip-btn ${favView.folder === '__none' ? 'active' : ''}" type="button" data-action="fav-folder" data-folder="__none">未分组 (${ungrouped})</button>` : ''}
          ${folders.map((n) => `<button class="chip-btn ${favView.folder === n ? 'active' : ''}" type="button" data-action="fav-folder" data-folder="${esc(n)}">${esc(n)} (${folderCount(n)})</button>`).join('')}
          <span class="fav-folder-hint">点卡片下方「未分组」可设分组，点「备注」写一句话</span>
        </div>
        <div class="fav-tools-row">
          <input class="form-input fav-search" id="fav-search-input" type="search" placeholder="搜索剧名、标签或备注" value="${esc(kw)}" aria-label="搜索片单" />
          <select class="form-select fav-sort" id="fav-sort-select" aria-label="排序方式">
            <option value="recent" ${favView.sort === 'recent' ? 'selected' : ''}>最近收藏</option>
            <option value="name" ${favView.sort === 'name' ? 'selected' : ''}>按剧名</option>
            <option value="folder" ${favView.sort === 'folder' ? 'selected' : ''}>按分组</option>
          </select>
          ${favView.folder !== 'all' && favView.folder !== '__none' ? `<button class="btn small ghost" type="button" data-action="fav-folder-rename" data-folder="${esc(favView.folder)}">${ICON('edit')}<span>重命名</span></button><button class="btn small ghost" type="button" data-action="fav-folder-delete" data-folder="${esc(favView.folder)}">${ICON('trash')}<span>删除分组</span></button>` : ''}
          <span class="fav-shown-count" id="fav-shown-count">${kw ? `筛选出 ${shownList.length} 部` : ''}</span>
        </div>
      </div>` : '';
    const gridHTML = shownList.length
      ? `<div class="card-grid library-grid fav-grid">${cards.join('')}</div>`
      : localList.length
        ? `<div class="empty-state" id="fav-empty-filter"><div class="empty-ico">${ICON(favView.folder === 'all' ? 'search' : 'folder')}</div><div class="empty-title">没有符合条件的剧</div><div class="empty-desc">${favView.folder === 'all' ? '换个关键词再试试，或清除筛选查看整个片单' : '在卡片的「未分组 / 分组」按钮里把这组剧移进来，或切回「全部」'}</div><button class="btn primary" type="button" data-action="fav-filter-reset">查看全部片单</button></div>`
        : emptyState('star', '片单还是空的', '在剧集详情页点击“收藏”，就能在这里快速找到', '去首页看看', 'go-home');
    setView(`<div class="page-wrap">
      <div class="page-head">
        <div><h1 class="page-title">我的片单</h1><p class="page-sub">${localList.length ? `本机共收藏 ${localList.length} 部短剧${folders.length ? `，分为 ${folders.length} 个分组` : ''}，点击卡片直接续播上次进度` : '本机收藏的短剧会出现在这里'}</p></div>
      </div>
      ${tabsHTML}
      ${toolbarHTML}
      ${gridHTML}
    </div>`);
  }

  /* ---------------- 下载管理 ---------------- */

  function downloadStatusLabel(t) {
    return (
      {
        queued: '排队中',
        fetching: '解析地址',
        downloading: '下载并解密',
        muxing: '合成 MP4',
        paused: '已暂停',
        done: '已完成',
        error: '失败',
      }[t.status] || t.status
    );
  }

  function renderDownloads() {
    const list = state.downloads;
    const activeStatuses = ['queued', 'fetching', 'downloading', 'muxing'];
    const active = list.filter((t) => activeStatuses.includes(t.status));
    const pausedList = list.filter((t) => t.status === 'paused');
    const finished = list.filter((t) => !activeStatuses.includes(t.status) && t.status !== 'paused');
    const cards = [];
    for (const t of [...active, ...pausedList, ...finished]) {
      const isActive = active.includes(t);
      const isPaused = t.status === 'paused';
      const pct = Math.max(0, Math.min(100, Number(t.progress) || 0));
      const fileName = t.filePath ? t.filePath.split(/[\\/]/).pop() : '';
      cards.push(`<div class="dl-card">
        <div class="dl-cover">${coverTag(t.cover, 'dl-img')}</div>
        <div class="dl-main">
          <div class="dl-top"><span class="dl-title">${esc(t.seriesName)}</span><span class="dl-chip ${t.status}">${downloadStatusLabel(t)}</span></div>
          <div class="dl-sub">第 ${t.episodeNo} 集 · ${esc(t.definition)}${t.status === 'done' ? ' · ' + fmtSize(t.size) : ''}${fileName ? ' · ' + esc(fileName) : ''}</div>
          ${isActive || isPaused ? `<div class="dl-bar"><div class="dl-bar-in" style="width:${pct}%"></div></div><div class="dl-msg">${isPaused ? '已暂停，进度与断点已保留，点「继续」从断点续传' : esc(t.message || '处理中…')}</div>` : ''}
          ${t.status === 'error' ? `<div class="dl-msg err">${ICON('alert')}<span>${esc(t.error || '下载失败')}</span></div>` : ''}
        </div>
        <div class="dl-actions">
          ${
            t.status === 'done'
              ? `<button class="btn small primary" data-action="dl-open-file" data-id="${t.id}">${ICON('play')}<span>播放文件</span></button>
                 <button class="btn small ghost" data-action="dl-open-folder" data-id="${t.id}">${ICON('folder')}<span>打开目录</span></button>`
              : ''
          }
          ${t.status === 'error' ? `<button class="btn small primary" data-action="dl-retry" data-id="${t.id}">${ICON('refresh')}<span>重试</span></button>` : ''}
          ${isPaused ? `<button class="btn small primary" data-action="dl-resume" data-id="${t.id}">${ICON('play')}<span>继续</span></button>` : ''}
          ${
            isActive
              ? `<span class="dl-working"><span class="spinner small"></span>${pct}%</span><button class="btn small ghost" data-action="dl-pause" data-id="${t.id}">${ICON('pause')}<span>暂停</span></button>`
              : `<button class="btn small ghost" data-action="dl-remove" data-id="${t.id}">${ICON('trash')}<span>移除</span></button>`
          }
        </div>
      </div>`);
    }

    const totalBytes = list.reduce((sum, t) => sum + (Number(t.size) || 0), 0);
    const limitKB = Math.max(0, Math.round(Number(state.settings.downloadLimitKB) || 0));
    const limitNote = limitKB > 0 ? ` · 限速 ${limitKB} KB/s` : '';
    setView(`<div class="page-wrap">
      <div class="page-head">
        <div><h1 class="page-title">下载管理</h1><p class="page-sub">下载后自动解密并保存为标准 MP4，保存在本地 data/downloads${totalBytes ? ` · 已占用 ${fmtSize(totalBytes)}` : ''}${limitNote}</p></div>
        <div class="dl-head-actions">
          <button class="btn ghost" data-action="dl-open-dir">${ICON('folder')}<span>下载目录</span></button>
          ${finished.length ? `<button class="btn ghost" data-action="dl-clear">${ICON('trash')}<span>清空记录</span></button>` : ''}
        </div>
      </div>
      ${
        list.length
          ? `<div class="dl-list">${cards.join('')}</div>`
          : emptyState('download', '还没有下载任务', '在播放页点击“下载”按钮即可离线保存本集', '去首页看看', 'go-home')
      }
    </div>`);
  }

  function updateDownloadBadge() {
    const n = state.downloads.filter((t) => ['queued', 'fetching', 'downloading', 'muxing'].includes(t.status)).length;
    const badge = els.downloadBadge;
    if (!badge) return;
    if (n > 0) {
      badge.textContent = String(n);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  /* ---------------- 播放器 ---------------- */

  function showPlayerView() {
    els.view.classList.add('hidden');
    if (els.shortsView) els.shortsView.classList.add('hidden');
    els.playerView.classList.remove('hidden');
  }

  /* ---------------- 睡眠定时 ---------------- */

  let sleepTimerAt = 0;
  let sleepTimerHandle: any = null;
  let sleepTickHandle: any = null;
  let sleepAfterEpisodeKey = '';

  function sleepRemainingMs() {
    return sleepTimerAt > Date.now() ? sleepTimerAt - Date.now() : 0;
  }

  function sleepAfterKeyNow() {
    const p = state.player;
    return p && p.series ? `${p.series.series_id}:${p.index}` : '';
  }

  function sleepStatusText() {
    if (sleepTimerAt > Date.now()) {
      const mins = Math.max(1, Math.ceil((sleepTimerAt - Date.now()) / 60000));
      return `${mins} 分钟后暂停播放`;
    }
    if (sleepAfterEpisodeKey && sleepAfterEpisodeKey === sleepAfterKeyNow()) return '当前集播完后停止连播';
    return '';
  }

  function syncSleepTimerUI() {
    const label = sleepStatusText();
    const active = !!label;
    const main = $('#btn-sleep');
    if (main) {
      main.classList.toggle('active', active);
      main.setAttribute('title', active ? `睡眠定时：${label}（点击修改）` : '睡眠定时');
    }
    const rail = $('#player-rail [data-action="player-sleep"]');
    if (rail) {
      rail.classList.toggle('active', active);
      rail.setAttribute('title', active ? `睡眠定时：${label}` : '睡眠定时');
    }
  }

  function clearSleepTimer(silent = true) {
    if (sleepTimerHandle) { clearTimeout(sleepTimerHandle); sleepTimerHandle = null; }
    if (sleepTickHandle) { clearInterval(sleepTickHandle); sleepTickHandle = null; }
    sleepTimerAt = 0;
    sleepAfterEpisodeKey = '';
    syncSleepTimerUI();
    if (!silent) showToast('已关闭睡眠定时', 'info');
  }

  function fireSleepTimer() {
    if (sleepTimerHandle) { clearTimeout(sleepTimerHandle); sleepTimerHandle = null; }
    if (sleepTickHandle) { clearInterval(sleepTickHandle); sleepTickHandle = null; }
    sleepTimerAt = 0;
    syncSleepTimerUI();
    const v = els.video;
    if (state.page !== 'player' || !state.player || !v) return;
    if (watchIsGuestControlled()) {
      showToast('睡眠定时到点，但当前跟随房主播放，未暂停', 'info');
      return;
    }
    if (state.msePlayer && !v.paused) state.msePlayer.toggle();
    try { v.pause(); } catch (_) {}
    wakePlayerControls(true);
    showToast('睡眠定时已到，已暂停播放', 'info');
  }

  function setSleepMinutes(minutes) {
    if (watchIsGuestControlled()) {
      showToast('放映厅跟随房主播放时，暂不能使用睡眠定时', 'info');
      return;
    }
    const m = Math.max(1, Math.min(360, Math.round(Number(minutes) || 0)));
    clearSleepTimer(true);
    sleepTimerAt = Date.now() + m * 60000;
    sleepAfterEpisodeKey = '';
    sleepTimerHandle = setTimeout(fireSleepTimer, m * 60000);
    sleepTickHandle = setInterval(syncSleepTimerUI, 15000);
    syncSleepTimerUI();
    closeModal();
    showToast(`已设置 ${m} 分钟后暂停播放`, 'success');
  }

  function setSleepAfterEpisode() {
    if (watchIsGuestControlled()) {
      showToast('放映厅跟随房主播放时，暂不能设置定时停止', 'info');
      return;
    }
    const p = state.player;
    if (!p || !p.series) return;
    clearSleepTimer(true);
    sleepAfterEpisodeKey = sleepAfterKeyNow();
    syncSleepTimerUI();
    closeModal();
    showToast('已设置当前集播完后停止连播', 'success');
  }

  function openSleepDialog() {
    if (!state.player) return;
    if (watchIsGuestControlled()) {
      showToast('放映厅跟随房主播放时，暂不能使用睡眠定时', 'info');
      return;
    }
    const cur = sleepStatusText();
    const opts = [15, 30, 45, 60, 90];
    const root = $('#modal-root');
    if (!root) return;
    state.modalConfirm = null;
    state.modalText = null;
    state.modalFavSid = '';
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small sleep-modal" role="dialog" aria-modal="true" aria-label="睡眠定时">
        <div class="modal-head"><h2>睡眠定时</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          <p class="confirm-text">${cur ? `当前定时：<b>${esc(cur)}</b>` : '到点后自动暂停播放；退出播放器会同时取消定时，下载任务不受影响。'}</p>
          <div class="sleep-grid">
            ${opts.map((m) => `<button class="btn ghost sleep-opt" type="button" data-action="sleep-minutes" data-minutes="${m}"><b>${m}</b><span>分钟后暂停</span></button>`).join('')}
          </div>
          <button class="btn ghost sleep-episode" type="button" data-action="sleep-episode">${ICON('film')}<span>当前集播完后停止连播</span></button>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" type="button" data-action="sleep-cancel" ${cur ? '' : 'disabled'}>关闭定时</button>
          <button class="btn primary" type="button" data-action="modal-close">完成</button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
  }

  /* ---------------- 手机扫码看 / 遥控 ---------------- */

  let mobileStateTimer: any = null;

  function pushMobileState(force = false) {
    if (!window.hongguo.mobile || !window.hongguo.mobile.pushState) return;
    const send = () => {
      mobileStateTimer = null;
      const pl = state.player;
      const v = els.video;
      if (!pl || state.page !== 'player' || !v) {
        window.hongguo.mobile.pushState({ hasPlayer: false });
        return;
      }
      const ep = pl.episodes[pl.index] || {};
      const dur = (pl.meta && pl.meta.duration) || v.duration || 0;
      const freeCount = freeCountFor(pl.series, pl.episodes);
      window.hongguo.mobile.pushState({
        hasPlayer: true,
        playing: !v.paused && !v.ended,
        seriesId: String(pl.series.series_id || ''),
        seriesName: String(pl.series.name || ''),
        episodeIndex: pl.index + 1,
        episodeTotal: pl.episodes.length,
        episodeName: ep.episode_name || ep.name || ep.title || `第 ${pl.index + 1} 集`,
        positionMs: Math.round((Number(v.currentTime) || 0) * 1000),
        durationMs: Math.round(dur * 1000),
        rate: Number(v.playbackRate) || 1,
        canPrev: pl.index > 0,
        canNext: pl.index + 1 < pl.episodes.length && pl.index + 2 <= freeCount,
        guestControlled: watchIsGuestControlled(),
      });
    };
    if (force) {
      if (mobileStateTimer) clearTimeout(mobileStateTimer);
      send();
      return;
    }
    if (mobileStateTimer) return;
    mobileStateTimer = setTimeout(send, 450);
  }

  function handleMobileCommand(cmd) {
    const c = cmd || {};
    const p = state.player;
    const v = els.video;
    if (!p || state.page !== 'player' || !v) {
      pushMobileState(true);
      return false;
    }
    if (watchIsGuestControlled()) {
      pushMobileState(true);
      return false;
    }
    const dur = (p.meta && p.meta.duration) || v.duration || 0;
    const clampSec = (t) => Math.max(0, Math.min(dur > 0 ? Math.max(0, dur - 0.2) : 1e9, t));
    if (c.cmd === 'toggle') {
      if (state.msePlayer) state.msePlayer.toggle();
    } else if (c.cmd === 'prev') {
      switchEpisodeRelative(-1);
    } else if (c.cmd === 'next') {
      switchEpisodeRelative(1);
    } else if (c.cmd === 'seek') {
      if (state.msePlayer && p.meta) state.msePlayer.seek(clampSec((Number(c.positionMs) || 0) / 1000));
    } else if (c.cmd === 'seekBy') {
      if (state.msePlayer && p.meta) state.msePlayer.seek(clampSec((Number(v.currentTime) || 0) + (Number(c.seconds) || 0)));
    } else if (c.cmd === 'rate') {
      setPlaybackRate(Number(c.rate) || 1, true);
    }
    wakePlayerControls(true);
    setTimeout(() => pushMobileState(true), 60);
    return true;
  }

  async function openMobileModal() {
    if (!window.hongguo.mobile || !window.hongguo.mobile.open) {
      showToast('当前版本不支持手机扫码看 / 遥控', 'info');
      return;
    }
    let info = null;
    try {
      info = await window.hongguo.mobile.open();
    } catch (err) {
      showToast((err && err.message) || '局域网服务启动失败，请检查电脑防火墙设置', 'error');
      return;
    }
    if (!info || !info.url) {
      showToast('没有找到可用的局域网地址，请确认电脑已连接 Wi-Fi 或手机热点', 'error');
      return;
    }
    state.mobileUrl = info.url;
    let qrSvg = '';
    try {
      const qrFactory = (window as any).qrcode;
      if (typeof qrFactory === 'function') {
        const qr = qrFactory(0, 'M');
        qr.addData(info.url);
        qr.make();
        qrSvg = qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true, alt: '手机遥控二维码' });
      }
    } catch (_) { qrSvg = ''; }
    state.modalConfirm = null;
    state.modalText = null;
    state.modalFavSid = '';
    const root = $('#modal-root');
    if (!root) return;
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small mobile-qr-modal" role="dialog" aria-modal="true" aria-label="手机扫码看与遥控">
        <div class="modal-head"><h2>手机扫码看 / 遥控</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          ${qrSvg ? `<div class="mobile-qr-box">${qrSvg}</div>` : '<div class="watch-qr-fail">二维码生成失败，可复制下方地址在手机浏览器打开</div>'}
          <p class="confirm-text">手机连接同一 Wi-Fi 后扫码打开页面：能遥控电脑上的播放 / 暂停、切集、进度与倍速，也能直接观看电脑里已下载的 MP4。</p>
          <div class="mobile-url-box"><code>${esc(info.url)}</code><button class="btn small ghost" type="button" data-action="mobile-copy">${ICON('link')}<span>复制</span></button></div>
          <p class="mobile-qr-tip">局域网地址 ${esc(info.ip)}。每次打开都会生成新的随机链接；点「收起」后手机仍可用，点「关闭并断开」或退出客户端后链接立即失效。若手机打不开，请检查电脑防火墙是否放行该端口。</p>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" type="button" data-action="mobile-close">关闭并断开</button>
          <button class="btn primary" type="button" data-action="modal-close">收起，继续使用</button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
    pushMobileState(true);
  }

  /* ---------------- 按剧记忆 / 跳过片头尾 / 置顶小窗 / 媒体键 ---------------- */

  const prefSaveTimers: any = {};

  function saveSeriesPref(seriesId, patch) {
    const sid = String(seriesId || '');
    if (!sid) return;
    const cur = (state.seriesPrefCache && state.seriesPrefCache[sid]) || {};
    state.seriesPrefCache[sid] = { ...cur, ...patch };
    if (!window.hongguo.prefs || !window.hongguo.prefs.setSeries) return;
    clearTimeout(prefSaveTimers[sid]);
    prefSaveTimers[sid] = setTimeout(() => {
      delete prefSaveTimers[sid];
      const latest = (state.seriesPrefCache && state.seriesPrefCache[sid]) || {};
      const payload = {};
      for (const k of ['rate', 'volume', 'skipIntro', 'skipOutro']) {
        if (latest[k] !== undefined) payload[k] = latest[k];
      }
      window.hongguo.prefs.setSeries(sid, payload).catch(() => {});
    }, 350);
  }

  async function loadSeriesPref(seriesId) {
    const sid = String(seriesId || '');
    if (!sid || !window.hongguo.prefs || !window.hongguo.prefs.getSeries) return null;
    if (prefSaveTimers[sid]) return state.seriesPrefCache[sid] || null;
    try {
      const res = await window.hongguo.prefs.getSeries(sid);
      if (!prefSaveTimers[sid]) state.seriesPrefCache[sid] = res || null;
      return res || null;
    } catch (_) {
      return null;
    }
  }

  function applyPlayerPrefs(p) {
    if (!p || !p.series) return;
    const s = state.settings || {};
    const sid = String(p.series.series_id || '');
    const cached = state.seriesPrefCache ? state.seriesPrefCache[sid] : null;
    const pref = s.perSeriesMemory !== false && cached && typeof cached === 'object' ? cached : null;
    const rate = Math.min(3, Math.max(0.5, Number(pref && pref.rate != null ? pref.rate : s.playbackRate) || 1));
    if (els.video) els.video.playbackRate = rate;
    p.rate = rate;
    p.playbackRate = rate;
    updateSpeedUI(rate);
    const vol = Math.min(1, Math.max(0, Number(pref && pref.volume != null ? pref.volume : s.volume) || 0));
    if (els.video) {
      els.video.volume = vol;
      els.video.muted = false;
    }
    p.volume = vol;
    const intro = pref && pref.skipIntro !== undefined ? pref.skipIntro : s.skipIntroSec;
    const outro = pref && pref.skipOutro !== undefined ? pref.skipOutro : s.skipOutroSec;
    p.skipIntro = Math.max(0, Math.min(180, Math.round(Number(intro) || 0)));
    p.skipOutro = Math.max(0, Math.min(180, Math.round(Number(outro) || 0)));
    syncSpeedSkipInputs();
  }

  function saveSkipPrefs(p, patch) {
    if (!p || !p.series) return;
    const sid = String(p.series.series_id || '');
    if (state.settings.perSeriesMemory !== false && sid) {
      saveSeriesPref(sid, patch);
      return;
    }
    const glob: any = {};
    if (patch.skipIntro !== undefined) { state.settings.skipIntroSec = patch.skipIntro; glob.skipIntroSec = patch.skipIntro; }
    if (patch.skipOutro !== undefined) { state.settings.skipOutroSec = patch.skipOutro; glob.skipOutroSec = patch.skipOutro; }
    if (Object.keys(glob).length) window.hongguo.settings.set(glob).catch(() => {});
  }

  function syncSpeedSkipInputs() {
    const p = state.player;
    const si = $('#player-skip-intro');
    const so = $('#player-skip-outro');
    if (si && document.activeElement !== si) si.value = String(p ? Math.max(0, Math.round(Number(p.skipIntro) || 0)) : 0);
    if (so && document.activeElement !== so) so.value = String(p ? Math.max(0, Math.round(Number(p.skipOutro) || 0)) : 0);
  }

  function maybeSkipPlayerSegment() {
    const p = state.player;
    const v = els.video;
    if (!p || !v || state.page !== 'player' || watchIsGuestControlled()) return false;
    const dur = (p.meta && p.meta.duration) || v.duration || 0;
    if (dur <= 0) return false;
    const t = Number(v.currentTime) || 0;
    if (!p.skipIntroDone) {
      const intro = Math.max(0, Number(p.skipIntro) || 0);
      if (intro <= 0 || intro > dur - 5) p.skipIntroDone = true;
      else if (t >= intro) p.skipIntroDone = true;
      else if (t >= 0.35) {
        p.skipIntroDone = true;
        try { v.currentTime = intro; } catch (_) { return false; }
        showToast(`已跳过片头 ${intro} 秒`, 'info');
        wakePlayerControls(true);
        return true;
      }
    }
    if (!p.skipOutroDone) {
      const outro = Math.max(0, Number(p.skipOutro) || 0);
      if (outro <= 0 || outro > dur - 5) p.skipOutroDone = true;
      else if (dur - t <= outro && dur - t > 0.2) {
        p.skipOutroDone = true;
        const next = p.index + 1;
        const freeCount = freeCountFor(p.series, p.episodes);
        if (state.settings.autoNext !== false && next < p.episodes.length && p.episodes[next].item_id && next + 1 <= freeCount) {
          showToast(`已跳过片尾，播放第 ${next + 1} 集`, 'info');
          switchEpisode(next, { startTime: 0, autoplay: true });
          return true;
        }
      }
    }
    return false;
  }

  function syncMediaKeys(active) {
    const want = !!active && state.settings.mediaKeys !== false;
    try {
      if (window.hongguo.media && window.hongguo.media.setKeys) window.hongguo.media.setKeys(want).catch(() => {});
    } catch (_) {}
  }

  async function toggleMiniWindow(force) {
    if (!state.player || state.page !== 'player') return;
    const want = force === undefined ? !state.miniWindow : !!force;
    if (!!state.miniWindow === want) return;
    if (want) {
      try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (_) {}
    }
    try {
      const res = await window.hongguo.win.setMini(want);
      if (res === false && want) {
        showToast('小窗切换失败，请稍后重试', 'error');
        return;
      }
      state.miniWindow = want;
      document.body.classList.toggle('player-mini', want);
      const btn = $('#btn-mini');
      if (btn) btn.classList.toggle('active', want);
      const rail = $('#player-rail [data-action="player-mini"]');
      if (rail) rail.classList.toggle('active', want);
      if (want) showToast('已切入置顶小窗，拖动右下角可调整大小', 'info');
      wakePlayerControls(true);
    } catch (err) {
      showToast((err && err.message) || '小窗切换失败', 'error');
    }
  }

  let speedSaveTimer = null;
  function updateSpeedUI(rate) {
    const r = Math.min(3, Math.max(0.5, Number(rate) || 1));
    const label = `${r.toFixed(2)}x`;
    const btn = $('#btn-rate');
    if (btn) btn.textContent = label;
    const val = $('#speed-value');
    if (val) val.textContent = label;
    const range = $('#speed-range');
    if (range && document.activeElement !== range) range.value = String(r);
    $$('.speed-presets button').forEach((b) => b.classList.toggle('active', Math.abs(Number(b.dataset.speed) - r) < 0.005));
  }

  function setPlaybackRate(rate, persist = true) {
    if (persist && watchIsGuestControlled()) {
      watchGuestDeny();
      updateSpeedUI(Number(els.video && els.video.playbackRate) || 1);
      return;
    }
    const r = Math.min(3, Math.max(0.5, Math.round((Number(rate) || 1) * 100) / 100));
    if (els.video) els.video.playbackRate = r;
    const p = state.player;
    if (p) {
      p.rate = r;
      p.playbackRate = r;
    }
    const perSeries = !!(persist && state.settings.perSeriesMemory !== false && p && p.series && p.series.series_id);
    if (!perSeries) state.settings.playbackRate = r;
    updateSpeedUI(r);
    if (persist) {
      if (perSeries) {
        saveSeriesPref(String(p.series.series_id), { rate: r });
      } else {
        clearTimeout(speedSaveTimer);
        speedSaveTimer = setTimeout(() => {
          window.hongguo.settings.set({ playbackRate: r }).catch(() => {});
        }, 250);
      }
      if (watchIsHostInPlayer()) watchScheduleHostPush(140);
    }
  }

  function bindSpeedPanel() {
    const btn = $('#btn-rate');
    const pop = $('#speed-pop');
    if (!btn || !pop) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pop.classList.contains('hidden')) syncSpeedSkipInputs();
      pop.classList.toggle('hidden');
    });
    const range = $('#speed-range');
    const minus = $('#speed-minus');
    const plus = $('#speed-plus');
    const apply = (v) => setPlaybackRate(v, true);
    if (range) {
      range.addEventListener('input', () => apply(range.value));
      range.addEventListener('change', () => apply(range.value));
    }
    const curRate = () => Number((state.player && state.player.rate) || state.settings.playbackRate) || 1;
    if (minus) minus.addEventListener('click', () => apply(curRate() - 0.01));
    if (plus) plus.addEventListener('click', () => apply(curRate() + 0.01));
    $$('.speed-presets button').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        apply(Number(b.dataset.speed));
      });
    });
    const bindSkipInput = (id, key) => {
      const input = $(id);
      if (!input) return;
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('change', () => {
        const v = Math.max(0, Math.min(180, Math.round(Number(input.value) || 0)));
        input.value = String(v);
        const p = state.player;
        if (!p) return;
        if (key === 'skipIntro') {
          p.skipIntro = v;
          p.skipIntroDone = v <= 0 || !(els.video && (Number(els.video.currentTime) || 0) < v);
        } else {
          p.skipOutro = v;
          p.skipOutroDone = v <= 0;
        }
        saveSkipPrefs(p, key === 'skipIntro' ? { skipIntro: v } : { skipOutro: v });
        showToast(
          v > 0
            ? (key === 'skipIntro' ? `已设置跳过片头 ${v} 秒` : `已设置跳过片尾 ${v} 秒`)
            : (key === 'skipIntro' ? '已关闭跳过片头' : '已关闭跳过片尾'),
          'info'
        );
      });
    };
    bindSkipInput('#player-skip-intro', 'skipIntro');
    bindSkipInput('#player-skip-outro', 'skipOutro');
    syncSpeedSkipInputs();
    pop.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => pop.classList.add('hidden'));
    updateSpeedUI(state.settings.playbackRate || 1);
  }

  const PLAYER_IDLE_MS = 2000;
  let playerIdleTimer = null;
  let playerPointerDown = false;
  let playerWheelLock = 0;

  function clearPlayerIdleTimer() {
    if (playerIdleTimer) {
      clearTimeout(playerIdleTimer);
      playerIdleTimer = null;
    }
  }

  function playerIdleBlocked() {
    if (state.page !== 'player' || !state.player) return true;
    if (state.loadingDrag || playerPointerDown) return true;
    const pop = $('#speed-pop');
    if (pop && !pop.classList.contains('hidden')) return true;
    const active = document.activeElement;
    if (active && active.tagName === 'SELECT' && els.playerView && els.playerView.contains(active)) return true;
    return false;
  }

  function wakePlayerControls(schedule = true) {
    if (!els.playerView || state.page !== 'player' || !state.player) return;
    els.playerView.classList.remove('controls-hidden');
    clearPlayerIdleTimer();
    if (!schedule) return;
    playerIdleTimer = setTimeout(() => {
      playerIdleTimer = null;
      if (playerIdleBlocked()) {
        wakePlayerControls(true);
        return;
      }
      els.playerView.classList.add('controls-hidden');
    }, PLAYER_IDLE_MS);
  }

  function syncPlayerSidePanelUI() {
    const p = state.player;
    const open = !!(p && p.sideOpen);
    els.playerView.classList.toggle('side-open', open);
    const btn = $('#btn-episodes');
    const label = $('#btn-episodes-label');
    if (btn) {
      btn.classList.toggle('active', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.title = open ? '收起选集' : '展开选集';
    }
    if (label) label.textContent = open ? '收起' : '选集';
  }

  function togglePlayerSidePanel(forceOpen, tab) {
    const p = state.player;
    if (!p) return;
    const next = typeof forceOpen === 'boolean' ? forceOpen : !p.sideOpen;
    p.sideOpen = next;
    if (next) {
      p.sideTab = tab === 'room' && state.watch && state.watch.inPlayer && state.watch.room ? 'room' : (tab === 'comments' ? 'comments' : 'eps');
      renderSidePanel();
    }
    syncPlayerSidePanelUI();
    syncPlayerRailVisibility();
    wakePlayerControls(true);
  }

  function syncPlayerRailVisibility() {
    const p = state.player;
    const rail = $('#player-rail');
    if (rail) rail.classList.toggle('hidden-by-side', !!(p && p.sideOpen));
  }

  function initPlayerOnce() {
    if (state.msePlayer) return;
    state.danmakuLayer = new window.DanmakuLayer(els.danmakuLayer);
    state.danmakuLayer.setConfig({ size: state.settings.danmakuSize, opacity: state.settings.danmakuOpacity, density: state.settings.danmakuDensity });
    state.msePlayer = new window.MsePlayer(els.video, {
      onStatus: handlePlayerStatus,
      onMeta: handlePlayerMeta,
      onError: (err) => {
        const msg = friendlyPlayError(err);
        showToast(msg, 'error');
      },
      onReady: () => {
        saveHistoryProgress(true);
      },
    });

    const v = els.video;
    v.addEventListener('timeupdate', () => {
      if (maybeSkipPlayerSegment()) return;
      updatePlayerProgressUI();
      saveHistoryProgress(false);
      const now = performance.now();
      if (!v.paused && !v.ended && state.page === 'player' && state.lastWatchTick) {
        const dt = Math.min(1.5, Math.max(0, (now - state.lastWatchTick) / 1000));
        state.pendingWatchSec += dt;
        if (state.pendingWatchSec >= 5) flushWatchStats();
      }
      state.lastWatchTick = now;
    });
    v.addEventListener('play', () => {
      state.lastWatchTick = performance.now();
      updatePlayIcon();
    });
    v.addEventListener('pause', () => {
      state.lastWatchTick = 0;
      flushWatchStats();
      updatePlayIcon();
      saveHistoryProgress(true);
    });
    v.addEventListener('ended', () => {
      state.lastWatchTick = 0;
      flushWatchStats();
      handleVideoEnded();
    });
    v.addEventListener('volumechange', () => updateVolumeUI());
    v.addEventListener('loadedmetadata', () => {
      updatePlayerProgressUI();
      syncDanmakuBox();
    });
    v.addEventListener('resize', syncDanmakuBox);
    v.addEventListener('play', () => {
      if (watchIsHostInPlayer()) watchScheduleHostPush(120);
      else if (watchIsGuestControlled()) setTimeout(() => { if (watchIsGuestControlled()) watchApplyGuestState(false); }, 100);
    });
    v.addEventListener('loadeddata', () => {
      if (watchIsHostInPlayer()) {
        watchScheduleHostPush(100);
        watchResumeHostBroadcast();
      }
    });
    v.addEventListener('playing', () => {
      if (watchIsHostInPlayer()) {
        watchScheduleHostPush(100);
        watchResumeHostBroadcast();
      }
    });
    v.addEventListener('pause', () => {
      if (watchIsHostInPlayer()) watchScheduleHostPush(120);
      else if (watchIsGuestControlled()) {
        // 全屏切换或浏览器偶发暂停时自愈：只要房主仍在播放，稍后自动拉回播放状态
        setTimeout(() => {
          const W = state.watch;
          if (!watchIsGuestControlled() || !W.room) return;
          if (W.room.playing && W.room.host_online !== false && els.video.paused) watchApplyGuestState(true);
        }, 140);
      }
    });
    v.addEventListener('seeked', () => {
      if (watchIsHostInPlayer()) watchScheduleHostPush(120);
      else if (watchIsGuestControlled()) setTimeout(() => { if (watchIsGuestControlled()) watchApplyGuestState(false); }, 80);
    });
    v.addEventListener('ended', () => {
      if (watchIsHostInPlayer()) watchScheduleHostPush(100);
    });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => syncDanmakuBox());
      ro.observe(els.video);
      ro.observe(els.playerStage);
    }
    window.addEventListener('resize', syncDanmakuBox);
    document.addEventListener('fullscreenchange', () => {
      syncDanmakuBox();
      setTimeout(syncDanmakuBox, 120);
      wakePlayerControls(true);
      if (watchIsGuestControlled()) {
        setTimeout(() => { if (watchIsGuestControlled()) watchApplyGuestState(true); }, 120);
        setTimeout(() => { if (watchIsGuestControlled()) watchApplyGuestState(false); }, 420);
      }
    });

    // 鼠标静止 2 秒后自动隐藏操作条，移动或操作时恢复
    els.playerView.addEventListener('pointermove', () => wakePlayerControls(true), { passive: true });
    els.playerView.addEventListener(
      'wheel',
      (e) => {
        wakePlayerControls(true);
        if (state.page !== 'player' || !state.player) return;
        if (e.target.closest('.player-side, .player-topbar, .player-info, .player-rail, .speed-pop, .modal-mask')) return;
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        if (Math.abs(delta) < 2) return;
        e.preventDefault();
        if (watchIsGuestControlled()) { watchGuestDeny(); return; }
        const now = Date.now();
        if (now < playerWheelLock) return;
        playerWheelLock = now + 460;
        switchEpisodeRelative(delta > 0 ? 1 : -1);
      },
      { passive: false }
    );
    els.playerView.addEventListener('mouseenter', () => wakePlayerControls(true));
    els.playerView.addEventListener('pointerdown', () => {
      playerPointerDown = true;
      wakePlayerControls(false);
    });
    window.addEventListener('pointerup', () => {
      if (!playerPointerDown) return;
      playerPointerDown = false;
      wakePlayerControls(true);
    });
    window.addEventListener('pointercancel', () => {
      if (!playerPointerDown) return;
      playerPointerDown = false;
      wakePlayerControls(true);
    });
    els.playerView.addEventListener('focusin', () => wakePlayerControls(true));
    v.addEventListener('play', () => wakePlayerControls(true));
    v.addEventListener('pause', () => wakePlayerControls(true));
    v.addEventListener('click', () => {
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      if (state.msePlayer && state.player && state.player.meta) state.msePlayer.toggle();
    });
    v.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      if (state.msePlayer && state.player && state.player.meta) state.msePlayer.toggle();
    });

    // 控制按钮
    $('#btn-play').addEventListener('click', () => {
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      if (state.msePlayer) state.msePlayer.toggle();
    });
    $('#btn-prev').addEventListener('click', () => switchEpisodeRelative(-1));
    $('#btn-next').addEventListener('click', () => switchEpisodeRelative(1));
    $('#btn-danmaku').addEventListener('click', toggleDanmaku);
    $('#btn-mute').addEventListener('click', () => {
      const v = els.video;
      v.muted = !v.muted;
      if (!v.muted && v.volume === 0) v.volume = 0.5;
    });
    $('#player-volume').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      els.video.volume = val;
      els.video.muted = val <= 0.001;
      updateVolumeUI();
      saveVolumeSetting(val);
    });
    bindSpeedPanel();
    $('#sel-def').addEventListener('change', (e) => {
      const p = state.player;
      if (!p) return;
      if (watchIsGuestControlled()) {
        e.target.value = p.definition;
        e.target.blur();
        watchGuestDeny();
        return;
      }
      const def = e.target.value;
      const t = els.video.currentTime || 0;
      e.target.blur();
      switchEpisode(p.index, { startTime: t, autoplay: true, definition: def });
    });
    $('#sel-def').addEventListener('blur', () => wakePlayerControls(true));
    $('#btn-download').addEventListener('click', downloadCurrentEpisode);
    $('#btn-episodes').addEventListener('click', () => {
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      togglePlayerSidePanel();
    });
    const roomPillEl = $('#player-room-pill');
    if (roomPillEl) {
      roomPillEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!state.watch.room || !state.watch.inPlayer || !state.player) return;
        const p = state.player;
        if (p.sideOpen && p.sideTab === 'room') togglePlayerSidePanel(false);
        else togglePlayerSidePanel(true, 'room');
        wakePlayerControls(true);
      });
    }
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
    const miniBtn = $('#btn-mini');
    if (miniBtn) miniBtn.addEventListener('click', () => toggleMiniWindow());
    const miniGrip = $('#mini-grip');
    if (miniGrip) {
      let gripDrag: any = null;
      miniGrip.addEventListener('pointerdown', (e) => {
        if (!state.miniWindow) return;
        e.preventDefault();
        e.stopPropagation();
        gripDrag = { x: e.clientX, y: e.clientY, w: window.outerWidth || 420, h: window.outerHeight || 316, id: e.pointerId };
        try { miniGrip.setPointerCapture(e.pointerId); } catch (_) {}
        miniGrip.classList.add('dragging');
        wakePlayerControls(true);
      });
      miniGrip.addEventListener('pointermove', (e) => {
        if (!gripDrag) return;
        e.preventDefault();
        const w = Math.max(320, Math.min(1280, Math.round(gripDrag.w + (e.clientX - gripDrag.x))));
        const h = Math.max(200, Math.min(900, Math.round(gripDrag.h + (e.clientY - gripDrag.y))));
        try { window.hongguo.win.resizeMini(w, h).catch(() => {}); } catch (_) {}
      });
      const endGripDrag = (e) => {
        if (!gripDrag) return;
        const id = gripDrag.id;
        gripDrag = null;
        miniGrip.classList.remove('dragging');
        try { miniGrip.releasePointerCapture(id); } catch (_) {}
        if (e) { try { e.preventDefault(); } catch (_) {} }
      };
      miniGrip.addEventListener('pointerup', endGripDrag);
      miniGrip.addEventListener('pointercancel', endGripDrag);
    }
    const mobileBtn = $('#btn-mobile');
    if (mobileBtn) mobileBtn.addEventListener('click', () => openMobileModal());
    const sleepBtn = $('#btn-sleep');
    if (sleepBtn) sleepBtn.addEventListener('click', () => openSleepDialog());
    try {
      if (window.hongguo.mobile && window.hongguo.mobile.onCommand) {
        window.hongguo.mobile.onCommand((cmd) => handleMobileCommand(cmd));
      }
    } catch (_) {}
    try {
      if (window.hongguo.media && window.hongguo.media.onKey) {
        window.hongguo.media.onKey((key) => {
          if (state.page !== 'player' || !state.player) return;
          wakePlayerControls(true);
          if (key === 'playpause') {
            if (watchIsGuestControlled()) { watchGuestDeny(); return; }
            if (state.msePlayer) state.msePlayer.toggle();
          } else if (key === 'next') switchEpisodeRelative(1);
          else if (key === 'prev') switchEpisodeRelative(-1);
        });
      }
    } catch (_) {}
    $('#player-back').addEventListener('click', goBack);
    const playerInfoEl = $('#player-info');
    if (playerInfoEl) {
      playerInfoEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || !state.player) return;
        e.stopPropagation();
        const action = btn.dataset.action;
        if (action === 'player-open-detail') openPlayerSeriesDetail();
        else if (action === 'player-creator') openPlayerCreator();
        wakePlayerControls(true);
      });
    }
    const playerRailEl = $('#player-rail');
    if (playerRailEl) {
      playerRailEl.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || !state.player) return;
        e.stopPropagation();
        const p = state.player;
        const sid = String(p.series.series_id || '');
        const action = btn.dataset.action;
        wakePlayerControls(true);
        if (action === 'player-creator') openPlayerCreator();
        else if (action === 'player-like') await toggleLikeSeries(sid);
        else if (action === 'player-fav') await toggleFavoriteSeries(sid);
        else if (action === 'player-comments') {
          if (p.sideOpen && p.sideTab === 'comments') togglePlayerSidePanel(false);
          else togglePlayerSidePanel(true, 'comments');
        } else if (action === 'player-mute') {
          const v = els.video;
          v.muted = !v.muted;
          if (!v.muted && v.volume === 0) v.volume = 0.5;
          updateVolumeUI();
        } else if (action === 'player-playpause') {
          if (watchIsGuestControlled()) watchGuestDeny();
          else if (state.msePlayer && p.meta) state.msePlayer.toggle();
        } else if (action === 'player-sleep') {
          openSleepDialog();
        } else if (action === 'player-mobile') {
          await openMobileModal();
        } else if (action === 'player-mini') {
          await toggleMiniWindow();
        } else if (action === 'player-fullscreen') {
          await toggleFullscreen();
        }
      });
    }
    els.playerLoading.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-player-action="retry"]');
      if (!btn || !state.player) return;
      switchEpisode(state.player.index, { startTime: els.video.currentTime || 0, autoplay: true });
    });

    // 进度条拖动
    const wrap = els.progressWrap;
    const ratioFromEvent = (ev) => {
      const rect = wrap.getBoundingClientRect();
      const x = Math.max(0, Math.min(ev.clientX - rect.left, rect.width));
      return rect.width > 0 ? x / rect.width : 0;
    };
    const seekPreview = (ratio, clientX) => {
      const p = state.player;
      if (!p || !p.meta) return;
      const dur = p.meta.duration || 0;
      const t = ratio * dur;
      els.progressPlayed.style.width = `${ratio * 100}%`;
      els.progressThumb.style.left = `${ratio * 100}%`;
      els.progressTip.textContent = fmtTime(t);
      els.progressTip.style.left = `${ratio * 100}%`;
      els.progressTip.classList.add('show');
    };
    wrap.addEventListener('pointerdown', (e) => {
      const p = state.player;
      if (!p || !p.meta) return;
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      state.loadingDrag = true;
      wrap.setPointerCapture(e.pointerId);
      seekPreview(ratioFromEvent(e), e.clientX);
    });
    wrap.addEventListener('pointermove', (e) => {
      const p = state.player;
      if (!p || !p.meta) return;
      const r = ratioFromEvent(e);
      if (state.loadingDrag) seekPreview(r, e.clientX);
      else {
        els.progressTip.textContent = fmtTime(r * (p.meta.duration || 0));
        els.progressTip.style.left = `${r * 100}%`;
        els.progressTip.classList.add('show');
      }
    });
    wrap.addEventListener('pointerleave', () => {
      if (!state.loadingDrag) els.progressTip.classList.remove('show');
    });
    wrap.addEventListener('pointerup', (e) => {
      if (!state.loadingDrag) return;
      state.loadingDrag = false;
      wrap.releasePointerCapture(e.pointerId);
      els.progressTip.classList.remove('show');
      const p = state.player;
      if (!p || !p.meta) return;
      const target = ratioFromEvent(e) * (p.meta.duration || 0);
      if (state.msePlayer) state.msePlayer.seek(target);
    });

    // 侧栏 tab
    $$('.ps-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.player) return;
        if (btn.dataset.psTab === 'room' && !(state.watch.room && state.watch.inPlayer)) return;
        state.player.sideTab = btn.dataset.psTab;
        $$('.ps-tab').forEach((b) => b.classList.toggle('active', b === btn));
        renderSidePanel();
      });
    });

    // 侧栏选集 / 评论点击
    els.psContent.addEventListener('click', (e) => {
      const btn = e.target.closest(
        '[data-action="player-ep"], [data-action="player-range"], [data-action="player-batch-download"], [data-action="player-comments-more"], [data-action="player-comments-retry"], [data-action="player-comments-scope"], [data-action="player-comment-send"], [data-action="player-episodes-refresh"], [data-action="player-open-detail"], [data-action="watch-chat-send-side"], [data-action="watch-leave-room"], [data-action="watch-copy-code"], [data-action="watch-invite-qr"], [data-action="watch-kick"]'
      );
      if (!btn || !state.player) return;
      const p = state.player;
      const watchSideAction = btn.dataset.action || '';
      if (watchSideAction === 'watch-chat-send-side') { watchChatSendFrom('side'); return; }
      if (watchSideAction === 'watch-invite-qr') { openWatchInviteQr(); return; }
      if (watchSideAction === 'watch-copy-code') { copyText(state.watch.code, '房间码已复制'); return; }
      if (watchSideAction === 'watch-kick') { watchKickMember(btn.dataset.memberId); return; }
      if (watchSideAction === 'watch-leave-room') {
        if (!state.watch.room) return;
        if (state.watch.role === 'host') {
          confirmDialog({
            title: '结束放映厅',
            text: '结束后所有成员都会退出放映厅，房间码与邀请链接立即失效。',
            confirmText: '结束放映厅',
            danger: true,
            onConfirm: () => { watchLeaveRoom(true); },
          });
        } else {
          watchLeaveRoom(false);
        }
        return;
      }
      if (btn.dataset.action === 'player-episodes-refresh') {
        refreshPlayerEpisodes();
        return;
      }
      if (btn.dataset.action === 'player-batch-download') {
        openBatchDownloadDialog();
        return;
      }
      if (btn.dataset.action === 'player-open-detail') {
        const sid = btn.dataset.seriesId || p.series.series_id;
        leavePlayer();
        navigate('detail', { seriesId: sid });
        return;
      }
      if (btn.dataset.action === 'player-comments-scope') {
        const scope = btn.dataset.scope === 'episode' ? 'episode' : 'series';
        if (p.commentScope === scope) return;
        p.commentScope = scope;
        p.comments = null;
        renderSidePanel();
        return;
      }
      if (btn.dataset.action === 'player-comments-more') {
        requestPlayerComments(p, { append: true });
        return;
      }
      if (btn.dataset.action === 'player-comments-retry') {
        requestPlayerComments(p, { append: false });
        return;
      }
      if (btn.dataset.action === 'player-comment-send') {
        sendPlayerComment(p);
        return;
      }
      if (btn.dataset.action === 'player-range') {
        p.epRangeStart = clampEpisodeRange(Number(btn.dataset.start), p.episodes.length);
        renderSidePanel();
        return;
      }
      const idx = Number(btn.dataset.epIndex);
      if (watchIsGuestControlled()) { watchGuestDeny(); return; }
      const freeCount = freeCountFor(p.series, p.episodes);
      if (!p.episodes[idx].item_id || idx + 1 > freeCount) {
        showRestrictedToast(idx + 1, freeCount, !p.episodes[idx].item_id);
        return;
      }
      if (idx === p.index && p.meta) return;
      switchEpisode(idx, { startTime: 0, autoplay: true });
    });

    els.psContent.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && t.id === 'ps-room-chat-input' && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        watchChatSendFrom('side');
      }
    });

    document.addEventListener('fullscreenchange', () => {
      const icon = $('#icon-fullscreen');
      if (icon) icon.innerHTML = document.fullscreenElement ? ICON('exitfullscreen') : ICON('fullscreen');
    });

    document.addEventListener('keydown', (e) => {
      if (state.page !== 'player' || !state.player || !state.player.meta) return;
      if (state.modalConfirm || $('#modal-root').children.length) return;
      wakePlayerControls(true);
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (watchIsGuestControlled() && ['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.code)) {
        e.preventDefault();
        watchGuestDeny();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        state.msePlayer.toggle();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        state.msePlayer.seek((els.video.currentTime || 0) - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        state.msePlayer.seek((els.video.currentTime || 0) + 5);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        switchEpisodeRelative(-1);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        switchEpisodeRelative(1);
      } else if (e.code === 'KeyF') {
        toggleFullscreen();
      } else if (e.code === 'Escape' && !document.fullscreenElement) {
        goBack();
      }
    });
  }

  async function openPlayer({ series, episodes, index = 0, startTime = 0, autoplay = true, definition, entry, expandSide = false }) {
    if (!series || !episodes || !episodes.length) return;
    const def = ['720p', '480p', '360p'].includes(definition) ? definition : '720p';
    state.player = {
      series,
      episodes,
      index: Math.max(0, Math.min(index, episodes.length - 1)),
      startTime: Number(startTime) || 0,
      autoplay: autoplay !== false,
      definition: def,
      entry: entry || null,
      meta: null,
      sideTab: 'eps',
      sideOpen: expandSide !== false,
      epRangeStart: clampEpisodeRange(Math.max(0, Math.min(index, episodes.length - 1)), episodes.length),
      danmakuEnabled: !!state.settings.danmaku,
      danmakuItems: [],
      comments: null,
      commentScope: 'series',
      commentToken: 0,
      loadToken: 0,
      lastHistorySave: 0,
      cast: null,
      castPending: false,
    };
    navigate('player', { seriesId: series.series_id }, { push: true });
  }

  function enterPlayer() {
    if (!state.player) {
      navigateRoot('home');
      return;
    }
    initPlayerOnce();
    const p = state.player;
    if (state.watch && state.watch.room && state.watch.inPlayer) {
      p.sideTab = 'room';
      p.sideOpen = true;
      const roomTab = $('#ps-tab-room');
      if (roomTab) roomTab.classList.remove('hidden');
    } else {
      const roomTab = $('#ps-tab-room');
      if (roomTab) roomTab.classList.add('hidden');
    }
    populatePlayerHeader();
    showPlayerView();
    syncDanmakuBox();
    requestAnimationFrame(syncDanmakuBox);
    els.selDef.value = p.definition;
    applyPlayerPrefs(p);
    const enterSid = String((p.series && p.series.series_id) || '');
    if (enterSid && window.hongguo.prefs && window.hongguo.prefs.getSeries) {
      loadSeriesPref(enterSid).then(() => {
        if (state.player === p && state.page === 'player') {
          applyPlayerPrefs(p);
          updateVolumeUI();
        }
      });
    }
    state.lastWatchTick = performance.now();
    updateVolumeUI();
    updatePlayIcon();
    applyDanmakuVisibility();
    renderSidePanel();
    syncPlayerSidePanelUI();
    syncPlayerRailVisibility();
    resetPlayerProgressUI();
    startPlayerTimer();
    loadPlayerCast(p);
    startCurrentLoad();
    syncPlayerWatchUI();
    syncMediaKeys(true);
    pushMobileState(true);
    wakePlayerControls(true);
  }

  function startPlayerTimer() {
    if (state.playerTimer) clearInterval(state.playerTimer);
    state.playerTimer = setInterval(() => {
      if (state.page === 'player') updatePlayerProgressUI();
    }, 400);
  }

  function openPlayerSeriesDetail() {
    const p = state.player;
    if (!p || !p.series) return;
    const sid = String(p.series.series_id || (state.params && state.params.seriesId) || '');
    if (!sid) return;
    leavePlayer();
    navigate('detail', { seriesId: sid });
  }

  function playerTagsText(series) {
    return (Array.isArray(series && series.tags) ? series.tags : [])
      .map((t) => String(typeof t === 'string' ? t : (t && (t.name || t.tag_name)) || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' · ');
  }

  function playerMetaText(series, totalEps) {
    const parts = [];
    const tags = playerTagsText(series);
    if (tags) parts.push(tags);
    if (totalEps) parts.push(`全 ${totalEps} 集`);
    else if (series && series.right_text) parts.push(String(series.right_text));
    return parts.join(' · ') || '红果短剧';
  }

  function loadPlayerCast(p, force = false) {
    if (!p || state.player !== p) return;
    const sid = String(p.series.series_id || '');
    if (!sid) return;
    if (!force && (p.cast || p.castPending)) return;
    const S = shortsEnsureState();
    if (!force && S.castCache.has(sid)) {
      p.cast = S.castCache.get(sid);
      p.castPending = false;
      populatePlayerHeader();
      return;
    }
    p.castPending = true;
    window.hongguo.api
      .getCreators(sid)
      .then((res) => {
        const list = (res && res.items) || [];
        const creator = list.find((x) => /主演|演员|主创|导演/.test(x.role || '')) || list[0] || null;
        const data = { creator, list };
        S.castCache.set(sid, data);
        if (state.player === p) {
          p.cast = data;
          p.castPending = false;
          populatePlayerHeader();
        }
      })
      .catch(() => {
        if (state.player === p) p.castPending = false;
      });
  }

  function openPlayerCreator() {
    const p = state.player;
    if (!p) return;
    const creator = p.cast && p.cast.creator;
    if (creator && creator.user_id) {
      const userId = creator.user_id;
      const name = creator.name || '';
      leavePlayer();
      navigate('creator', { userId, name });
      return;
    }
    loadPlayerCast(p, true);
    showToast('正在获取主创信息，请稍后再点一次', 'info');
  }

  function syncPlayerRailState(p) {
    if (!p || state.player !== p) return;
    const sid = String(p.series.series_id || '');
    const creator = p.cast && p.cast.creator;
    const av = $('#player-rail-creator');
    if (av) av.innerHTML = shortsAvatarHTML(creator);
    const liked = state.likes.some((f) => String(f.series_id) === sid);
    const fav = state.favorites.some((f) => String(f.series_id) === sid);
    const likeBtn = $('#player-rail [data-action="player-like"]');
    if (likeBtn) {
      likeBtn.classList.toggle('active', liked);
      const lab = likeBtn.querySelector('.short-act-label');
      if (lab) lab.textContent = liked ? '已点赞' : '点赞';
    }
    const favBtn = $('#player-rail [data-action="player-fav"]');
    if (favBtn) {
      favBtn.classList.toggle('active', fav);
      const lab = favBtn.querySelector('.short-act-label');
      if (lab) lab.textContent = fav ? '已收藏' : '收藏';
    }
  }

  function populatePlayerHeader() {
    const p = state.player;
    if (!p) return;
    const ep = p.episodes[p.index];
    const series = p.series || {};
    const totalEps = Number(series.episode_cnt) || p.episodes.length;
    const creator = p.cast && p.cast.creator;
    const userId = creator ? creator.user_id : '';
    const creatorName = creator ? creator.name : (series.name || '红果短剧');
    const creatorRole = creator ? creator.role : '短剧';
    const intro = String(series.intro || '').trim();
    const episodeText = `第 ${p.index + 1} 集 / 共 ${p.episodes.length} 集${ep && ep.summary ? ' · ' + ep.summary.slice(0, 40) : ''}`;
    const topName = $('#player-top-name');
    if (topName) topName.textContent = series.name || '红果短剧';
    const topEpisode = $('#player-top-episode');
    if (topEpisode) topEpisode.textContent = `第 ${p.index + 1} 集`;
    const topTitle = $('#player-top-title');
    if (topTitle) topTitle.title = `${series.name || '红果短剧'} · 第 ${p.index + 1} 集`;
    const infoEl = $('#player-info');
    if (infoEl) {
      infoEl.innerHTML = `<button class="short-creator" type="button" data-action="player-creator" data-user-id="${esc(userId)}" title="打开创作者主页">
          <span class="short-avatar">${shortsAvatarHTML(creator)}</span>
          <span class="short-creator-text">
            <span class="short-creator-name">${esc(creatorName)}</span>
            <span class="short-creator-role">${esc(creatorRole)} · 点击看主页</span>
          </span>
        </button>
        <h2 class="short-title"><button class="short-title-link" type="button" data-action="player-open-detail" title="查看《${esc(series.name || '红果短剧')}》主页">${esc(series.name || '红果短剧')}</button></h2>
        <div class="short-meta">${esc(playerMetaText(series, totalEps))}</div>
        ${intro ? `<p class="short-intro">${esc(intro)}</p>` : ''}
        <div class="short-episode" id="player-episode-name">${esc(episodeText)}</div>`;
    }
    syncPlayerRailState(p);
    document.title = `${series.name || '红果短剧'} 第 ${p.index + 1} 集 - 红果短剧桌面版`;
  }

  function applyDanmakuVisibility() {
    const p = state.player;
    const on = p && p.danmakuEnabled;
    els.danmakuLayer.classList.toggle('off', !on);
    els.btnDanmaku.classList.toggle('active', !!on);
  }

  // 把弹幕层精确对齐到视频画面区域，避开标题栏、底部控制条和两侧黑边
  function syncDanmakuBox() {
    const stage = els.playerStage;
    const v = els.video;
    const layer = els.danmakuLayer;
    if (!stage || !v || !layer) return;
    const sr = stage.getBoundingClientRect();
    const vr = v.getBoundingClientRect();
    if (vr.width < 4 || vr.height < 4) return;
    const topPad = Math.min(64, vr.height * 0.09);
    const bottomPad = Math.min(104, vr.height * 0.16);
    layer.style.left = `${Math.max(0, vr.left - sr.left)}px`;
    layer.style.top = `${Math.max(0, vr.top - sr.top + topPad)}px`;
    layer.style.width = `${Math.min(vr.width, sr.width)}px`;
    layer.style.height = `${Math.max(40, vr.height - topPad - bottomPad)}px`;
    layer.style.right = 'auto';
    layer.style.bottom = 'auto';
  }

  async function startCurrentLoad() {
    const p = state.player;
    if (!p) return;
    const token = ++p.loadToken;
    watchOnHostMediaReload();
    p.meta = null;
    // 从开头播放才跳片头；中途续播不跳
    p.skipIntroDone = !(Number(p.skipIntro) > 0) || Number(p.startTime) > 1;
    p.skipOutroDone = !(Number(p.skipOutro) > 0);
    state.danmakuLayer.clear();
    state.danmakuLayer.setItems([]);
    els.progressPlayed.style.width = '0%';
    els.progressBuffer.style.width = '0%';
    els.progressThumb.style.left = '0%';
    els.playerTime.textContent = '00:00 / 00:00';
    const ep = p.episodes[p.index];
    if (!ep || !ep.item_id) {
      handlePlayerStatus('error', '该集缺少播放标识');
      return;
    }
    setLoadingOverlay(true, '正在获取播放地址…', false);
    const meta = await state.msePlayer.load({
      seriesId: p.series.series_id,
      itemId: ep.item_id,
      definition: p.definition,
      sessionId: state.feed ? state.feed.sessionId : '',
      entryId: p.entry ? p.entry.entry_id : '',
      startTime: p.startTime || 0,
      autoplay: p.autoplay !== false,
      duration: ep.duration || 0,
    });
    if (!meta || token !== p.loadToken || state.page !== 'player') return;
    p.meta = meta;
    if (state.settings.preloadNext !== false) {
      const nextEp = p.episodes[p.index + 1];
      if (nextEp && nextEp.item_id) {
        // 开播后只预取下一集：减少上游取流并发，避免空响应连坐
        if (p.prewarmTimer) clearTimeout(p.prewarmTimer);
        const prewarmIndex = p.index;
        p.prewarmTimer = setTimeout(() => {
          p.prewarmTimer = null;
          if (state.page !== 'player' || state.player !== p || p.index !== prewarmIndex || token !== p.loadToken) return;
          window.hongguo.stream.prewarm({ itemId: nextEp.item_id, definition: p.definition }).catch(() => {});
        }, 1200);
      }
    }
    p.startTime = 0;
    p.autoplay = true;
    els.selDef.value = meta.definition || p.definition;
    // 弹幕异步拉取
    if (p.danmakuEnabled) loadDanmakuForCurrent(token);
    populatePlayerHeader();
    renderSidePanel();
  }

  async function loadDanmakuForCurrent(token) {
    const p = state.player;
    if (!p || !p.meta) return;
    const ep = p.episodes[p.index];
    try {
      const items = await window.hongguo.api.getDanmaku({
        seriesId: p.series.series_id,
        itemId: ep.item_id,
        duration: p.meta.duration,
      });
      if (!state.player || token !== state.player.loadToken) return;
      p.danmakuItems = items;
      syncDanmakuBox();
      state.danmakuLayer.setItems(items);
      if (!state.danmakuLayer.raf) state.danmakuLayer.start(els.video);
    } catch (_) {}
  }

  function handlePlayerStatus(status, text) {
    if (status === 'loading' || status === 'buffering') {
      setLoadingOverlay(true, text || (status === 'loading' ? '正在加载…' : '缓冲中…'), false);
    } else if (status === 'error') {
      setLoadingOverlay(true, text || '播放失败', true);
    } else if (status === 'paused') {
      setLoadingOverlay(false, '', false);
      updatePlayIcon();
    } else if (status === 'playing' || status === 'ready') {
      setLoadingOverlay(false, '', false);
      updatePlayIcon();
    } else if (status === 'idle') {
      setLoadingOverlay(false, '', false);
    }
  }

  function handlePlayerMeta(meta) {
    const p = state.player;
    if (!p) return;
    els.selDef.value = meta.definition || p.definition;
    if (p.sideTab === 'summary') renderSidePanel();
    syncDanmakuBox();
    setTimeout(syncDanmakuBox, 60);
    if (state.watch && state.watch.room && state.watch.inPlayer) {
      if (state.watch.role === 'guest') {
        setTimeout(() => { if (state.watch.inPlayer) watchApplyGuestState(true); }, 60);
      } else {
        watchScheduleHostPush(90);
      }
    }
  }

  function setLoadingOverlay(visible, text, isError) {
    const el = els.playerLoading;
    el.classList.toggle('hidden', !visible);
    el.classList.toggle('error', !!isError);
    if (isError) {
      el.innerHTML = `<div class="pl-ico">${ICON('alert')}</div><div class="pl-text">${esc(text)}</div><button class="btn small primary" data-player-action="retry">${ICON('refresh')}<span>重试</span></button>`;
    } else {
      el.innerHTML = `<span class="spinner"></span><span class="pl-text">${esc(text || '')}</span>`;
    }
  }

  function updatePlayIcon() {
    const playing = !els.video.paused && !els.video.ended && els.video.readyState > 2;
    const icon = $('#icon-play');
    if (icon) icon.innerHTML = playing ? ICON('pause') : ICON('play');
    els.btnPlay && els.btnPlay.classList.toggle('playing', playing);
    const railPlay = $('#player-rail .player-play-btn');
    if (railPlay) {
      const rIco = railPlay.querySelector('.short-act-ico');
      if (rIco) rIco.innerHTML = ICON(playing ? 'pause' : 'play');
      const rLab = railPlay.querySelector('.short-act-label');
      if (rLab) rLab.textContent = playing ? '暂停' : '播放';
    }
  }

  function updateVolumeUI() {
    const v = els.video;
    const muted = v.muted || v.volume <= 0.001;
    const icon = $('#icon-volume');
    if (icon) icon.innerHTML = muted ? ICON('mute') : ICON('volume');
    els.volumeSlider.value = String(v.muted ? 0 : v.volume);
    const railMute = $('#player-rail .player-mute-btn');
    if (railMute) {
      const mIco = railMute.querySelector('.short-act-ico');
      if (mIco) mIco.innerHTML = ICON(muted ? 'mute' : 'volume');
      const mLab = railMute.querySelector('.short-act-label');
      if (mLab) mLab.textContent = muted ? '已静音' : '声音';
    }
  }

  let volumeSaveTimer = null;
  function saveVolumeSetting(val) {
    if (volumeSaveTimer) clearTimeout(volumeSaveTimer);
    volumeSaveTimer = setTimeout(() => {
      const p = state.player;
      const sid = p && p.series ? String(p.series.series_id || '') : '';
      if (state.settings.perSeriesMemory !== false && sid) {
        if (p) p.volume = val;
        saveSeriesPref(sid, { volume: val });
        return;
      }
      state.settings.volume = val;
      window.hongguo.settings.set({ volume: val }).catch(() => {});
    }, 400);
  }

  function resetPlayerProgressUI() {
    els.progressPlayed.style.width = '0%';
    els.progressBuffer.style.width = '0%';
    els.progressThumb.style.left = '0%';
    els.playerTime.textContent = '00:00 / 00:00';
  }

  function updatePlayerProgressUI() {
    const p = state.player;
    if (!p) return;
    const v = els.video;
    const dur = (p.meta && p.meta.duration) || v.duration || 0;
    const cur = v.currentTime || 0;
    if (dur > 0 && !state.loadingDrag) {
      const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
      els.progressPlayed.style.width = `${pct}%`;
      els.progressThumb.style.left = `${pct}%`;
    }
    let bufEnd = 0;
    try {
      const b = v.buffered;
      for (let i = 0; i < b.length; i++) bufEnd = Math.max(bufEnd, b.end(i));
    } catch (_) {}
    if (dur > 0) els.progressBuffer.style.width = `${Math.min(100, (bufEnd / dur) * 100)}%`;
    els.playerTime.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
    pushMobileState(false);
  }

  function handleVideoEnded() {
    saveHistoryProgress(true);
    updatePlayIcon();
    const p = state.player;
    if (!p) return;
    if (sleepAfterEpisodeKey && sleepAfterEpisodeKey === sleepAfterKeyNow()) {
      sleepAfterEpisodeKey = '';
      syncSleepTimerUI();
      showToast('睡眠定时：本集已播完，已停止连播', 'info');
      setLoadingOverlay(false, '', false);
      return;
    }
    if (state.settings.autoNext && p.index + 1 < p.episodes.length) {
      const freeCount = freeCountFor(p.series, p.episodes);
      if (p.index + 2 <= freeCount) {
        showToast(`即将播放第 ${p.index + 2} 集`, 'info');
        switchEpisode(p.index + 1, { startTime: 0, autoplay: true });
        return;
      }
      showToast('下一集为受限内容，已停止自动连播', 'info');
    }
    setLoadingOverlay(false, '', false);
  }

  function switchEpisodeRelative(delta) {
    const p = state.player;
    if (!p) return;
    if (watchIsGuestControlled()) { watchGuestDeny(); return; }
    const next = p.index + delta;
    if (next < 0) {
      showToast('已经是第一集', 'info');
      return;
    }
    if (next >= p.episodes.length) {
      showToast('已经是最后一集', 'info');
      return;
    }
    const freeCount = freeCountFor(p.series, p.episodes);
    if (!p.episodes[next].item_id || next + 1 > freeCount) {
      showRestrictedToast(next + 1, freeCount);
      return;
    }
    switchEpisode(next, { startTime: 0, autoplay: true });
  }

  let epSwitchAnimTimer: any = null;
  let epEnterAnimTimer: any = null;
  let epEnterCleanup: (() => void) | null = null;

  function clearEpisodeEnterArm() {
    if (epEnterCleanup) {
      try { epEnterCleanup(); } catch (_) {}
      epEnterCleanup = null;
    }
  }

  /** 切集时让旧画面沿切换方向滑出；下一集向下滑（下滑切换），上一集向上滑。旧帧截不到时显示集数提示卡片兜底。 */
  function playEpisodeSwitchAnimation(direction: 'next' | 'prev', targetIndex: number) {
    const stage = els.playerStage;
    const v = els.video;
    const snap = $('#ep-switch-snapshot');
    if (!stage) return;
    if (epSwitchAnimTimer) { clearTimeout(epSwitchAnimTimer); epSwitchAnimTimer = null; }
    stage.classList.remove('ep-switch-next', 'ep-switch-prev', 'ep-enter-next', 'ep-enter-prev');
    if (epEnterAnimTimer) { clearTimeout(epEnterAnimTimer); epEnterAnimTimer = null; }
    if (snap) {
      snap.classList.remove('run-next', 'run-prev');
      snap.style.backgroundImage = 'none';
      snap.innerHTML = '';
    }
    // 切换前先截下当前视频帧：新集加载时旧画面完整保留并滑出，切集动作清晰可见
    let captured = false;
    if (snap && v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      try {
        const c = document.createElement('canvas');
        const w = 480;
        const h = Math.max(2, Math.round((w * v.videoHeight) / v.videoWidth));
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(v, 0, 0, w, h);
          snap.style.backgroundImage = `url(${c.toDataURL('image/jpeg', 0.82)})`;
          captured = true;
        }
      } catch (_) { captured = false; }
    }
    if (snap) {
      if (!captured) {
        const epNo = Math.max(1, targetIndex + 1);
        snap.innerHTML = `<div class="ep-switch-fallback"><span class="ep-switch-fallback-tag">${direction === 'next' ? '下一集' : '上一集'}</span><b>第 ${epNo} 集</b></div>`;
        snap.style.backgroundImage = 'linear-gradient(160deg, #1a1e2b 0%, #06070b 72%)';
      }
      void snap.offsetWidth;
      snap.classList.add(direction === 'next' ? 'run-next' : 'run-prev');
    }
    stage.classList.add(direction === 'next' ? 'ep-switch-next' : 'ep-switch-prev');
    epSwitchAnimTimer = setTimeout(() => {
      epSwitchAnimTimer = null;
      stage.classList.remove('ep-switch-next', 'ep-switch-prev');
      if (snap) {
        snap.classList.remove('run-next', 'run-prev');
        snap.style.backgroundImage = 'none';
        snap.innerHTML = '';
      }
    }, 560);
  }

  /** 新分集第一帧就绪后再做一次滑入，避免加载期间动画已经播完、画面随后硬切出现 */
  function playEpisodeEnterAnimation(direction: 'next' | 'prev') {
    const stage = els.playerStage;
    if (!stage) return;
    stage.classList.remove('ep-enter-next', 'ep-enter-prev');
    void stage.offsetWidth;
    stage.classList.add(direction === 'next' ? 'ep-enter-next' : 'ep-enter-prev');
    if (epEnterAnimTimer) clearTimeout(epEnterAnimTimer);
    epEnterAnimTimer = setTimeout(() => {
      epEnterAnimTimer = null;
      stage.classList.remove('ep-enter-next', 'ep-enter-prev');
    }, 620);
  }

  function armEpisodeEnterAnimation(p: any, token: number, direction: 'next' | 'prev') {
    clearEpisodeEnterArm();
    const v = els.video;
    if (!v) return;
    let done = false;
    let guard: any = null;
    const cleanup = () => {
      done = true;
      if (guard) { clearTimeout(guard); guard = null; }
      v.removeEventListener('loadeddata', fire);
      v.removeEventListener('playing', fire);
    };
    const fire = () => {
      if (done) return;
      if (token !== p.loadToken || state.page !== 'player' || state.player !== p) { cleanup(); return; }
      cleanup();
      requestAnimationFrame(() => playEpisodeEnterAnimation(direction));
    };
    v.addEventListener('loadeddata', fire);
    v.addEventListener('playing', fire);
    guard = setTimeout(() => cleanup(), 9000);
    epEnterCleanup = cleanup;
  }

  function switchEpisode(index, { startTime = 0, autoplay = true, definition } = {}) {
    const p = state.player;
    if (!p) return;
    if (p.prewarmTimer) {
      clearTimeout(p.prewarmTimer);
      p.prewarmTimer = null;
    }
    if (index < 0 || index >= p.episodes.length) return;
    const changed = index !== p.index;
    const switchDir: 'next' | 'prev' = index > p.index ? 'next' : 'prev';
    if (changed) {
      playEpisodeSwitchAnimation(switchDir, index);
      if (sleepAfterEpisodeKey) {
        sleepAfterEpisodeKey = '';
        syncSleepTimerUI();
      }
    }
    saveHistoryProgress(true);
    p.index = index;
    if (!Number.isFinite(p.epRangeStart)) p.epRangeStart = 0;
    if (index < p.epRangeStart || index >= p.epRangeStart + EP_PAGE_SIZE) {
      p.epRangeStart = clampEpisodeRange(index, p.episodes.length);
    }
    p.startTime = startTime;
    p.autoplay = autoplay;
    if (definition && ['720p', '480p', '360p'].includes(definition)) p.definition = definition;
    els.selDef.value = p.definition;
    resetPlayerProgressUI();
    populatePlayerHeader();
    renderSidePanel();
    startCurrentLoad();
    if (changed && p.episodes[index] && p.episodes[index].item_id) armEpisodeEnterAnimation(p, p.loadToken, switchDir);
    if (watchIsHostInPlayer()) watchScheduleHostPush(90);
  }

  function playerCommentKey(p) {
    const ep = p.episodes[p.index] || {};
    return p.commentScope === 'episode' ? `episode:${p.series.series_id}:${ep.item_id || p.index}` : `series:${p.series.series_id}`;
  }

  function renderPlayerCommentItems(items) {
    return `<div class="sc-list">${items
      .map((c) => {
        const avatar = c.user_avatar
          ? `<img class="sc-avatar" src="${esc(imgUrl(c.user_avatar))}" alt="" loading="lazy" />`
          : `<span class="sc-avatar ph">${ICON('user')}</span>`;
        const foot = [];
        if (c.digg_count) foot.push(`<span>赞 ${esc(String(c.digg_count))}</span>`);
        if (c.reply_count) foot.push(`<span>回复 ${esc(String(c.reply_count))}</span>`);
        return `<div class="sc-item">
          ${avatar}
          <div class="sc-item-main">
            <div class="sc-item-top"><span class="sc-name">${esc(c.user_name || '用户')}</span><span class="sc-time">${esc(formatCommentTime(c.create_time))}</span></div>
            <p class="sc-content">${esc(c.content || '')}</p>
            <div class="sc-item-foot">${foot.join('')}</div>
          </div>
        </div>`;
      })
      .join('')}</div>`;
  }

  function requestPlayerComments(p, { append = false } = {}) {
    if (!p || !p.series) return;
    if (!p.comments) {
      p.comments = { key: playerCommentKey(p), items: [], total: 0, nextOffset: 0, hasMore: false, loading: false, loaded: false, error: '' };
    }
    const c = p.comments;
    if (c.loading) return;
    const key = playerCommentKey(p);
    const token = ++p.commentToken;
    c.key = key;
    c.loading = true;
    if (!append) c.error = '';
    if (p.sideTab === 'comments') renderSidePanel();
    window.hongguo.api
      .getComments({
        seriesId: String(p.series.series_id),
        itemId: p.commentScope === 'episode' ? (p.episodes[p.index] || {}).item_id || '' : '',
        offset: append ? c.nextOffset : 0,
        count: 30,
        scope: p.commentScope === 'episode' ? 'episode' : 'series',
      })
      .then((data) => {
        if (state.player !== p || p.comments !== c || c.key !== key || p.commentToken !== token) return;
        const items = (data && Array.isArray(data.items) && data.items) || [];
        if (append) c.items = c.items.concat(items);
        else c.items = items;
        const total = Number(data && data.total_count);
        c.total = Number.isFinite(total) && total > 0 ? total : Math.max(c.items.length, items.length);
        c.nextOffset = Number(data && data.next_offset);
        if (!Number.isFinite(c.nextOffset) || c.nextOffset <= 0) c.nextOffset = c.items.length;
        c.hasMore = data && data.has_more !== undefined ? !!data.has_more : items.length >= 30;
        c.loading = false;
        c.loaded = true;
        c.error = '';
        if (p.sideTab === 'comments') renderSidePanel();
      })
      .catch((e) => {
        if (state.player !== p || p.comments !== c || c.key !== key || p.commentToken !== token) return;
        c.loading = false;
        c.loaded = true;
        c.error = friendlyPlayError(e) || '评论加载失败';
        if (p.sideTab === 'comments') renderSidePanel();
      });
  }

  async function sendPlayerComment(p) {
    const input = $('#player-comment-input');
    const text = String((input && input.value) || '').trim();
    if (!text) {
      showToast('请输入评论内容', 'info');
      return;
    }
    if (!isLoggedIn()) {
      showToast('请先登录红果账号后再发表评论', 'info');
      return;
    }
    const ep = p.episodes[p.index] || {};
    if (!ep.item_id) {
      showToast('当前分集标识缺失，暂时无法发表评论', 'info');
      return;
    }
    const btn = $('[data-action="player-comment-send"]');
    if (btn) btn.disabled = true;
    try {
      const res = await window.hongguo.cloud.publishInteraction({
        kind: 'comments',
        seriesId: String(p.series.series_id || ''),
        videoId: String(ep.item_id),
        text,
      });
      if (res && res.needLogin) {
        showToast('账号云端会话未就绪，请重新登录后再试', 'info');
        return;
      }
      if (!res || res.success === false) throw new Error((res && res.error) || '评论发送失败');
      showToast(res.message || '评论已发送', 'success');
      p.comments = null;
      if (p.sideTab === 'comments') renderSidePanel();
    } catch (e) {
      showToast((e && e.message) || '评论发送失败', 'error');
      if (btn) btn.disabled = false;
    }
  }

  function renderSidePanel() {
    const p = state.player;
    if (!p) return;
    const roomAvailable = !!(state.watch && state.watch.room && state.watch.inPlayer);
    const roomTabBtn = $('#ps-tab-room');
    if (roomTabBtn) roomTabBtn.classList.toggle('hidden', !roomAvailable);
    if (!roomAvailable && p.sideTab === 'room') p.sideTab = 'eps';
    const ep = p.episodes[p.index];
    const freeCount = freeCountFor(p.series, p.episodes);
    els.psSeries.textContent = p.series.name;
    const metaParts = [`共 ${p.episodes.length} 集`, `当前第 ${p.index + 1} 集`];
    if (p.sideTab === 'room' && roomAvailable) metaParts.push(`放映厅 ${state.watch.code}`);
    if (p.meta) metaParts.push(`${p.meta.width}×${p.meta.height}`, p.meta.definition);
    els.psMeta.textContent = metaParts.join(' · ');
    $$('.ps-tab').forEach((b) => b.classList.toggle('active', b.dataset.psTab === p.sideTab));
    if (p.sideTab === 'eps') {
      const rangeStart = clampEpisodeRange(p.epRangeStart, p.episodes.length);
      p.epRangeStart = rangeStart;
      const visible = p.episodes.slice(rangeStart, rangeStart + EP_PAGE_SIZE);
      const btns = visible
        .map((e, k) => {
          const i = rangeStart + k;
          const locked = i + 1 > freeCount || !e.item_id;
          return `<button class="side-ep ${i === p.index ? 'active' : ''} ${locked ? 'locked' : ''}" data-action="player-ep" data-ep-index="${i}" title="第 ${i + 1} 集${locked ? '（受限）' : ''}">${i + 1}</button>`;
        })
        .join('');
      const rangeTabs = rangeTabsHTML(p.episodes.length, rangeStart, 'player-range');
      const episodesIncomplete = p.episodes.some((e) => e && !e.item_id);
      const limitNote =
        freeCount < p.episodes.length
          ? `<div class="side-ep-note ${episodesIncomplete ? 'side-ep-note-action' : ''}">${ICON('info')}<span>${
              episodesIncomplete
                ? `App 完整分集接口这次没有返回数据，当前先显示官网试看的前 ${freeCount} 集`
                : freeCount > 0
                  ? `官网网页端当前仅开放前 ${freeCount} 集，暂无可用的完整片源`
                  : '官网当前未开放可播放的剧集'
            }</span>${
              episodesIncomplete
                ? `<button class="btn small ghost" data-action="player-episodes-refresh">${ICON('refresh')}<span>重新获取完整分集</span></button>`
                : ''
            }</div>`
          : '';
      const batchBar = `<div class="side-batch-row"><button class="btn small ghost" type="button" data-action="player-batch-download">${ICON('download-small')}<span>批量下载</span></button><span class="side-batch-hint">可选集数范围与清晰度</span></div>`;
      els.psContent.innerHTML = `${batchBar}${rangeTabs}<div class="side-ep-grid">${btns}</div>${limitNote}`;
      const active = els.psContent.querySelector('.side-ep.active');
      if (active && p.sideOpen) {
        // 只滚动侧栏自身，禁止 scrollIntoView 连带滚动播放器容器造成黑边/画面偏移
        const top = active.offsetTop - els.psContent.offsetTop - (els.psContent.clientHeight - active.offsetHeight) / 2;
        els.psContent.scrollTop = Math.max(0, top);
      }
    } else if (p.sideTab === 'room') {
      els.psContent.innerHTML = watchRoomSideHTML();
      watchUpdateChatDOM('side');
      watchUpdateMembersDOM();
      syncPlayerWatchUI();
    } else if (p.sideTab === 'summary') {
      els.psContent.innerHTML = `<div class="side-summary">
          <div class="ss-label">${ICON('film')}<span>第 ${p.index + 1} 集剧情</span></div>
          <p class="ss-text">${esc((ep && ep.summary) || '暂无剧情简介')}</p>
        </div>
        <div class="side-summary">
          <div class="ss-label">${ICON('info')}<span>剧集简介</span></div>
          <p class="ss-text">${esc(p.series.intro || '暂无简介')}</p>
        </div>
        <div class="side-actions">
          <button class="btn small ghost" data-action="player-open-detail" data-series-id="${esc(p.series.series_id)}">${ICON('info')}<span>查看详情页</span></button>
        </div>`;
    } else if (p.sideTab === 'comments') {
      const key = playerCommentKey(p);
      if (!p.comments) {
        p.comments = { key: '', items: [], total: 0, nextOffset: 0, hasMore: false, loading: false, loaded: false, error: '' };
      }
      const c = p.comments;
      if (c.key !== key) {
        c.key = key;
        c.items = [];
        c.total = 0;
        c.nextOffset = 0;
        c.hasMore = false;
        c.loading = false;
        c.loaded = false;
        c.error = '';
        requestPlayerComments(p, { append: false });
      }
      const scope = p.commentScope === 'episode' ? 'episode' : 'series';
      const toolbar = `<div class="side-comments-toolbar">
        <div class="side-scope-tabs">
          <button class="side-scope-tab ${scope === 'series' ? 'active' : ''}" type="button" data-action="player-comments-scope" data-scope="series">整剧评论</button>
          <button class="side-scope-tab ${scope === 'episode' ? 'active' : ''}" type="button" data-action="player-comments-scope" data-scope="episode">本集评论</button>
        </div>
        ${c.loaded && !c.loading && !c.error ? `<span class="side-comments-count">共 ${esc(String(c.total || c.items.length))} 条</span>` : ''}
      </div>
      <div class="side-comment-compose">
        <textarea id="player-comment-input" maxlength="500" rows="2" placeholder="${scope === 'episode' ? '说说这一集…' : '说说这部剧…'}（发表后会同步到红果账号）"></textarea>
        <button class="btn small primary" type="button" data-action="player-comment-send">${ICON('comment')}<span>发送</span></button>
      </div>`;
      let bodyHTML;
      if (c.loading && !c.items.length) {
        bodyHTML = `<div class="side-comments"><div class="loading-block"><span class="spinner"></span><span>正在加载评论…</span></div></div>`;
      } else if (c.error && !c.items.length) {
        bodyHTML = `<div class="side-comments"><div class="side-comments-empty"><p>${esc(c.error)}</p><button class="btn small ghost" type="button" data-action="player-comments-retry">${ICON('refresh')}<span>重试</span></button></div></div>`;
      } else if (!c.items.length) {
        bodyHTML = `<div class="side-comments"><div class="side-comments-empty"><p>还没有评论</p><span>${scope === 'episode' ? '这一集暂时还没有人留言，可切换到整剧评论' : '这部剧暂时还没有人留言'}</span></div></div>`;
      } else {
        const moreHTML = c.hasMore
          ? `<div class="side-comments-more"><button class="btn small ghost" type="button" data-action="player-comments-more" ${c.loading ? 'disabled' : ''}>${c.loading ? '加载中…' : '加载更多评论'}</button></div>`
          : `<div class="side-comments-end">已显示全部 ${esc(String(c.items.length))} 条评论</div>`;
        bodyHTML = `<div class="side-comments">${renderPlayerCommentItems(c.items)}${c.error ? `<div class="side-comments-error">${esc(c.error)}</div>` : ''}${moreHTML}</div>`;
      }
      els.psContent.innerHTML = toolbar + bodyHTML;
    }
  }

  function toggleDanmaku() {
    const p = state.player;
    if (!p) return;
    p.danmakuEnabled = !p.danmakuEnabled;
    applyDanmakuVisibility();
    if (p.danmakuEnabled) {
      if (!p.danmakuItems.length && p.meta) loadDanmakuForCurrent(p.loadToken);
      else if (!state.danmakuLayer.raf) {
        syncDanmakuBox();
        state.danmakuLayer.start(els.video);
      }
    } else {
      state.danmakuLayer.clear();
    }
  }

  function openBatchDownloadDialog() {
    const p = state.player;
    if (!p || !p.series) return;
    const eps = p.episodes || [];
    const freeCount = freeCountFor(p.series, eps);
    const playable = [];
    for (let i = 0; i < eps.length; i++) {
      if (eps[i] && eps[i].item_id && i + 1 <= freeCount) playable.push({ no: i + 1, item_id: eps[i].item_id });
    }
    if (!playable.length) {
      showToast('当前没有可下载的集', 'info');
      return;
    }
    const curNo = p.index + 1;
    const startDefault = playable.some((x) => x.no === curNo) ? curNo : playable[0].no;
    const endDefault = Math.min(playable[playable.length - 1].no, startDefault + 9);
    const def = ['720p', '480p', '360p'].includes(p.definition) ? p.definition : '720p';
    const opts = (cur) => playable.map((x) => `<option value="${x.no}" ${x.no === cur ? 'selected' : ''}>第 ${x.no} 集</option>`).join('');
    const root = $('#modal-root');
    if (!root) return;
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small" role="dialog" aria-modal="true" aria-label="批量下载">
        <div class="modal-head"><h2>批量下载 · ${esc(p.series.name || '')}</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          <div class="batch-dl-row"><label for="batch-dl-start">起始集</label><select class="form-select" id="batch-dl-start">${opts(startDefault)}</select></div>
          <div class="batch-dl-row"><label for="batch-dl-end">结束集</label><select class="form-select" id="batch-dl-end">${opts(endDefault)}</select></div>
          <div class="batch-dl-row"><label for="batch-dl-def">清晰度</label><select class="form-select" id="batch-dl-def">
            <option value="720p" ${def === '720p' ? 'selected' : ''}>720p 高清</option>
            <option value="480p" ${def === '480p' ? 'selected' : ''}>480p 标清</option>
            <option value="360p" ${def === '360p' ? 'selected' : ''}>360p 流畅</option>
          </select></div>
          <p class="confirm-text">共 ${playable.length} 集可下载${freeCount < eps.length ? `（前 ${freeCount} 集，其余受限）` : ''}。任务会逐个排队下载，可用速度在 设置 → 下载与存储 里限制。重复下载同一集不会重复入队。</p>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" type="button" data-action="modal-close">取消</button>
          <button class="btn primary" type="button" data-action="batch-dl-ok">${ICON('download')}<span>加入下载队列</span></button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
  }

  async function enqueueBatchDownload(from, to, definition) {
    const p = state.player;
    if (!p || !p.series) return;
    const eps = p.episodes || [];
    const freeCount = freeCountFor(p.series, eps);
    const def = ['720p', '480p', '360p'].includes(definition) ? definition : p.definition || '720p';
    const s = Math.max(1, Math.min(eps.length, Math.min(from, to) || 1));
    const e = Math.max(1, Math.min(eps.length, Math.max(from, to) || s));
    let queued = 0, skipped = 0, failed = 0;
    for (let i = s - 1; i <= e - 1; i++) {
      const ep = eps[i];
      if (!ep || !ep.item_id || i + 1 > freeCount) { skipped++; continue; }
      try {
        await window.hongguo.downloads.add({
          seriesId: p.series.series_id,
          seriesName: p.series.name,
          cover: p.series.cover,
          itemId: ep.item_id,
          episodeNo: i + 1,
          definition: def,
          sessionId: state.feed ? state.feed.sessionId : '',
          entryId: p.entry ? p.entry.entry_id : '',
        });
        queued++;
      } catch (_) {
        failed++;
      }
    }
    const parts = [`已加入下载队列 ${queued} 集`];
    if (skipped) parts.push(`跳过 ${skipped} 集受限/不可下载`);
    if (failed) parts.push(`失败 ${failed} 集`);
    showToast(parts.join('，'), queued ? 'success' : 'info');
  }

  async function downloadCurrentEpisode() {
    const p = state.player;
    if (!p || !p.meta) {
      showToast('播放器尚未准备好，请稍后再试', 'info');
      return;
    }
    const ep = p.episodes[p.index];
    try {
      await window.hongguo.downloads.add({
        seriesId: p.series.series_id,
        seriesName: p.series.name,
        cover: p.series.cover,
        itemId: ep.item_id,
        episodeNo: p.index + 1,
        definition: p.meta.definition || p.definition,
        sessionId: state.feed ? state.feed.sessionId : '',
        entryId: p.entry ? p.entry.entry_id : '',
      });
      showToast(`已加入下载队列：第 ${p.index + 1} 集（${p.meta.definition || p.definition}）`, 'success');
      els.btnDownload.classList.add('active');
      setTimeout(() => els.btnDownload.classList.remove('active'), 1500);
    } catch (e) {
      showToast(friendlyPlayError(e), 'error');
    }
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await els.playerStage.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (e) {
      showToast('无法进入全屏: ' + e.message, 'error');
    }
  }

  function saveHistoryProgress(force = false) {
    const p = state.player;
    if (!p || !p.meta) return;
    const v = els.video;
    const t = v.currentTime || 0;
    const d = p.meta.duration || v.duration || 0;
    if (d <= 0 || t <= 0.5) return;
    const now = Date.now();
    if (!force && now - (p.lastHistorySave || 0) < 5000) return;
    p.lastHistorySave = now;
    const ep = p.episodes[p.index];
    window.hongguo.history
      .upsert({
        series_id: p.series.series_id,
        series_name: p.series.name,
        series_cover: p.series.cover,
        series_tags: p.series.tags || [],
        item_id: ep.item_id,
        item_index: p.index + 1,
        episode_total: p.series.episode_cnt || p.episodes.length,
        progress: Math.min(t, d),
        duration: d,
        definition: p.meta.definition || p.definition,
      })
      .then((list) => {
        state.history = list;
      })
      .catch(() => {});
    if (state.cloud.signedIn && state.cloud.syncEnabled) {
      const cloudNow = Date.now();
      if (force || cloudNow - (p.lastCloudReport || 0) >= 10000) {
        p.lastCloudReport = cloudNow;
        window.hongguo.cloud
          .reportProgress({
            seriesId: p.series.series_id,
            seriesTitle: p.series.name,
            index: p.index + 1,
            seconds: Math.min(t, d),
            duration: d,
            episodeCount: p.episodes.length,
            currentVid: ep.item_id,
          })
          .catch(() => {});
      }
    }
  }

  function leavePlayer() {
    if (state.player && state.player.prewarmTimer) {
      clearTimeout(state.player.prewarmTimer);
      state.player.prewarmTimer = null;
    }
    if (document.fullscreenElement) {
      try { document.exitFullscreen().catch(() => {}); } catch (_) {}
    }
    if (state.player) saveHistoryProgress(true);
    if (state.watch && state.watch.room) {
      if (state.watch.role === 'host' && state.watch.inPlayer) {
        const posMs = Math.max(0, Math.round((Number(els.video.currentTime) || 0) * 1000));
        const rate = Number(els.video.playbackRate) || 1;
        const pIdx = state.player ? state.player.index : 0;
        const pItem = state.player ? ((state.player.episodes[state.player.index] || {}).item_id || '') : '';
        watchStopBroadcast(true);
        state.watch.inPlayer = false;
        watchPushHostState({ playing: 0, position_ms: posMs, rate, item_index: pIdx, item_id: pItem });
      } else if (state.watch.role === 'guest') {
        state.watch.inPlayer = false;
      }
      syncPlayerWatchUI();
    }
    if (state.miniWindow) {
      state.miniWindow = false;
      document.body.classList.remove('player-mini');
      try { window.hongguo.win.setMini(false).catch(() => {}); } catch (_) {}
    }
    clearSleepTimer(true);
    syncMediaKeys(false);
    state.lastWatchTick = 0;
    flushWatchStats();
    if (state.playerTimer) {
      clearInterval(state.playerTimer);
      state.playerTimer = null;
    }
    if (state.danmakuLayer) {
      state.danmakuLayer.stop();
      state.danmakuLayer.clear();
    }
    clearPlayerIdleTimer();
    playerPointerDown = false;
    if (state.msePlayer) state.msePlayer.destroy();
    els.playerView.classList.add('hidden');
    els.playerView.classList.remove('side-open', 'controls-hidden');
    els.view.classList.remove('hidden');
    els.video.pause();
    setLoadingOverlay(false, '', false);
    state.player = null;
    state.currentDetail = state.currentDetail || null;
    document.title = '红果短剧桌面版';
    pushMobileState(true);
  }


  /* ---------------- 多人影院（Watch Together） ---------------- */

  const WATCH_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  let watchDenyAt = 0;

  function watchIsGuestControlled() {
    return !!(
      state.watch &&
      state.watch.room &&
      state.watch.role === 'guest' &&
      state.watch.inPlayer &&
      state.page === 'player'
    );
  }

  function watchGuestDeny() {
    if (Date.now() - watchDenyAt > 1600) {
      watchDenyAt = Date.now();
      showToast('放映厅内由房主同步控制播放，已跟随房主进度', 'info');
    }
    setTimeout(() => {
      if (watchIsGuestControlled()) watchApplyGuestState(true);
    }, 60);
  }

  function watchMsgTime(value) {
    const m = String(value || '').match(/(\d{2}):(\d{2})/);
    return m ? `${m[1]}:${m[2]}` : '';
  }

  function watchSeriesTagsText(series) {
    return (Array.isArray(series && series.tags) ? series.tags : [])
      .map((t) => String(typeof t === 'string' ? t : (t && (t.name || t.tag_name)) || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' · ');
  }

  function parseWatchJoinInput(raw) {
    const text = String(raw || '').trim();
    if (!text) return { code: '', invite: '' };
    if (/^https?:\/\//i.test(text) || /watch\.php/i.test(text)) {
      try {
        const u = new URL(text, 'https://hg.miyuku.dpdns.org');
        const code = String(u.searchParams.get('room') || u.searchParams.get('code') || '').replace(/\D/g, '').slice(0, 4);
        const invite = String(u.searchParams.get('invite') || '').replace(/[^a-f0-9]/gi, '').slice(0, 40);
        if (code || invite) return { code, invite };
      } catch (_) {}
    }
    if (/^\d{4}$/.test(text)) return { code: text, invite: '' };
    if (/^[a-f0-9]{16,40}$/i.test(text)) return { code: '', invite: text };
    const inviteMatch = text.match(/invite=([a-f0-9]{16,40})/i);
    if (inviteMatch) {
      const codeMatch = text.match(/[?&](?:room|code)=(\d{4})/i);
      return { code: codeMatch ? codeMatch[1] : '', invite: inviteMatch[1] };
    }
    return { code: '', invite: '' };
  }

  function watchStatusMeta() {
    const W = state.watch;
    const r = W.room;
    if (!r) return { label: '未连接', cls: 'wait' };
    if (r.status === 'closed') return { label: '已结束', cls: 'end' };
    if (W.role !== 'host' && r.host_online === false) return { label: '房主暂时离线', cls: 'warn' };
    if (r.playing) return { label: `放映中 · 第 ${(Number(r.playback_item_index) || 0) + 1} 集`, cls: 'live' };
    return { label: Number(r.state_seq) > 1 ? '已暂停' : '等待开始', cls: 'wait' };
  }

  function watchConnectedPeers() {
    const rtc = state.watch && state.watch.rtc;
    if (!rtc || !rtc.peers) return 0;
    let n = 0;
    rtc.peers.forEach((peer) => {
      try {
        const pc = peer && peer.pc;
        if (pc && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed')) n++;
      } catch (_) {}
    });
    return n;
  }

  async function watchEnsurePicks(force = false) {
    const C = state.watch.create;
    if (C.picksLoading) return;
    if (C.picksLoaded && !force && C.picks.length) return;
    C.picksLoading = true;
    try {
      const feed = await window.hongguo.api.getFeed(12);
      const seen = new Set();
      const items = [];
      for (const it of (feed && feed.items) || []) {
        const sid = String((it && it.series_id) || '');
        if (!sid || seen.has(sid)) continue;
        seen.add(sid);
        items.push(it);
        if (items.length >= 10) break;
      }
      C.picks = items;
      C.picksLoaded = true;
    } catch (_) {
      C.picksLoaded = true;
    } finally {
      C.picksLoading = false;
      if (state.page === 'watch' && !state.watch.room) renderWatchPage();
    }
  }

  function watchPickCardHTML(it) {
    const sid = String((it && it.series_id) || '');
    const tags = watchSeriesTagsText(it);
    return `<button class="watch-pick" type="button" data-action="watch-pick-series" data-series-id="${esc(sid)}" title="选择 ${esc(it.name || '')}">
      <div class="wp-cover">${coverTag(it.cover, 'wp-img')}<span class="wp-pick-ico">${ICON('play')}</span></div>
      <div class="wp-name">${esc(it.name || '未命名短剧')}</div>
      <div class="wp-tags">${esc(tags || it.right_text || '短剧')}</div>
    </button>`;
  }

  function watchJoinPreviewHTML() {
    const J = state.watch.join;
    const r = J.info;
    if (!r) return '';
    const roster = Array.isArray(r.roster) ? r.roster : [];
    const pills = [
      `${r.active_count || 1} / ${r.max_members || 6} 人`,
      r.has_password ? '需要密码' : '无需密码',
      r.playing ? '正在放映' : '等待开始',
    ];
    if (roster.length) pills.push('仅限指定成员');
    if (r.host_online === false) pills.push('房主暂时离线');
    const nameField = roster.length
      ? `<label class="wc-field"><span>选择你的固定成员昵称</span><select id="watch-join-name" class="wc-select">${roster
          .map((n) => `<option value="${esc(n)}" ${n === J.name ? 'selected' : ''}>${esc(n)}</option>`)
          .join('')}</select></label>`
      : `<label class="wc-field"><span>你的昵称</span><input id="watch-join-name" class="wc-input" maxlength="20" value="${esc(J.name)}" placeholder="例如：小王" autocomplete="off" /></label>`;
    return `<div class="watch-join-preview">
      <div class="wjp-room">
        <div class="wjp-cover">${coverTag(r.cover, 'wjp-img')}</div>
        <div class="wjp-info">
          <div class="wjp-title">${esc(r.title || r.series_name)}</div>
          <div class="wjp-sub">${esc(r.series_name || '')}${r.episode_name ? ` · ${esc(r.episode_name)}` : ''}</div>
          <div class="wjp-sub">房主 ${esc(r.host_name || '房主')} · 房间码 <b>${esc(r.code || '')}</b></div>
          <div class="watch-pills">${pills.map((p, idx) => `<span class="watch-pill ${idx === 0 ? 'orange' : ''}">${esc(p)}</span>`).join('')}</div>
        </div>
      </div>
      <div class="wjp-form">
        ${r.has_password ? `<label class="wc-field"><span>房间密码</span><input id="watch-join-password" class="wc-input" type="password" maxlength="24" value="${esc(J.password)}" placeholder="请输入房主设置的密码" autocomplete="off" /></label>` : ''}
        ${nameField}
        ${J.error ? `<div class="wc-error">${esc(J.error)}</div>` : ''}
        <button class="btn primary lg" type="button" data-action="watch-join-submit" ${J.joining ? 'disabled' : ''}>${J.joining ? '<span class="spinner small"></span>正在加入…' : `${ICON('users')}<span>加入放映厅</span>`}</button>
      </div>
    </div>`;
  }

  function renderWatchPage() {
    const W = state.watch;
    if (W.room && W.room.status !== 'closed') {
      renderWatchLobby();
      return;
    }
    const C = W.create;
    const J = W.join;
    const selected = C.selected;
    const freeCount = selected ? freeCountFor(selected, C.episodes) : 0;
    let episodeSelect = '';
    if (C.episodesLoading) {
      episodeSelect = `<div class="wc-loading"><span class="spinner small"></span><span>正在获取完整分集…</span></div>`;
    } else if (C.episodes.length) {
      const opts = C.episodes
        .map((ep, idx) => {
          const locked = !ep.item_id || idx + 1 > freeCount;
          const label = `第 ${idx + 1} 集${ep.summary ? ` · ${String(ep.summary).slice(0, 22)}` : ''}${locked ? '（受限）' : ''}`;
          return `<option value="${idx}" ${idx === C.epIndex ? 'selected' : ''} ${locked ? 'disabled' : ''}>${esc(label)}</option>`;
        })
        .join('');
      episodeSelect = `<label class="wc-field"><span>从第几集开始放映</span><select id="watch-ep-select" class="wc-select">${opts}</select></label>`;
    }
    const listItems = C.query && C.searchItems.length ? C.searchItems : C.picks;
    const listTitle = C.query && C.searchItems.length ? `“${C.query}”的搜索结果` : '热门短剧，点击选择';
    const searchBusy = C.searchLoading;
    const contentPicker = selected
      ? `<div class="watch-selected">
          <div class="ws-cover">${coverTag(selected.cover, 'ws-img')}</div>
          <div class="ws-info">
            <div class="ws-name">${esc(selected.name)}</div>
            <div class="ws-tags">${esc(watchSeriesTagsText(selected) || '短剧')}</div>
            <div class="ws-sub">共 ${C.episodes.length || selected.total_episodes || 1} 集${C.episodes.length && freeCount < C.episodes.length ? ` · 当前可放映前 ${freeCount} 集` : ''}</div>
          </div>
          <button class="btn small ghost" type="button" data-action="watch-change-series">更换短剧</button>
        </div>
        ${episodeSelect}`
      : `<div class="watch-search-row">
          <input id="watch-series-query" class="wc-input" maxlength="40" value="${esc(C.query)}" placeholder="搜索短剧名称或题材，例如：重生、霸总、悬疑" autocomplete="off" />
          <button class="btn primary" type="button" data-action="watch-search-series" ${searchBusy ? 'disabled' : ''}>${searchBusy ? '搜索中…' : '搜索'}</button>
        </div>
        ${C.error ? `<div class="wc-error">${esc(C.error)}</div>` : ''}
        <div class="watch-pick-head"><span>${esc(listTitle)}</span>${C.searchItems.length && C.query ? `<button class="link-btn" type="button" data-action="watch-clear-search">查看热门推荐</button>` : ''}</div>
        ${
          searchBusy || C.picksLoading
            ? `<div class="wc-loading"><span class="spinner small"></span><span>正在加载短剧…</span></div>`
            : listItems.length
              ? `<div class="watch-pick-grid">${listItems.slice(0, 12).map(watchPickCardHTML).join('')}</div>`
              : `<div class="watch-pick-empty">${ICON('film')}<span>没有找到相关短剧，换个关键词试试</span></div>`
        }`;
    const maxOptions = Array.from({ length: 19 }, (_, i) => i + 2)
      .map((n) => `<option value="${n}" ${n === Number(C.maxMembers) ? 'selected' : ''}>${n} 人</option>`)
      .join('');
    setView(`<div class="page-wrap watch-page">
      <div class="page-head">
        <div>
          <h1 class="page-title">多人影院</h1>
          <p class="page-sub">创建放映厅或输入房间码加入，与朋友同步观看同一部短剧。</p>
        </div>
        <div class="watch-head-actions">
          <span class="watch-online-dot"></span><span class="watch-head-note">跨端同步已开启</span>
        </div>
      </div>
      ${W.notice ? `<div class="watch-notice">${ICON('info')}<span>${esc(W.notice)}</span><button class="link-btn" type="button" data-action="watch-clear-notice">知道了</button></div>` : ''}
      <div id="watch-records-slot">${watchRecordsHTML()}</div>
      <div class="watch-create-grid">
        <section class="watch-card watch-create-card">
          <div class="wc-head"><div class="wc-step">1</div><div><h2>创建放映厅</h2><p>选择短剧和分集，设置房间码、密码、人数与成员名单</p></div></div>
          <div class="wc-section">
            <div class="wc-label"><span>放映内容</span>${selected ? `<span class="wc-label-note">浏览器观众会在本地加载片源，只同步你的播放操作</span>` : ''}</div>
            ${contentPicker}
          </div>
          <div class="wc-section">
            <div class="wc-label"><span>房间设置</span></div>
            <div class="wc-form-grid">
              <label class="wc-field"><span>你的昵称（房主）</span><input id="watch-host-name" class="wc-input" maxlength="20" value="${esc(C.hostName)}" placeholder="例如：阿明" autocomplete="off" /></label>
              <label class="wc-field"><span>房间名称</span><input id="watch-room-title" class="wc-input" maxlength="40" value="${esc(C.title)}" placeholder="例如：周五晚追剧放映厅" autocomplete="off" /></label>
              <label class="wc-field"><span>人数上限（含房主）</span><select id="watch-max-members" class="wc-select">${maxOptions}</select></label>
              <div class="wc-field">
                <span>房间密码（可选）</span>
                <label class="wc-check"><input type="checkbox" id="watch-no-password" ${C.noPassword ? 'checked' : ''} /><span>不设密码，凭链接或房间码直接加入</span></label>
                ${!C.noPassword ? `<input id="watch-password-input" class="wc-input" type="text" maxlength="24" value="${esc(C.password)}" placeholder="设置 2-24 位房间密码" autocomplete="off" />` : ''}
              </div>
            </div>
            <label class="wc-field watch-roster-field"><span>固定成员名单（可选，最多 19 人）</span>
              <textarea id="watch-roster" class="wc-input wc-textarea" rows="2" maxlength="600" placeholder="每行或用逗号分隔一个昵称，例如：小王、小李。填写后只有名单内的人能加入">${esc(C.rosterText)}</textarea>
            </label>
            <p class="wc-hint">不填名单时，任何拿到链接或房间码的人都能加入，直到人数上限；填写名单后，成员只能选择名单里的昵称进入，每个昵称同一时间只能有一人在线。</p>
          </div>
          ${C.error ? `<div class="wc-error">${esc(C.error)}</div>` : ''}
          <button class="btn primary lg watch-submit" type="button" data-action="watch-create-submit" ${C.creating ? 'disabled' : ''}>${C.creating ? '<span class="spinner small"></span><span>正在创建放映厅…</span>' : `${ICON('theater')}<span>创建放映厅</span>`}</button>
        </section>

        <section class="watch-card watch-join-card">
          <div class="wc-head"><div class="wc-step">2</div><div><h2>加入放映厅</h2><p>输入 4 位房间码，或粘贴朋友发来的邀请链接</p></div></div>
          <div class="wc-section">
            <div class="watch-join-row">
              <input id="watch-join-input" class="wc-input" maxlength="180" value="${esc(J.input)}" placeholder="4 位房间码，或粘贴邀请链接" autocomplete="off" />
              <button class="btn primary" type="button" data-action="watch-join-lookup" ${J.loading ? 'disabled' : ''}>${J.loading ? '<span class="spinner small"></span>查询中…' : '查询房间'}</button>
            </div>
            ${J.error ? `<div class="wc-error">${esc(J.error)}</div>` : ''}
          </div>
          ${
            J.info
              ? watchJoinPreviewHTML()
              : `<div class="watch-join-empty">
                  <div class="wje-ico">${ICON('users')}</div>
                  <p>朋友打开邀请链接后，可以直接在浏览器里加入并播放同一片源，播放、暂停、进度、倍速和选集跟随房主；<br>安装桌面客户端的朋友，在同一部剧的「多人影院」输入房间码即可跟随同步。</p>
                  <div class="watch-join-tips">
                    <span><b>房间码</b>4 位数字，适合口头或群聊发送</span>
                    <span><b>邀请链接</b>浏览器免安装加入，也可发给桌面端好友</span>
                    <span><b>可选密码</b>不设密码，或自定义 2-24 位房间密码</span>
                    <span><b>固定成员</b>只允许名单内的昵称加入放映厅</span>
                  </div>
                </div>`
          }
        </section>
      </div>
    </div>`);
    if (!selected && !C.picksLoading && !C.picks.length) watchEnsurePicks();
  }

  const watchChatSaveTimers: any = {};

  function persistWatchChat(roomId, msgs) {
    const id = Number(roomId) || 0;
    if (!id || !Array.isArray(msgs) || !msgs.length) return;
    if (!window.hongguo.watch || !window.hongguo.watch.appendChat) return;
    const pending = watchChatSaveTimers[id] || [];
    const merged = pending.concat(msgs).slice(-120);
    clearTimeout(watchChatSaveTimers[id + ':t']);
    watchChatSaveTimers[id] = merged;
    watchChatSaveTimers[id + ':t'] = setTimeout(() => {
      const list = watchChatSaveTimers[id] || [];
      delete watchChatSaveTimers[id];
      delete watchChatSaveTimers[id + ':t'];
      if (list.length) window.hongguo.watch.appendChat(id, list).catch(() => {});
    }, 300);
  }

  function watchInviteQrSvg(url) {
    const link = String(url || '').trim();
    if (!link) return '';
    try {
      const qrFactory = (window as any).qrcode;
      if (typeof qrFactory !== 'function') return '';
      const qr = qrFactory(0, 'M');
      qr.addData(link);
      qr.make();
      return qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true, alt: '邀请二维码' });
    } catch (_) {
      return '';
    }
  }

  function openWatchInviteQr() {
    const W = state.watch;
    if (!W.room || !W.inviteUrl) {
      showToast('邀请链接还没准备好，请稍后再试', 'info');
      return;
    }
    const qrSvg = watchInviteQrSvg(W.inviteUrl);
    const root = $('#modal-root');
    if (!root) return;
    state.modalConfirm = null;
    state.modalText = null;
    state.modalFavSid = '';
    const pwdLine = W.room.has_password ? (W.password ? `房间密码 <b>${esc(W.password)}</b>` : '已设置房间密码') : '无需密码';
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small watch-qr-modal" role="dialog" aria-modal="true" aria-label="邀请二维码">
        <div class="modal-head"><h2>邀请二维码</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body">
          ${qrSvg ? `<div class="watch-qr-box">${qrSvg}</div>` : '<div class="watch-qr-fail">二维码生成失败，请关闭后用「复制链接」分享</div>'}
          <p class="confirm-text">手机相机或微信扫一扫，浏览器打开即可加入放映厅；房间码 <b>${esc(W.code)}</b> · ${pwdLine}</p>
          <p class="confirm-text watch-qr-sub">${esc(W.room.title || W.room.series_name || '放映厅')}${W.room.host_name ? ` · 房主 ${esc(W.room.host_name)}` : ''}</p>
          <p class="watch-qr-tip">刷新邀请链接后旧二维码立即失效，需要重新打开本窗口生成新二维码。</p>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" type="button" data-action="watch-qr-copy">复制邀请链接</button>
          <button class="btn primary" type="button" data-action="modal-close">关闭</button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
  }

  function watchInviteText() {
    const W = state.watch;
    const r = W.room || {};
    const epName = r.episode_name || `第 ${(Number(r.item_index) || 0) + 1} 集`;
    const pwd = W.password ? `　密码：${W.password}` : '（无需密码）';
    return `【红果短剧 · 多人影院】${r.title || r.series_name || '放映厅'}\n放映：${r.series_name || ''} · ${epName}\n房间码：${W.code}${pwd}\n邀请链接：${W.inviteUrl}\n浏览器打开链接即可加入观看，或用红果短剧桌面版「多人影院」输入房间码一起看。`;
  }

  function renderWatchLobby() {
    const W = state.watch;
    const r = W.room;
    if (!r) return;
    const isHost = W.role === 'host';
    const series = W.series || {};
    const st = watchStatusMeta();
    const roster = Array.isArray(r.roster) ? r.roster : [];
    const cover = r.cover || series.cover || '';
    const memberCount = (W.members || []).length || r.active_count || 1;
    const maxMembers = r.max_members || 6;
    const inviteCard = isHost
      ? `<section class="wl2-panel wl2-invite">
          <header class="wl2-head">
            <div>
              <h2>邀请好友</h2>
              <p>${roster.length ? `指定成员房间 · 仅名单内的 ${roster.length} 位成员可以加入` : `公开房间 · 拿到链接或房间码的人都可以加入，最多 ${maxMembers} 人`}</p>
            </div>
          </header>
          <div class="wl2-codebar">
            <div class="wl2-stat wl2-stat-code">
              <span class="wl2-k">房间码</span>
              <div class="wl2-code-wrap">
                <strong class="wl2-code" id="watch-lobby-code">${esc(W.code)}</strong>
                <button class="wl2-mini" type="button" data-action="watch-copy-code">复制</button>
              </div>
            </div>
            <div class="wl2-stat">
              <span class="wl2-k">房间密码</span>
              <div class="wl2-code-wrap">
                <span class="wl2-val ${W.password ? '' : 'is-none'}" id="watch-lobby-pwd">${W.password ? esc(W.password) : '未设置'}</span>
                ${W.password ? '<button class="wl2-mini" type="button" data-action="watch-copy-password">复制</button>' : '<span class="wl2-subtle">无需密码</span>'}
              </div>
            </div>
            <div class="wl2-stat wl2-stat-limit">
              <span class="wl2-k">人数上限</span>
              <div class="wl2-code-wrap"><span class="wl2-val">${maxMembers} 人</span></div>
            </div>
          </div>
          <div class="wl2-share-row">
            <div class="wl2-link-block">
              <label class="wl2-k" for="watch-invite-url">邀请链接</label>
              <div class="wl2-link-field">
                <input id="watch-invite-url" class="wc-input" readonly value="${esc(W.inviteUrl)}" aria-label="邀请链接" />
                <button class="btn primary wl2-copy-link" type="button" data-action="watch-copy-invite"><span class="ms" aria-hidden="true">link</span><span>复制链接</span></button>
              </div>
              <div class="wl2-link-actions">
                <button class="wl2-textbtn" type="button" data-action="watch-invite-qr">放大二维码</button>
                <span class="wl2-sep-dot">·</span>
                <button class="wl2-textbtn" type="button" data-action="watch-copy-invite-text">复制邀请文案</button>
                <span class="wl2-sep-dot">·</span>
                <button class="wl2-textbtn" type="button" data-action="watch-open-invite">在浏览器打开</button>
                <span class="wl2-sep-dot">·</span>
                <button class="wl2-textbtn" type="button" data-action="watch-refresh-invite" title="生成新链接，旧链接立即失效">刷新链接</button>
                <span class="wl2-inline-note">刷新后旧链接失效</span>
              </div>
            </div>
            <div class="wl2-invite-qr" id="watch-lobby-qr" aria-label="邀请二维码">${watchInviteQrSvg(W.inviteUrl) || '<span class="wl2-qr-fail">二维码生成失败</span>'}<span>手机扫码加入</span></div>
          </div>
          ${
            roster.length
              ? `<div class="wl2-roster"><span class="ms" aria-hidden="true">lock</span><span>指定成员：${roster.map((n) => `<b>${esc(n)}</b>`).join('、')}</span></div>`
              : ''
          }
        </section>`
      : `<section class="wl2-panel wl2-invite">
          <header class="wl2-head">
            <div>
              <h2>房间信息</h2>
              <p>${roster.length ? `指定成员房间 · 共 ${roster.length} 位成员` : `公开房间 · 最多 ${maxMembers} 人`}</p>
            </div>
          </header>
          <div class="wl2-facts">
            <div class="wl2-fact"><span class="wl2-k">房主</span><b>${esc(r.host_name || '房主')}</b></div>
            <div class="wl2-fact"><span class="wl2-k">房间码</span><b class="wl2-fact-code">${esc(W.code)}</b></div>
            <div class="wl2-fact"><span class="wl2-k">进入密码</span><b>${r.has_password ? '已设置' : '无需密码'}</b></div>
            <div class="wl2-fact"><span class="wl2-k">人数上限</span><b>${maxMembers} 人</b></div>
          </div>
          ${roster.length ? `<div class="wl2-roster"><span class="ms" aria-hidden="true">lock</span><span>指定成员：${roster.map((n) => `<b>${esc(n)}</b>`).join('、')}</span></div>` : ''}
          <p class="wl2-guest-tip">进入放映厅后会自动打开同一部短剧并跟随房主进度。播放控制由房主掌握，可在聊天室与大家交流。</p>
        </section>`;
    setView(`<div class="page-wrap watch-page watch-lobby-page wl2-page">
      <section class="wl2-room">
        <div class="wl2-cover">${coverTag(cover, 'wl-cover-img')}</div>
        <div class="wl2-room-main">
          <div class="wl2-eyebrow">放映厅<span class="wl2-sep">/</span>${isHost ? '我是房主' : '已加入'}</div>
          <h1 class="wl2-title">${esc(r.title || r.series_name || '放映厅')}</h1>
          <div class="wl2-sub">${esc(r.series_name || series.name || '')}${r.episode_name ? `<span class="wl2-sep">·</span>${esc(r.episode_name)}` : ''}<span class="wl2-sep">·</span>房主 ${esc(r.host_name || '房主')}</div>
          <div class="wl2-meta">
            <span class="wl2-meta-item wl2-meta-status"><span class="watch-pill ${st.cls}" id="watch-lobby-status-pill">${esc(st.label)}</span></span>
            <span class="wl2-meta-item" id="watch-lobby-count-pill">${memberCount} / ${maxMembers} 人</span>
            <span class="wl2-meta-item">${r.has_password ? '已设密码' : '无密码'}</span>
            <span class="wl2-meta-item" id="watch-lobby-broadcast-pill">${isHost ? `网页观看 ${watchConnectedPeers()} 人` : '桌面端同步观看'}</span>
          </div>
        </div>
        <div class="wl2-room-actions">
          <button class="btn primary wl2-enter" type="button" data-action="watch-enter-player">${ICON('play')}<span>${isHost ? (r.playing || Number(r.state_seq) > 1 ? '进入放映厅（继续放映）' : '进入放映厅并开始放映') : '进入放映厅（跟随房主）'}</span></button>
          <button class="wl2-quiet-btn" type="button" data-action="${isHost ? 'watch-close-room' : 'watch-leave-room'}">${isHost ? '结束放映厅' : '离开房间'}</button>
        </div>
      </section>
      ${W.error ? `<div class="watch-notice error">${ICON('alert')}<span>${esc(W.error)}</span></div>` : ''}
      <div class="wl2-grid">
        <div class="wl2-col">
          ${inviteCard}
          <section class="wl2-panel wl2-members-panel">
            <header class="wl2-head wl2-members-head">
              <div><h2>成员<span class="wl2-count" id="watch-lobby-members-count">${memberCount} 人在线</span></h2></div>
              ${isHost ? '<span class="wl2-head-hint">非房主成员可移出</span>' : ''}
            </header>
            <div class="watch-member-list wl2-member-list" id="watch-lobby-members">${watchMembersHTML()}</div>
          </section>
          <details class="wl2-help">
            <summary><span class="ms wl2-help-chev" aria-hidden="true">expand_more</span><span>使用说明</span><span class="wl2-help-note">同步、网页观看与掉线保留</span></summary>
            <ul>
              <li>${isHost ? '开始放映后，播放、暂停、拖动进度、倍速和切换分集都会实时同步给成员。' : '房主开始放映后，进入放映厅即可自动打开同一部短剧并跟随房主进度。'}</li>
              <li>网页端打开邀请链接后在本地加载片源，只同步房主的播放、暂停、进度、倍速和选集；网络较慢时可以在网址后加 &quality=480p 或 &quality=360p。</li>
              <li>桌面端成员的控制跟随房主，音量、全屏和弹幕开关由自己掌握。房主离开房间时，会自动把房主移交给最早加入的在线成员；房主意外掉线时房间保留并冻结进度，重新打开客户端会自动恢复，房间 12 小时后过期。</li>
              <li>聊天消息会同步保存在本机，重进同一个房间或重启客户端后仍能看到之前的聊天记录。</li>
              <li>刷新邀请链接后旧链接立即失效；邀请链接已包含房间码，浏览器打开即可加入。</li>
            </ul>
          </details>
        </div>
        <section class="wl2-panel wl2-chat">
          <header class="wl2-chat-head">
            <h2>聊天</h2>
            <span id="watch-lobby-chat-count">0 条消息</span>
          </header>
          <div id="watch-lobby-chat-list" class="watch-chat-list wl2-chat-list"></div>
          <div class="wl2-compose">
            <input id="watch-lobby-chat-input" class="wc-input" maxlength="300" placeholder="输入消息，回车发送" autocomplete="off" />
            <button class="wl2-send" type="button" data-action="watch-chat-send" aria-label="发送消息"><span class="ms" aria-hidden="true">send</span><span>发送</span></button>
          </div>
        </section>
      </div>
    </div>`);
    watchUpdateChatDOM('lobby');
    watchUpdateChatDOM('side');
  }

  function watchMembersHTML() {
    const W = state.watch;
    const isHost = W.role === 'host';
    const list = W.members || [];
    if (!list.length) {
      return `<div class="watch-members-empty"><span class="spinner small"></span><span>正在读取房间成员…</span></div>`;
    }
    return list
      .map((m) => {
        const initial = String(m.name || '成').trim().slice(0, 1) || '成';
        const isMe = Number(m.id) === Number(W.memberId);
        return `<div class="watch-member ${m.role === 'host' ? 'host' : ''} ${isMe ? 'me' : ''}">
          <span class="wm-avatar">${esc(initial)}</span>
          <div class="wm-info">
            <div class="wm-name">${esc(m.name || '成员')}${m.role === 'host' ? `<span class="wm-tag gold">${ICON('crown')}房主</span>` : ''}${isMe ? '<span class="wm-tag">我</span>' : ''}</div>
            <div class="wm-sub"><span class="wm-dot ${m.online === false ? '' : 'on'}"></span>${m.role === 'host' ? '在线 · 主控播放' : m.client_type === 'web' ? '在线 · 网页端' : '在线 · 桌面端'}</div>
          </div>
          ${isHost && m.role !== 'host' ? `<button class="wm-kick" type="button" data-action="watch-kick" data-member-id="${esc(String(m.id))}" title="移出放映厅">移出</button>` : ''}
        </div>`;
      })
      .join('');
  }

  function watchChatItemsHTML() {
    const W = state.watch;
    const msgs = W.messages || [];
    if (!msgs.length) return `<div class="watch-chat-empty">还没有消息</div>`;
    return msgs
      .map((m) => {
        if (m.kind === 'system' || Number(m.member_id) === 0) {
          return `<div class="watch-msg-system">${esc(m.content || '')}</div>`;
        }
        const own = Number(m.member_id) === Number(W.memberId);
        return `<div class="watch-msg ${own ? 'own' : ''}">
          <div class="watch-msg-meta">${own ? '' : `<b>${esc(m.name || '成员')}${m.role === 'host' ? ' · 房主' : ''}</b>`}<span>${esc(watchMsgTime(m.created_at))}</span></div>
          <div class="watch-msg-bubble">${esc(m.content || '')}</div>
        </div>`;
      })
      .join('');
  }

  function watchUpdateChatDOM(where) {
    const W = state.watch;
    const ids = where === 'side' ? ['ps-room-chat-list', 'ps-room-chat-count'] : ['watch-lobby-chat-list', 'watch-lobby-chat-count'];
    const listEl = $('#' + ids[0]);
    const countEl = $('#' + ids[1]);
    if (countEl) {
      const n = (W.messages || []).filter((m) => m.kind !== 'system').length;
      countEl.textContent = where === 'side' ? `${n} 条` : `${n} 条消息`;
    }
    if (!listEl) return;
    const nearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 120;
    listEl.innerHTML = watchChatItemsHTML();
    if (nearBottom) listEl.scrollTop = listEl.scrollHeight;
  }

  function watchUpdateMembersDOM() {
    const W = state.watch;
    const html = watchMembersHTML();
    const lobbyEl = $('#watch-lobby-members');
    if (lobbyEl && lobbyEl.dataset.html !== html) { lobbyEl.innerHTML = html; lobbyEl.dataset.html = html; }
    const sideEl = $('#ps-room-members');
    if (sideEl && sideEl.dataset.html !== html) { sideEl.innerHTML = html; sideEl.dataset.html = html; }
    const list = W.members || [];
    const mc = $('#watch-lobby-members-count');
    if (mc) mc.textContent = `${list.length} 人在线`;
    const sc = $('#ps-room-members-count');
    if (sc) sc.textContent = `${list.length} 人在线`;
    const sub = $('#ps-room-sub');
    if (sub && W.room) sub.textContent = `${W.room.title || W.room.series_name || '放映厅'} · ${list.length}/${W.room.max_members || 6} 人`;
  }

  function watchUpdateLobbyDOM() {
    const W = state.watch;
    if (state.page !== 'watch' || !W.room) return;
    const st = watchStatusMeta();
    const pill = $('#watch-lobby-status-pill');
    if (pill) { pill.textContent = st.label; pill.className = `watch-pill ${st.cls}`; }
    const cp = $('#watch-lobby-count-pill');
    if (cp) cp.textContent = `${(W.members || []).length || W.room.active_count || 1} / ${W.room.max_members || 6} 人`;
    const bp = $('#watch-lobby-broadcast-pill');
    if (bp) bp.textContent = W.role === 'host' ? `网页观看 ${watchConnectedPeers()} 人` : '桌面端同步观看';
    watchUpdateMembersDOM();
    watchUpdateChatDOM('lobby');
  }

  function watchAppendMessages(list, { silent = false } = {}) {
    const W = state.watch;
    if (!Array.isArray(list) || !list.length) return false;
    let added = false;
    const fresh = [];
    for (const m of list) {
      if (!m || !m.id) continue;
      if (Number(m.id) > W.lastMessageId) W.lastMessageId = Number(m.id);
      if (W.messages.some((x) => Number(x.id) === Number(m.id))) continue;
      W.messages.push(m);
      fresh.push(m);
      added = true;
    }
    if (!added) return false;
    W.messages.sort((a, b) => Number(a.id) - Number(b.id));
    if (W.messages.length > 300) W.messages = W.messages.slice(-300);
    if (fresh.length && W.roomId) persistWatchChat(W.roomId, fresh);
    if (!silent) {
      if (state.page === 'watch' && W.room) watchUpdateChatDOM('lobby');
      if (state.page === 'player' && W.inPlayer && state.player && state.player.sideTab === 'room') watchUpdateChatDOM('side');
    }
    return true;
  }

  function applyWatchSession(res, role) {
    const W = state.watch;
    const prevPassword = W.password;
    W.room = res.room;
    W.roomId = Number(res.room_id || (res.room && res.room.id) || 0);
    W.series = (res.room && res.room.series) || W.create.selected || W.series || null;
    W.role = role;
    W.token = role === 'host' ? res.host_token : res.member_token;
    W.memberId = Number(res.member_id) || 0;
    W.memberName = res.member_name || (res.room && res.room.host_name) || '';
    W.code = String(res.code || (res.room && res.room.code) || '');
    W.inviteToken = res.invite_token || res.room && res.room.invite_token || '';
    W.inviteUrl = res.invite_url || (res.room && res.room.invite_url) || `https://hg.miyuku.dpdns.org/watch.php?room=${encodeURIComponent(W.code)}${W.inviteToken ? `&invite=${encodeURIComponent(W.inviteToken)}` : ''}`;
    W.password = role === 'host' ? (res.password !== undefined ? res.password : prevPassword) : prevPassword;
    W.members = (res.room && res.room.members) || [];
    W.messages = [];
    W.lastMessageId = 0;
    const seedRoomId = W.roomId;
    if (seedRoomId && window.hongguo.watch && window.hongguo.watch.getChat) {
      window.hongguo.watch.getChat(seedRoomId).then((list) => {
        if (state.watch !== W || W.roomId !== seedRoomId || !Array.isArray(list) || !list.length) return;
        if (watchAppendMessages(list, { silent: true })) {
          if (state.page === 'watch' && W.room) watchUpdateChatDOM('lobby');
          if (state.page === 'player' && W.inPlayer && state.player && state.player.sideTab === 'room') watchUpdateChatDOM('side');
        }
      }).catch(() => {});
    }
    W.inPlayer = false;
    W.notice = '';
    W.error = '';
    W.connError = '';
    W.tab = 'lobby';
    W.guest = { lastSeq: 0, lastPlaying: null, lastIndex: -1, lastApplyAt: 0, pendingSeek: 0, applying: false };
    W.hostPushBusy = false;
    W.hostPushPending = false;
    W.rtc.peers = new Map();
    W.rtc.captureStream = null;
    W.rtc.lastError = '';
    W.rtc.lastErrorAt = 0;
    W.rtc.zeroWidthCount = 0;
  }

  function watchStopTimers() {
    const W = state.watch;
    if (W.pollTimer) { clearInterval(W.pollTimer); W.pollTimer = null; }
    if (W.hostTimer) { clearInterval(W.hostTimer); W.hostTimer = null; }
    if (W.hostPushTimer) { clearTimeout(W.hostPushTimer); W.hostPushTimer = null; }
    try { W.hostAssets.pushed.clear(); W.hostAssets.inflight.clear(); W.hostAssets.h264.clear(); W.hostAssets.h264Current.clear(); W.hostAssets.codec.clear(); } catch (_) {}
    W.pollBusy = false;
  }

  function watchStartPolling() {
    const W = state.watch;
    watchStopTimers();
    W.pollTimer = setInterval(() => { watchPollOnce(); }, 350);
    W.hostTimer = setInterval(() => {
      if (state.watch.room && state.watch.role === 'host' && state.watch.inPlayer) {
        watchPushHostState();
        watchPumpHostAssets();
      }
    }, 250);
    watchPollOnce();
    if (W.role === 'host' && W.inPlayer) setTimeout(() => { watchPumpHostAssets(); }, 80);
  }

  async function watchPollOnce() {
    const W = state.watch;
    if (!W.room || !W.token || W.pollBusy || !window.hongguo.watch) return;
    const roomId = W.roomId;
    const token = W.token;
    W.pollBusy = true;
    try {
      const res = await watchInvoke('poll', { room_id: roomId, token, since_message_id: W.lastMessageId });
      if (state.watch !== W || W.roomId !== roomId || W.token !== token) return;
      W.pollBusy = false;
      W.connError = '';
      const prev = W.room || {};
      W.room = { ...prev, ...(res.room || {}), series: W.series || (res.room && res.room.series) || prev.series };
      if (res.room && Array.isArray(res.room.members)) W.members = res.room.members;
      watchAppendMessages(res.messages || []);
      const nextRole = res.role === 'host' ? 'host' : 'guest';
      if (W.room && nextRole !== W.role) {
        const becameHost = nextRole === 'host';
        W.role = nextRole;
        showToast(becameHost ? '原房主已离开，你已接任新房主，可继续控制播放' : '房主已变更，播放控制由新房主掌握', becameHost ? 'success' : 'info');
        if (state.page === 'watch') renderWatchLobby();
        if (state.page === 'player' && state.player) {
          syncPlayerWatchUI();
          renderSidePanel();
        }
        watchSaveActiveRecord();
      } else if (res.room && prev.host_name && res.room.host_name && prev.host_name !== res.room.host_name && state.page === 'watch') {
        renderWatchLobby();
      }
      // 网页端已改为本地加载片源，只同步房主操作；房主端不再处理旧版 WebRTC 推流信令，避免占用带宽推送画面。
      if (state.page === 'watch') watchUpdateLobbyDOM();
      if (state.page === 'player' && state.player) {
        syncPlayerWatchUI();
        if (W.inPlayer && W.role === 'guest') watchApplyGuestState(false);
        if (W.inPlayer && state.player.sideTab === 'room') {
          watchUpdateMembersDOM();
        }
      }
    } catch (e) {
      if (state.watch !== W || W.roomId !== roomId || W.token !== token) return;
      W.pollBusy = false;
      const code = (e && e.code) || '';
      if (code === 'KICKED') {
        watchExitLocal('你已被房主移出放映厅，可稍后重新加入', 'error');
      } else if (code === 'CLOSED') {
        watchExitLocal('放映厅已结束（房主已关闭房间或离开）', 'info');
      } else if (code === 'AUTH' || code === 'LEFT') {
        watchExitLocal('房间连接已失效，请重新加入房间', 'info');
      } else {
        W.connError = (e && e.message) || '连接多人影院服务失败，正在重试…';
      }
    } finally {
      if (state.watch === W) W.pollBusy = false;
    }
  }

  function watchExitLocal(message, type = 'info') {
    const W = state.watch;
    const removeId = Number(W.roomId) || 0;
    if (removeId) watchRemoveLocalRecord(removeId);
    try { watchStopBroadcast(false); } catch (_) {}
    watchStopTimers();
    W.room = null;
    W.roomId = 0;
    W.series = null;
    W.role = '';
    W.token = '';
    W.memberId = 0;
    W.memberName = '';
    W.code = '';
    W.password = '';
    W.inviteUrl = '';
    W.inviteToken = '';
    W.members = [];
    W.messages = [];
    W.lastMessageId = 0;
    W.inPlayer = false;
    W.pendingSideRoom = false;
    W.error = '';
    W.notice = message || '';
    W.guest = { lastSeq: 0, lastPlaying: null, lastIndex: -1, lastApplyAt: 0, pendingSeek: 0, applying: false };
    W.rtc.peers = new Map();
    W.rtc.captureStream = null;
    const J = W.join;
    J.info = null;
    J.error = '';
    J.input = '';
    J.password = '';
    J.name = '';
    J.lookupCode = '';
    J.lookupInvite = '';
    navigateRoot('watch');
    if (message) showToast(message, type);
  }

  async function watchSearchSeries() {
    const C = state.watch.create;
    const q = C.query.trim();
    C.error = '';
    if (!q) {
      C.searchItems = [];
      renderWatchPage();
      return;
    }
    C.searchLoading = true;
    renderWatchPage();
    try {
      const data = await window.hongguo.api.search(q, 1);
      if (state.page !== 'watch' || state.watch.room) return;
      const items = Array.isArray(data && data.items) ? data.items : [];
      C.searchItems = items.filter((x) => x && x.series_id).slice(0, 12);
      if (!C.searchItems.length) C.error = `没有搜索到“${q}”相关的短剧，换个关键词试试`;
    } catch (e) {
      C.error = (e && e.message) || '搜索短剧失败，请稍后重试';
    } finally {
      C.searchLoading = false;
      if (state.page === 'watch' && !state.watch.room) renderWatchPage();
    }
  }

  async function watchPickSeries(seriesId) {
    const C = state.watch.create;
    const sid = String(seriesId || '');
    if (!sid) return;
    const base = (C.searchItems || []).find((x) => String(x.series_id) === sid) || (C.picks || []).find((x) => String(x.series_id) === sid) || null;
    C.error = '';
    C.selectedBase = base;
    C.selected = base ? { ...base } : { series_id: sid, name: '' };
    C.episodes = [];
    C.episodeLoading = true;
    C.episodesLoading = true;
    renderWatchPage();
    try {
      const data = await getSeriesData(sid);
      if (state.page !== 'watch' || state.watch.room || !C.selected) return;
      const detailSeries = (data && data.detail && data.detail.series) || {};
      const series = { ...(base || {}), ...detailSeries, series_id: sid, name: detailSeries.name || (base && base.name) || '未命名短剧' };
      const eps = (data && data.episodes && Array.isArray(data.episodes.items) && data.episodes.items) || [];
      if (!eps.length) throw new Error('没有获取到这部剧的可播放分集');
      const free = freeCountFor(series, eps);
      let firstPlayable = 0;
      for (let i = 0; i < eps.length; i++) {
        if (eps[i] && eps[i].item_id && i + 1 <= free) { firstPlayable = i; break; }
      }
      C.selected = series;
      C.episodes = eps;
      C.epIndex = firstPlayable;
      if (!C.title.trim()) C.title = `${series.name} 放映厅`.slice(0, 40);
    } catch (e) {
      C.selected = null;
      C.episodes = [];
      C.epIndex = 0;
      C.error = (e && e.message) || '读取剧集分集失败，请稍后重试';
    } finally {
      C.episodesLoading = false;
      if (state.page === 'watch' && !state.watch.room) renderWatchPage();
    }
  }

  async function watchCreateSubmit() {
    const W = state.watch;
    const C = W.create;
    if (C.creating) return;
    C.error = '';
    const series = C.selected;
    if (!series || !C.episodes.length) {
      C.error = '请先从上方搜索或热门推荐里选择一部短剧';
      renderWatchPage();
      return;
    }
    const ep = C.episodes[C.epIndex];
    const free = freeCountFor(series, C.episodes);
    if (!ep || !ep.item_id || C.epIndex + 1 > free) {
      C.error = '当前选择的分集暂不可播放，请选择其他分集';
      renderWatchPage();
      return;
    }
    const hostName = String(C.hostName || '').trim() || (state.profile && isLoggedIn() ? String(state.profile.nickname || '').trim() : '') || '房主';
    if (hostName.length > 20) { C.error = '房主昵称最多 20 个字'; renderWatchPage(); return; }
    const title = String(C.title || '').trim() || `${series.name} 放映厅`.slice(0, 40);
    const noPassword = !!C.noPassword;
    const password = noPassword ? '' : String(C.password || '').trim();
    if (!noPassword && (password.length < 2 || password.length > 24)) {
      C.error = '房间密码需为 2-24 位；不想设密码可以勾选「不设密码」';
      renderWatchPage();
      return;
    }
    const roster = Array.from(
      new Set(
        String(C.rosterText || '')
          .split(/[\r\n,，、;；]+/u)
          .map((x) => x.trim())
          .filter(Boolean)
      )
    );
    if (roster.length > 19) { C.error = '固定成员最多 19 人'; renderWatchPage(); return; }
    if (roster.includes(hostName)) { C.error = '固定成员名单里不需要填写房主自己的昵称'; renderWatchPage(); return; }
    const maxMembers = Math.max(2, Math.min(20, Number(C.maxMembers) || 6));
    if (roster.length > maxMembers - 1) {
      C.error = `固定成员有 ${roster.length} 人，超过人数上限 ${maxMembers} 人（不含房主），请调高人数上限或减少名单`;
      renderWatchPage();
      return;
    }
    C.creating = true;
    renderWatchPage();
    try {
      const res = await watchInvoke('create', {
        host_name: hostName,
        title,
        series,
        series_id: String(series.series_id),
        series_name: String(series.name),
        cover: String(series.cover || ''),
        item_index: C.epIndex,
        item_id: String(ep.item_id),
        episode_name: `第 ${C.epIndex + 1} 集`,
        password,
        no_password: noPassword,
        max_members: maxMembers,
        roster,
        account_id: watchAccountId(),
      });
      C.creating = false;
      W.password = res.password || password;
      applyWatchSession(res, 'host');
      W.series = res.room.series || series;
      C.selected = null;
      C.episodes = [];
      C.epIndex = 0;
      C.title = '';
      C.noPassword = true;
      C.password = '';
      C.rosterText = '';
      C.error = '';
      renderWatchPage();
      watchStartPolling();
      watchSaveActiveRecord();
      updateChrome();
      showToast(`放映厅已创建，房间码 ${W.code}`, 'success');
    } catch (e) {
      C.creating = false;
      C.error = (e && e.message) || '创建放映厅失败，请稍后重试';
      renderWatchPage();
    }
  }

  function syncWatchJoinInput() {
    const el = $('#watch-join-input');
    if (el) state.watch.join.input = String(el.value || '');
  }

  function syncWatchJoinFields() {
    const W = state.watch;
    const J = W.join;
    const pwd = $('#watch-join-password');
    if (pwd) J.password = String(pwd.value || '');
    const name = $('#watch-join-name');
    if (name) J.name = String(name.value || '');
  }

  async function watchJoinLookup() {
    const J = state.watch.join;
    if (J.loading) return;
    J.error = '';
    J.info = null;
    const parsed = parseWatchJoinInput(J.input);
    if (!parsed.code && !parsed.invite) {
      J.error = '请输入 4 位数字房间码，或粘贴完整的邀请链接';
      renderWatchPage();
      return;
    }
    J.loading = true;
    renderWatchPage();
    try {
      const res = await watchInvoke('info', { code: parsed.code, invite: parsed.invite });
      if (state.page !== 'watch' || state.watch.room) return;
      J.info = res.room;
      J.lookupCode = res.room.code;
      J.lookupInvite = parsed.invite || '';
      J.name = Array.isArray(res.room.roster) && res.room.roster.length ? res.room.roster[0] : '';
      J.password = '';
      J.error = '';
    } catch (e) {
      J.error = (e && e.message) || '房间不存在或已结束';
    } finally {
      J.loading = false;
      if (state.page === 'watch' && !state.watch.room) renderWatchPage();
    }
  }

  async function watchJoinSubmit() {
    const W = state.watch;
    const J = W.join;
    if (J.joining || !J.info) return;
    syncWatchJoinFields();
    J.error = '';
    const roster = Array.isArray(J.info.roster) ? J.info.roster : [];
    const name = String(J.name || '').trim();
    const password = String(J.password || '');
    if (!name) { J.error = roster.length ? '请选择你的固定成员昵称' : '请填写你的昵称'; renderWatchPage(); return; }
    if (J.info.has_password && !password) { J.error = '请输入房间密码'; renderWatchPage(); return; }
    J.joining = true;
    renderWatchPage();
    try {
      const res = await watchInvoke('join', {
        code: J.lookupCode || J.info.code,
        invite: J.lookupInvite || '',
        name,
        password,
        account_id: watchAccountId(),
      });
      J.joining = false;
      W.password = password;
      applyWatchSession(res, 'guest');
      W.series = res.room.series || W.series;
      J.info = null;
      J.error = '';
      J.input = '';
      J.password = '';
      J.name = '';
      renderWatchPage();
      watchStartPolling();
      watchSaveActiveRecord();
      updateChrome();
      showToast(`已加入放映厅，房间码 ${W.code}`, 'success');
    } catch (e) {
      J.joining = false;
      J.error = (e && e.message) || '加入放映厅失败，请稍后重试';
      renderWatchPage();
    }
  }

  async function watchChatSendFrom(where) {
    const W = state.watch;
    if (!W.room || W.chatSending) return;
    const inputId = where === 'side' ? 'ps-room-chat-input' : 'watch-lobby-chat-input';
    const input = $('#' + inputId);
    const text = String((input && input.value) || '').trim();
    if (!text) return;
    if (text.length > 300) { showToast('聊天内容最多 300 个字', 'info'); return; }
    W.chatSending = true;
    try {
      const res = await watchInvoke('chat', { room_id: W.roomId, token: W.token, text });
      const curInput = $('#' + inputId);
      if (curInput) curInput.value = '';
      if (res && res.message) {
        watchAppendMessages([res.message]);
        if (state.page === 'watch' && W.room) watchUpdateChatDOM('lobby');
        if (state.page === 'player' && state.player && state.player.sideTab === 'room') watchUpdateChatDOM('side');
      }
    } catch (e) {
      const code = (e && e.code) || '';
      if (code !== 'SLOW') showToast((e && e.message) || '消息发送失败，请稍后重试', 'error');
    } finally {
      W.chatSending = false;
    }
  }

  async function handleWatchViewAction(action, el) {
    const W = state.watch;
    const C = W.create;
    if (action === 'watch-clear-notice') {
      W.notice = '';
      renderWatchPage();
      return true;
    }
    if (action === 'watch-load-records') {
      await watchLoadRecords(false);
      return true;
    }
    if (action === 'watch-record-restore') {
      const id = Number(el.dataset.roomId) || 0;
      const rec = (W.localRecords || []).find((r) => Number(r.room_id) === id);
      if (rec) await watchRestoreFromRecord(rec);
      return true;
    }
    if (action === 'watch-record-find') {
      const code = String(el.dataset.code || '').replace(/\D/g, '').slice(0, 4);
      if (code) {
        W.join.input = code;
        W.join.info = null;
        W.join.error = '';
        await watchJoinLookup();
      }
      return true;
    }
    if (action === 'watch-clear-search') {
      C.query = '';
      C.searchItems = [];
      C.error = '';
      renderWatchPage();
      return true;
    }
    if (action === 'watch-refresh') {
      W.error = '';
      if (W.room) watchPollOnce();
      else { C.picksLoaded = false; watchEnsurePicks(true); }
      return true;
    }
    if (action === 'watch-search-series') {
      const q = $('#watch-series-query');
      if (q) C.query = String(q.value || '');
      await watchSearchSeries();
      return true;
    }
    if (action === 'watch-pick-series') {
      await watchPickSeries(el.dataset.seriesId);
      return true;
    }
    if (action === 'watch-change-series') {
      C.selected = null;
      C.selectedBase = null;
      C.episodes = [];
      C.epIndex = 0;
      C.episodesLoading = false;
      C.error = '';
      renderWatchPage();
      return true;
    }
    if (action === 'watch-create-submit') {
      await watchCreateSubmit();
      return true;
    }
    if (action === 'watch-join-lookup') {
      syncWatchJoinInput();
      await watchJoinLookup();
      return true;
    }
    if (action === 'watch-join-submit') {
      await watchJoinSubmit();
      return true;
    }
    if (action === 'watch-copy-code') {
      if (W.code) await copyToClipboard(W.code, '房间码已复制');
      return true;
    }
    if (action === 'watch-copy-password') {
      if (W.password) await copyToClipboard(W.password, '房间密码已复制');
      return true;
    }
    if (action === 'watch-invite-qr') {
      openWatchInviteQr();
      return true;
    }
    if (action === 'watch-copy-invite') {
      if (W.inviteUrl) await copyToClipboard(W.inviteUrl, '邀请链接已复制');
      return true;
    }
    if (action === 'watch-copy-invite-text') {
      if (W.room) await copyToClipboard(watchInviteText(), '邀请文案已复制，可直接发给朋友');
      return true;
    }
    if (action === 'watch-open-invite') {
      if (W.inviteUrl && window.hongguo.app && window.hongguo.app.openExternal) {
        try { await window.hongguo.app.openExternal(W.inviteUrl); } catch (e) { showToast((e && e.message) || '打开浏览器失败', 'error'); }
      }
      return true;
    }
    if (action === 'watch-refresh-invite') {
      await watchRefreshInviteLink();
      return true;
    }
    if (action === 'watch-kick') {
      await watchKickMember(el.dataset.memberId);
      return true;
    }
    if (action === 'watch-enter-player') {
      await watchEnterPlayer();
      return true;
    }
    if (action === 'watch-close-room') {
      if (!W.room) return true;
      confirmDialog({
        title: '结束放映厅',
        text: '结束后所有成员都会退出放映厅，房间码与邀请链接立即失效。',
        confirmText: '结束放映厅',
        danger: true,
        onConfirm: () => { watchLeaveRoom(true); },
      });
      return true;
    }
    if (action === 'watch-leave-room') {
      if (W.role === 'host') {
        if (!W.room) return true;
        confirmDialog({
          title: '结束放映厅',
          text: '结束后所有成员都会退出放映厅，房间码与邀请链接立即失效。',
          confirmText: '结束放映厅',
          danger: true,
          onConfirm: () => { watchLeaveRoom(true); },
        });
      } else {
        await watchLeaveRoom(false);
      }
      return true;
    }
    if (action === 'watch-chat-send') {
      await watchChatSendFrom('lobby');
      return true;
    }
    return false;
  }

  async function copyToClipboard(text, okMessage) {
    const ok = await copyText(String(text || ''));
    showToast(ok ? okMessage : '复制失败，请手动复制', ok ? 'success' : 'error');
    return ok;
  }

  async function watchKickMember(memberId) {
    const W = state.watch;
    if (!W.room || W.role !== 'host') return;
    const id = Number(memberId) || 0;
    if (!id) return;
    try {
      await watchInvoke('kick', { room_id: W.roomId, token: W.token, member_id: id });
      watchBroadcastClosePeer(id, false);
      showToast('已将该成员移出放映厅', 'success');
      watchPollOnce();
    } catch (e) {
      showToast((e && e.message) || '移出成员失败', 'error');
    }
  }

  async function watchLeaveRoom(isHostClose = false) {
    const W = state.watch;
    if (!W.room) return;
    try {
      if (isHostClose) {
        watchStopBroadcast(true);
        await watchInvoke('close', { room_id: W.roomId, token: W.token });
        watchExitLocal('你已结束本次放映厅，房间成员已收到结束提示', 'success');
      } else {
        await watchInvoke('leave', { room_id: W.roomId, token: W.token });
        watchExitLocal('你已离开放映厅', 'info');
      }
    } catch (e) {
      const code = (e && e.code) || '';
      if (code === 'CLOSED' || code === 'AUTH' || code === 'LEFT') {
        watchExitLocal(isHostClose ? '放映厅已结束' : '你已离开放映厅', 'info');
      } else {
        showToast((e && e.message) || '操作失败，请稍后重试', 'error');
      }
    }
  }

  async function watchRefreshInviteLink() {
    const W = state.watch;
    if (!W.room || W.role !== 'host') return;
    try {
      const res = await watchInvoke('refreshInvite', { room_id: W.roomId, token: W.token });
      W.inviteUrl = res.invite_url || W.inviteUrl;
      W.inviteToken = res.invite_token || W.inviteToken;
      const input = $('#watch-invite-url');
      if (input) input.value = W.inviteUrl;
      watchSaveActiveRecord();
      renderWatchLobby();
      showToast('邀请链接已刷新，旧链接已立即失效', 'success');
    } catch (e) {
      showToast((e && e.message) || '刷新邀请链接失败', 'error');
    }
  }

  /* ---------- 进入放映厅与同步播放 ---------- */

  async function watchEnterPlayer() {
    const W = state.watch;
    if (!W.room || !W.series) {
      W.error = '房间缺少剧集信息，请重新加入房间';
      if (state.page === 'watch') renderWatchLobby();
      return;
    }
    const sid = String(W.series.series_id || W.room.series_id || '');
    showToast('正在进入放映厅…', 'info');
    try {
      const data = await getSeriesData(sid);
      const eps = (data && data.episodes && data.episodes.items) || [];
      if (!eps.length) throw new Error('没有获取到可播放的分集，请稍后重试');
      const mergedSeries = { ...W.series, ...((data.detail && data.detail.series) || {}), series_id: sid, name: (data.detail && data.detail.series && data.detail.series.name) || W.series.name };
      W.series = mergedSeries;
      const free = freeCountFor(mergedSeries, eps);
      let targetIndex = W.role === 'guest' ? Number(W.room.playback_item_index) || 0 : Number(W.room.item_index) || 0;
      if (W.role === 'guest') {
        const hasHostState = Number(W.room.state_seq) > 1 || !!W.room.playing;
        if (!hasHostState) targetIndex = Number(W.room.item_index) || 0;
      }
      targetIndex = Math.max(0, Math.min(targetIndex, eps.length - 1));
      const playable = (idx) => !!(eps[idx] && eps[idx].item_id && idx + 1 <= free);
      if (!playable(targetIndex)) {
        const fallback = W.role === 'host' ? Number(W.room.item_index) || 0 : 0;
        if (playable(fallback)) targetIndex = fallback;
        else {
          const found = eps.findIndex((e, i) => e && e.item_id && i + 1 <= free);
          targetIndex = found >= 0 ? found : 0;
        }
      }
      if (!playable(targetIndex)) throw new Error('房间选择的分集当前暂不可播放');
      const savedMs = Math.max(0, Number(W.room.position_ms) || 0);
      const targetMs = W.role === 'guest' ? savedMs : (Number(W.room.state_seq) > 1 ? savedMs : 0);
      W.inPlayer = true;
      W.pendingSideRoom = true;
      W.guest = { lastSeq: 0, lastPlaying: null, lastIndex: -1, lastApplyAt: 0, pendingSeek: targetMs / 1000, applying: false };
      await openPlayer({
        series: mergedSeries,
        episodes: eps,
        index: targetIndex,
        startTime: targetMs / 1000,
        autoplay: W.role === 'host' ? true : !!W.room.playing,
        entry: { entry_id: '' },
        expandSide: true,
      });
      if (state.player) {
        state.player.sideTab = 'room';
        state.player.sideOpen = true;
        renderSidePanel();
        syncPlayerSidePanelUI();
        syncPlayerRailVisibility();
      }
      syncPlayerWatchUI();
      if (W.role === 'host') {
        watchScheduleHostPush(160);
      } else {
        setTimeout(() => { if (state.watch.inPlayer) watchApplyGuestState(true); }, 100);
      }
    } catch (e) {
      W.inPlayer = false;
      showToast((e && e.message) || '进入放映厅失败，请稍后重试', 'error');
    }
  }

  function watchIsHostInPlayer() {
    return !!(state.watch && state.watch.room && state.watch.role === 'host' && state.watch.inPlayer && state.page === 'player' && state.player);
  }

  function watchScheduleHostPush(delay = 50) {
    const W = state.watch;
    if (!W.room || W.role !== 'host' || !W.token) return;
    // 动作触发时以最短延迟发出，不再让 90~160ms 的防抖拖慢网页端感知
    const wait = Math.max(20, Math.min(Number(delay) || 50, 60));
    if (W.hostPushTimer) clearTimeout(W.hostPushTimer);
    W.hostPushTimer = setTimeout(() => {
      W.hostPushTimer = null;
      watchPushHostState();
    }, wait);
    if (W.inPlayer) watchPumpHostAssets();
  }

  /** 房主端把当前集与后两集的 App 取流信息（URL + 密钥）推给服务端，由服务端后台下载并纯 PHP 解密成网页可直接播放的 MP4。 */
  function watchPumpHostAssets(force = false) {
    const W = state.watch;
    if (!window.hongguo?.watch?.appAsset || !W.room || W.role !== 'host' || !W.token || !W.inPlayer) return;
    const p = state.player;
    if (!p || state.page !== 'player' || !Array.isArray(p.episodes)) return;
    const now = Date.now();
    if (!force && now - (W.hostAssets.lastScan || 0) < 250) return;
    W.hostAssets.lastScan = now;
    const roomId = W.roomId;
    const token = W.token;
    const curId = String((p.episodes[Number(p.index)] || {}).item_id || '');
    // 当前集优先：如果上一次转码任务被切集抢占，或上传失败，每 4 秒补发一次当前集转码请求
    const curCodec = W.hostAssets.codec.get(curId) || '';
    const curPushed = W.hostAssets.pushed.get(curId);
    if (curId && curCodec && curCodec !== 'h264' && curPushed && curPushed.ok && window.hongguo?.watch?.h264Prepare
      && now - (W.hostAssets.h264Current.get(curId) || 0) > 4000) {
      W.hostAssets.h264Current.set(curId, now);
      W.hostAssets.h264.add(curId);
      window.hongguo.watch.h264Prepare({ room_id: roomId, token, item_id: curId, priority: true })
        .then((q: any) => {
          if (state.watch !== W) return;
          if (q && q.queued === false && q.retryAfter) W.hostAssets.h264Current.set(curId, Date.now() - 2500);
          else if (q && q.cached) W.hostAssets.h264Current.set(curId, Date.now() + 45000);
        })
        .catch(() => {
          if (state.watch === W) W.hostAssets.h264Current.set(curId, Date.now() - 2500);
        });
    }
    const candidates: any[] = [];
    for (let off = 0; off <= 2; off++) {
      const idx = Number(p.index) + off;
      const ep = p.episodes[idx];
      if (ep && ep.item_id) candidates.push({ item_id: String(ep.item_id), index: idx });
    }
    for (const c of candidates) {
      const id = c.item_id;
      if (!/^\d{5,30}$/.test(id)) continue;
      if (W.hostAssets.inflight.has(id)) continue;
      const rec = W.hostAssets.pushed.get(id);
      const ttl = rec && rec.ok ? 140000 : 12000;
      if (rec && now - rec.at < ttl) continue;
      if (W.hostAssets.inflight.size >= 1) break;
      W.hostAssets.inflight.add(id);
      W.hostAssets.pushed.set(id, { at: now, ok: false });
      (async () => {
        try {
          const asset = await window.hongguo.watch.appAsset(id, '720p');
          if (state.watch !== W || W.roomId !== roomId || W.token !== token) return;
          const res: any = await watchInvoke('hostAsset', { room_id: roomId, token, asset });
          const inner = res && res.data ? res.data : res;
          const okPush = !inner || inner.status !== 'failed';
          W.hostAssets.pushed.set(id, { at: Date.now(), ok: okPush });
          const codec = String((asset && asset.codec) || '').toLowerCase();
          W.hostAssets.codec.set(id, codec);
          // HEVC 片源让房主本机后台转一份 360p H.264 上传，浏览器不支持 HEVC 时网页端自动改用兼容片源
          if (okPush && codec !== 'h264' && !W.hostAssets.h264.has(id) && window.hongguo?.watch?.h264Prepare) {
            const isCur = id === String((p.episodes[Number(p.index)] || {}).item_id || '');
            W.hostAssets.h264.add(id);
            if (isCur) W.hostAssets.h264Current.set(id, Date.now());
            try {
              const q = await window.hongguo.watch.h264Prepare({ room_id: roomId, token, item_id: id, priority: isCur });
              if (q && q.queued === false && q.retryAfter) {
                // 上一次失败后稍后再试
                W.hostAssets.h264.delete(id);
              }
            } catch (_) { W.hostAssets.h264.delete(id); }
          }
        } catch (_) {
          W.hostAssets.pushed.set(id, { at: Date.now(), ok: false });
          try { W.hostAssets.h264.delete(id); } catch (__) {}
        } finally {
          W.hostAssets.inflight.delete(id);
        }
      })();
    }
  }

  async function watchPushHostState(forceOverride?: any) {
    const W = state.watch;
    if (!W.room || W.role !== 'host' || !W.token || !window.hongguo.watch) return;
    const p = state.player;
    let playing = 0;
    let posMs = Math.max(0, Number(W.room.position_ms) || 0);
    let rate = Math.max(0.25, Math.min(4, Number(W.room.playback_rate) || 1));
    let idx = Number(W.room.playback_item_index) || Number(W.room.item_index) || 0;
    let itemId = String(W.room.playback_item_id || W.room.item_id || '');
    if (W.inPlayer && p) {
      playing = !els.video.paused && !els.video.ended && els.video.readyState > 2 ? 1 : 0;
      if (playing || Number(els.video.currentTime) > 0) posMs = Math.max(0, Math.round((Number(els.video.currentTime) || 0) * 1000));
      rate = Math.max(0.25, Math.min(4, Number(els.video.playbackRate) || 1));
      idx = p.index;
      itemId = String((p.episodes[p.index] || {}).item_id || itemId);
    }
    if (forceOverride && typeof forceOverride === 'object') {
      if (forceOverride.playing !== undefined) playing = forceOverride.playing ? 1 : 0;
      if (forceOverride.position_ms !== undefined) posMs = Math.max(0, Math.round(Number(forceOverride.position_ms) || 0));
      if (forceOverride.rate !== undefined) rate = Number(forceOverride.rate) || 1;
      if (forceOverride.item_index !== undefined) idx = Number(forceOverride.item_index) || 0;
      if (forceOverride.item_id !== undefined) itemId = String(forceOverride.item_id || '');
    }
    const rtc = W.rtc;
    if (W.inPlayer && rtc.peers && rtc.peers.size && rtc.captureStream) {
      const live = rtc.captureStream.getVideoTracks().some((t) => t.readyState === 'live');
      if (!live) {
        for (const id of Array.from(rtc.peers.keys())) watchBroadcastClosePeer(id, true);
        rtc.captureStream = null;
        rtc.needsBroadcast = true;
      }
    }
    if (W.hostPushBusy) { W.hostPushPending = true; return; }
    W.hostPushBusy = true;
    W.hostLastPush = Date.now();
    try {
      const res = await watchInvoke('state', {
        room_id: W.roomId,
        token: W.token,
        playing,
        position_ms: posMs,
        rate,
        item_index: idx,
        item_id: itemId,
        live_browser: W.rtc.peers && W.rtc.peers.size > 0,
      });
      if (state.watch === W && W.room) {
        W.room.playing = !!playing;
        W.room.position_ms = posMs;
        W.room.playback_rate = rate;
        W.room.playback_item_index = idx;
        W.room.playback_item_id = itemId;
        W.room.state_seq = res.state_seq || W.room.state_seq;
        W.room.state_updated_ms = res.state_updated_ms || Date.now();
        W.room.status = 'playing';
      }
    } catch (_) {
      // 轮询会处理房间关闭/凭证失效
    } finally {
      W.hostPushBusy = false;
      if (W.hostPushPending) {
        W.hostPushPending = false;
        watchScheduleHostPush(30);
      }
    }
  }

  function watchApplyGuestState(force = false) {
    const W = state.watch;
    const room = W.room;
    const p = state.player;
    if (!room || W.role !== 'guest' || !W.inPlayer || state.page !== 'player' || !p) return;
    const hostIdx = Math.max(0, Number(room.playback_item_index) || 0);
    const hostOffline = room.host_online === false;
    const hostPlaying = !!room.playing && !hostOffline;
    if (hostOffline && Number(room.state_seq) !== Number(W.guest.lastSeq)) {
      W.guest.lastSeq = Number(room.state_seq);
      W.guest.lastPlaying = false;
    }
    const rate = Math.max(0.25, Math.min(4, Number(room.playback_rate) || 1));
    const target = Math.max(0, Number(room.position_ms) / 1000 || 0);
    if (!p.meta) {
      W.guest.pendingSeek = target;
      return;
    }
    if (p.index !== hostIdx) {
      const free = freeCountFor(p.series, p.episodes);
      if (!p.episodes[hostIdx] || !p.episodes[hostIdx].item_id || hostIdx + 1 > free) {
        if (!W.guest.warnedEpisode) {
          W.guest.warnedEpisode = true;
          showToast(`房主切换到了第 ${hostIdx + 1} 集，但当前分集暂不可播放`, 'info');
        }
        return;
      }
      W.guest.warnedEpisode = false;
      W.guest.lastSeq = Number(room.state_seq) || 0;
      W.guest.lastPlaying = hostPlaying;
      W.guest.lastIndex = hostIdx;
      W.guest.pendingSeek = target;
      switchEpisode(hostIdx, { startTime: target, autoplay: hostPlaying });
      return;
    }
    if (Math.abs((Number(els.video.playbackRate) || 1) - rate) > 0.015) {
      try { els.video.playbackRate = rate; } catch (_) {}
      updateSpeedUI(rate);
    }
    const cur = Number(els.video.currentTime) || 0;
    const drift = target - cur;
    const playChanged = W.guest.lastPlaying !== hostPlaying;
    const seqChanged = Number(room.state_seq) !== Number(W.guest.lastSeq);
    const threshold = force ? 0.25 : playChanged ? 0.6 : 0.65;
    const seekNeeded = (force || playChanged || seqChanged || Math.abs(drift) > threshold) && Math.abs(drift) > threshold;
    if (seekNeeded) {
      W.guest.applying = true;
      try {
        if (state.msePlayer && p.meta) state.msePlayer.seek(target);
        else els.video.currentTime = target;
      } catch (_) {}
      setTimeout(() => { W.guest.applying = false; }, 350);
    }
    // 小范围偏差用轻微变速追平，避免频繁跳进度造成画面卡顿
    if (!seekNeeded && hostPlaying && !els.video.paused && Math.abs(drift) > 0.22) {
      const nudge = drift > 0 ? 1.08 : 0.92;
      if (Math.abs((Number(els.video.playbackRate) || 1) - rate * nudge) > 0.01) {
        try { els.video.playbackRate = Math.max(0.25, Math.min(4, rate * nudge)); } catch (_) {}
      }
    } else if (!seekNeeded && Math.abs((Number(els.video.playbackRate) || 1) - rate) > 0.015) {
      try { els.video.playbackRate = rate; } catch (_) {}
    }
    if (hostPlaying && els.video.paused) {
      try {
        const pr = els.video.play();
        if (pr && pr.catch) pr.catch(() => {});
      } catch (_) {}
    } else if (!hostPlaying && !els.video.paused) {
      try { els.video.pause(); } catch (_) {}
    }
    W.guest.lastSeq = Number(room.state_seq) || 0;
    W.guest.lastPlaying = hostPlaying;
    W.guest.lastIndex = hostIdx;
    W.guest.lastApplyAt = Date.now();
  }

  /* ---------- 房主 WebRTC 推流给网页观众 ---------- */

  function watchSendSignal(toMemberId, payload) {
    const W = state.watch;
    if (!W.room || !W.token || !toMemberId) return Promise.resolve();
    return watchInvoke('signal', { room_id: W.roomId, token: W.token, to_member_id: Number(toMemberId), payload })
      .catch(() => {});
  }

  function watchSendStreamError(viewerId, message) {
    const W = state.watch;
    const now = Date.now();
    if (now - (W.rtc.lastErrorAt || 0) < 5000) return;
    W.rtc.lastErrorAt = now;
    W.rtc.lastError = message;
    watchSendSignal(viewerId, { type: 'stream_error', message });
    showToast(message, 'info');
  }

  function watchGetCaptureStream(viewerId) {
    const W = state.watch;
    const v = els.video;
    const rtc = W.rtc;
    if (rtc.captureStream) {
      const live = rtc.captureStream.getTracks().some((t) => t.readyState === 'live');
      if (live) return rtc.captureStream;
      rtc.captureStream = null;
    }
    if (!rtc.supported || !v || typeof v.captureStream !== 'function') {
      watchSendStreamError(viewerId, '当前房主客户端不支持向网页推送画面，请让朋友用桌面客户端输入房间码加入观看。');
      return null;
    }
    if (v.readyState < 2 || !v.videoWidth) return null;
    try {
      const stream = typeof v.captureStream === 'function' ? v.captureStream(30) : null;
      if (!stream || !stream.getVideoTracks().length) return null;
      stream.getVideoTracks().forEach((track) => {
        try { track.contentHint = 'motion'; } catch (_) {}
        try {
          track.applyConstraints({ width: { ideal: v.videoWidth }, height: { ideal: v.videoHeight }, frameRate: { ideal: 30, max: 30 } }).catch(() => {});
        } catch (_) {}
      });
      stream.getAudioTracks().forEach((track) => {
        try { track.contentHint = 'music'; } catch (_) {}
      });
      rtc.captureStream = stream;
      return stream;
    } catch (e) {
      watchSendStreamError(viewerId, '当前播放源不支持网页直播推流，请让朋友用桌面客户端输入房间码加入观看。');
      return null;
    }
  }

  function watchWaitIceComplete(pc, ms = 1200) {
    return new Promise((resolve) => {
      if (!pc || pc.iceGatheringState === 'complete') { resolve(); return; }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try { pc.removeEventListener('icegatheringstatechange', onChange); } catch (_) {}
        clearTimeout(timer);
        resolve();
      };
      const onChange = () => { if (pc.iceGatheringState === 'complete') finish(); };
      const timer = setTimeout(finish, ms);
      try { pc.addEventListener('icegatheringstatechange', onChange); } catch (_) { setTimeout(finish, 0); }
    });
  }

  function watchOnHostMediaReload() {
    const W = state.watch;
    const rtc = W && W.rtc;
    if (!rtc || W.role !== 'host' || !W.inPlayer) return;
    rtc.needsBroadcast = true;
    const ids = Array.from(rtc.peers.keys());
    for (const id of ids) watchBroadcastClosePeer(Number(id), true);
    if (rtc.captureStream) {
      try { rtc.captureStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); } catch (_) {}
      rtc.captureStream = null;
    }
  }

  function watchResumeHostBroadcast() {
    const W = state.watch;
    const rtc = W && W.rtc;
    if (!rtc || !rtc.needsBroadcast || W.role !== 'host' || !W.inPlayer) return;
    const v = els.video;
    if (!v || v.readyState < 2 || !v.videoWidth || !state.player || !state.player.meta) return;
    rtc.needsBroadcast = false;
    const ids = new Set<number>();
    (W.members || []).forEach((m) => {
      if (m && m.online !== false && m.role !== 'host' && m.client_type === 'web') ids.add(Number(m.id));
    });
    rtc.peers.forEach((_p, id) => ids.delete(Number(id)));
    ids.forEach((id) => { if (id) watchBroadcastViewerReady(id); });
  }

  function watchTuneVideoSender(pc) {
    try {
      const sender = pc.getSenders().find((s) => s && s.track && s.track.kind === 'video');
      if (!sender || typeof sender.getParameters !== 'function') return;
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = 4500000;
      params.encodings[0].maxFramerate = 30;
      try { params.degradationPreference = 'maintain-resolution'; } catch (_) {}
      const ret = sender.setParameters(params);
      if (ret && ret.catch) ret.catch(() => {});
    } catch (_) {}
  }

  async function watchBroadcastViewerReady(viewerId) {
    const W = state.watch;
    const id = Number(viewerId) || 0;
    if (!id || W.role !== 'host' || !W.inPlayer || !W.rtc.supported) return;
    if (!state.player || !state.player.meta || !els.video) return;
    const rtc = W.rtc;
    const existing = rtc.peers.get(id);
    if (existing && existing.pc) {
      const st = existing.pc.connectionState;
      if ((st === 'new' || st === 'connecting' || st === 'connected') && Date.now() - existing.createdAt < 12000) return;
      watchBroadcastClosePeer(id, false);
    }
    const stream = watchGetCaptureStream(id);
    if (!stream) return;
    rtc.needsBroadcast = false;
    let pc;
    try { pc = new RTCPeerConnection(WATCH_ICE_SERVERS); } catch (_) {
      watchSendStreamError(id, '当前房主客户端无法建立网页直播连接，请让朋友用桌面客户端加入观看。');
      return;
    }
    const peer = { viewerId: id, pc, pendingIce: [], createdAt: Date.now(), offerSent: false, closed: false };
    rtc.peers.set(id, peer);
    stream.getTracks().forEach((track) => {
      try { pc.addTrack(track, stream); } catch (_) {}
    });
    pc.onicecandidate = (ev) => {
      if (peer.closed) return;
      if (!ev.candidate) return;
      const cand = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      if (peer.offerSent) watchSendSignal(id, { type: 'ice', candidate: cand });
      else peer.pendingIce.push(cand);
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        watchUpdateMembersDOM();
        syncPlayerWatchUI();
      } else if (st === 'failed' || st === 'closed') {
        if (rtc.peers.get(id) === peer) watchBroadcastClosePeer(id, false);
      } else if (st === 'disconnected') {
        setTimeout(() => {
          if (!peer.closed && rtc.peers.get(id) === peer && (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')) {
            watchBroadcastClosePeer(id, false);
          }
        }, 6000);
      }
    };
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      watchTuneVideoSender(pc);
      await watchWaitIceComplete(pc, 1200);
      if (peer.closed || rtc.peers.get(id) !== peer) return;
      peer.offerSent = true;
      watchSendSignal(id, { type: 'offer', sdp: pc.localDescription.sdp, from_member_id: W.memberId });
      if (peer.pendingIce.length) {
        const list = peer.pendingIce.splice(0);
        for (const candidate of list) watchSendSignal(id, { type: 'ice', candidate });
      }
      watchUpdateMembersDOM();
      syncPlayerWatchUI();
    } catch (_) {
      if (rtc.peers.get(id) === peer) watchBroadcastClosePeer(id, false);
    }
  }

  async function watchBroadcastAnswer(viewerId, sdp) {
    const W = state.watch;
    const peer = W.rtc.peers.get(Number(viewerId));
    if (!peer || peer.closed || !sdp) return;
    try {
      await peer.pc.setRemoteDescription({ type: 'answer', sdp });
      if (peer.pendingIce && peer.pendingIce.length) {
        const list = peer.pendingIce.splice(0);
        for (const cand of list) {
          try { await peer.pc.addIceCandidate(new RTCIceCandidate(cand)); } catch (_) {}
        }
      }
    } catch (_) {
      if (W.rtc.peers.get(Number(viewerId)) === peer) watchBroadcastClosePeer(Number(viewerId), false);
    }
  }

  async function watchBroadcastIce(viewerId, candidate) {
    const W = state.watch;
    const peer = W.rtc.peers.get(Number(viewerId));
    if (!peer || peer.closed || !candidate) return;
    if (!peer.pc.remoteDescription) {
      peer.pendingIce = peer.pendingIce || [];
      peer.pendingIce.push(candidate);
      return;
    }
    try { await peer.pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
  }

  function watchBroadcastClosePeer(viewerId, notify = true) {
    const W = state.watch;
    const id = Number(viewerId) || 0;
    const rtc = W && W.rtc;
    if (!rtc || !rtc.peers) return;
    const peer = rtc.peers.get(id);
    if (!peer) return;
    peer.closed = true;
    rtc.peers.delete(id);
    try {
      peer.pc.onicecandidate = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    } catch (_) {}
    if (notify) watchSendSignal(id, { type: 'stream_stop' });
    watchUpdateMembersDOM();
    syncPlayerWatchUI();
  }

  function watchHandleHostSignals(signals) {
    const W = state.watch;
    if (!signals || !signals.length || W.role !== 'host') return;
    for (const sig of signals) {
      if (!sig) continue;
      const from = Number(sig._from) || 0;
      if (sig.type === 'viewer_ready') {
        if (W.inPlayer) watchBroadcastViewerReady(from);
      } else if (sig.type === 'answer') {
        watchBroadcastAnswer(from, sig.sdp);
      } else if (sig.type === 'ice') {
        watchBroadcastIce(from, sig.candidate);
      } else if (sig.type === 'viewer_gone') {
        watchBroadcastClosePeer(Number(sig.member_id) || from, false);
      }
    }
  }

  function watchStopBroadcast(notify = true) {
    const W = state.watch;
    const rtc = W && W.rtc;
    if (!rtc) return;
    const ids = Array.from(rtc.peers.keys());
    for (const id of ids) watchBroadcastClosePeer(id, notify);
    rtc.peers.clear();
    if (rtc.captureStream) {
      try { rtc.captureStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); } catch (_) {}
      rtc.captureStream = null;
    }
    rtc.needsBroadcast = false;
  }

  /* ---------- 多人影院 IPC 调用封装（保留错误码与固定名单） ---------- */

  async function watchInvoke(method, payload?) {
    const fn = window.hongguo && window.hongguo.watch && window.hongguo.watch[method];
    if (typeof fn !== 'function') {
      const err: any = new Error('多人影院模块不可用，请重启客户端');
      err.code = 'NO_WATCH';
      throw err;
    }
    const res = await fn(payload || {});
    if (res && res.ok === false) {
      const e: any = new Error((res.error && res.error.message) || '多人影院操作失败，请稍后重试');
      e.code = (res.error && res.error.code) || 'ERROR';
      if (res.error && res.error.roster) e.roster = res.error.roster;
      throw e;
    }
    return res ? res.data : undefined;
  }

  /* ---------- 放映厅记录：红果账号云端记录 + 本机恢复凭证 ---------- */

  function watchAccountId() {
    const p = state.profile || {};
    return String(p.userId || p.user_id || p.uid || '').trim();
  }

  function watchParseTime(value) {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    const t = Date.parse(String(value).replace(' ', 'T'));
    return Number.isFinite(t) ? t : 0;
  }

  function watchMergedRecords() {
    const W = state.watch;
    const map = new Map();
    (W.records || []).forEach((r) => {
      if (!r || !r.room_id) return;
      map.set(Number(r.room_id), { ...r, room_id: Number(r.room_id), sortAt: watchParseTime(r.updated_at), hasLocal: false });
    });
    (W.localRecords || []).forEach((l) => {
      if (!l || !l.room_id) return;
      const k = Number(l.room_id);
      const cur: any = map.get(k) || {};
      const series = l.series || {};
      map.set(k, {
        ...cur,
        room_id: k,
        code: cur.code || l.code || '',
        role: cur.role || l.role || 'host',
        title: cur.title || l.title || series.name || '放映厅',
        series_name: cur.series_name || series.name || '',
        cover: cur.cover || series.cover || '',
        host_name: cur.host_name || l.host_name || l.member_name || '房主',
        member_name: cur.member_name || l.member_name || '',
        status: cur.status || 'open',
        hasLocal: true,
        local: l,
        sortAt: Math.max(Number(cur.sortAt) || 0, Number(l.updated_at) || 0),
      });
    });
    return Array.from(map.values()).sort((a: any, b: any) => (Number(b.sortAt) || 0) - (Number(a.sortAt) || 0));
  }

  function watchRecordTimeText(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function watchRecordsHTML() {
    const items = watchMergedRecords();
    const cards = items.length
      ? items
          .slice(0, 8)
          .map((it: any) => {
            const closed = it.status === 'closed';
            const isHost = it.role === 'host';
            const offline = it.host_online === false && !closed;
            let stateText = closed ? '已结束' : offline ? '房主暂时离线' : it.playing ? '放映中' : isHost ? '本机可恢复' : '等待开始';
            let action = '';
            if (!closed && it.hasLocal && it.local && it.local.token) {
              action = `<button class="btn small primary" type="button" data-action="watch-record-restore" data-room-id="${esc(String(it.room_id))}">${isHost ? '恢复放映厅' : '重新进入'}</button>`;
            } else if (!closed && it.code) {
              action = `<button class="btn small" type="button" data-action="watch-record-find" data-code="${esc(String(it.code))}">用房间码查询</button>`;
            }
            return `<div class="watch-record ${closed ? 'is-closed' : ''}">
              <div class="wr-cover">${coverTag(it.cover, 'wr-img')}</div>
              <div class="wr-main">
                <div class="wr-title">${esc(it.title || '放映厅')} <span class="wr-code">${esc(it.code || '')}</span></div>
                <div class="wr-sub">${isHost ? '我创建的' : '我加入的'} · ${esc(it.series_name || '')}${it.member_name ? ` · ${esc(it.member_name)}` : ''}${it.sortAt ? ` · ${esc(watchRecordTimeText(it.sortAt))}` : ''}</div>
              </div>
              <div class="wr-side">
                <span class="watch-pill ${closed ? 'end' : offline ? 'warn' : it.playing ? 'live' : 'wait'}">${esc(stateText)}</span>
                ${action}
              </div>
            </div>`;
          })
          .join('')
      : '';
    if (!items.length) {
      return `<section class="watch-card watch-records-card wl2-empty-records">
        <div class="wl2-empty-rec">
          <span class="wl2-empty-ico"><span class="ms" aria-hidden="true">history</span></span>
          <span class="wl2-empty-title">我的放映厅记录</span>
          <span class="wl2-empty-desc">暂无记录。创建或加入放映厅后自动保存在本机，登录红果账号后同步到账号。</span>
          <button class="wl2-mini-btn" type="button" data-action="watch-load-records" ${state.watch.recordsLoading ? 'disabled' : ''}>${state.watch.recordsLoading ? '读取中…' : '刷新记录'}</button>
        </div>
      </section>`;
    }
    return `<section class="watch-card watch-records-card wl2-records-has">
      <div class="wc-label"><span>我的放映厅记录</span><span class="wc-label-note">${watchAccountId() ? '已绑定当前红果账号，同时保存在本机' : '保存在本机。登录红果账号后会同步到账号记录'}</span>
        <button class="btn small ghost" type="button" data-action="watch-load-records" ${state.watch.recordsLoading ? 'disabled' : ''}>${state.watch.recordsLoading ? '读取中…' : '刷新记录'}</button>
      </div>
      <div class="watch-record-list">${cards}</div>
    </section>`;
  }

  function watchUpdateRecordsDOM() {
    if (state.page !== 'watch' || state.watch.room) return;
    const slot = $('#watch-records-slot');
    if (slot) slot.innerHTML = watchRecordsHTML();
  }

  async function watchSaveActiveRecord() {
    const W = state.watch;
    if (!W.room || !W.roomId || !W.token) return;
    const rec = {
      room_id: Number(W.roomId),
      code: W.code,
      invite: W.inviteToken || '',
      invite_url: W.inviteUrl || '',
      password: W.password || '',
      role: W.role,
      token: W.token,
      member_id: W.memberId,
      member_name: W.memberName || W.room.host_name || '',
      host_name: W.room.host_name || '',
      title: W.room.title || '',
      series: W.series || null,
      account_id: watchAccountId(),
      updated_at: Date.now(),
    };
    try {
      const list = await watchInvoke('saveRecord', rec);
      if (Array.isArray(list)) W.localRecords = list;
    } catch (_) {}
    watchUpdateRecordsDOM();
  }

  async function watchRemoveLocalRecord(roomId) {
    const id = Number(roomId) || 0;
    if (!id) return;
    const W = state.watch;
    W.localRecords = (W.localRecords || []).filter((r) => Number(r.room_id) !== id);
    try {
      const list = await watchInvoke('removeRecord', id);
      if (Array.isArray(list)) W.localRecords = list;
    } catch (_) {}
    watchUpdateRecordsDOM();
  }

  async function watchLoadRecords(autoRestore = true) {
    const W = state.watch;
    if (W.recordsLoading || !window.hongguo || !window.hongguo.watch) return;
    W.recordsLoading = true;
    watchUpdateRecordsDOM();
    try {
      try {
        const local = await watchInvoke('getRecords');
        W.localRecords = Array.isArray(local) ? local : [];
      } catch (_) {}
      const aid = watchAccountId();
      if (aid) {
        try {
          const res = await watchInvoke('records', { account_id: aid });
          W.records = (res && Array.isArray(res.items)) ? res.items : [];
        } catch (_) {}
      } else {
        W.records = [];
      }
    } finally {
      W.recordsLoading = false;
      watchUpdateRecordsDOM();
    }
    if (!autoRestore || W.room || W.restoreBusy) return;
    const serverMap = new Map((W.records || []).map((r) => [Number(r.room_id), r]));
    for (const rec of (W.localRecords || []).slice()) {
      if (!rec || !rec.token || !rec.room_id || rec.role !== 'host') continue;
      const srv = serverMap.get(Number(rec.room_id));
      if (srv && srv.status === 'closed') {
        await watchRemoveLocalRecord(rec.room_id);
        continue;
      }
      await watchRestoreFromRecord(rec);
      break;
    }
  }

  async function watchRestoreFromRecord(rec) {
    const W = state.watch;
    if (!rec || !rec.token || !rec.room_id || W.room || W.restoreBusy) return;
    W.restoreBusy = true;
    try {
      const res = await watchInvoke('poll', { room_id: Number(rec.room_id), token: rec.token, since_message_id: 0, include_series: true });
      if (!res || !res.room) { const e: any = new Error('没有读取到放映厅信息'); e.code = 'EMPTY'; throw e; }
      if (res.room.status === 'closed') { const e: any = new Error('放映厅已结束'); e.code = 'CLOSED'; throw e; }
      const role = rec.role === 'host' ? 'host' : 'guest';
      const code = rec.code || res.room.code || '';
      const invite = rec.invite || '';
      const inviteUrl = rec.invite_url || `https://hg.miyuku.dpdns.org/watch.php?room=${encodeURIComponent(code)}${invite ? `&invite=${encodeURIComponent(invite)}` : ''}`;
      W.password = rec.password || '';
      const payload: any = {
        room: res.room,
        room_id: Number(rec.room_id),
        code,
        invite_token: invite,
        invite_url: inviteUrl,
        member_id: rec.member_id,
        member_name: rec.member_name,
      };
      if (role === 'host') payload.host_token = rec.token; else payload.member_token = rec.token;
      applyWatchSession(payload, role);
      W.series = res.room.series || rec.series || W.series;
      W.inviteToken = invite;
      W.inviteUrl = inviteUrl;
      W.notice = role === 'host'
        ? `已自动恢复上次的放映厅（房间码 ${W.code}）。放映进度已保留，进入放映厅即可继续放映。`
        : `已重新连接上次加入的放映厅（房间码 ${W.code}）。`;
      watchAppendMessages(res.messages || []);
      watchStartPolling();
      await watchSaveActiveRecord();
      if (state.page === 'watch') renderWatchPage();
      watchUpdateRecordsDOM();
      if (role === 'host' || state.page !== 'watch') {
        showToast(role === 'host' ? `已恢复上次的放映厅 ${W.code}，可继续放映` : `已重新连接放映厅 ${W.code}`, 'success');
      }
    } catch (e) {
      const code = (e && e.code) || '';
      if (code === 'CLOSED' || code === 'AUTH' || code === 'LEFT' || code === 'KICKED') {
        await watchRemoveLocalRecord(rec.room_id);
        if (code === 'CLOSED') showToast('上次的放映厅已结束，记录已更新', 'info');
      }
    } finally {
      W.restoreBusy = false;
    }
  }

  /* ---------- 播放器内放映厅 UI ---------- */

  function syncPlayerWatchUI() {
    const W = state.watch;
    const pill = $('#player-room-pill');
    const pillText = $('#player-room-pill-text');
    const roomTab = $('#ps-tab-room');
    const inRoom = !!(W && W.room && W.inPlayer && state.player);
    if (roomTab) roomTab.classList.toggle('hidden', !inRoom);
    if (pill) pill.classList.toggle('hidden', !inRoom);
    if (!inRoom) return;
    const st = watchStatusMeta();
    const connectedPeers = W.role === 'host' ? watchWebMemberCount() : 0;
    const statusText = W.role === 'host'
      ? (W.room.playing ? '房主同步中' : '房主已暂停')
      : (W.room.host_online === false ? '房主离线' : W.room.playing ? '跟随房主放映中' : '等待房主播放');
    if (pillText) {
      pillText.textContent = `放映厅 ${W.code} · ${statusText}${connectedPeers ? ` · 网页 ${connectedPeers} 人` : ''}`;
    }
    if (pill) {
      pill.classList.toggle('active', !!(state.player && state.player.sideOpen && state.player.sideTab === 'room'));
      pill.title = `房间 ${W.code} · ${st.label}，点击打开或收起放映厅面板`;
    }
    const psStatus = els.psContent && els.psContent.querySelector('.ps-room-status');
    if (psStatus) {
      psStatus.textContent = st.label;
      psStatus.className = `watch-pill ${st.cls} ps-room-status`;
    }
    const tipText = $('#ps-room-tip-text');
    if (tipText) tipText.textContent = watchRoomTipText(W.role === 'host');
  }

  function watchWebMemberCount() {
    const W = state.watch;
    return (W.members || []).filter((m) => m && m.client_type === 'web' && m.online !== false).length;
  }

  function watchRoomTipText(isHost) {
    const W = state.watch;
    const r = W.room || {};
    const roster = Array.isArray(r.roster) ? r.roster : [];
    if (isHost) {
      return '你是房主，播放、暂停、进度、倍速与选集会每 1 秒同步给成员。浏览器观众打开邀请链接后会在本地加载同一片源，只跟随你的播放操作。';
    }
    return `正在跟随房主同步播放，播放控制由房主掌握。${r.has_password ? '本房间已设置进入密码。' : ''}${roster.length ? ` 指定成员：${roster.map((n) => esc(n)).join('、')}。` : ''}`;
  }

  function watchRoomSideHTML() {
    const W = state.watch;
    const r = W.room;
    if (!r) return '';
    const isHost = W.role === 'host';
    const st = watchStatusMeta();
    const connectedPeers = isHost ? watchWebMemberCount() : 0;
    return `<div class="ps-room">
      <div class="ps-room-head">
        <div class="ps-room-head-main">
          <div class="ps-room-title">
            <span class="ms" aria-hidden="true">theater_comedy</span>
            <span>放映厅</span>
            <button class="ps-room-code" type="button" data-action="watch-copy-code" title="复制房间码"><b>${esc(W.code)}</b><span class="ms" aria-hidden="true">content_copy</span></button>
            <span class="watch-pill ${st.cls} ps-room-status">${esc(st.label)}</span>
          </div>
          <div class="ps-room-sub" id="ps-room-sub">${esc(r.title || r.series_name || '放映厅')} · ${(W.members || []).length}/${r.max_members || 6} 人</div>
        </div>
        <div class="ps-room-head-actions">
          ${isHost ? `<span class="ps-room-peers" title="房间内网页端观众数"><span class="ms" aria-hidden="true">cast</span>${connectedPeers}</span>` : ''}
          ${isHost ? `<button class="ps-room-qr" type="button" data-action="watch-invite-qr" title="邀请二维码">二维码</button>` : ''}
          <button class="ps-room-leave" type="button" data-action="watch-leave-room">${isHost ? '结束房间' : '离开房间'}</button>
        </div>
      </div>
      <div class="ps-room-tip ${isHost ? 'host' : ''}">
        <span class="ms" aria-hidden="true">${isHost ? 'campaign' : 'info'}</span>
        <span id="ps-room-tip-text">${esc(watchRoomTipText(isHost))}</span>
      </div>
      <div class="ps-room-section-title"><span>聊天室</span><span id="ps-room-chat-count">0 条</span></div>
      <div class="ps-room-chat" id="ps-room-chat-list"></div>
      <div class="ps-room-compose">
        <input id="ps-room-chat-input" class="ps-room-input" maxlength="300" placeholder="说点什么…（回车发送）" autocomplete="off" />
        <button class="ps-room-send" type="button" data-action="watch-chat-send-side" aria-label="发送消息"><span class="ms" aria-hidden="true">send</span></button>
      </div>
      <div class="ps-room-section-title"><span>房间成员</span><span id="ps-room-members-count">${(W.members || []).length} 人在线</span></div>
      <div class="ps-room-members" id="ps-room-members">${watchMembersHTML()}</div>
    </div>`;
  }

  /* ---------------- 设置弹窗 ---------------- */

  const UPDATE_PHASE_TEXT = {
    idle: '尚未检查更新',
    checking: '正在连接 GitHub、官网更新通道与国内镜像检测新版本',
    latest: '当前已是最新版本',
    available: '发现新版本，可下载更新包',
    downloading: '正在下载更新包',
    verifying: '正在校验文件完整性',
    extracting: '正在解压更新包',
    comparing: '正在对比安装目录差异',
    ready: '更新包已准备就绪，重启后仅替换有变化的文件',
    applying: '正在退出并应用更新',
    error: '更新失败',
  };

  const UPDATE_CHANNEL_FALLBACK = [
    { id: 'auto', label: '自动测速（推荐）' },
    { id: 'site', label: '官网更新通道（不跳 GitHub）' },
    { id: 'direct', label: 'GitHub 直连' },
    { id: 'ghfast', label: 'ghfast 国内镜像' },
    { id: 'ghproxy', label: 'gh-proxy 国内镜像' },
    { id: 'ghproxy_net', label: 'ghproxy.net 国内镜像' },
    { id: 'moeyy', label: 'moeyy 国内镜像' },
    { id: 'llkk', label: 'llkk 国内镜像' },
    { id: 'ghproxy_cfd', label: 'ghproxy.cfd 国内镜像' },
    { id: 'ghproxy_org', label: 'gh-proxy.org 国内镜像' },
  ];

  function progressPercent(value) {
    const n = Number(value) || 0;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function updateStatusText(u) {
    const st = u || state.update || {};
    let text = UPDATE_PHASE_TEXT[st.phase] || UPDATE_PHASE_TEXT.idle;
    if (st.error && st.phase !== 'error') text = `${text}：${st.error}`;
    return text;
  }

  function decodeUpdateNotes(raw: any): string {
    let s = String(raw || '');
    if (/\\u[0-9a-fA-F]{4}/.test(s)) {
      try { s = JSON.parse('"' + s.replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"'); }
      catch (_) { s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))); }
    }
    return s.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
  }

  function updateBlockHtml() {
    const u = state.update || {};
    const phase = u.phase || 'idle';
    const pct = phase === 'downloading' ? Math.max(0, Math.min(99, progressPercent(u.progress))) : progressPercent(u.progress);
    const busy = ['checking', 'downloading', 'verifying', 'extracting', 'comparing', 'applying'].includes(phase);
    const latest = u.latestVersion || '';
    const notes = u.notes ? esc(decodeUpdateNotes(u.notes)).split('\n').slice(0, 6).join('<br />') : '';
    const plan = u.plan || null;
    const changed = plan && typeof plan.changed === 'number' ? plan.changed : (plan && Array.isArray(plan.changed) ? plan.changed.length : 0);
    const mirrorName = u.mirror || '';
    let progressHtml = '';
    if (phase === 'downloading') {
      progressHtml = `<div class="update-progress"><div class="update-progress-bar"><span style="width:${pct}%"></span></div><div class="update-meta">${pct}% · ${esc(fmtSize(u.downloaded || 0))} / ${esc(fmtSize(u.total || 0))}${u.speed ? ` · ${esc(fmtSize(u.speed))}/s` : ''}${mirrorName ? ` · ${esc(mirrorName)}` : ''}</div></div>`;
    } else if (phase === 'verifying') {
      progressHtml = `<div class="update-progress"><div class="update-progress-bar indeterminate"><span></span></div><div class="update-meta">已下载 ${esc(fmtSize(u.total || u.downloaded || 0))} · 正在校验 SHA256${mirrorName ? ` · ${esc(mirrorName)}` : ''}</div></div>`;
    } else if (phase === 'extracting' || phase === 'comparing') {
      progressHtml = `<div class="update-progress"><div class="update-progress-bar indeterminate"><span></span></div></div>`;
    } else if (phase === 'ready' || phase === 'applying') {
      progressHtml = `<div class="update-ready-info">已下载 v${esc(latest || '')}：${plan ? `共 ${esc(String(plan.total || 0))} 个文件，其中 ${esc(String(changed))} 个文件有变化` : '更新包已解压完成'}${plan && plan.changedBytes ? `（约 ${esc(fmtSize(plan.changedBytes))}）` : ''}${mirrorName ? ` · 线路：${esc(mirrorName)}` : ''}</div>`;
    } else if (phase === 'available') {
      progressHtml = `<div class="update-ready-info">新版本 v${esc(latest)} 可用${notes ? `<div class="update-notes">${notes}</div>` : ''}</div>`;
    } else if (phase === 'error') {
      progressHtml = `<div class="update-error">${esc(u.error || '未知错误')}</div>`;
    } else if (phase === 'checking') {
      progressHtml = `<div class="update-progress"><div class="update-progress-bar indeterminate"><span></span></div></div>`;
    }
    const lastRes = u.lastApplyResult;
    if (lastRes && lastRes.ok === false && phase !== 'applying' && phase !== 'error') {
      progressHtml += `<div class="update-error">上次重启更新未完成：${esc(lastRes.error || '未知错误')}。请查看数据目录下的 update-apply.log</div>`;
    }
    let buttons = '';
    if (phase === 'ready' && plan && plan.previewOnly) {
      buttons = `<button class="btn ghost small" disabled>仅 Windows 打包版支持自动替换</button><button class="btn ghost small" data-action="update-download">重新下载</button>`;
    } else if (phase === 'ready') {
      buttons = `<button class="btn primary small" data-action="update-apply">${ICON('check')}<span>重启并更新</span></button><button class="btn ghost small" data-action="update-download" ${busy ? 'disabled' : ''}>重新下载</button>`;
    } else if (phase === 'available') {
      buttons = `<button class="btn primary small" data-action="update-download" ${busy ? 'disabled' : ''}>${ICON('download')}<span>下载并准备更新</span></button><button class="btn ghost small" data-action="update-check" ${busy ? 'disabled' : ''}>重新检查</button>`;
    } else if (phase === 'downloading' || phase === 'verifying' || phase === 'extracting' || phase === 'comparing' || phase === 'applying') {
      buttons = `<button class="btn ghost small" disabled>处理中…</button>`;
    } else {
      buttons = `<button class="btn ghost small" data-action="update-check" ${busy ? 'disabled' : ''}>${ICON('refresh')}<span>检查更新</span></button>`;
    }
    return `<div class="update-block" id="update-block">
      <div class="update-head"><div><strong>软件更新</strong><small>自动检测 GitHub Release，测速选择直连或国内高速镜像，校验 SHA256 后解压并对比差异，仅替换变化的文件</small></div><span class="update-version">${esc(u.currentVersion || state.appInfo.version || '')}${latest && phase !== 'latest' ? ` → ${esc(latest)}` : ''}</span></div>
      <div class="update-status ${phase === 'error' ? 'is-error' : ''}">${esc(updateStatusText(u))}</div>
      ${progressHtml}
      <div class="update-actions">${buttons}</div>
    </div>`;
  }

  function refreshUpdateBlock() {
    const box = $('#update-block');
    if (!box) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = updateBlockHtml();
    const fresh = tmp.firstElementChild;
    if (fresh) { box.replaceWith(fresh); injectIcons(fresh); }
  }

  function refreshUpdatePill() {
    const pill = $('#update-pill');
    if (!pill) return;
    const u = state.update || {};
    const phase = u.phase || 'idle';
    if (phase === 'downloading') {
      pill.textContent = `更新 ${Math.min(99, progressPercent(u.progress))}%`;
      pill.classList.remove('hidden');
    } else if (phase === 'verifying') {
      pill.textContent = '校验更新包';
      pill.classList.remove('hidden');
    } else if (phase === 'ready' && !(u.plan && u.plan.previewOnly)) {
      pill.textContent = '更新已就绪';
      pill.classList.remove('hidden');
    } else if (phase === 'available') {
      pill.textContent = `发现 v${u.latestVersion || '新版本'}`;
      pill.classList.remove('hidden');
    } else if (phase === 'checking' || phase === 'extracting' || phase === 'comparing') {
      pill.textContent = '准备更新';
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }
  }

  function applyUpdateStatus(st) {
    if (!st) return;
    state.update = { ...state.update, ...st };
    refreshUpdatePill();
    refreshUpdateBlock();
    if (state.updateDialogVersion) renderUpdateDialog();
    maybeShowUpdateDialog();
  }

  /* ---------------- 检测到更新弹窗 ---------------- */

  function maybeShowUpdateDialog() {
    const u = state.update || {};
    const latest = String(u.latestVersion || '').trim();
    const phase = u.phase || '';
    if (!latest || !$('#update-dialog-root')) return;
    if (state.updateDialogVersion) return;
    if (state.updateDismissedVersion === latest) return;
    if (!['available', 'downloading', 'verifying', 'extracting', 'comparing', 'ready'].includes(phase)) return;
    if (phase === 'ready' && u.plan && u.plan.previewOnly) return;
    state.updateDialogVersion = latest;
    renderUpdateDialog();
  }

  function closeUpdateDialog(dismiss = false) {
    const u = state.update || {};
    if (dismiss && u.latestVersion) state.updateDismissedVersion = String(u.latestVersion);
    state.updateDialogVersion = '';
    const root = $('#update-dialog-root');
    if (root) {
      root.innerHTML = '';
      delete root.dataset.dialogVersion;
    }
  }

  function renderUpdateDialog() {
    const root = $('#update-dialog-root');
    if (!root) return;
    if (!state.updateDialogVersion) {
      root.innerHTML = '';
      delete root.dataset.dialogVersion;
      return;
    }
    const u = state.update || {};
    const phase = u.phase || 'available';
    const latest = String(u.latestVersion || state.updateDialogVersion || '');
    const current = String(u.currentVersion || state.appInfo.version || '');
    const pct = Math.max(0, Math.min(100, progressPercent(u.progress)));
    const plan = u.plan || null;
    const changed = plan && typeof plan.changed === 'number' ? plan.changed : (plan && Array.isArray(plan.changed) ? plan.changed.length : 0);
    const headTitle = phase === 'available' ? `发现新版本 v${latest}`
      : phase === 'downloading' ? `正在下载新版本 v${latest}`
      : phase === 'verifying' || phase === 'extracting' || phase === 'comparing' ? `正在准备新版本 v${latest}`
      : phase === 'ready' ? `新版本 v${latest} 已准备就绪`
      : phase === 'error' ? `新版本 v${latest} 更新遇到问题`
      : phase === 'applying' ? `正在重启并更新到 v${latest}`
      : `检测到新版本 v${latest}`;
    const kicker = phase === 'available' ? '检测到更新'
      : phase === 'ready' ? '更新已就绪'
      : phase === 'error' ? '更新失败'
      : '新版本可用';
    const notes = decodeUpdateNotes(u.notes).split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 12);
    let stateHtml = '';
    if (phase === 'downloading') {
      stateHtml = `<div class="update-progress update-dialog-progress"><div class="update-progress-bar"><span style="width:${pct}%"></span></div><div class="update-meta">${pct}% · ${esc(fmtSize(u.downloaded || 0))} / ${esc(fmtSize(u.total || 0))}${u.speed ? ` · ${esc(fmtSize(u.speed))}/s` : ''}${u.mirror ? ` · ${esc(u.mirror)}` : ''}</div></div><p class="update-dialog-tip">更新包会在后台继续下载，下载完成后会提示你重启并更新。</p>`;
    } else if (phase === 'verifying' || phase === 'extracting' || phase === 'comparing') {
      stateHtml = `<div class="update-progress update-dialog-progress"><div class="update-progress-bar indeterminate"><span></span></div><div class="update-meta">${esc(updateStatusText(u))}</div></div>`;
    } else if (phase === 'ready') {
      stateHtml = `<div class="update-dialog-ready">${ICON('check')}<div><b>更新包已下载并通过 SHA256 校验</b><span>${plan ? `共 ${esc(String(plan.total || 0))} 个文件，其中 ${esc(String(changed))} 个文件有变化${plan.changedBytes ? `（约 ${esc(fmtSize(plan.changedBytes))}）` : ''}` : '重启后将替换有变化的文件'}${u.mirror ? ` · 线路：${esc(u.mirror)}` : ''}</span></div></div>`;
    } else if (phase === 'error') {
      stateHtml = `<div class="update-error update-dialog-error">${esc(u.error || '更新失败，请稍后重试')}</div>`;
    } else if (phase === 'applying') {
      stateHtml = `<div class="update-dialog-tip">应用即将退出，独立更新进程会完成文件替换并自动启动新版本。</div>`;
    }
    let actions = '';
    if (phase === 'ready' && !(plan && plan.previewOnly)) {
      actions = `<button class="btn ghost" data-action="update-dialog-dismiss">稍后再说</button><button class="btn primary" data-action="update-dialog-apply">${ICON('check')}<span>立即重启更新</span></button>`;
    } else if (phase === 'available' || phase === 'error') {
      actions = `<button class="btn ghost" data-action="update-dialog-dismiss">稍后再说</button><button class="btn primary" data-action="update-dialog-download">${ICON('download')}<span>${phase === 'error' ? '重试下载' : '立即下载更新'}</span></button>`;
    } else if (phase === 'applying') {
      actions = `<button class="btn ghost" disabled>正在应用更新…</button>`;
    } else {
      actions = `<button class="btn ghost" data-action="update-dialog-settings">${ICON('refresh')}<span>查看更新设置</span></button><button class="btn ghost" data-action="update-dialog-dismiss">${phase === 'ready' ? '稍后再说' : '后台继续，先关闭'}</button>`;
    }

    // 弹窗只在首次出现时创建一次；下载进度等状态更新只改对应文本和进度条，避免整窗重建导致闪烁
    let dialog = root.querySelector('.update-dialog');
    if (!dialog || root.dataset.dialogVersion !== String(state.updateDialogVersion)) {
      root.dataset.dialogVersion = String(state.updateDialogVersion);
      root.innerHTML = `<div class="update-dialog-mask"></div>
        <div class="update-dialog" role="dialog" aria-modal="true">
          <div class="update-dialog-head">
            <div><span class="update-dialog-kicker"></span><h2></h2><p class="update-dialog-version"></p></div>
            <button class="icon-btn" data-action="update-dialog-dismiss" title="稍后再说">${ICON('close')}</button>
          </div>
          <div class="update-dialog-body"><div class="update-dialog-state"></div><div class="update-dialog-notes"></div></div>
          <div class="update-dialog-foot"></div>
        </div>`;
      injectIcons(root);
      dialog = root.querySelector('.update-dialog');
    }
    if (!dialog) return;
    dialog.setAttribute('aria-label', headTitle);
    const kickerEl = root.querySelector('.update-dialog-kicker');
    if (kickerEl) kickerEl.textContent = kicker;
    const titleEl = root.querySelector('.update-dialog-head h2');
    if (titleEl) titleEl.textContent = headTitle;
    const verEl = root.querySelector('.update-dialog-version');
    const verSig = `${current}|${latest}|${u.publishedAt || ''}`;
    if (verEl && verEl.dataset.sig !== verSig) {
      verEl.dataset.sig = verSig;
      verEl.innerHTML = `<span>当前版本 v${esc(current)}</span><i>→</i><b>v${esc(latest)}</b>${u.publishedAt ? `<span class="muted"> · ${esc(fmtSiteTime(u.publishedAt))}</span>` : ''}`;
    }
    const notesEl = root.querySelector('.update-dialog-notes');
    const notesSig = notes.join('\n');
    if (notesEl && notesEl.dataset.sig !== notesSig) {
      notesEl.dataset.sig = notesSig;
      notesEl.style.display = notes.length ? '' : 'none';
      notesEl.innerHTML = notes.length ? `<h4>更新内容</h4>${notes.map((line) => `<p>${esc(line)}</p>`).join('')}` : '';
    }
    const stateEl = root.querySelector('.update-dialog-state');
    const stateSig = [
      phase,
      phase === 'error' ? (u.error || '') : '',
      phase === 'ready' ? `${plan ? `${plan.total || 0}:${changed}:${plan.changedBytes || 0}:${plan.previewOnly ? 1 : 0}` : 'none'}:${u.mirror || ''}` : '',
      phase === 'verifying' || phase === 'extracting' || phase === 'comparing' ? updateStatusText(u) : '',
    ].join('|');
    if (stateEl) {
      if (stateEl.dataset.sig !== stateSig) {
        stateEl.dataset.sig = stateSig;
        stateEl.style.display = stateHtml ? '' : 'none';
        stateEl.innerHTML = stateHtml;
        injectIcons(stateEl);
      }
      if (phase === 'downloading') {
        const bar = stateEl.querySelector('.update-dialog-progress .update-progress-bar span');
        if (bar) bar.style.width = `${pct}%`;
        const meta = stateEl.querySelector('.update-dialog-progress .update-meta');
        if (meta) meta.textContent = `${pct}% · ${fmtSize(u.downloaded || 0)} / ${fmtSize(u.total || 0)}${u.speed ? ` · ${fmtSize(u.speed)}/s` : ''}${u.mirror ? ` · ${u.mirror}` : ''}`;
      }
    }
    const footEl = root.querySelector('.update-dialog-foot');
    if (footEl && footEl.dataset.sig !== actions) {
      footEl.dataset.sig = actions;
      footEl.innerHTML = actions;
      injectIcons(footEl);
    }
  }

  const SETTINGS_SECTIONS = [
    { key: 'playback', label: '播放设置', desc: '清晰度、倍速与自动连播', icon: 'play' },
    { key: 'appearance', label: '外观界面', desc: '主题与界面风格', icon: 'spark' },
    { key: 'danmaku', label: '弹幕设置', desc: '开关、字号、密度与透明度', icon: 'comment' },
    { key: 'storage', label: '下载与存储', desc: 'ffmpeg 与本地数据目录', icon: 'download' },
    { key: 'startup', label: '启动与后台', desc: '关闭行为与启动预取', icon: 'shorts' },
    { key: 'update', label: '更新与修复', desc: '自动更新、镜像与启动修复', icon: 'refresh' },
    { key: 'feedback', label: '帮助与反馈', desc: '错误诊断、问题反馈与通知', icon: 'comment' },
    { key: 'about', label: '关于软件', desc: '版本信息与使用说明', icon: 'info' },
  ];

  function openSettings(section) {
    state.settingsDraft = { ...state.settings };
    if (section && SETTINGS_SECTIONS.some((x) => x.key === section)) state.settingsSection = section;
    if (state.page === 'settings') {
      renderSettings();
    } else {
      navigateRoot('settings');
    }
    if (state.settingsSection === 'feedback' && window.hongguo.site) {
      setTimeout(() => loadSiteFeedback(true), 0);
    }
  }

  function collectSettingsForm() {
    const d = { ...(state.settingsDraft || state.settings) };
    const val = (id) => { const el = $(id); return el ? el.value : undefined; };
    const chk = (id) => { const el = $(id); return el ? !!el.checked : undefined; };
    if ($('#set-definition')) d.definition = val('#set-definition');
    if ($('#set-theme')) d.theme = val('#set-theme');
    if ($('#set-rate')) d.playbackRate = Math.min(3, Math.max(0.5, Number(val('#set-rate')) || 1));
    if ($('#set-autonext')) d.autoNext = chk('#set-autonext');
    if ($('#set-preload')) d.preloadNext = chk('#set-preload');
    if ($('#set-danmaku')) d.danmaku = chk('#set-danmaku');
    if ($('#set-danmaku-size')) d.danmakuSize = val('#set-danmaku-size');
    if ($('#set-danmaku-density')) d.danmakuDensity = val('#set-danmaku-density');
    if ($('#set-danmaku-opacity')) d.danmakuOpacity = Math.max(0.3, Math.min(1, Number(val('#set-danmaku-opacity')) / 100));
    if ($('#set-ffmpeg')) d.ffmpegPath = String(val('#set-ffmpeg') || '').trim();
    if ($('#set-close-action')) d.closeAction = val('#set-close-action') === 'exit' ? 'exit' : 'tray';
    if ($('#set-autoupdate')) d.autoUpdate = chk('#set-autoupdate');
    if ($('#set-autodownload')) d.autoDownloadUpdate = chk('#set-autodownload');
    if ($('#set-update-channel')) d.updateChannel = val('#set-update-channel') || 'auto';
    if ($('#set-skip-intro')) d.skipIntroSec = Math.max(0, Math.min(180, Math.round(Number(val('#set-skip-intro')) || 0)));
    if ($('#set-skip-outro')) d.skipOutroSec = Math.max(0, Math.min(180, Math.round(Number(val('#set-skip-outro')) || 0)));
    if ($('#set-per-series')) d.perSeriesMemory = chk('#set-per-series');
    if ($('#set-media-keys')) d.mediaKeys = chk('#set-media-keys');
    if ($('#set-download-limit')) d.downloadLimitKB = Math.max(0, Math.min(102400, Math.round(Number(val('#set-download-limit')) || 0)));
    state.settingsDraft = d;
    return d;
  }

  async function saveSettingsPage() {
    const patch = collectSettingsForm();
    try {
      state.settings = await window.hongguo.settings.set(patch);
      state.settingsDraft = { ...state.settings };
      state.themePreview = null;
      applyTheme();
      if (state.danmakuLayer && state.danmakuLayer.setConfig) {
        state.danmakuLayer.setConfig({ size: state.settings.danmakuSize, density: state.settings.danmakuDensity, opacity: state.settings.danmakuOpacity });
      }
      if (state.player) applyPlayerPrefs(state.player);
      syncMediaKeys(state.page === 'player' && !!state.player);
      if (window.hongguo.update && window.hongguo.update.status) {
        window.hongguo.update.status().then((st) => applyUpdateStatus(st)).catch(() => {});
      }
      showToast('设置已保存', 'success');
    } catch (e) {
      showToast('保存失败: ' + ((e && e.message) || '请稍后重试'), 'error');
    }
  }

  function settingsPlaybackHtml(s) {
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>播放与清晰度</h3><p>控制默认清晰度、播放倍速和连续观看体验</p></div>
      <div class="form-row"><div class="form-label"><span>默认清晰度</span><small>播放与下载时优先使用的档位</small></div>
        <select class="form-select" id="set-definition">
          <option value="720p" ${s.definition === '720p' ? 'selected' : ''}>720p 高清</option>
          <option value="480p" ${s.definition === '480p' ? 'selected' : ''}>480p 标清</option>
          <option value="360p" ${s.definition === '360p' ? 'selected' : ''}>360p 流畅</option>
        </select></div>
      <div class="form-row"><div class="form-label"><span>默认播放倍速</span><small>进入播放器时使用，可在播放页 0.5x 到 3.0x 无级调节</small></div>
        <select class="form-select" id="set-rate">${(() => {
          const cur = Math.min(3, Math.max(0.5, Number(s.playbackRate) || 1));
          const presets = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
          const opts = presets.includes(cur) ? presets : [...presets, cur].sort((a, b) => a - b);
          return opts.map((r) => `<option value="${r}" ${Math.abs(cur - r) < 0.005 ? 'selected' : ''}>${r.toFixed(2)}x</option>`).join('');
        })()}</select></div>
      <div class="form-row"><div class="form-label"><span>自动连播下一集</span><small>本集结束后自动播放下一集</small></div>
        <label class="switch"><input type="checkbox" id="set-autonext" ${s.autoNext ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>预加载下一集</span><small>播放当前集时后台预取并解密下一集，切集更跟手</small></div>
        <label class="switch"><input type="checkbox" id="set-preload" ${s.preloadNext !== false ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>跳过片头</span><small>从每集开头播放时自动跳到该秒数，0 为不跳过；播放页倍速面板里可按剧单独设置</small></div>
        <div class="num-unit"><input class="form-input num-input" id="set-skip-intro" type="number" min="0" max="180" step="1" inputmode="numeric" value="${Math.max(0, Math.min(180, Math.round(Number(s.skipIntroSec) || 0)))}" /><span>秒</span></div></div>
      <div class="form-row"><div class="form-label"><span>跳过片尾</span><small>剩最后几秒时直接播下一集（自动连播开启且下一集可播时生效），0 为不跳过</small></div>
        <div class="num-unit"><input class="form-input num-input" id="set-skip-outro" type="number" min="0" max="180" step="1" inputmode="numeric" value="${Math.max(0, Math.min(180, Math.round(Number(s.skipOutroSec) || 0)))}" /><span>秒</span></div></div>
      <div class="form-row"><div class="form-label"><span>按剧记忆倍速与音量</span><small>每部剧单独记住上次的倍速、音量和片头片尾跳过设置，不串到别的剧</small></div>
        <label class="switch"><input type="checkbox" id="set-per-series" ${s.perSeriesMemory !== false ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>媒体键控制播放</span><small>播放时键盘或耳机上的播放/暂停、上一曲、下一曲控制当前剧集；离开播放器即释放</small></div>
        <label class="switch"><input type="checkbox" id="set-media-keys" ${s.mediaKeys !== false ? 'checked' : ''} /><span class="switch-track"></span></label></div>
    </div>
    <div class="settings-info-card"><strong>独立视频工作线程</strong><p>取流、下载与解密运行在独立 utilityProcess 工作线程中，启动阶段即并行预取首条推荐与首集视频，不阻塞界面主线程。</p></div>`;
  }

  function settingsAppearanceHtml(s) {
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>界面主题</h3><p>选择适合你的观看氛围，切换后立即生效</p></div>
      <div class="form-row"><div class="form-label"><span>界面主题</span><small>暖白为浅色主题，内容卡片强调卡片层次，跟随系统会自动适配深色模式</small></div>
        <select class="form-select" id="set-theme">
          <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>沉浸暗场</option>
          <option value="warm" ${s.theme === 'warm' ? 'selected' : ''}>暖白精修</option>
          <option value="card" ${s.theme === 'card' ? 'selected' : ''}>内容卡片</option>
          <option value="system" ${s.theme === 'system' ? 'selected' : ''}>跟随系统</option>
        </select></div>
    </div>
    <div class="settings-info-card"><strong>界面布局</strong><p>左侧导航可快速切换沉浸刷剧、首页推荐、App 发现、搜索、热播榜、分类、观看记录、我的片单、下载管理和我的主页；标题栏支持全局搜索与消息铃铛。</p></div>`;
  }

  function settingsDanmakuHtml(s) {
    const pct = Math.round((Number(s.danmakuOpacity) || 0.92) * 100);
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>弹幕显示</h3><p>控制弹幕开关、字号、同屏密度和整体透明度</p></div>
      <div class="form-row"><div class="form-label"><span>默认开启弹幕</span><small>播放页可在控制栏单独切换</small></div>
        <label class="switch"><input type="checkbox" id="set-danmaku" ${s.danmaku ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>弹幕字号</span><small>调整弹幕显示大小</small></div>
        <select class="form-select" id="set-danmaku-size">
          <option value="sm" ${s.danmakuSize === 'sm' ? 'selected' : ''}>小</option>
          <option value="md" ${!s.danmakuSize || s.danmakuSize === 'md' ? 'selected' : ''}>标准</option>
          <option value="lg" ${s.danmakuSize === 'lg' ? 'selected' : ''}>大</option>
        </select></div>
      <div class="form-row"><div class="form-label"><span>弹幕密度</span><small>少 / 标准 / 多，决定同屏显示数量</small></div>
        <select class="form-select" id="set-danmaku-density">
          <option value="few" ${s.danmakuDensity === 'few' ? 'selected' : ''}>少</option>
          <option value="normal" ${!s.danmakuDensity || s.danmakuDensity === 'normal' ? 'selected' : ''}>标准</option>
          <option value="many" ${s.danmakuDensity === 'many' ? 'selected' : ''}>多</option>
        </select></div>
      <div class="form-row"><div class="form-label"><span>弹幕透明度</span><small id="set-danmaku-opacity-val">${pct}%</small></div>
        <input class="form-range" id="set-danmaku-opacity" type="range" min="30" max="100" step="5" value="${pct}" /></div>
    </div>`;
  }

  function storageUsageHtml() {
    const u = state.storageUsage;
    if (!u) return '<div class="storage-usage-empty">正在统计各目录占用…</div>';
    const rows = (u.items || []).map((it) => `<div class="storage-row">
        <div class="storage-row-main"><b>${esc(it.label)}</b><small>${esc(it.desc || '')}</small></div>
        <div class="storage-row-size">${it.bytes > 0 ? esc(fmtSize(it.bytes)) : '空'}</div>
        ${it.cleanable && it.bytes > 0 ? `<button class="btn small ghost" type="button" data-action="storage-clean" data-target="${esc(it.key)}">${ICON('trash')}<span>清理</span></button>` : '<span class="storage-row-keep">保留</span>'}
      </div>`).join('');
    return `${rows}<div class="storage-total">合计占用 <b>${esc(fmtSize(u.total || 0))}</b>${u.activeDownloads ? ` · ${u.activeDownloads} 个下载任务进行中` : ''}</div>`;
  }

  async function refreshStorageUsage() {
    if (!window.hongguo.storage || !window.hongguo.storage.usage) return;
    let u = null;
    try {
      u = await window.hongguo.storage.usage();
    } catch (_) {}
    if (u) state.storageUsage = u;
    const box = $('#storage-usage-box');
    if (box) {
      box.innerHTML = storageUsageHtml();
      injectIcons(box);
    }
    const total = $('#storage-usage-total');
    if (total && state.storageUsage) total.textContent = `合计 ${fmtSize(state.storageUsage.total || 0)}`;
  }

  function settingsStorageHtml(s) {
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>下载与本地存储</h3><p>所有数据保存在便携数据目录内，不会写入系统盘用户目录</p></div>
      <div class="form-row column"><div class="form-label"><span>ffmpeg 路径（可选）</span><small>下载合成时使用；留空会自动检测系统 ffmpeg，找不到则首次自动下载</small></div>
        <input class="form-input" id="set-ffmpeg" type="text" placeholder="例如 D:\\tools\\ffmpeg\\bin\\ffmpeg.exe" value="${esc(s.ffmpegPath || '')}" /></div>
      <div class="form-row"><div class="form-label"><span>下载限速</span><small>每个下载任务的最大速度，0 表示不限速（单位 KB/s，例如 500 约等于 0.5 MB/s）</small></div>
        <div class="num-unit"><input class="form-input num-input" id="set-download-limit" type="number" min="0" max="102400" step="50" inputmode="numeric" value="${Math.max(0, Math.round(Number(s.downloadLimitKB) || 0))}" /><span>KB/s</span></div></div>
      <div class="form-row"><div class="form-label"><span>数据目录</span><small>设置、观看记录、下载文件与缓存均保存在这里</small></div>
        <div class="path-box"><code>${esc(state.appInfo.dataDir || '')}</code><button class="btn small ghost" data-action="open-datadir">${ICON('folder')}<span>打开目录</span></button></div></div>
      <div class="form-row column"><div class="form-label"><span>本地存储占用</span><small>统计各目录占用，可清理临时、缓存与断点文件；已下载的视频需手动删除</small></div>
        <div class="storage-usage-block">
          <div class="storage-usage-head"><span id="storage-usage-total">${state.storageUsage ? `合计 ${esc(fmtSize(state.storageUsage.total || 0))}` : '正在统计…'}</span><button class="btn small ghost" type="button" data-action="storage-refresh">${ICON('refresh')}<span>重新统计</span></button></div>
          <div id="storage-usage-box">${storageUsageHtml()}</div>
        </div></div>
    </div>
    <div class="settings-info-card"><strong>更新临时目录策略</strong><p>更新包下载、校验和解压全部发生在程序自身目录下的 <code>.hg-update-tmp</code>，更新完成后由应用脚本自动清理，不在系统临时目录或数据目录残留压缩包与中间文件。</p></div>
    <div class="settings-card">
      <div class="settings-card-head"><h3>数据备份与恢复</h3><p>把片单（含分组与备注）、观看记录、点赞、关注、观看统计和偏好设置导出为一个 JSON 文件，换电脑或重装前先备份一份</p></div>
      <div class="form-row"><div class="form-label"><span>导出备份</span><small>自选保存位置，默认放在数据目录（不写系统盘）</small></div>
        <button class="btn ghost small" type="button" data-action="data-backup-export">${ICON('arrowup')}<span>导出 JSON</span></button></div>
      <div class="form-row"><div class="form-label"><span>导入备份（合并）</span><small>保留现有数据，相同条目以备份为准，其余不删</small></div>
        <button class="btn ghost small" type="button" data-action="data-backup-import" data-mode="merge">${ICON('arrowdown')}<span>导入并合并</span></button></div>
      <div class="form-row"><div class="form-label"><span>导入备份（覆盖）</span><small>用备份内容替换当前片单、记录、统计与偏好设置</small></div>
        <button class="btn ghost small" type="button" data-action="data-backup-import" data-mode="replace">${ICON('refresh')}<span>覆盖导入</span></button></div>
    </div>`;
  }

  function settingsStartupHtml(s) {
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>启动与后台驻留</h3><p>决定关闭主窗口后的行为，以及启动阶段的后台预热方式</p></div>
      <div class="form-row"><div class="form-label"><span>关闭主窗口时</span><small>常驻托盘会继续保留后台播放与预加载，右键托盘图标或托盘菜单可彻底退出</small></div>
        <select class="form-select" id="set-close-action">
          <option value="tray" ${s.closeAction !== 'exit' ? 'selected' : ''}>最小化到系统托盘，常驻后台</option>
          <option value="exit" ${s.closeAction === 'exit' ? 'selected' : ''}>直接退出程序</option>
        </select></div>
    </div>
    <div class="settings-info-card"><strong>多线程启动预取</strong><p>应用启动时主进程立即预取推荐流，独立视频工作线程同步注册播放设备并准备首集取流；界面渲染与视频数据拉取并行进行，不等主线程串行执行。</p></div>`;
  }

  function settingsUpdateHtml(s) {
    const channels = Array.isArray((state.update || {}).channels) && (state.update || {}).channels.length
      ? state.update.channels
      : UPDATE_CHANNEL_FALLBACK;
    const curChannel = String(s.updateChannel || (state.update && state.update.channel) || 'auto');
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>更新与下载线路</h3><p>检测 GitHub Release 与官网更新接口，校验 SHA256 后仅替换变化的文件；更新包使用 2 到 6 个并发连接分段下载</p></div>
      <div class="form-row"><div class="form-label"><span>自动检查更新</span><small>启动后自动检测最新版本（GitHub API 不可用时自动尝试镜像、官网接口与 update.json）</small></div>
        <label class="switch"><input type="checkbox" id="set-autoupdate" ${s.autoUpdate !== false ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>自动下载并准备更新</span><small>检测到新版本后自动下载、校验解压并对比差异；准备完成后由你确认重启更新，避免播放中强制退出</small></div>
        <label class="switch"><input type="checkbox" id="set-autodownload" ${s.autoDownloadUpdate !== false ? 'checked' : ''} /><span class="switch-track"></span></label></div>
      <div class="form-row"><div class="form-label"><span>下载线路</span><small>自动测速会同时测试官网通道、GitHub 直连与全部国内镜像；也可以手动固定某一条，手动线路失败时会明确报错，不会偷偷切换</small></div>
        <select class="form-select" id="set-update-channel">
          ${channels.map((c) => `<option value="${esc(c.id)}" ${curChannel === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select></div>
      ${curChannel !== 'auto' ? `<div class="settings-info-card"><strong>当前为手动线路</strong><p>${esc(((channels.find((c) => c.id === curChannel) || {}).desc) || '下载时将固定使用所选线路。')}；保存后立即生效，下次下载更新包时应用。</p></div>` : ''}
    </div>
    <div class="settings-card settings-update-card">${updateBlockHtml()}</div>
    <div class="settings-card">
      <div class="settings-card-head"><h3>启动失败修复</h3><p>如果客户端无法正常启动或关键文件损坏，可从官网服务器拉取最新修复包并自动替换重启</p></div>
      <div class="form-row"><div class="form-label"><span>从服务器获取修复包</span><small>接口：hg.miyuku.dpdns.org/api.php?action=update，下载后在程序目录临时解压并自动清理</small></div>
        <button class="btn ghost small" data-action="site-repair">${ICON('refresh')}<span>拉取修复包</span></button></div>
    </div>`;
  }

  const FEEDBACK_TYPE_LABEL: Record<string, string> = { bug: '问题反馈', suggestion: '功能建议', other: '其他' };
  const FEEDBACK_STATUS_LABEL: Record<string, string> = { open: '待处理', processing: '处理中', resolved: '已解决' };

  function feedbackRowsHtml(st: any) {
    const fbList = Array.isArray(st && st.feedbacks) ? st.feedbacks : [];
    const rows = fbList.map((f: any) => `<div class="fb-history-item" role="button" tabindex="0" data-action="feedback-open" data-id="${esc(String(f.id))}" aria-label="查看反馈详情：${esc(f.title || '反馈 #' + f.id)}">
        <div class="fb-history-head"><span class="pill ${esc(f.status || 'open')}">${FEEDBACK_STATUS_LABEL[f.status] || '待处理'}</span><strong>${esc(f.title || '反馈 #' + f.id)}</strong><small>${esc((f.created_at || '').replace('T', ' ').slice(0, 16))}</small></div>
        <div class="fb-history-body">${esc(f.content || '')}</div>
        ${f.reply ? `<div class="fb-history-reply"><span>反馈回复</span><p>${esc(f.reply)}</p></div>` : ''}
        <div class="fb-history-more">点击查看完整反馈与回复详情</div>
      </div>`).join('');
    return `${st && st.error ? `<div class="settings-error">${esc(st.error)}</div>` : ''}${rows || '<div class="settings-empty">还没有提交过反馈。遇到问题或有新想法，欢迎随时告诉我们。</div>'}`;
  }

  function settingsFeedbackHtml() {
    const tab = state.settingsFeedbackTab === 'diagnostics' ? 'diagnostics' : 'feedback';
    return `<div class="fb-subtabs">
        <button class="fb-subtab ${tab === 'feedback' ? 'active' : ''}" data-action="feedback-tab" data-tab="feedback">${ICON('comment')}<span>问题反馈</span></button>
        <button class="fb-subtab ${tab === 'diagnostics' ? 'active' : ''}" data-action="feedback-tab" data-tab="diagnostics">${ICON('info')}<span>错误诊断</span></button>
      </div>` + (tab === 'diagnostics' ? settingsDiagnosticsHtml() : settingsFeedbackFormHtml());
  }

  function settingsFeedbackFormHtml() {
    const st = state.site || {};
    const unread = Number(st.unread) || 0;
    return `<div class="settings-card">
      <div class="settings-card-head"><h3>问题反馈与建议</h3><p>一键反馈使用中遇到的问题或功能建议。客户端默认采集系统、CPU、内存、屏幕、显卡概要与运行占用用于诊断，回复会通过通知铃铛送达</p></div>
      <div class="fb-form-grid">
        <div class="field-block"><label>反馈类型</label><select class="form-select" id="fb-type"><option value="suggestion">功能建议</option><option value="bug">问题反馈</option><option value="other">其他</option></select></div>
        <div class="field-block"><label>联系方式（可选）</label><input class="form-input" id="fb-contact" type="text" placeholder="QQ / 微信 / 邮箱，方便进一步沟通" /></div>
        <div class="field-block full"><label>标题（可选）</label><input class="form-input" id="fb-title" type="text" maxlength="80" placeholder="一句话概括问题或建议" /></div>
        <div class="field-block full"><label>详细描述</label><textarea class="form-input fb-textarea" id="fb-content" maxlength="2000" placeholder="请描述问题出现的步骤、现象或你希望新增的功能…"></textarea></div>
      </div>
      <div class="fb-diag-options">
        <label class="fb-diag-option"><input type="checkbox" id="fb-send-full-device" /><span class="fb-diag-text"><strong>附带完整设备信息</strong><small>显卡明细、显示器参数、磁盘空间、网卡与进程占用等完整快照</small></span></label>
        <label class="fb-diag-option"><input type="checkbox" id="fb-send-logs" /><span class="fb-diag-text"><strong>附带最近 10 分钟日志</strong><small>data/app.log 与更新日志中最近 10 分钟的记录，便于定位报错</small></span></label>
      </div>
      <div class="fb-form-foot"><div class="fb-device-line">设备 ID：<code>${esc(st.deviceId || '正在注册…')}</code> · 客户端 v${esc(state.appInfo.version || '')} · 默认已采集设备与运行时诊断数据</div><button class="btn primary" data-action="feedback-submit">${ICON('check')}<span>提交反馈</span></button></div>
    </div>
    <div class="settings-card">
      <div class="settings-card-head settings-card-head-row"><div><h3>我的反馈记录</h3><p>查看处理状态与反馈回复，点击任意一条查看完整详情</p></div><div class="settings-inline-actions"><button class="btn ghost small" data-action="site-refresh">${ICON('refresh')}<span>刷新</span></button><button class="btn ghost small" data-action="open-notifications">${ICON('comment')}<span>通知中心<span id="fb-notif-count">${unread ? ` (${unread})` : ''}</span></span></button></div></div>
      <div id="fb-feedback-region">${feedbackRowsHtml(st)}</div>
    </div>`;
  }

  function settingsDiagnosticsHtml() {
    const st = state.site || {};
    const u = state.update || {};
    const ag = state.agreement || {};
    const deviceId = st.deviceId || '正在注册…';
    const version = state.appInfo.version || '未知';
    const dataDir = state.appInfo.dataDir || '未知';
    const phaseText = u.phase === 'checking' ? '正在检查更新' : u.phase === 'available' ? `发现新版本 v${u.latestVersion || ''}` : u.phase === 'downloading' ? `正在下载更新 ${progressPercent(u.progress)}%` : u.phase === 'ready' ? `v${u.latestVersion || ''} 已准备就绪` : u.phase === 'latest' ? `已是最新版本${u.latestVersion ? ' v' + u.latestVersion : ''}` : u.phase === 'error' ? `更新检查失败：${u.error || '未知错误'}` : '尚未检查更新';
    const agreementText = ag.version ? `v${ag.version}（${ag.accepted ? '已同意' : '待重新同意'}）` : '尚未获取';
    const issues = [
      {
        tag: '播放',
        title: '播放一直加载，或提示“上游本次没有返回片源（空响应）”',
        symptom: '画面停在加载圈，或黑屏提示上游本次没有返回片源（空响应）。',
        steps: ['先等 3 到 5 秒，部分片源需要重新换线路取流。', '返回上一页重新进入，或切到下一集再切回来，触发重新取流。', '换一部剧试播，判断是单部剧还是整体网络问题。', '到 设置 → 更新与修复 检查并更新到最新版本。', '多部剧持续超过 10 分钟仍失败：到本页点“带日志去反馈”，写明剧名、集数和出现时间。'],
      },
      {
        tag: '画面',
        title: '有声音没画面、黑屏或花屏',
        symptom: '进度条在走、有声音，但画面全黑、卡住或出现色块。',
        steps: ['在播放器右下角把清晰度切到 720P 或 480P 再试。', '退出全屏重新进入播放页；仍异常就完全退出客户端后重开。', '关闭录屏、游戏加加等占用显卡的程序；更新显卡驱动。', '到本页点“带日志去反馈”，并勾选“附带完整设备信息”和“附带最近 10 分钟日志”。'],
      },
      {
        tag: '更新',
        title: '自动更新失败、下载卡住，或重启后版本没变',
        symptom: '更新进度停在某个百分比；提示重启更新后版本号仍是旧的；提示“上次重启更新未完成”。',
        steps: ['进入 设置 → 更新与修复，查看当前状态和错误原因。', '把更新线路切换为“官网更新通道（不跳 GitHub）”或“GitHub 直连”后重试。', '确认安装盘剩余空间不少于 500MB，关闭占用文件的程序后再更新。', '若提示上次更新未完成：打开数据目录查看 update-apply.log 的最后几行。', '仍失败：下载完整安装包解压覆盖到安装目录，保留 data 目录；再到本页带日志反馈。'],
      },
      {
        tag: '登录',
        title: '登录失败、验证码收不到或扫码没反应',
        symptom: '点击获取验证码提示失败，或二维码一直不刷新、扫码后没有登录成功。',
        steps: ['确认系统日期和时间准确，时间偏差会导致接口签名失败。', '切换网络（关闭或更换代理）后重新打开登录弹窗。', '验证码和 App 扫码两种方式交替尝试；取消后重新发起登录。', '反馈时只写失败提示、发生时间和运营商，不要发送验证码、密码或完整手机号。'],
      },
      {
        tag: '加载',
        title: '首页、搜索或详情页加载失败',
        symptom: '页面空白、提示网络异常，或一直显示加载中。',
        steps: ['检查本机网络；如果开了代理或 VPN，先关闭再重试。', '等待 1 到 2 分钟后点刷新，或先切到热播榜/分类浏览。', '搜索失败时缩短关键词，不要输入整句或特殊符号。', '反馈时写明页面名称和屏幕上的完整错误文案。'],
      },
      {
        tag: '同步',
        title: '观看历史、收藏或点赞没有同步',
        symptom: '本机记录与账号里的记录不一致，换设备看不到最新进度。',
        steps: ['到 我的主页 确认账号已登录且登录态没有过期。', '检查“云端进度同步”开关是否开启。', '点击“补传本机历史”，把最近记录上传到账号。', '退出账号后重新登录；反馈时说明是哪一项不同步、发生在什么时间。'],
      },
      {
        tag: '下载',
        title: '下载失败或找不到下载文件',
        symptom: '下载任务显示失败，或下载完成后找不到文件。',
        steps: ['到 设置 → 下载与存储 检查 ffmpeg 路径和下载目录。', '确认数据目录所在磁盘有足够空间。', '在 下载管理 删除失败任务后重新下载。', '点击下载管理里的“打开文件夹”查看文件；反馈时写明剧名与集数。'],
      },
      {
        tag: '启动',
        title: '客户端打不开、闪退或界面空白',
        symptom: '双击图标没反应、启动后立刻退出，或窗口一片空白。',
        steps: ['重启电脑后再试；检查任务管理器里是否残留旧进程。', '确认数据目录可写、没有被安全软件拦截。', '保留 data 目录，下载完整安装包重新解压覆盖安装目录。', '仍无法启动：不要删除 data 目录，把 data/app.log 最后一段和 update-apply.log 一起反馈。'],
      },
      {
        tag: '提示',
        title: '检测到更新的弹窗怎么处理',
        symptom: '客户端启动或检查更新时弹出“发现新版本”。',
        steps: ['弹窗会显示当前版本、新版本号和更新说明。', '点“立即下载更新”开始下载；已开启自动下载时会自动在后台准备。', '不想马上更新点“稍后再说”，本次运行期间不再重复弹出，可随时到 设置 → 更新与修复 更新。', '下载完成后在弹窗或更新设置里点“重启并更新”。'],
      },
      {
        tag: '协议',
        title: '用户协议弹窗为什么又出现了',
        symptom: '启动客户端时再次弹出用户协议，或每次启动都出现同一个版本。',
        steps: ['用户协议由云端下发，管理员发布新版本后，客户端在启动或每 10 分钟检查时会重新弹出，需要重新勾选同意，这是正常机制。', '同意记录保存在数据目录的 agreement-state.json，请不要删除或清理它。', '想再次查看当前协议：到 设置 → 关于软件 → 查看完整协议。', '如果版本号没有变化却每次都弹，检查数据目录是否只读或被清理软件还原。'],
      },
    ];
    return `<div class="settings-card diag-hero">
      <div class="diag-hero-head"><div><h3>错误诊断</h3><p>遇到问题先按下面的顺序自查；大多数播放、登录和更新问题可以在 1 分钟内定位或解决。</p></div><span class="diag-badge">${ICON('info')}<span>诊断指南</span></span></div>
      <div class="diag-summary">
        <div><small>设备 ID</small><code>${esc(deviceId)}</code></div>
        <div><small>客户端版本</small><span>v${esc(version)}</span></div>
        <div><small>更新状态</small><span>${esc(phaseText)}</span></div>
        <div><small>用户协议</small><span>${esc(agreementText)}</span></div>
        <div class="full"><small>数据目录</small><code>${esc(dataDir)}</code></div>
      </div>
      <div class="diag-actions"><button class="btn primary" data-action="diagnostics-to-feedback">${ICON('comment')}<span>带日志去反馈</span></button><button class="btn ghost" data-action="diagnostics-copy">${ICON('check')}<span>复制诊断摘要</span></button><button class="btn ghost" data-action="open-datadir">${ICON('folder')}<span>打开数据目录</span></button></div>
    </div>
    <div class="settings-card diag-card">
      <div class="settings-card-head"><h3>先做这三步</h3><p>排查任何问题前，先确认基础环境是否正常</p></div>
      <div class="diag-quick">
        <div><b>1. 检查网络</b><span>确认能正常打开官网 <code>hg.miyuku.dpdns.org</code>，必要时关闭代理或 VPN。</span></div>
        <div><b>2. 检查更新</b><span>到 设置 → 更新与修复 查看版本状态，旧版本的问题通常已在新版本修复。</span></div>
        <div><b>3. 重启客户端</b><span>完全退出后重新打开，释放可能卡住的播放、下载或更新任务。</span></div>
      </div>
    </div>
    <div class="settings-card diag-card">
      <div class="settings-card-head"><h3>出现了哪些问题，该怎么办</h3><p>按现象找到对应条目，照着步骤逐项处理</p></div>
      <div class="diag-issues">${issues.map((it, i) => `<div class="diag-issue">
        <div class="diag-issue-head"><span class="diag-tag">${esc(it.tag)}</span><strong>${i + 1}. ${esc(it.title)}</strong></div>
        <div class="diag-symptom"><b>现象：</b>${esc(it.symptom)}</div>
        <ol class="diag-steps">${it.steps.map((st) => `<li>${esc(st)}</li>`).join('')}</ol>
      </div>`).join('')}</div>
    </div>
    <div class="settings-card diag-card">
      <div class="settings-card-head"><h3>怎么反馈最有效</h3><p>信息越完整，问题定位越快；只提交必要信息即可</p></div>
      <ol class="diag-steps diag-feedback-steps">
        <li><b>复现一次并记下时间：</b>写清楚是几点出现的，是第一次打开就失败，还是播放几分钟后失败。</li>
        <li><b>写清位置和操作步骤：</b>例如“从观看记录进入《剧名》第 12 集，播放 20 秒后提示空响应”，比只写“看不了”更容易定位。</li>
        <li><b>贴上页面上的完整提示：</b>直接复制错误文案；如果是登录问题，只写失败提示，不要发验证码、密码或完整手机号。</li>
        <li><b>勾选诊断附件：</b>在本页点“带日志去反馈”会自动切到问题反馈并勾选“附带最近 10 分钟日志”；如果涉及黑屏、花屏、闪退或更新失败，再手动勾选“附带完整设备信息”。</li>
        <li><b>留在本机等回复：</b>反馈提交后工单会生成，处理进展和回复通过通知中心铃铛推送；也可以在“我的反馈记录”里查看状态。</li>
      </ol>
      <div class="diag-note">默认采集的设备与运行时数据仅用于诊断：包含系统与硬件参数、显卡概要、显示器、磁盘、网卡、电源状态和进程占用。完整设备信息与最近 10 分钟日志只有你在反馈表单中勾选后才会随反馈一起提交。</div>
    </div>
    <div class="settings-card diag-card">
      <div class="settings-card-head"><h3>反馈之后去哪里看回复</h3><p>不需要一直守着反馈页</p></div>
      <div class="diag-quick diag-quick-2">
        <div><b>通知中心</b><span>有回复时右上角铃铛会显示未读数字，点击通知可查看回复内容与原反馈。</span></div>
        <div><b>我的反馈记录</b><span>在“问题反馈”标签下方可查看每条反馈的处理状态、回复内容与提交时间。</span></div>
      </div>
    </div>`;
  }

  function settingsAboutHtml() {
    const ag = state.agreement || {};
    return `<div class="settings-card about-settings-card">
      <div class="about-brand-row"><img src="../../assets/icon.png" alt="" /><div><div class="about-title">红果短剧桌面版</div><div class="about-version">v${esc(state.appInfo.version || '1.0.0')} · Electron 原生桌面客户端</div></div></div>
      <p class="about-p">自绘界面 + 原生数据层的非官方桌面客户端，不加载官网页面。支持沉浸刷剧、完整分集、云端收藏与观看进度同步、弹幕评论、离线下载、多线程预取、自动更新、通知铃铛与一键反馈。接口与内容版权归平台所有，仅供个人学习研究使用。</p>
      <div class="about-grid">
        <div><small>配置目录</small><code>${esc(state.appInfo.dataDir || '')}</code></div>
        <div><small>运行平台</small><span>${esc(state.appInfo.platform || 'win32')}</span></div>
        <div><small>官网与后台</small><span>hg.miyuku.dpdns.org</span></div>
        <div><small>更新来源</small><span>GitHub Release + 官网接口 + 国内镜像测速</span></div>
      </div>
      <div class="settings-inline-actions"><button class="btn ghost small" data-action="update-check">${ICON('refresh')}<span>检查更新</span></button><button class="btn ghost small" data-action="open-datadir">${ICON('folder')}<span>打开数据目录</span></button></div>
    </div>
    <div class="settings-card agreement-about-card">
      <div class="settings-card-head settings-card-head-row"><div><h3>用户协议</h3><p>协议由云端下发；管理员发布新版本后，客户端在启动或定时检查时会再次弹出，需要重新同意后才能继续使用。</p></div><button class="btn ghost small" data-action="open-agreement">${ICON('info')}<span>查看完整协议</span></button></div>
      <div class="about-grid">
        <div><small>当前协议版本</small><span id="about-agreement-version">${ag.version ? `v${esc(String(ag.version))}` : '加载中…'}</span></div>
        <div><small>最近更新</small><span id="about-agreement-time">${ag.version ? esc(fmtSiteTime(ag.updated_at)) : '-'}</span></div>
        <div><small>同意状态</small><span id="about-agreement-state">${ag.version ? (ag.accepted ? '已同意当前版本' : '待重新同意') : '-'}</span></div>
        <div><small>协议更新方式</small><span>云端版本号变化后自动重新弹出</span></div>
      </div>
    </div>`;
  }

  function renderSettings() {
    if (!state.settingsDraft) state.settingsDraft = { ...state.settings };
    const s = state.settingsDraft;
    const sec = SETTINGS_SECTIONS.some((x) => x.key === state.settingsSection) ? state.settingsSection : 'playback';
    state.settingsSection = sec;
    const panelMap = {
      playback: settingsPlaybackHtml,
      appearance: settingsAppearanceHtml,
      danmaku: settingsDanmakuHtml,
      storage: settingsStorageHtml,
      startup: settingsStartupHtml,
      update: settingsUpdateHtml,
      feedback: settingsFeedbackHtml,
      about: settingsAboutHtml,
    };
    const active = SETTINGS_SECTIONS.find((x) => x.key === sec);
    els.playerView.classList.add('hidden');
    if (els.shortsView) els.shortsView.classList.add('hidden');
    els.view.classList.remove('hidden');
    els.view.innerHTML = `<div class="settings-page">
      <div class="settings-page-head">
        <div class="settings-head-left"><button class="icon-btn settings-back" data-action="settings-back" title="返回">${ICON('back')}</button><div><h1>设置</h1><p>按类型管理播放、界面、更新与客户端服务</p></div></div>
        <div class="settings-head-actions"><button class="btn ghost" data-action="settings-back">返回</button><button class="btn primary" data-action="settings-save">${ICON('check')}<span>保存设置</span></button></div>
      </div>
      <div class="settings-layout">
        <nav class="settings-nav">
          ${SETTINGS_SECTIONS.map((x) => `<button class="settings-nav-item ${x.key === sec ? 'active' : ''}" data-action="settings-section" data-section="${x.key}">
            <span class="settings-nav-ico">${ICON(x.icon)}</span><span class="settings-nav-text"><b>${x.label}</b><small>${x.desc}</small></span></button>`).join('')}
          <div class="settings-nav-tip">设置修改后点击右上角「保存设置」生效</div>
        </nav>
        <section class="settings-panel">
          <div class="settings-panel-head"><h2>${active.label}</h2><p>${active.desc}</p></div>
          <div class="settings-panel-body">${panelMap[sec](s)}</div>
        </section>
      </div>
    </div>`;
    injectIcons(els.view);
    const range = $('#set-danmaku-opacity');
    if (range) {
      range.addEventListener('input', () => {
        const val = $('#set-danmaku-opacity-val');
        if (val) val.textContent = Math.round(Number(range.value) || 92) + '%';
      });
    }
    const themeSelect = $('#set-theme');
    if (themeSelect) {
      themeSelect.addEventListener('change', () => {
        collectSettingsForm();
        state.themePreview = themeSelect.value;
        applyTheme();
      });
    }
    const channelSelect = $('#set-update-channel');
    if (channelSelect) {
      channelSelect.addEventListener('change', () => {
        collectSettingsForm();
        renderSettings();
      });
    }
    if (sec === 'update') setTimeout(() => refreshUpdateBlock(), 0);
    if (sec === 'storage') setTimeout(() => refreshStorageUsage(), 0);
    els.view.scrollTop = 0;
  }

  function siteFeedbackSignature(st) {
    const x = st || {};
    return JSON.stringify({ f: x.feedbacks || [], u: x.unread || 0, d: x.deviceId || '', e: x.error || '', v: x.version || '' });
  }

  function siteNotifSignature(st) {
    const x = st || {};
    return JSON.stringify({ i: x.items || [], u: x.unread || 0, d: x.deviceId || '' });
  }

  function feedbackTyping() {
    return ['#fb-content', '#fb-title'].some((sel) => {
      const el = $(sel);
      return el && (el.matches(':focus') || String(el.value || '').trim().length > 0);
    });
  }

  function updateFeedbackRegionDom() {
    const region = $('#fb-feedback-region');
    if (region) {
      region.innerHTML = feedbackRowsHtml(state.site || {});
      injectIcons(region);
    }
    const count = $('#fb-notif-count');
    if (count) count.textContent = Number(state.site.unread) ? ` (${state.site.unread})` : '';
  }

  // 统一合并站点状态：只有数据签名真正变化时才更新对应界面，避免推送回包 + IPC 返回导致重复重绘闪烁。
  function applySiteUpdate(payload, opts: any = {}) {
    const prev = state.site || {};
    const next = { ...prev, ...(payload || {}) };
    const fbChanged = siteFeedbackSignature(next) !== siteFeedbackSignature(prev);
    const notifChanged = siteNotifSignature(next) !== siteNotifSignature(prev);
    state.site = next;
    updateBellUI();
    if (state.notificationOpen && notifChanged) renderNotificationPanel();
    if (!opts.skipFeedback && state.page === 'settings' && state.settingsSection === 'feedback' && fbChanged) {
      if (opts.force || !feedbackTyping()) updateFeedbackRegionDom();
    }
    return next;
  }

  async function loadSiteFeedback(refresh) {
    if (!window.hongguo.site) return;
    try {
      const data = await window.hongguo.site.feedbackList(refresh !== false);
      applySiteUpdate({ ...(data || {}), error: '' });
    } catch (e) {
      applySiteUpdate({ error: (e && e.message) || '加载反馈记录失败' });
    }
  }

  async function submitSiteFeedback() {
    if (!window.hongguo.site) { showToast('当前环境不支持反馈功能', 'error'); return; }
    const typeEl = $('#fb-type');
    const contentEl = $('#fb-content');
    const content = contentEl ? contentEl.value.trim() : '';
    if (content.length < 2) { showToast('请填写至少 2 个字的反馈内容', 'info'); return; }
    const fullDeviceEl = $('#fb-send-full-device') as HTMLInputElement | null;
    const logsEl = $('#fb-send-logs') as HTMLInputElement | null;
    try {
      const res = await window.hongguo.site.submitFeedback({
        type: typeEl ? typeEl.value : 'suggestion',
        title: ($('#fb-title') && $('#fb-title').value.trim()) || '',
        content,
        contact: ($('#fb-contact') && $('#fb-contact').value.trim()) || '',
        sendFullDevice: !!(fullDeviceEl && fullDeviceEl.checked),
        sendRecentLogs: !!(logsEl && logsEl.checked),
      });
      showToast((res && res.message) || '反馈已提交，感谢你的建议', 'success');
      collectSettingsForm();
      const titleEl = $('#fb-title');
      const contactEl = $('#fb-contact');
      if (contentEl) contentEl.value = '';
      if (titleEl) titleEl.value = '';
      if (contactEl) contactEl.value = '';
      try {
        const data = await window.hongguo.site.feedbackList(true);
        state.site = { ...state.site, ...(data || {}), error: '' };
      } catch (_) {}
      try {
        const data = await window.hongguo.site.notifications(true);
        state.site = { ...state.site, ...(data || {}) };
      } catch (_) {}
      updateBellUI();
      if (state.page === 'settings' && state.settingsSection === 'feedback') {
        state.settingsDraft = { ...state.settings };
        renderSettings();
      }
    } catch (e) {
      showToast('反馈提交失败：' + ((e && e.message) || '请检查网络后重试'), 'error');
    }
  }

  /* ---------------- 用户协议（云端版本 + 重新同意） ---------------- */

  function syncAboutAgreementDom() {
    if (state.page !== 'settings' || state.settingsSection !== 'about') return;
    const ag = state.agreement || {};
    const ver = $('#about-agreement-version');
    const time = $('#about-agreement-time');
    const st = $('#about-agreement-state');
    if (ver) ver.textContent = ag.version ? `v${ag.version}` : '加载中…';
    if (time) time.textContent = ag.version ? fmtSiteTime(ag.updated_at) : '-';
    if (st) st.textContent = ag.version ? (ag.accepted ? '已同意当前版本' : '待重新同意') : '-';
  }

  async function loadAgreementInfo(force = false, show = true) {
    if (!window.hongguo.site || !window.hongguo.site.agreement) return null;
    try {
      const ag = await window.hongguo.site.agreement(!!force);
      if (!ag || !ag.version || !ag.content) return null;
      state.agreement = { ...state.agreement, ...ag };
      syncAboutAgreementDom();
      if (show) maybeShowAgreement(state.agreement);
      return state.agreement;
    } catch (e) {
      console.warn('load agreement failed', e);
      return null;
    }
  }

  function maybeShowAgreement(ag, opts: any = {}) {
    if (!ag || !Number(ag.version) || !ag.content) return;
    const readOnly = !!opts.readOnly;
    const version = Number(ag.version) || 0;
    if (!readOnly && ag.accepted) return;
    const cur = state.agreementModal;
    if (cur && cur.version === version && !!cur.readOnly === readOnly) return;
    if (cur && !readOnly && !cur.readOnly && version < Number(cur.version)) return;
    state.agreementModal = {
      version,
      title: ag.title || '红果短剧桌面版用户协议',
      content: ag.content || '',
      updated_at: ag.updated_at || '',
      source: ag.source || '',
      checked: false,
      readOnly,
      busy: false,
    };
    renderAgreementModal();
  }

  function renderAgreementModal() {
    const root = $('#agreement-root');
    if (!root) return;
    const m = state.agreementModal;
    if (!m) { root.innerHTML = ''; return; }
    const sourceText = m.readOnly ? '协议全文' : '继续使用前请阅读并同意';
    const foot = m.readOnly
      ? `<div class="agreement-foot-row"><span class="agreement-hint">当前版本 v${esc(String(m.version))} · 更新于 ${esc(fmtSiteTime(m.updated_at))}</span><button class="btn primary" data-action="agreement-close">${ICON('check')}<span>关闭</span></button></div>`
      : `<label class="agreement-check"><input type="checkbox" id="agreement-accept-check" ${m.checked ? 'checked' : ''} ${m.busy ? 'disabled' : ''}/><span>我已阅读并同意《${esc(m.title)}》v${esc(String(m.version))} 的全部内容</span></label>
        <div class="agreement-foot-row">
          <span class="agreement-hint">${esc(sourceText)} · 更新于 ${esc(fmtSiteTime(m.updated_at))}</span>
          <div class="agreement-actions"><button class="btn ghost" data-action="agreement-decline" ${m.busy ? 'disabled' : ''}>不同意并退出</button><button class="btn primary" data-action="agreement-accept" ${m.checked && !m.busy ? '' : 'disabled'}>${m.busy ? '正在保存…' : '同意并继续'}</button></div>
        </div>`;
    root.innerHTML = `<div class="agreement-mask"></div>
      <div class="agreement-modal" role="dialog" aria-modal="true" aria-label="用户协议">
        <div class="agreement-head">
          <div class="agreement-head-top"><span class="agreement-badge">${m.readOnly ? '用户协议' : '用户协议更新 / 首次使用'}</span><span class="agreement-ver">v${esc(String(m.version))}</span></div>
          <h2>${esc(m.title)}</h2>
          <p>${m.readOnly ? '以下为当前云端下发的完整协议内容' : '协议内容由云端下发，版本更新后需要重新阅读并同意'}</p>
        </div>
        <div class="agreement-body">${esc(m.content)}</div>
        <div class="agreement-foot">${foot}</div>
      </div>`;
    const check = $('#agreement-accept-check');
    if (check) {
      try { check.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  async function acceptAgreementModal() {
    const m = state.agreementModal;
    if (!m || m.readOnly || !m.checked || m.busy) return;
    if (!window.hongguo.site || !window.hongguo.site.acceptAgreement) {
      showToast('当前环境不支持保存用户协议状态', 'error');
      return;
    }
    m.busy = true;
    renderAgreementModal();
    try {
      const res = await window.hongguo.site.acceptAgreement(m.version);
      if (res) state.agreement = { ...state.agreement, ...res, accepted: true, acceptedVersion: m.version };
      else state.agreement = { ...state.agreement, accepted: true, acceptedVersion: m.version };
      state.agreementModal = null;
      renderAgreementModal();
      syncAboutAgreementDom();
      showToast(`已同意用户协议 v${m.version}`, 'success');
    } catch (e) {
      m.busy = false;
      renderAgreementModal();
      showToast('保存协议同意状态失败：' + ((e && e.message) || '请重试'), 'error');
    }
  }

  async function refreshSiteNotifications(silent) {
    if (!window.hongguo.site) return;
    try {
      const data = await window.hongguo.site.notifications(!!silent);
      applySiteUpdate(data || {});
    } catch (e) {
      if (!silent) showToast('刷新通知失败：' + ((e && e.message) || '网络异常'), 'error');
    }
  }

  function applyFollowState(res) {
    if (!res || typeof res !== 'object') return;
    state.follow = {
      notices: Array.isArray(res.notices) ? res.notices : [],
      unread: Number(res.unread) || 0,
      lastCheckAt: Number(res.lastCheckAt) || 0,
    };
    updateBellUI();
    if (state.notificationOpen) renderNotificationPanel();
  }

  async function refreshFollowNotices(force) {
    if (!window.hongguo || !window.hongguo.follow) return;
    try {
      applyFollowState(await window.hongguo.follow.check(force ? { force: true } : {}));
    } catch (_) {}
  }

  function followNoticeItemHtml(n) {
    const when = new Date(Number(n.createdAt) || 0);
    const p2 = (x) => String(x).padStart(2, '0');
    const time = `${when.getMonth() + 1}-${p2(when.getDate())} ${p2(when.getHours())}:${p2(when.getMinutes())}`;
    return `<div class="notif-item ${n.read ? '' : 'unread'}" role="button" tabindex="0" data-action="follow-open" data-id="${esc(String(n.id))}" aria-label="查看追更提醒：${esc(n.title || '片单更新')}">
      <div class="notif-item-head"><span class="notif-type follow">片单更新</span><strong>${esc(n.title || '片单更新')}</strong>${n.read ? '' : '<i class="notif-dot"></i>'}</div>
      <div class="notif-item-body">${esc(n.body || '')}</div>
      <div class="notif-item-foot"><span>${esc(time)}</span><span class="notif-reply-flag">追更提醒</span></div>
    </div>`;
  }

  function updateBellUI() {
    const badge = $('#notif-badge');
    const btn = $('#notif-btn');
    const n = (Number(state.site.unread) || 0) + (Number(state.follow && state.follow.unread) || 0);
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', n <= 0);
    }
    if (btn) btn.classList.toggle('has-unread', n > 0);
  }

  function openNotificationPanel() {
    const root = $('#modal-root');
    if (state.notificationOpen && root && root.querySelector('.notif-panel')) {
      if (window.hongguo.site) refreshSiteNotifications(false);
      refreshFollowNotices(false);
      return;
    }
    state.notificationOpen = true;
    renderNotificationPanel();
    if (window.hongguo.site) refreshSiteNotifications(false);
    refreshFollowNotices(false);
  }

  function notifItemHtml(n) {
    const typeLabel = { system: '系统', update: '更新', activity: '活动', maintenance: '维护', feedback_reply: '反馈回复' };
    return `<div class="notif-item ${n.read_at ? '' : 'unread'}" role="button" tabindex="0" data-action="notif-open" data-id="${esc(String(n.id))}" aria-label="查看通知详情：${esc(n.title || '通知')}">
      <div class="notif-item-head"><span class="notif-type ${esc(n.type || 'system')}">${typeLabel[n.type] || '通知'}</span><strong>${esc(n.title)}</strong>${n.read_at ? '' : '<i class="notif-dot"></i>'}</div>
      <div class="notif-item-body">${esc(n.content)}</div>
      <div class="notif-item-foot"><span>${esc((n.created_at || '').replace('T', ' ').slice(0, 16))}</span>${n.type === 'feedback_reply' ? '<span class="notif-reply-flag">反馈回复</span>' : ''}</div>
    </div>`;
  }

  function renderNotificationPanel() {
    const root = $('#modal-root');
    if (!root || !state.notificationOpen) return;
    const items = Array.isArray(state.site.items) ? state.site.items : [];
    const localItems = state.follow && Array.isArray(state.follow.notices) ? state.follow.notices : [];
    const listHtml = localItems.length || items.length
      ? localItems.map(followNoticeItemHtml).join('') + items.map(notifItemHtml).join('')
      : '<div class="notif-empty">暂时没有通知</div>';
    const unread = (Number(state.site.unread) || 0) + (Number(state.follow && state.follow.unread) || 0);
    const devText = `设备 ${esc((state.site.deviceId || '').slice(0, 14))}…`;
    const existing = root.querySelector('.notif-panel');
    if (existing) {
      // 已打开时只做局部更新，避免整个抽屉重建触发滑入动画造成闪两次。
      const list = existing.querySelector('.notif-list');
      if (list) list.innerHTML = listHtml;
      const unreadEl = existing.querySelector('[data-notif-unread]');
      if (unreadEl) unreadEl.textContent = String(unread);
      const devEl = existing.querySelector('[data-notif-device]');
      if (devEl) devEl.innerHTML = devText;
      injectIcons(existing);
      return;
    }
    root.innerHTML = `<div class="notif-mask" data-action="notif-close"></div>
      <aside class="notif-panel" role="dialog" aria-label="通知中心">
        <div class="notif-head"><div><h2>通知中心</h2><p>系统公告、版本更新与反馈回复，点击任意一条查看详情</p></div><button class="icon-btn" data-action="notif-close" title="关闭">${ICON('close')}</button></div>
        <div class="notif-toolbar"><span>未读 <b data-notif-unread>${unread}</b> 条</span><div><button class="btn ghost small" data-action="notif-refresh">${ICON('refresh')}<span>刷新</span></button><button class="btn ghost small" data-action="notif-read-all">全部已读</button></div></div>
        <div class="notif-list">${listHtml}</div>
        <div class="notif-foot"><span data-notif-device>${devText}</span><button class="btn ghost small" data-action="notif-open-feedback">提交反馈</button></div>
      </aside>`;
    injectIcons(root);
  }

  function closeSiteDetail() {
    state.siteDetail = null;
    const root = $('#site-detail-root');
    if (root) root.innerHTML = '';
  }

  function siteDetailTypeLabel(type) {
    return { system: '系统', update: '更新', activity: '活动', maintenance: '维护', feedback_reply: '反馈回复' }[type] || '通知';
  }

  function openSiteDetail(kind, data) {
    if (!data) return;
    state.siteDetail = { kind, data: { ...data } };
    renderSiteDetail();
    // 若通知关联了反馈但本地还没拉过反馈列表，打开详情时补拉一次，用于展示完整原反馈与回复。
    if (kind === 'notification' && data.feedback_id) {
      const known = (state.site.feedbacks || []).some((f) => Number(f.id) === Number(data.feedback_id));
      if (!known && window.hongguo.site) {
        window.hongguo.site.feedbackList(true).then((res) => {
          const list = Array.isArray(res && res.feedbacks) ? res.feedbacks : [];
          applySiteUpdate({ ...(res || {}), feedbacks: list, error: '' });
          if (state.siteDetail && state.siteDetail.kind === 'notification' && Number(state.siteDetail.data.id) === Number(data.id)) {
            renderSiteDetail(true);
          }
        }).catch(() => {});
      }
    }
  }

  function renderSiteDetail(noAnim = false) {
    const root = $('#site-detail-root');
    if (!root) return;
    const detail = state.siteDetail;
    if (!detail) { root.innerHTML = ''; return; }
    let html = '';
    if (detail.kind === 'notification') {
      const n = detail.data || {};
      const fb = (state.site.feedbacks || []).find((f) => Number(f.id) === Number(n.feedback_id));
      const typeLabel = siteDetailTypeLabel(n.type);
      const isReply = n.type === 'feedback_reply';
      const sections = [];
      if (isReply && fb && fb.reply) {
        sections.push(`<div class="site-detail-section reply"><h3>反馈回复</h3><p>${esc(fb.reply)}</p></div>`);
        sections.push(`<div class="site-detail-section"><h3>原反馈内容</h3><p>${esc(fb.content || '')}</p></div>`);
      } else {
        sections.push(`<div class="site-detail-section"><h3>通知内容</h3><p>${esc(n.content || '（无内容）')}</p></div>`);
        if (isReply && fb) sections.push(`<div class="site-detail-section"><h3>原反馈内容</h3><p>${esc(fb.content || '')}</p></div>`);
      }
      html = `<div class="site-detail-mask" data-action="site-detail-close"></div>
        <div class="site-detail-modal${noAnim ? ' no-anim' : ''}" role="dialog" aria-modal="true" aria-label="通知详情">
          <div class="site-detail-head">
            <div class="site-detail-title-wrap">
              <div class="site-detail-badges"><span class="notif-type ${esc(n.type || 'system')}">${typeLabel}</span></div>
              <h2>${esc(n.title || '通知')}</h2>
            </div>
            <button class="icon-btn" data-action="site-detail-close" title="关闭">${ICON('close')}</button>
          </div>
          <div class="site-detail-body">
            <div class="site-detail-meta"><span>通知编号 #${esc(String(n.id || ''))}</span><span>时间 ${esc((n.created_at || '').replace('T', ' ').slice(0, 16))}</span>${n.feedback_id ? `<span>关联反馈 #${esc(String(n.feedback_id))}</span>` : ''}</div>
            ${sections.join('')}
          </div>
          <div class="site-detail-foot">
            ${fb ? `<button class="btn ghost" data-detail-action="feedback" data-id="${esc(String(fb.id))}">查看反馈详情</button>` : ''}
            <button class="btn primary" data-action="site-detail-close">关闭</button>
          </div>
        </div>`;
    } else if (detail.kind === 'feedback') {
      const f = detail.data || {};
      const typeLabel = FEEDBACK_TYPE_LABEL[f.type] || '反馈';
      const statusLabel = FEEDBACK_STATUS_LABEL[f.status] || '待处理';
      html = `<div class="site-detail-mask" data-action="site-detail-close"></div>
        <div class="site-detail-modal${noAnim ? ' no-anim' : ''}" role="dialog" aria-modal="true" aria-label="反馈详情">
          <div class="site-detail-head">
            <div class="site-detail-title-wrap">
              <div class="site-detail-badges"><span class="notif-type">${esc(typeLabel)}</span><span class="pill ${esc(f.status || 'open')}">${esc(statusLabel)}</span></div>
              <h2>${esc(f.title || '反馈 #' + (f.id || ''))}</h2>
            </div>
            <button class="icon-btn" data-action="site-detail-close" title="关闭">${ICON('close')}</button>
          </div>
          <div class="site-detail-body">
            <div class="site-detail-meta"><span>工单 #${esc(String(f.id || ''))}</span><span>提交时间 ${esc((f.created_at || '').replace('T', ' ').slice(0, 16))}</span>${f.contact ? `<span>联系方式 ${esc(f.contact)}</span>` : ''}</div>
            <div class="site-detail-section"><h3>反馈内容</h3><p>${esc(f.content || '（无内容）')}</p></div>
            ${f.reply ? `<div class="site-detail-section reply"><h3>反馈回复${f.replied_at ? ' · ' + esc((f.replied_at || '').replace('T', ' ').slice(0, 16)) : ''}</h3><p>${esc(f.reply)}</p></div>` : '<div class="site-detail-section"><h3>反馈回复</h3><p class="placeholder">暂无回复。处理进展与回复会通过通知铃铛送达。</p></div>'}
          </div>
          <div class="site-detail-foot"><button class="btn primary" data-action="site-detail-close">关闭</button></div>
        </div>`;
    }
    root.innerHTML = html;
    injectIcons(root);
  }

  function closeNotificationPanel() {
    closeSiteDetail();
    state.notificationOpen = false;
    const root = $('#modal-root');
    if (root) root.innerHTML = '';
  }

  async function handleNotificationAction(action, el) {
    if (action === 'notif-close') { closeNotificationPanel(); return true; }
    if (action === 'notif-refresh') { await refreshSiteNotifications(false); return true; }
    if (action === 'notif-read-all') {
      try {
        const data = await window.hongguo.site.markRead(0);
        if (data) applySiteUpdate(data); else await refreshSiteNotifications(true);
      } catch (e) { showToast(e.message, 'error'); }
      try {
        if (window.hongguo.follow) applyFollowState(await window.hongguo.follow.markRead(0));
      } catch (_) {}
      showToast('已全部标记为已读', 'success');
      return true;
    }
    if (action === 'follow-open') {
      const id = el.dataset.id;
      const n = ((state.follow && state.follow.notices) || []).find((x) => String(x.id) === String(id));
      closeNotificationPanel();
      if (window.hongguo.follow) {
        window.hongguo.follow.markRead(id).then((res) => applyFollowState(res)).catch(() => {});
      }
      if (n && n.seriesId) navigate('detail', { seriesId: n.seriesId });
      return true;
    }
    if (action === 'notif-open') {
      const id = Number(el.dataset.id) || 0;
      const n = (state.site.items || []).find((x) => Number(x.id) === id);
      if (!n) return true;
      openSiteDetail('notification', n);
      if (!n.read_at && window.hongguo.site) {
        try {
          const data = await window.hongguo.site.markRead(id);
          if (data) applySiteUpdate(data); else await refreshSiteNotifications(true);
        } catch (_) {}
      }
      return true;
    }
    if (action === 'notif-open-feedback') { closeSiteDetail(); closeNotificationPanel(); openSettings('feedback'); return true; }
    return false;
  }

  function closeModal() {
    closeSiteDetail();
    if (state.loginModal) {
      stopLoginTimers();
      state.loginModal = null;
      try {
        window.hongguo.auth.cancelLogin().catch(() => {});
      } catch (_) {}
    }
    if (!state.notificationOpen) $('#modal-root').innerHTML = '';
    state.notificationOpen = false;
    state.modalConfirm = null;
    state.modalText = null;
    state.modalFavSid = '';
  }

  function confirmDialog({ title, text, confirmText = '确定', danger = false, onConfirm }) {
    state.modalConfirm = onConfirm;
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-mask" data-action="modal-mask">
      <div class="modal small" role="dialog" aria-modal="true">
        <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-action="modal-close">${ICON('close')}</button></div>
        <div class="modal-body"><p class="confirm-text">${esc(text)}</p></div>
        <div class="modal-foot">
          <button class="btn ghost" data-action="modal-close">取消</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-action="modal-confirm">${esc(confirmText)}</button>
        </div>
      </div>
    </div>`;
    injectIcons(root);
  }

  async function handleSettingsUtilityAction(action, el: any = null) {
    if (action === 'settings-save') { await saveSettingsPage(); return true; }
    if (action === 'update-check') {
      try {
        const st = await window.hongguo.update.check({ silent: false, autoDownload: state.settings.autoDownloadUpdate !== false });
        if (st) applyUpdateStatus(st);
        if (st && st.phase === 'latest') showToast('当前已是最新版本', 'success');
        else if (st && st.phase === 'available') showToast(`发现新版本 v${st.latestVersion || ''}`, 'info');
        else if (st && st.phase === 'error') showToast('检查更新失败：' + (st.error || '请稍后重试'), 'error');
      } catch (err) {
        showToast('检查更新失败：' + ((err && err.message) || '请稍后重试'), 'error');
      }
      return true;
    }
    if (action === 'update-download') {
      try {
        const st = await window.hongguo.update.download();
        if (st) applyUpdateStatus(st);
        if (st && st.phase === 'error') showToast('下载更新失败：' + (st.error || ''), 'error');
      } catch (err) {
        showToast('下载更新失败：' + ((err && err.message) || '请稍后重试'), 'error');
      }
      return true;
    }
    if (action === 'update-apply') {
      confirmDialog({
        title: '重启并更新',
        text: '应用将退出，独立更新进程会等待旧进程结束后校验并替换有变化的文件，然后自动启动新版本；更新结果写入数据目录的 update-apply.log。未保存的播放进度会保留在本地。',
        confirmText: '立即重启更新',
        onConfirm: async () => {
          await window.hongguo.update.apply();
        },
      });
      return true;
    }
    if (action === 'site-repair') {
      confirmDialog({
        title: '从服务器获取修复包',
        text: '将从官网服务器下载最新安装包，在程序目录的临时文件夹内解压、校验并替换文件，完成后自动清理并重启客户端。是否继续？',
        confirmText: '开始下载修复',
        onConfirm: async () => {
          showToast('正在从服务器获取修复包，请稍候…', 'info');
          try {
            await window.hongguo.site.repair();
          } catch (err) {
            showToast('获取修复包失败：' + ((err && err.message) || '请稍后重试'), 'error');
          }
        },
      });
      return true;
    }
    if (action === 'open-datadir') {
      try { await window.hongguo.app.openDataDir(); } catch (err) { showToast(err.message, 'error'); }
      return true;
    }
    if (action === 'storage-refresh') {
      await refreshStorageUsage();
      return true;
    }
    if (action === 'storage-clean') {
      const target = el && el.dataset ? String(el.dataset.target || '') : '';
      const label = { tmp: '下载临时与断点文件', stream: '视频流缓存', episodes: '分集数据缓存', watchH264: '放映厅转码成品' }[target] || '该目录';
      const extra = target === 'tmp'
        ? '失败任务已保存的断点进度也会一起清除，之后重试需要从该集开头重新下载。'
        : target === 'stream'
          ? '正在播放或下载时清理可能失败，建议空闲时操作。'
          : '清理后需要时会自动重新生成。';
      confirmDialog({
        title: '清理存储',
        text: `将清除「${label}」。${extra}`,
        confirmText: '清理',
        danger: true,
        onConfirm: async () => {
          try {
            const res = await window.hongguo.storage.clean(target);
            state.storageUsage = res.usage || state.storageUsage;
            closeModal();
            const box = $('#storage-usage-box');
            if (box) {
              box.innerHTML = storageUsageHtml();
              injectIcons(box);
            }
            const total = $('#storage-usage-total');
            if (total && state.storageUsage) total.textContent = `合计 ${fmtSize(state.storageUsage.total || 0)}`;
            showToast(res.freed > 0 ? `已释放 ${fmtSize(res.freed)}` : '已清理（没有可释放的文件）', 'success');
          } catch (err) {
            closeModal();
            showToast((err && err.message) || '清理失败，请稍后重试', 'error');
          }
        },
      });
      return true;
    }
    if (action === 'data-backup-export') {
      try {
        const res = await window.hongguo.data.exportBackup();
        if (res && res.ok) showToast(`已导出备份：片单 ${res.counts.favorites} 部、记录 ${res.counts.history} 条、点赞 ${res.counts.likes} 条、关注 ${res.counts.follows} 位`, 'success');
      } catch (err) {
        showToast('导出失败：' + ((err && err.message) || '请稍后重试'), 'error');
      }
      return true;
    }
    if (action === 'data-backup-import') {
      const mode = el && el.dataset && el.dataset.mode === 'replace' ? 'replace' : 'merge';
      confirmDialog({
        title: mode === 'replace' ? '覆盖导入备份' : '导入并合并备份',
        text: mode === 'replace'
          ? '将用备份文件里的内容替换当前的片单（含分组与备注）、观看记录、点赞、关注、统计和偏好设置。下载记录按备份补全，已下载的文件不会被删除。是否继续？'
          : '将把备份里的片单、观看记录、点赞、关注与统计合并到当前数据：相同条目以备份为准，其余保留。是否继续？',
        confirmText: mode === 'replace' ? '选择备份并覆盖' : '选择备份并导入',
        danger: mode === 'replace',
        onConfirm: async () => {
          try {
            const res = await window.hongguo.data.importBackup(mode);
            closeModal();
            if (!res || !res.ok) return;
            showToast(`导入完成：片单 ${res.counts.favorites} 部、记录 ${res.counts.history} 条，正在刷新…`, 'success');
            setTimeout(() => { try { location.reload(); } catch (_) {} }, 900);
          } catch (err) {
            closeModal();
            showToast('导入失败：' + ((err && err.message) || '备份文件无法读取'), 'error');
          }
        },
      });
      return true;
    }
    return false;
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindGlobalEvents() {
    // 侧栏
    $('#main-nav').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item[data-nav]');
      if (!btn) return;
      navigateRoot(btn.dataset.nav);
    });
    $('.sidebar-foot').addEventListener('click', (e) => {
      const navBtn = e.target.closest('.nav-item[data-nav]');
      if (navBtn) {
        navigateRoot(navBtn.dataset.nav);
        return;
      }
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'account-me') navigateRoot('me');
      else if (btn.dataset.action === 'settings') openSettings('playback');
      else if (btn.dataset.action === 'auth-login') doLogin();
      else if (btn.dataset.action === 'auth-logout') doLogout();
    });

    // 标题栏 / 窗口按钮
    const updatePill = $('#update-pill');
    if (updatePill) updatePill.addEventListener('click', () => openSettings('update'));
    const notifBtn = $('#notif-btn');
    if (notifBtn) notifBtn.addEventListener('click', () => openNotificationPanel());
    $('#win-min').addEventListener('click', () => window.hongguo.win.minimize());
    $('#win-max').addEventListener('click', () => window.hongguo.win.maximizeToggle());
    $('#win-close').addEventListener('click', () => window.hongguo.win.close());
    $('#titlebar-drag').addEventListener('dblclick', () => window.hongguo.win.maximizeToggle());

    // 全局搜索框
    const searchInput = els.searchInput;
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.suggestIndex = -1;
        scheduleSuggest();
      });
      searchInput.addEventListener('keydown', (e) => {
        const items = state.suggestItems || [];
        if (e.key === 'ArrowDown' && items.length) {
          e.preventDefault();
          state.suggestIndex = (state.suggestIndex + 1) % items.length;
          renderSearchDropdown();
        } else if (e.key === 'ArrowUp' && items.length) {
          e.preventDefault();
          state.suggestIndex = state.suggestIndex <= 0 ? items.length - 1 : state.suggestIndex - 1;
          renderSearchDropdown();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const it = items[state.suggestIndex];
          submitGlobalSearch(it ? it.name : searchInput.value);
        } else if (e.key === 'Escape') {
          hideSearchDropdown();
          searchInput.blur();
        }
      });
      searchInput.addEventListener('focus', () => {
        if (searchInput.value.trim()) scheduleSuggest();
      });
      searchInput.addEventListener('blur', () => {
        setTimeout(hideSearchDropdown, 180);
      });
    }
    if (els.searchClear) {
      els.searchClear.addEventListener('click', () => {
        if (els.searchInput) {
          els.searchInput.value = '';
          els.searchInput.focus();
        }
        scheduleSuggest();
        hideSearchDropdown();
      });
    }
    if (els.searchDropdown) {
      els.searchDropdown.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const item = e.target.closest('.sd-item');
        if (item) submitGlobalSearch(item.dataset.query);
      });
    }
    const maxIcon = $('#win-max svg');
    const maxSvg = `<rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" stroke="currentColor" stroke-width="1.1" fill="none" />`;
    const restoreSvg = `<rect x="2" y="3.8" width="6.2" height="6.2" rx="1" stroke="currentColor" stroke-width="1.1" fill="none" /><path d="M4 3.8V2.4h5.6V8" stroke="currentColor" stroke-width="1.1" fill="none" />`;
    window.hongguo.win.onMaximizedChange((isMax) => {
      if (maxIcon) maxIcon.innerHTML = isMax ? restoreSvg : maxSvg;
      $('#win-max').title = isMax ? '还原' : '最大化';
    });

    // 抖音式沉浸视频流事件
    if (els.shortsView) {
      els.shortsView.addEventListener('click', async (e) => {
        if (state.page !== 'shorts') return;
        const act = e.target.closest('[data-action]');
        if (act) {
          const action = act.dataset.action;
          if (action === 'shorts-channel') {
            switchShortsChannel(act.dataset.channel || 'recommend');
          } else if (action === 'shorts-refresh') {
            refreshShorts();
          } else if (action === 'shorts-exit') {
            navigateRoot('home');
          } else if (action === 'short-detail') {
            navigate('detail', { seriesId: act.dataset.seriesId || '' });
          } else if (action === 'short-play-full') {
            await openShortFull(act.dataset.seriesId || activeShortSeriesId());
          } else if (action === 'short-fullscreen') {
            await openShortFullscreen(act.dataset.seriesId || activeShortSeriesId());
          } else if (action === 'short-creator') {
            const userId = act.dataset.userId || '';
            const sid = act.dataset.seriesId || '';
            if (userId) {
              const S = shortsEnsureState();
              const cached = S.castCache.get(sid);
              const creator = cached && cached.list ? cached.list.find((x) => String(x.user_id) === String(userId)) : null;
              navigate('creator', { userId, name: creator ? creator.name : '' });
            } else if (sid) {
              loadShortsCast(sid);
              showToast('正在获取主创信息，请稍后再点一次', 'info');
            }
          } else if (action === 'short-like') {
            await toggleShortLike(act.dataset.seriesId || activeShortSeriesId());
          } else if (action === 'short-fav') {
            await toggleShortFavorite(act.dataset.seriesId || activeShortSeriesId());
          } else if (action === 'short-comments') {
            await openShortsComments(act.dataset.seriesId || activeShortSeriesId());
          } else if (action === 'shorts-comments-close') {
            closeShortsComments(true);
          } else if (action === 'short-mute') {
            toggleShortMute();
          } else if (action === 'short-playpause') {
            toggleShortPlay();
          } else if (action === 'short-retry') {
            const S = shortsEnsureState();
            const cs = shortsChannelState(S.channel);
            shortsActivate(cs.index, { load: true });
          }
          return;
        }
        if (e.target.closest('.short-topbar, .shorts-comments')) return;
        const card = e.target.closest('.short-card');
        if (!card || card.classList.contains('short-card-loading')) return;
        if (e.target.closest('.short-info, .short-cta-row, .short-side')) return;
        if (!e.target.closest('.short-stage')) return;
        const S = shortsEnsureState();
        if (S.shortsClickTimer) clearTimeout(S.shortsClickTimer);
        S.shortsClickTimer = setTimeout(() => {
          S.shortsClickTimer = null;
          if (state.page === 'shorts') toggleShortPlay();
        }, 230);
      });

      els.shortsView.addEventListener('dblclick', async (e) => {
        if (state.page !== 'shorts') return;
        if (e.target.closest('.short-info, .short-cta-row, .short-side, .short-topbar, .shorts-comments')) return;
        const card = e.target.closest('.short-card');
        if (!card || card.classList.contains('short-card-loading')) return;
        const S = shortsEnsureState();
        if (S.shortsClickTimer) {
          clearTimeout(S.shortsClickTimer);
          S.shortsClickTimer = null;
        }
        if (card.dataset.seriesId) {
          const br = document.createElement('span');
          br.className = 'short-heart-burst';
          br.innerHTML = ICON('heart');
          card.querySelector('.short-stage')?.appendChild(br);
          setTimeout(() => br.remove(), 720);
          await toggleShortLike(card.dataset.seriesId);
        }
      });

      els.shortsView.addEventListener(
        'wheel',
        (e) => {
          if (state.page !== 'shorts') return;
          if (e.target.closest('.shorts-comments-panel')) return;
          if (e.target.closest('.shorts-comments-mask')) return;
          if (!e.target.closest('.shorts-track') && !e.target.closest('.short-card')) return;
          e.preventDefault();
          const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
          if (Math.abs(delta) < 2) return;
          const S = shortsEnsureState();
          const now = Date.now();
          if (now < S.wheelLockUntil) return;
          S.wheelLockUntil = now + 460;
          const cs = shortsChannelState(S.channel);
          shortsGoIndex(cs.index + (delta > 0 ? 1 : -1));
        },
        { passive: false }
      );
    }

    document.addEventListener('keydown', (e) => {
      if (state.page !== 'shorts') return;
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      const S = shortsEnsureState();
      const cs = shortsChannelState(S.channel);
      if (S.commentsOpen) {
        if (e.code === 'Escape') {
          e.preventDefault();
          closeShortsComments(true);
        }
        return;
      }
      if (e.code === 'ArrowDown' || e.code === 'KeyJ') {
        e.preventDefault();
        shortsGoIndex(cs.index + 1);
      } else if (e.code === 'ArrowUp' || e.code === 'KeyK') {
        e.preventDefault();
        shortsGoIndex(cs.index - 1);
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        const v = S.videoEl;
        if (v && Number.isFinite(v.duration) && v.duration > 0) {
          const delta = e.code === 'ArrowLeft' ? -5 : 5;
          const target = Math.max(0, Math.min(v.duration - 0.2, (Number(v.currentTime) || 0) + delta));
          try { v.currentTime = target; } catch (_) {}
          showToast(`${delta < 0 ? '后退' : '快进'} 5 秒`, 'info');
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        toggleShortPlay();
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        toggleShortFavorite(activeShortSeriesId());
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        toggleShortMute();
      } else if (e.code === 'Escape') {
        navigateRoot('home');
      }
    });

    // 视图内的事件代理
    // 多人影院页面输入、选择与回车事件
    els.view.addEventListener('input', (e) => {
      if (state.page === 'favorites' && e.target && e.target.id === 'fav-search-input') {
        favViewState().query = String(e.target.value || '');
        applyFavFilterDom();
        return;
      }
      if (state.page !== 'watch' || state.watch.room) return;
      const t = e.target;
      if (!t || !t.id) return;
      const C = state.watch.create;
      const J = state.watch.join;
      const v = String(t.value || '');
      if (t.id === 'watch-series-query') C.query = v;
      else if (t.id === 'watch-room-title') C.title = v;
      else if (t.id === 'watch-password-input') C.password = v;
      else if (t.id === 'watch-roster') C.rosterText = v;
      else if (t.id === 'watch-host-name') C.hostName = v;
      else if (t.id === 'watch-join-input') J.input = v;
      else if (t.id === 'watch-join-password') J.password = v;
      else if (t.id === 'watch-join-name') J.name = v;
    });
    els.view.addEventListener('change', (e) => {
      if (state.page === 'favorites' && e.target && e.target.id === 'fav-sort-select') {
        favViewState().sort = ['name', 'folder'].includes(e.target.value) ? e.target.value : 'recent';
        renderFavorites();
        return;
      }
      if (state.page !== 'watch' || state.watch.room) return;
      const t = e.target;
      if (!t || !t.id) return;
      const C = state.watch.create;
      const J = state.watch.join;
      if (t.id === 'watch-no-password') {
        C.noPassword = !!t.checked;
        if (C.noPassword) C.password = '';
        renderWatchPage();
      } else if (t.id === 'watch-max-members') {
        C.maxMembers = Math.max(2, Math.min(20, Number(t.value) || 6));
      } else if (t.id === 'watch-ep-select') {
        C.epIndex = Math.max(0, Math.min(C.episodes.length - 1, Number(t.value) || 0));
      } else if (t.id === 'watch-join-name') {
        J.name = String(t.value || '');
      }
    });
    els.view.addEventListener('keydown', (e) => {
      if (state.page !== 'watch' || state.watch.room) return;
      const t = e.target;
      if (!t || !t.id) return;
      const C = state.watch.create;
      if (t.id === 'watch-series-query' && e.key === 'Enter') {
        e.preventDefault();
        C.query = String(t.value || '');
        watchSearchSeries();
      } else if (t.id === 'watch-join-input' && e.key === 'Enter') {
        e.preventDefault();
        syncWatchJoinInput();
        watchJoinLookup();
      } else if (t.id === 'watch-join-password' && e.key === 'Enter') {
        e.preventDefault();
        watchJoinSubmit();
      } else if (t.id === 'watch-join-name' && e.key === 'Enter') {
        e.preventDefault();
        watchJoinSubmit();
      } else if (t.id === 'watch-room-title' && e.key === 'Enter') {
        e.preventDefault();
        watchCreateSubmit();
      }
    });
    els.view.addEventListener('keydown', (e) => {
      if (state.page !== 'watch' || !state.watch.room) return;
      const t = e.target;
      if (t && t.id === 'watch-lobby-chat-input' && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        watchChatSendFrom('lobby');
      }
    });

    // 视图内的事件代理
    els.view.addEventListener('click', async (e) => {
      const el = e.target.closest('[data-action]');
      if (!el) return;
      const action = el.dataset.action;
      if (action && action.indexOf('watch-') === 0) {
        if (await handleWatchViewAction(action, el)) return;
      }
      if (action === 'settings-section') {
        collectSettingsForm();
        state.settingsSection = el.dataset.section || 'playback';
        renderSettings();
        return;
      }
      if (action === 'settings-back') { navigateRoot('home'); return; }
      if (action === 'feedback-tab') {
        collectSettingsForm();
        state.settingsFeedbackTab = el.dataset.tab === 'diagnostics' ? 'diagnostics' : 'feedback';
        renderSettings();
        if (state.settingsFeedbackTab === 'feedback') loadSiteFeedback(false);
        return;
      }
      if (action === 'diagnostics-to-feedback') {
        collectSettingsForm();
        state.settingsFeedbackTab = 'feedback';
        renderSettings();
        const typeEl = $('#fb-type');
        const logsEl = $('#fb-send-logs');
        if (typeEl) typeEl.value = 'bug';
        if (logsEl) logsEl.checked = true;
        const contentEl = $('#fb-content');
        if (contentEl && contentEl.scrollIntoView) {
          try { contentEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
          try { contentEl.focus({ preventScroll: true }); } catch (_) {}
        }
        showToast('已切到问题反馈并勾选“附带最近 10 分钟日志”', 'info');
        return;
      }
      if (action === 'diagnostics-copy') {
        const ok = await copyText(diagnosticSummaryText());
        showToast(ok ? '诊断摘要已复制，可直接粘贴到反馈内容里' : '复制失败，请手动选择文本复制', ok ? 'success' : 'error');
        return;
      }
      if (action === 'open-agreement') {
        const ag = (await loadAgreementInfo(true, false)) || state.agreement;
        if (!ag || !ag.content) { showToast('暂时无法获取用户协议，请检查网络后重试', 'error'); return; }
        maybeShowAgreement(ag, { readOnly: !!ag.accepted });
        return;
      }
      if (action === 'feedback-submit') { await submitSiteFeedback(); return; }
      if (action === 'site-refresh') { state.site.error = ''; await loadSiteFeedback(true); return; }
      if (action === 'feedback-open') {
        const id = Number(el.dataset.id) || 0;
        const fb = (state.site.feedbacks || []).find((x) => Number(x.id) === id);
        if (fb) openSiteDetail('feedback', fb);
        return;
      }
      if (action === 'open-notifications') { openNotificationPanel(); return; }
      if (await handleSettingsUtilityAction(action, el)) return;
      if (action === 'retry') {
        renderPage();
      } else if (action === 'open-creator') {
        navigate('creator', { userId: el.dataset.userId || '', name: el.dataset.name || '' });
      } else if (action === 'creator-more') {
        await loadMoreCreatorWorks();
      } else if (action === 'creator-refresh') {
        const uid = (state.creator && state.creator.userId) || state.params.userId || '';
        await renderCreator(uid, state.params);
      } else if (action === 'creator-follow') {
        const ctx = state.creator;
        if (!ctx) return;
        const p = ctx.profile || {};
        const creator = {
          user_id: ctx.userId,
          name: p.name || state.params.name || '创作者',
          avatar: p.avatar || '',
          role: Array.isArray(p.roles) && p.roles.length ? p.roles[0] : '创作者',
          description: p.description || '',
          fans_num: p.fans_num === null || p.fans_num === undefined ? null : p.fans_num,
        };
        const was = state.follows.some((f) => String(f.user_id) === String(ctx.userId));
        try {
          state.follows = await window.hongguo.follows.toggle(creator);
          showToast(was ? '已取消关注' : '已关注，可在「我的主页 - 我的关注」查看', was ? 'info' : 'success');
          if (isLoggedIn()) {
            syncCloudWrite('关注', () => window.hongguo.cloud.setFollow({ userId: creator.user_id, following: !was }));
          }
          renderCreatorContent(true);
        } catch (e) {
          showToast((e && e.message) || '关注操作失败', 'error');
        }
      } else if (action === 'discover-tab') {
        state.discoverTab = el.dataset.tab || '8';
        renderDiscover(false);
      } else if (action === 'discover-refresh') {
        state.discoverCache.delete(state.discoverTab || '8');
        renderDiscover(true);
      } else if (action === 'me-nav') {
        navigateRoot(el.dataset.page || 'home');
      } else if (action === 'me-open-account') {
        const target = el.dataset.target;
        if (target === 'favorites') {
          state.favoritesTab = 'account-favorites';
          navigateRoot('favorites');
        } else if (target === 'likes') {
          state.favoritesTab = 'account-likes';
          navigateRoot('favorites');
        } else if (target === 'history') {
          state.historyTab = 'account-history';
          navigateRoot('history');
        }
      } else if (action === 'me-open-local') {
        const page = el.dataset.page === 'favorites' ? 'favorites' : 'history';
        if (page === 'favorites') state.favoritesTab = el.dataset.tab === 'local-likes' ? 'local-likes' : 'local';
        else state.historyTab = 'local';
        navigateRoot(page);
      } else if (action === 'follow-remove') {
        const uid = el.dataset.userId || '';
        const f = state.follows.find((x) => String(x.user_id) === String(uid));
        if (f) {
          try {
            state.follows = await window.hongguo.follows.toggle(f);
            showToast('已取消关注', 'info');
            if (isLoggedIn()) {
              syncCloudWrite('关注', () => window.hongguo.cloud.setFollow({ userId: f.user_id, following: false }));
            }
            if (state.page === 'me') renderMe();
            if (state.page === 'creator') renderCreatorContent(true);
          } catch (e) {
            showToast((e && e.message) || '操作失败', 'error');
          }
        }
      } else if (action === 'cloud-toggle-sync') {
        if (!isLoggedIn() || state.cloud.busy) return;
        state.cloud.busy = true;
        updateCloudSyncUI();
        try {
          const next = await window.hongguo.cloud.setProgressSync(!state.cloud.syncEnabled);
          applyCloudStatus(next);
          showToast(next.syncEnabled ? '已开启云端观看进度同步' : '已关闭云端观看进度同步', next.syncEnabled ? 'success' : 'info');
          if (next.syncEnabled) {
            window.hongguo.cloud.uploadLocalHistory()
              .then((r) => {
                if (r && r.uploaded > 0) showToast(`已补传 ${r.uploaded} 条本机观看历史`, 'success');
              })
              .catch(() => {});
          }
        } catch (e) {
          state.cloud.busy = false;
          updateCloudSyncUI();
          showToast((e && e.message) || '云端同步设置失败', 'error');
        }
      } else if (action === 'cloud-upload-history') {
        if (!isLoggedIn()) return;
        const btn = el;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          const r = await window.hongguo.cloud.uploadLocalHistory();
          const uploaded = Number(r && r.uploaded) || 0;
          const skipped = Number(r && r.skipped) || 0;
          if (uploaded > 0) {
            showToast(`已补传 ${uploaded} 条本机历史到云端${skipped ? `，跳过 ${skipped} 条已是最新` : ''}`, 'success');
            for (const kind of ['history']) {
              const slot = state.accountLib[kind];
              if (slot) { slot.loaded = false; slot.error = ''; }
            }
          } else {
            showToast(skipped ? `云端已是最新，无需补传（跳过 ${skipped} 条）` : '没有可补传的本机观看历史', 'info');
          }
        } catch (e) {
          showToast((e && e.message) || '补传本机历史失败', 'error');
        } finally {
          updateCloudSyncUI();
        }
      } else if (action === 'me-refresh-account') {
        refreshCloudStatus();
        for (const kind of ['favorites', 'likes', 'history']) {
          const slot = state.accountLib[kind];
          if (slot) { slot.loading = true; slot.error = ''; }
        }
        if (state.page === 'me') renderMe();
        const snap = await syncAccountSnapshot(true, { silent: true });
        for (const kind of ['favorites', 'likes', 'history']) {
          const slot = state.accountLib[kind];
          if (slot) slot.loading = false;
        }
        if (state.accountSyncOffline) showToast('账号同步暂时不可用，当前显示上次缓存的数据', 'error');
        else if (snap) showToast('账号数据已同步', 'success');
        rerenderAccountViews();
      } else if (action === 'settings') {
        openSettings('playback');
      } else if (action === 'auth-login') {
        await doLogin();
        if (state.page === 'me') renderMe();
      } else if (action === 'auth-logout') {
        doLogout();
      } else if (action === 'go-home') {
        navigateRoot('home');
      } else if (action === 'refresh-feed') {
        renderHome(true);
      } else if (action === 'home-channel') {
        state.homeChannel = el.dataset.channel || 'recommend';
        state.homeCatPage = 1;
        renderHome();
      } else if (action === 'home-cat-prev') {
        if (state.homeCatPage > 1) {
          state.homeCatPage--;
          renderHome();
        }
      } else if (action === 'home-cat-next') {
        state.homeCatPage++;
        renderHome();
      } else if (action === 'hero-play') {
        await openCardSeries(el.dataset.seriesId, 0);
      } else if (action === 'open-detail') {
        navigate('detail', { seriesId: el.dataset.seriesId });
      } else if (action === 'favorite-resume' || action === 'resume-latest') {
        await resumeSeriesFromLibrary(el.dataset.seriesId);
      } else if (action === 'continue-history') {
        await continueHistoryEntry(el.dataset.seriesId);
      } else if (action === 'rank-board') {
        state.rankBoard = el.dataset.board;
        state.rankPage = 1;
        renderRank();
      } else if (action === 'rank-prev') {
        if (state.rankPage > 1) {
          state.rankPage--;
          renderRank();
        }
      } else if (action === 'rank-next') {
        state.rankPage++;
        renderRank();
      } else if (action === 'cat-channel') {
        state.catRoute = el.dataset.route;
        state.catSub = '';
        state.catPage = 1;
        renderCategory();
      } else if (action === 'cat-genre') {
        state.catSub = el.dataset.slug || '';
        state.catPage = 1;
        renderCategory();
      } else if (action === 'cat-prev') {
        if (state.catPage > 1) {
          state.catPage--;
          renderCategory();
        }
      } else if (action === 'cat-next') {
        state.catPage++;
        renderCategory();
      } else if (action === 'search-hist-clear') {
        clearSearchHistory();
        if (state.page === 'search' && !String((state.params && state.params.query) || '').trim()) renderSearchLanding();
        else if (els.searchInput && document.activeElement === els.searchInput) renderSearchDropdown();
        showToast('已清空搜索历史', 'info');
      } else if (action === 'search-word') {
        submitGlobalSearch(el.dataset.word);
      } else if (action === 'search-prev') {
        const p = Math.max(1, (Number(state.params.page) || 1) - 1);
        if (p !== (Number(state.params.page) || 1)) goSearch(state.params.query, p);
      } else if (action === 'search-next') {
        const p = (Number(state.params.page) || 1) + 1;
        if (p <= state.searchTotalPages) goSearch(state.params.query, p);
      } else if (action === 'search-retry') {
        renderSearch();
      } else if (action === 'back') {
        goBack();
      } else if (action === 'detail-play') {
        await playFromDetail(Number(el.dataset.epIndex) || 0);
      } else if (action === 'ep-click') {
        const idx = Number(el.dataset.epIndex) || 0;
        updateEpSummary(idx);
        await playFromDetail(idx);
      } else if (action === 'detail-range') {
        state.detailRangeStart = clampEpisodeRange(Number(el.dataset.start) || 0, state.currentDetail ? state.currentDetail.episodes.length : 0);
        renderDetailContent();
        const sec = $('.detail-ep-section');
        if (sec && sec.scrollIntoView) {
          try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
        }
      } else if (action === 'detail-refresh-episodes') {
        await refreshDetailEpisodes();
      } else if (action === 'toggle-like') {
        await toggleLikeSeries(el.dataset.seriesId || (state.currentDetail && state.currentDetail.series.series_id) || '');
      } else if (action === 'toggle-fav') {
        await toggleFavoriteSeries(el.dataset.seriesId);
      } else if (action === 'like-remove') {
        await toggleLikeSeries(el.dataset.seriesId || '');
      } else if (action === 'fav-remove') {
        e.stopPropagation();
        try {
          state.favorites = await window.hongguo.favorites.remove(el.dataset.seriesId);
          if (state.page === 'favorites') renderFavorites();
          showToast('已移出我的片单', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'history-play') {
        await continueHistoryEntry(el.dataset.seriesId);
      } else if (action === 'history-remove') {
        try {
          state.history = await window.hongguo.history.remove(el.dataset.seriesId);
          renderHistory();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'history-clear') {
        confirmDialog({
          title: '清空观看记录',
          text: '确定要清空本地保存的全部观看记录吗？此操作不会影响下载的文件。',
          confirmText: '清空',
          danger: true,
          onConfirm: async () => {
            state.history = await window.hongguo.history.clear();
            closeModal();
            renderHistory();
            showToast('观看记录已清空', 'success');
          },
        });
      } else if (action === 'fav-folder') {
        favViewState().folder = el.dataset.folder || 'all';
        renderFavorites();
      } else if (action === 'fav-filter-reset') {
        state.favView = { folder: 'all', query: '', sort: 'recent' };
        renderFavorites();
      } else if (action === 'fav-note-edit') {
        e.stopPropagation();
        const sid = String(el.dataset.seriesId || '');
        const f = (state.favorites || []).find((x) => String(x.series_id) === sid);
        if (!f) return;
        openTextDialog({
          title: '片单备注',
          label: `给《${f.series_name || '这部短剧'}》写一句备注，留空保存可清除备注`,
          value: f.note || '',
          placeholder: '例如：等更新完一起看 / 第 12 集高能',
          maxlength: 200,
          confirmText: '保存备注',
          onOk: async (val) => {
            await setFavMeta(sid, { note: val });
            showToast(val ? '备注已保存' : '备注已清除', 'success');
          },
        });
      } else if (action === 'fav-folder-pick') {
        e.stopPropagation();
        openFolderDialog(String(el.dataset.seriesId || ''));
      } else if (action === 'fav-folder-rename') {
        const from = String(el.dataset.folder || '');
        if (!from) return;
        openTextDialog({
          title: '重命名分组',
          label: `把分组「${from}」改名为（留空则并回未分组）`,
          value: from,
          maxlength: 30,
          confirmText: '保存',
          onOk: async (val) => {
            const to = String(val || '').trim();
            if (to === '__none') { showToast('这个名称不可用，请换一个', 'info'); return; }
            try {
              state.favorites = await window.hongguo.favorites.renameFolder(from, to);
              if (favViewState().folder === from) favViewState().folder = to || 'all';
              if (state.page === 'favorites') renderFavorites();
              showToast(to ? `已改名为「${to}」` : '已并回未分组', 'success');
            } catch (err) {
              showToast((err && err.message) || '重命名失败，请稍后重试', 'error');
            }
          },
        });
      } else if (action === 'fav-folder-delete') {
        const from = String(el.dataset.folder || '');
        if (!from) return;
        confirmDialog({
          title: '删除分组',
          text: `删除分组「${from}」后，组内的剧会回到「未分组」，收藏本身不受影响。`,
          confirmText: '删除分组',
          danger: true,
          onConfirm: async () => {
            try {
              state.favorites = await window.hongguo.favorites.renameFolder(from, '');
              if (favViewState().folder === from) favViewState().folder = 'all';
              if (state.page === 'favorites') renderFavorites();
              showToast('分组已删除，组内短剧已回到未分组', 'success');
            } catch (err) {
              showToast((err && err.message) || '删除分组失败，请稍后重试', 'error');
            }
          },
        });
      } else if (action === 'favorites-tab') {
        const tab = el.dataset.tab;
        if (['account-favorites', 'account-likes', 'local', 'local-likes'].includes(tab)) {
          state.favoritesTab = tab;
          renderFavorites();
        }
      } else if (action === 'history-tab') {
        state.historyTab = el.dataset.tab === 'account-history' ? 'account-history' : 'local';
        renderHistory();
      } else if (action === 'account-refresh') {
        const kind = ['favorites', 'likes', 'history'].includes(el.dataset.kind) ? el.dataset.kind : '';
        if (kind) loadAccountLibrary(kind, { force: true });
      } else if (action === 'account-more') {
        const kind = ['favorites', 'likes', 'history'].includes(el.dataset.kind) ? el.dataset.kind : '';
        if (kind) loadAccountLibrary(kind, { more: true });
      } else if (action === 'account-history-play') {
        await continueAccountHistoryEntry(el.dataset.seriesId);
      } else if (action === 'dl-open-file') {
        try {
          await window.hongguo.downloads.openFile(el.dataset.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-open-dir') {
        try {
          await window.hongguo.downloads.openDir();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-open-folder') {
        try {
          await window.hongguo.downloads.openFolder(el.dataset.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-retry') {
        try {
          state.downloads = await window.hongguo.downloads.retry(el.dataset.id);
          updateDownloadBadge();
          renderDownloads();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-pause') {
        try {
          state.downloads = await window.hongguo.downloads.pause(el.dataset.id);
          updateDownloadBadge();
          renderDownloads();
          showToast('正在暂停下载，断点会保留', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-resume') {
        try {
          state.downloads = await window.hongguo.downloads.resume(el.dataset.id);
          updateDownloadBadge();
          renderDownloads();
          showToast('已继续下载，将从断点续传', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-remove') {
        try {
          state.downloads = await window.hongguo.downloads.remove(el.dataset.id);
          updateDownloadBadge();
          renderDownloads();
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'dl-clear') {
        try {
          state.downloads = await window.hongguo.downloads.clearCompleted();
          updateDownloadBadge();
          renderDownloads();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    els.view.addEventListener('mouseover', (e) => {
      const btn = e.target.closest('.ep-btn');
      if (!btn || state.page !== 'detail') return;
      const idx = Number(btn.dataset.epIndex);
      if (!Number.isNaN(idx)) updateEpSummary(idx);
    });

    els.view.addEventListener('scroll', scheduleAutoLoadCheck, { passive: true });

    // 通知/反馈详情弹窗（独立于通知抽屉，避免相互重建闪烁）
    const siteDetailRoot = $('#site-detail-root');
    if (siteDetailRoot) {
      siteDetailRoot.addEventListener('click', (e) => {
        const el = e.target.closest('[data-action], [data-detail-action]');
        if (!el) return;
        if (el.dataset.action === 'site-detail-close') {
          if (el.classList.contains('site-detail-mask') && e.target !== el) return;
          closeSiteDetail();
          return;
        }
        if (el.dataset.detailAction === 'feedback') {
          const id = Number(el.dataset.id) || 0;
          const fb = (state.site.feedbacks || []).find((x) => Number(x.id) === id);
          if (fb) openSiteDetail('feedback', fb);
        }
      });
    }

    // 键盘：详情弹窗 Esc 关闭；通知/反馈条目支持 Enter/Space 打开详情
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.siteDetail) {
        e.preventDefault();
        closeSiteDetail();
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches) {
        const target = e.target.closest && e.target.closest('.fb-history-item, .notif-item');
        if (target) {
          e.preventDefault();
          target.click();
        }
      }
    }, true);

    // 弹窗内事件
    $('#modal-root').addEventListener('click', async (e) => {
      const el = e.target.closest('[data-action]');
      if (!el) return;
      const action = el.dataset.action;
      if (state.notificationOpen) { if (await handleNotificationAction(action, el)) return; }
      if (action === 'modal-mask' && e.target === el) return closeModal();
      if (action === 'modal-close' || action === 'login-close') return closeModal();
      if (action === 'login-tab') {
        const lm = state.loginModal;
        if (!lm) return;
        const tab = el.dataset.tab === 'qr' ? 'qr' : 'sms';
        lm.tab = tab;
        lm.error = '';
        lm.info = '';
        syncLoginTabDom();
        syncLoginMessageDom();
        if (tab === 'qr' && !lm.qrDataUrl && !lm.qrBusy) startLoginQr(false);
        return;
      }
      if (action === 'login-refresh-qr') {
        if (state.loginModal) {
          state.loginModal.error = '';
          state.loginModal.info = '';
          syncLoginMessageDom();
        }
        startLoginQr(true);
        return;
      }
      if (action === 'login-send-code') return loginSendCode();
      if (action === 'login-submit') return loginSubmit();
      if (action === 'modal-text-ok') {
        const input = $('#modal-text-input');
        const val = input ? String(input.value || '').trim() : '';
        const fn = state.modalText;
        state.modalText = null;
        closeModal();
        if (typeof fn === 'function') {
          try { await fn(val); } catch (err) { showToast((err && err.message) || '保存失败', 'error'); }
        }
        return;
      }
      if (action === 'sleep-minutes') {
        setSleepMinutes(Number(el.dataset.minutes) || 0);
        return;
      }
      if (action === 'sleep-episode') {
        setSleepAfterEpisode();
        return;
      }
      if (action === 'sleep-cancel') {
        clearSleepTimer(false);
        closeModal();
        return;
      }
      if (action === 'mobile-copy') {
        const ok = await copyText(state.mobileUrl || '');
        showToast(ok ? '手机访问地址已复制' : '复制失败，请手动复制', ok ? 'success' : 'error');
        return;
      }
      if (action === 'mobile-close') {
        state.mobileUrl = '';
        try { await window.hongguo.mobile.close(); } catch (_) {}
        closeModal();
        showToast('已关闭手机扫码看 / 遥控，原链接已失效', 'info');
        return;
      }
      if (action === 'watch-qr-copy') {
        const ok = await copyText(state.watch.inviteUrl || '');
        showToast(ok ? '邀请链接已复制' : '复制失败，请手动复制', ok ? 'success' : 'error');
        return;
      }
      if (action === 'batch-dl-ok') {
        const sEl = $('#batch-dl-start');
        const eEl = $('#batch-dl-end');
        const dEl = $('#batch-dl-def');
        const from = Number((sEl && sEl.value) || 0);
        const to = Number((eEl && eEl.value) || 0);
        const def = String((dEl && dEl.value) || '720p');
        closeModal();
        await enqueueBatchDownload(from, to, def);
        return;
      }
      if (action === 'fav-folder-set' || action === 'fav-folder-new-ok') {
        const sid = state.modalFavSid;
        const newInput = $('#fav-new-folder-input');
        let folder = action === 'fav-folder-set' ? String(el.dataset.folder || '') : String((newInput && newInput.value) || '').trim().slice(0, 30);
        if (action === 'fav-folder-new-ok' && !folder) { showToast('请先输入分组名', 'info'); return; }
        if (folder === '__none') folder = '';
        closeModal();
        if (sid) {
          await setFavMeta(sid, { folder });
          const saved = (state.favorites || []).find((x) => String(x.series_id) === String(sid));
          if (state.page === 'favorites' && saved) showToast(saved.folder ? `已移到「${saved.folder}」` : '已设为未分组', 'success');
        }
        return;
      }
      if (action === 'update-check' || action === 'update-download' || action === 'update-apply' || action === 'open-datadir' || action === 'site-repair') { await handleSettingsUtilityAction(action); return; }
      if (action === 'modal-confirm') {
        const fn = state.modalConfirm;
        state.modalConfirm = null;
        if (typeof fn === 'function') {
          try {
            await fn();
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
        const modalRoot = $('#modal-root');
        if (modalRoot && !state.modalConfirm && !state.loginModal && !state.notificationOpen && modalRoot.querySelector('.confirm-text')) {
          modalRoot.innerHTML = '';
        }
      }
    });

    $('#modal-root').addEventListener('input', (e) => {
      const lm = state.loginModal;
      if (!lm) return;
      if (e.target && e.target.id === 'login-phone-input') {
        lm.phone = String(e.target.value || '').replace(/\D/g, '').slice(0, 11);
        if (e.target.value !== lm.phone) e.target.value = lm.phone;
        if (lm.error) {
          lm.error = '';
          syncLoginMessageDom();
        }
      } else if (e.target && e.target.id === 'login-code-input') {
        lm.code = String(e.target.value || '').replace(/\D/g, '').slice(0, 8);
        if (e.target.value !== lm.code) e.target.value = lm.code;
        if (lm.error) {
          lm.error = '';
          syncLoginMessageDom();
        }
      }
    });

    $('#modal-root').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && (e.target.id === 'modal-text-input' || e.target.id === 'fav-new-folder-input')) {
        e.preventDefault();
        const btn = $('#modal-root').querySelector(e.target.id === 'modal-text-input' ? '[data-action="modal-text-ok"]' : '[data-action="fav-folder-new-ok"]');
        if (btn) btn.click();
        return;
      }
      if (e.key === 'Escape' && !state.loginModal && !state.notificationOpen && (state.modalConfirm || state.modalText || state.modalFavSid)) {
        e.preventDefault();
        closeModal();
        return;
      }
      const lm = state.loginModal;
      if (!lm) return;
      if (e.key === 'Enter' && lm.tab === 'sms') {
        e.preventDefault();
        if (e.target && e.target.id === 'login-code-input') loginSubmit();
        else if (e.target && e.target.id === 'login-phone-input') {
          const codeInput = $('#login-code-input');
          if (codeInput) {
            try { codeInput.focus({ preventScroll: true }); } catch (_) {}
          }
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });

    // 用户协议弹窗
    const agreementRoot = $('#agreement-root');
    if (agreementRoot) {
      agreementRoot.addEventListener('change', (e) => {
        const t = e.target;
        if (t && t.id === 'agreement-accept-check' && state.agreementModal) {
          state.agreementModal.checked = !!t.checked;
          const btn = agreementRoot.querySelector('[data-action="agreement-accept"]');
          if (btn) btn.disabled = !t.checked || !!state.agreementModal.busy;
        }
      });
      agreementRoot.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-action]');
        if (!el) return;
        const action = el.dataset.action;
        if (action === 'agreement-accept') { await acceptAgreementModal(); return; }
        if (action === 'agreement-close') { state.agreementModal = null; renderAgreementModal(); return; }
        if (action === 'agreement-decline') {
          try {
            if (window.hongguo.app && window.hongguo.app.quit) await window.hongguo.app.quit();
            else showToast('请手动关闭客户端', 'info');
          } catch (_) {
            showToast('请手动关闭客户端', 'info');
          }
          return;
        }
      });
    }

    // 检测到更新弹窗
    const updateDialogRoot = $('#update-dialog-root');
    if (updateDialogRoot) {
      updateDialogRoot.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-action]');
        if (!el) return;
        const action = el.dataset.action;
        if (action === 'update-dialog-dismiss') { closeUpdateDialog(true); return; }
        if (action === 'update-dialog-settings') { closeUpdateDialog(true); openSettings('update'); return; }
        if (action === 'update-dialog-download') { await handleSettingsUtilityAction('update-download'); return; }
        if (action === 'update-dialog-apply') { closeUpdateDialog(true); await handleSettingsUtilityAction('update-apply'); return; }
      });
    }

    // 图片加载失败占位（捕获阶段）：App 书城/创作者作品的 HEIC 封面失败时回退到官网封面
    document.addEventListener(
      'error',
      (e) => {
        const t = e.target;
        if (!t || t.tagName !== 'IMG') return;
        const sid = t.dataset ? t.dataset.coverSeries : '';
        const tried = t.dataset ? t.dataset.coverFallbackApplied : '';
        if (sid && !tried) {
          t.dataset.coverFallbackApplied = '1';
          window.hongguo.api
            .getCover(sid)
            .then((cover) => {
              if (!cover) {
                t.dataset.coverFallbackApplied = 'failed';
                t.classList.add('img-error');
                return;
              }
              t.dataset.coverFallbackApplied = 'fallback';
              t.src = imgUrl(cover);
            })
            .catch(() => {
              t.dataset.coverFallbackApplied = 'failed';
              t.classList.add('img-error');
            });
          return;
        }
        if (t.dataset && tried) t.classList.add('img-error');
      },
      true
    );

    // 订阅主进程事件
    window.hongguo.history.onUpdate((list) => {
      state.history = Array.isArray(list) ? list : [];
      if (state.page === 'home' || state.page === 'history') renderPage();
    });
    window.hongguo.downloads.onUpdate((list) => {
      state.downloads = Array.isArray(list) ? list : [];
      updateDownloadBadge();
      if (state.page === 'downloads') renderDownloads();
    });
    window.hongguo.auth.onUpdate((profile) => {
      applyAuthProfile(profile, { notify: true });
    });
    window.hongguo.cloud.onUpdate((st) => {
      applyCloudStatus(st);
    });
    window.hongguo.cloud.onProgress((progress) => {
      if (!progress) return;
      state.cloud.progress = {
        pending: Number(progress.pending) || 0,
        uploading: !!progress.uploading,
        lastUpload: progress.lastUpload || state.cloud.progress.lastUpload,
      };
      if (progress.enabled !== undefined) state.cloud.syncEnabled = !!progress.enabled;
      if (state.page === 'me') updateCloudSyncUI();
    });
  }

  /* ---------------- 启动 ---------------- */

  async function boot() {
    els.view = $('#view');
    els.playerView = $('#player-view');
    els.shortsView = $('#shorts-view');
    els.playerStage = $('#player-stage');
    els.video = $('#player-video');
    els.danmakuLayer = $('#danmaku-layer');
    els.playerLoading = $('#player-loading');
    els.playerSeriesName = $('#player-series-name');
    els.playerEpisodeName = $('#player-episode-name');
    els.psSeries = $('#ps-series');
    els.psMeta = $('#ps-meta');
    els.psContent = $('#ps-content');
    els.btnPlay = $('#btn-play');
    els.btnDanmaku = $('#btn-danmaku');
    els.btnDownload = $('#btn-download');
    els.volumeSlider = $('#player-volume');
    els.selDef = $('#sel-def');
    els.progressWrap = $('#progress-wrap');
    els.progressPlayed = $('#progress-played');
    els.progressBuffer = $('#progress-buffer');
    els.progressThumb = $('#progress-thumb');
    els.progressTip = $('#progress-tip');
    els.playerTime = $('#player-time');
    els.downloadBadge = $('#download-badge');
    els.titlebarName = $('#titlebar-name');
    els.accountSlot = $('#account-slot');
    els.searchInput = $('#global-search-input');
    els.searchClear = $('#global-search-clear');
    els.searchDropdown = $('#search-dropdown');

    injectIcons(document);
    bindGlobalEvents();
    try {
      if (window.hongguo.update && window.hongguo.update.onStatus) {
        window.hongguo.update.onStatus((st) => applyUpdateStatus(st));
      }
    } catch (_) {}
    try {
      if (window.hongguo.site) {
        window.hongguo.site.onUpdate((payload) => {
          applySiteUpdate(payload || {});
          if (payload && payload.agreement) {
            state.agreement = { ...state.agreement, ...payload.agreement };
            syncAboutAgreementDom();
            maybeShowAgreement(state.agreement);
          }
        });
        window.hongguo.site.info().then((info) => {
          state.site = { ...state.site, ...(info || {}) };
          if (info && info.agreement) {
            state.agreement = { ...state.agreement, ...info.agreement };
            syncAboutAgreementDom();
            maybeShowAgreement(state.agreement);
          }
          updateBellUI();
          refreshSiteNotifications(true);
        }).catch(() => {});
      }
    } catch (_) {}

    try {
      if (window.hongguo.follow) {
        window.hongguo.follow.list().then((res) => applyFollowState(res)).catch(() => {});
        window.hongguo.follow.onUpdate((res) => applyFollowState(res));
        window.hongguo.follow.onOpen((payload) => {
          if (payload && payload.seriesId) navigate('detail', { seriesId: payload.seriesId });
        });
        setTimeout(() => { refreshFollowNotices(false); }, 12000);
        setInterval(() => { refreshFollowNotices(false); }, 3 * 60 * 60 * 1000);
      }
    } catch (_) {}
    try {
      const [settings, history, downloads, info, profile, favorites, likes, follows, stats, cloudStatus, updateStatus] = await Promise.all([
        window.hongguo.settings.get(),
        window.hongguo.history.get(),
        window.hongguo.downloads.list(),
        window.hongguo.app.info(),
        window.hongguo.auth.getProfile().catch(() => null),
        window.hongguo.favorites.get().catch(() => []),
        window.hongguo.likes.get().catch(() => []),
        window.hongguo.follows.get().catch(() => []),
        window.hongguo.stats.get().catch(() => ({ days: {}, total: 0 })),
        window.hongguo.cloud.status().catch(() => null),
        window.hongguo.update && window.hongguo.update.status ? window.hongguo.update.status().catch(() => null) : null,
      ]);
      state.settings = { ...state.settings, ...(settings || {}) };
      state.history = history || [];
      state.downloads = downloads || [];
      state.appInfo = { ...state.appInfo, ...(info || {}) };
      if (updateStatus) {
        applyUpdateStatus(updateStatus);
        const lr = updateStatus.lastApplyResult;
        if (lr && lr.ok === false && Date.now() - Number(lr.time || 0) < 7 * 24 * 3600 * 1000) {
          setTimeout(() => {
            showToast(`上次更新未完成：${lr.error || '未知错误'}（详见 data/update-apply.log）`, 'error');
          }, 1600);
        }
      }
      state.profile = profile || null;
      if (cloudStatus) {
        state.cloud = {
          ...state.cloud,
          signedIn: !!cloudStatus.signedIn,
          syncEnabled: !!cloudStatus.syncEnabled,
          progress: cloudStatus.progress ? { ...state.cloud.progress, ...cloudStatus.progress } : state.cloud.progress,
          error: cloudStatus.error || '',
        };
      }
      if (isLoggedIn()) {
        state.favoritesTab = 'account-favorites';
        state.historyTab = 'account-history';
      }
      state.favorites = Array.isArray(favorites) ? favorites : [];
      state.likes = Array.isArray(likes) ? likes : [];
      state.follows = Array.isArray(follows) ? follows : [];
      state.stats = stats || { days: {}, total: 0 };
      applyTheme();
      try {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        if (mq && mq.addEventListener) mq.addEventListener('change', () => applyTheme());
      } catch (_) {}
      els.selDef.value = state.settings.definition || '720p';
      const footNote = $('.foot-note');
      if (footNote && state.appInfo.version) {
        footNote.innerHTML = `非官方桌面客户端 v${esc(state.appInfo.version)}<br />仅供个人学习研究`;
      }
    } catch (e) {
      console.error('初始化数据失败', e);
    }
    renderAccountSlot();
    updateDownloadBadge();
    if (isLoggedIn()) setTimeout(() => { syncAccountSnapshot(false, { silent: true }); }, 120);
    // 默认进入抖音式沉浸刷剧流，首页推荐仍在侧栏可切换
    state.page = 'shorts';
    state.params = {};
    state.stack = [];
    updateChrome();
    renderPage();
    // 拉取云端用户协议：首次使用或云端版本更新时弹出，同意后才能继续使用
    loadAgreementInfo(false, true).catch(() => {});
    // 启动后读取账号与本机放映厅记录；如果上次是房主且房间仍保留，会自动重连并恢复房间
    setTimeout(() => { watchLoadRecords(true).catch(() => {}); }, 600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();