// @ts-nocheck
/* 红果短剧桌面版 - 渲染进程公共纯函数工具（无状态，挂到 window.HGUtil；需在 app.js 之前加载） */
(function () {
  'use strict';

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n > 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n > 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function fmtSiteTime(v) {
    const str = String(v || '').replace('T', ' ').trim();
    return str ? str.slice(0, 16) : '-';
  }

  function fmtCount(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return String(v || '');
    if (n >= 100000000) return (n / 100000000).toFixed(1) + ' 亿';
    if (n >= 10000) return (n / 10000).toFixed(1) + ' 万';
    return String(n);
  }

  function dateKeyLocal(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function fmtWatchDuration(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    if (n < 60) return `${n} 秒`;
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    if (h <= 0) return `${m} 分钟`;
    return `${h} 小时 ${m} 分`;
  }

  function watchStatsSummary(stats) {
    const days = (stats && stats.days) || {};
    const today = new Date();
    const todayKey = dateKeyLocal(today);
    const todaySec = Number(days[todayKey]) || 0;
    let weekSec = 0;
    let totalSec = Number(stats && stats.total) || 0;
    if (!totalSec) totalSec = Object.values(days).reduce((a, v) => a + (Number(v) || 0), 0);
    const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
    for (let i = 0; i < 7; i++) {
      const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
      weekSec += Number(days[dateKeyLocal(d)]) || 0;
    }
    let streak = 0;
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // 今天没看时，连续天数从昨天开始算（避免刚打开页面显示断签）
    if (!(Number(days[dateKeyLocal(cursor)]) > 0)) cursor.setDate(cursor.getDate() - 1);
    while ((Number(days[dateKeyLocal(cursor)]) || 0) > 0 && streak < 400) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }
    const heat = [];
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 111);
    const maxDay = Math.max(1, ...Object.values(days).map((v) => Number(v) || 0));
    for (let i = 0; i < 112; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dateKeyLocal(d);
      const sec = Number(days[key]) || 0;
      const level = sec <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((sec / maxDay) * 4)));
      heat.push({ key, sec, level, label: `${key} · ${fmtWatchDuration(sec)}` });
    }
    return { todaySec, weekSec, totalSec, streak, heat };
  }

  function friendlyPlayError(err) {
    const m = (err && err.message) || String(err || '');
    if (/上游播放接口连续|已暂停请求|PLAYBACK_CIRCUIT_OPEN/.test(m)) {
      return '上游本次没有返回片源（空响应），已自动更换线路；请点击“重试”';
    }
    if (/protected_playback_unavailable|protected_playback|HTTP 40[13]|401|403/.test(m)) {
      return '该集暂不可播放（可能需要登录或在官方 App 观看）';
    }
    if (/timeout|network|fetch failed|ECONN|ENOTFOUND/i.test(m)) return '网络异常，请稍后重试';
    return m || '播放失败';
  }

  window.HGUtil = {
    esc,
    fmtTime,
    fmtSize,
    fmtSiteTime,
    fmtCount,
    dateKeyLocal,
    fmtWatchDuration,
    watchStatsSummary,
    friendlyPlayError,
  };
})();
