// @ts-nocheck
'use strict';

/**
 * 红果账号云端同步适配层（移植自 jackotom/hongguo-drama，GPL-3.0-only）。
 * 负责复用现有官网登录 Cookie 建立 App 账号会话，并暴露进度上报、历史/收藏/点赞/关注/预约等能力。
 */
const path = require('path');

let service = null;
let logFn = () => {};
let onProgressCb = () => {};
let lastProgress = { pending: 0, uploading: false, lastUpload: null };

function safeProgress(progress) {
  if (!progress) return { pending: 0, uploading: false, lastUpload: null };
  return {
    pending: Number(progress.pending) || 0,
    uploading: !!progress.uploading,
    lastUpload: progress.lastUpload || null,
  };
}

function decorate(st) {
  if (!st || typeof st !== 'object') return st;
  return {
    ...st,
    syncEnabled: !!(st.progress && st.progress.syncId) || !!(st.signedIn && lastProgress.enabled),
    progress: st.progress ? safeProgress(st.progress) : { ...lastProgress },
  };
}

function init(dataDir, options = {}) {
  if (service) return service;
  const { createAccountService } = require('../../vendor/drama/account-session');
  let electronSafeStorage = null;
  try { electronSafeStorage = require('electron').safeStorage || null; } catch (_) {}
  const safeStorage = options.safeStorage || electronSafeStorage;
  logFn = options.log || (() => {});
  onProgressCb = options.onProgress || (() => {});
  service = createAccountService({
    filePath: path.join(dataDir, 'account-session.bin'),
    safeStorage,
    ...(options.webRequest ? { webRequest: options.webRequest } : {}),
    ...(options.accountRequest ? { accountRequest: options.accountRequest } : {}),
    ...(options.identityRequest ? { identityRequest: options.identityRequest } : {}),
    onAccountExpired: () => {
      try { onProgressCb({ expired: true, ...lastProgress }); } catch (_) {}
    },
    onProgress: (progress) => {
      lastProgress = safeProgress(progress);
      lastProgress.enabled = !!(progress && progress.syncId);
      try { onProgressCb({ ...lastProgress }); } catch (_) {}
    },
  });
  return service;
}

function requireService() {
  if (!service) throw new Error('账号同步服务尚未初始化');
  return service;
}

async function status() {
  const st = await requireService().status();
  return decorate(st);
}

/** 当前登录页的 Cookie 没有对应 App 会话时，用 Cookie 验证并建立云端会话。 */
async function adoptWebSession(cookie, options = {}) {
  const svc = requireService();
  const current = await svc.status();
  if (current && current.signedIn) {
    if (!options.force && !(options.accountId && String(current.account.id) !== String(options.accountId))) {
      return decorate(current);
    }
    try { await svc.logout(); } catch (_) {}
  }
  const raw = String(cookie || '');
  if (!/(?:^|;\s*)(?:sessionid|sessionid_ss)=/.test(raw)) {
    throw new Error('未找到完整的登录 Cookie，请重新登录');
  }
  const res = await svc.completeWebLogin(raw);
  if (res && res.signedIn && options.autoEnable !== false) {
    try {
      const enabled = svc.setProgressSync(res.account.id, true);
      return decorate({ ...res, ...enabled, status: 'signed-in' });
    } catch (e) {
      logFn('[cloud] enable progress sync failed: ' + (e && e.message));
    }
  }
  return decorate(res);
}

async function setProgressSync(enabled) {
  const svc = requireService();
  const st = await svc.status();
  if (!st || !st.signedIn || !st.account) throw new Error('请先登录红果账号');
  const res = svc.setProgressSync(st.account.id, !!enabled);
  lastProgress.enabled = !!enabled;
  return decorate(res);
}

async function logout() {
  const svc = requireService();
  lastProgress = { pending: 0, uploading: false, lastUpload: null };
  return svc.logout();
}

async function reportProgress(payload = {}) {
  const svc = requireService();
  const st = await svc.status();
  if (!st || !st.signedIn || !st.progress || !st.progress.syncId) {
    return { success: true, queued: false, signedIn: !!(st && st.signedIn), syncEnabled: false };
  }
  const seriesId = String(payload.seriesId || '');
  const index = Number(payload.index) || 0;
  const seconds = Number(payload.seconds) || 0;
  const duration = Number(payload.duration) || 0;
  const total = Math.max(index, Number(payload.episodeCount) || 0);
  const currentVid = String(payload.currentVid || '');
  if (!/^\d{6,30}$/.test(seriesId) || index < 1 || !/^\d{1,30}$/.test(currentVid)) {
    return { success: false, queued: false, error: '观看进度参数不完整' };
  }
  const episodes = [];
  for (let i = 0; i < total; i++) {
    episodes.push({ vid: i === index - 1 ? currentVid : '', vid_index: i + 1 });
  }
  const series = {
    series_id: seriesId,
    series_title: String(payload.seriesTitle || ''),
    episodes,
  };
  try {
    const task = svc.reportProgress(st.progress.syncId, series, index, seconds, duration);
    // 不阻塞播放进度保存；上传状态通过 onProgress 推送
    Promise.resolve(task).catch((e) => logFn('[cloud] reportProgress failed: ' + (e && e.message)));
    return { success: true, queued: true };
  } catch (e) {
    return { success: false, queued: false, error: (e && e.message) || '进度同步失败' };
  }
}

async function uploadLocalHistory(accountId, items) {
  const svc = requireService();
  const st = await svc.status();
  if (!st || !st.signedIn || !st.account) throw new Error('请先登录红果账号');
  const id = String(accountId || st.account.id);
  const mapped = (Array.isArray(items) ? items : []).map((row) => ({
    series_id: String(row.series_id || ''),
    series_title: String(row.series_name || row.series_title || ''),
    item_id: String(row.item_id || ''),
    vid_index: Number(row.item_index || row.vid_index) || 0,
    currentTime: Number(row.progress) || 0,
    duration: Number(row.duration) || 0,
    total: Number(row.episode_total || row.total) || 0,
    updatedAt: Number(row.updated_at || row.updatedAt) || Date.now(),
  }));
  return svc.uploadLocalHistory(id, mapped);
}

async function history(refresh = false) {
  return decorate(await requireService().history({ refresh: !!refresh }));
}

async function favorites() {
  return decorate(await requireService().favorites());
}

async function favoriteFolder(folderId, folderName = '') {
  return decorate(await requireService().favoriteFolder(folderId, folderName));
}

async function setFavorite(seriesId, favorite = true) {
  return decorate(await requireService().setFavorite(seriesId, favorite !== false));
}

async function moveFavorite(options = {}) {
  return decorate(await requireService().moveFavorite(options));
}

async function createFolder(name) {
  return decorate(await requireService().createFolder(name));
}

async function renameFolder(folderId, name) {
  return decorate(await requireService().renameFolder(folderId, name));
}

async function deleteFolders(folderIds) {
  return decorate(await requireService().deleteFolders(folderIds));
}

async function getLikes(options = {}) {
  return decorate(await requireService().getLikes(options));
}

async function setLike(payload = {}) {
  const svc = requireService();
  const res = await svc.setSeriesLike({
    seriesId: String(payload.seriesId || ''),
    videoId: String(payload.videoId || ''),
    liked: payload.liked !== false,
  });
  return { success: true, liked: !!res.liked };
}

async function setFollow(payload = {}) {
  const svc = requireService();
  const res = await svc.setFollowUser({
    userId: String(payload.userId || ''),
    following: payload.following !== false,
  });
  return { success: true, following: !!res.following };
}

async function getReservations(options = {}) {
  return decorate(await requireService().getReservations(options));
}

async function setReservation(payload = {}) {
  return requireService().setReservation({
    itemId: String(payload.itemId || ''),
    reserved: payload.reserved !== false,
  });
}

async function deleteReservations(itemIds) {
  return requireService().deleteReservations(itemIds);
}

async function deleteHistory(seriesIds) {
  return decorate(await requireService().deleteHistory(seriesIds));
}

async function publishInteraction(options = {}) {
  return requireService().publishInteraction(options);
}

async function likeInteraction(options = {}) {
  return requireService().likeInteraction(options);
}

async function deleteInteraction(options = {}) {
  return requireService().deleteInteraction(options);
}

/** 短信登录走官方 App Passport 直连接口，绕开官网页面风控与 DOM 变更。 */
async function getLoginRegions() {
  return requireService().getLoginRegions();
}

async function sendSmsCode(options = {}) {
  return requireService().sendSmsCode(options);
}

async function loginWithSms(options = {}) {
  return requireService().loginWithSms(options);
}

async function verifySmsMfa() {
  return requireService().verifySmsMfa();
}

async function cancelSmsLogin() {
  return requireService().cancelSmsLogin();
}

module.exports = {
  init,
  status,
  adoptWebSession,
  setProgressSync,
  logout,
  reportProgress,
  uploadLocalHistory,
  history,
  favorites,
  favoriteFolder,
  setFavorite,
  moveFavorite,
  createFolder,
  renameFolder,
  deleteFolders,
  getLikes,
  setLike,
  setFollow,
  getReservations,
  setReservation,
  deleteReservations,
  deleteHistory,
  publishInteraction,
  likeInteraction,
  deleteInteraction,
  getLoginRegions,
  sendSmsCode,
  loginWithSms,
  verifySmsMfa,
  cancelSmsLogin,
};