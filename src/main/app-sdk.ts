// @ts-nocheck
'use strict';

/**
 * hongguo-web App SDK 适配层：完整分集约、匿名播放设备注册、取流与离线解密。
 * 所有缓存/设备文件都落在桌面端 data 目录，不写系统盘。
 */
const fs = require('fs');
const path = require('path');

let sdk = null;

function isAppVid(vid) {
  return /^\d{1,30}$/.test(String(vid || ''));
}

function randomDeviceId() {
  // 上游签名要求 10~24 位数字且首位非 0
  let s = String(1 + Math.floor(Math.random() * 9));
  for (let i = 0; i < 15; i++) s += String(Math.floor(Math.random() * 10));
  return s;
}

function isValidDeviceId(value) {
  return /^[1-9]\d{9,23}$/.test(String(value || '').trim());
}

/**
 * 设备身份统一交给 vendor SDK 的 KeyStore 保存（sdk-keys.json）。
 * 这样上游拒绝 device_id 时 SDK 的 rotateDeviceId 能真正生效并持久化；
 * 旧版本写下的 sdk-device-id.txt 只作为首次迁移来源。
 */
function ensureDeviceIdentity(dataDir) {
  const { store: getKeyStore } = require('../../vendor/hg/core/keystore');
  const keyStore = getKeyStore();
  if (isValidDeviceId(keyStore.deviceId())) return keyStore.deviceId();
  let legacy = '';
  try {
    legacy = fs.readFileSync(path.join(dataDir, 'sdk-device-id.txt'), 'utf8').trim();
  } catch (_) {}
  const id = isValidDeviceId(legacy) ? legacy : randomDeviceId();
  keyStore.setDeviceId(id);
  try {
    fs.writeFileSync(path.join(dataDir, 'sdk-device-id.txt'), id + '\n', 'utf8');
  } catch (_) {}
  return id;
}

function init(dataDir) {
  if (sdk) return sdk;
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.HONGGUO_CONFIG = path.join(__dirname, '..', '..', 'vendor', 'hg', 'config.json');
  process.env.HONGGUO_KEYS_FILE = path.join(dataDir, 'sdk-keys.json');
  process.env.HONGGUO_STREAM_CACHE = path.join(dataDir, 'stream-cache');
  // 不再用 HONGGUO_DEVICE_ID 覆盖设备身份：environment 来源会被 SDK 视为不可轮换
  delete process.env.HONGGUO_DEVICE_ID;
  ensureDeviceIdentity(dataDir);

  const Client = require('../../vendor/hg/service/client');
  const HgStream = require('../../vendor/hg/service/stream');
  const AppSource = require('../../vendor/hg/service/app-source');
  const DramaSource = require('../../vendor/drama/app-source');

  sdk = { dataDir, Client, HgStream, AppSource, DramaSource };
  return sdk;
}

function requireSdk() {
  if (!sdk) throw new Error('App SDK 尚未初始化');
  return sdk;
}

const EPISODE_INFLIGHT = new Map();
const EPISODE_MEM = new Map();
const EPISODE_DISK_FRESH_MS = 10 * 60 * 1000;

function episodeCachePath(dataDir, sid) {
  const safe = String(sid || '').replace(/[^0-9A-Za-z_-]/g, '_');
  return path.join(dataDir, 'episodes-cache', `${safe}.json`);
}

function readEpisodeDiskCache(sid, maxAgeMs = 0) {
  try {
    const { dataDir } = requireSdk();
    const raw = JSON.parse(fs.readFileSync(episodeCachePath(dataDir, sid), 'utf8'));
    const payload = raw && raw.payload;
    if (maxAgeMs > 0 && raw && raw.savedAt && Date.now() - Number(raw.savedAt) > maxAgeMs) return null;
    if (payload && Array.isArray(payload.items) && payload.items.length) {
      return { ...payload, cached: true };
    }
  } catch (_) {}
  return null;
}

function writeEpisodeDiskCache(sid, payload) {
  try {
    const { dataDir } = requireSdk();
    const dir = path.join(dataDir, 'episodes-cache');
    fs.mkdirSync(dir, { recursive: true });
    const file = episodeCachePath(dataDir, sid);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), payload }), 'utf8');
    fs.renameSync(tmp, file);
  } catch (_) {}
}

async function getEpisodes(seriesId, options = {}) {
  const sid = String(seriesId);
  const force = !!(options && options.force);
  if (!force) {
    const mem = EPISODE_MEM.get(sid);
    if (mem && Date.now() - mem.at < EPISODE_DISK_FRESH_MS) return mem.payload;
    const fresh = readEpisodeDiskCache(sid, EPISODE_DISK_FRESH_MS);
    if (fresh) {
      EPISODE_MEM.set(sid, { at: Date.now(), payload: fresh });
      return fresh;
    }
  }
  const pending = EPISODE_INFLIGHT.get(sid);
  if (pending) return pending;
  const task = (async () => {
    const { Client, DramaSource } = requireSdk();
    const normalizeItems = (list) => {
      const items = (Array.isArray(list) ? list : [])
        .map((e, i) => ({
          index: i + 1,
          episode_no: Number((e && (e.vid_index || e.episode_no || e.index)) || 0) || i + 1,
          item_id: String((e && (e.vid || e.item_id)) || ''),
          summary: (e && e.title) || '',
          cover: (e && e.cover) || '',
          duration: Number(e && e.duration) || 0,
        }))
        .filter((e) => e.item_id);
      items.sort((a, b) => a.episode_no - b.episode_no);
      items.forEach((e, i) => { e.index = i + 1; });
      return items;
    };
    let lastErr = null;

    // 主链路：红果 App 7.x 的 video_detail/v1（和取流共用同一套匿名播放设备身份）。
    // 旧 multi_video_detail/v1 目前会对新剧持续返回 HTTP 200 + 空 data，不能再作为唯一来源。
    try {
      const detail = await DramaSource.fetchAppEpisodeList(sid);
      const items = normalizeItems(detail && detail.episodes);
      if (items.length) {
        const payload = {
          firstVid: items[0].item_id,
          items,
          count: items.length,
          episode_cnt: Math.max(Number(detail && detail.total) || 0, items.length),
          meta: {
            title: (detail && detail.series_title) || '',
            abstract: (detail && detail.description) || '',
            cover: (detail && detail.cover) || '',
            status: '',
            tags: [],
            category: [],
          },
          source: 'app',
        };
        writeEpisodeDiskCache(sid, payload);
        EPISODE_MEM.set(sid, { at: Date.now(), payload });
        return payload;
      }
      lastErr = new Error('App 详情接口未返回剧集列表');
    } catch (e) {
      lastErr = e;
    }

    // 兼容兜底：旧版 multi_video_detail/v1（旧剧可能仍有数据）。
    try {
      const detail = await Client.getEpisodes(sid);
      const items = normalizeItems(detail && detail.episodes);
      if (items.length) {
        const meta = (detail && detail.meta) || {};
        const payload = {
          firstVid: items[0].item_id,
          items,
          count: items.length,
          episode_cnt: Math.max(Number(meta.episode_cnt) || 0, items.length),
          meta: {
            title: meta.title || '',
            abstract: meta.abstract || '',
            cover: meta.cover || '',
            status: meta.status || '',
            tags: meta.tags || [],
            category: meta.category || [],
          },
          source: 'app',
        };
        writeEpisodeDiskCache(sid, payload);
        EPISODE_MEM.set(sid, { at: Date.now(), payload });
        return payload;
      }
      lastErr = lastErr || new Error('App 未返回剧集列表（空 data，疑似风控）');
    } catch (e) {
      lastErr = lastErr || e;
    }

    const cached = readEpisodeDiskCache(sid);
    if (cached) {
      EPISODE_MEM.set(sid, { at: Date.now(), payload: cached });
      return cached;
    }
    throw lastErr || new Error('App 未返回剧集列表（空 data，疑似风控）');
  })();
  EPISODE_INFLIGHT.set(sid, task);
  try {
    return await task;
  } finally {
    EPISODE_INFLIGHT.delete(sid);
  }
}

/** 读取 MP4 的 mvhd 时长和视频轨 tkhd 宽高（仅用于播放器 UI 展示）。 */
function probeMp4(filePath) {
  const out = { duration: 0, width: 0, height: 0 };
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const fileLen = fs.fstatSync(fd).size;
    let pos = 0;
    let moov = null;
    const head = Buffer.alloc(16);
    while (pos + 8 <= fileLen) {
      const n = fs.readSync(fd, head, 0, 16, pos);
      if (n < 8) break;
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      let headerSize = 8;
      if (size === 1) {
        if (n < 16) break;
        const hi = head.readUInt32BE(8);
        const lo = head.readUInt32BE(12);
        size = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = fileLen - pos;
      }
      if (!size || size < headerSize) break;
      if (type === 'moov') {
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, pos);
        moov = buf;
        break;
      }
      pos += size;
    }
    if (!moov) return out;

    const children = (buf, start, end) => {
      const boxes = [];
      let p = start;
      while (p + 8 <= end) {
        let size = buf.readUInt32BE(p);
        const type = buf.toString('latin1', p + 4, p + 8);
        let hdr = 8;
        if (size === 1) {
          if (p + 16 > end) break;
          size = buf.readUInt32BE(p + 8) * 4294967296 + buf.readUInt32BE(p + 12);
          hdr = 16;
        } else if (size === 0) {
          size = end - p;
        }
        if (size < hdr || p + size > end) break;
        boxes.push({ type, start: p, payload: p + hdr, end: p + size, size });
        p += size;
      }
      return boxes;
    };

    const moovBoxes = children(moov, 0, moov.length);
    for (const b of moovBoxes) {
      if (b.type === 'mvhd' && b.end - b.payload >= 20) {
        const ver = moov[b.payload];
        if (ver === 1 && b.end - b.payload >= 32) {
          const timescale = moov.readUInt32BE(b.payload + 20);
          const dur = moov.readUInt32BE(b.payload + 24) * 4294967296 + moov.readUInt32BE(b.payload + 28);
          if (timescale > 0) out.duration = dur / timescale;
        } else {
          const timescale = moov.readUInt32BE(b.payload + 12);
          const dur = moov.readUInt32BE(b.payload + 16);
          if (timescale > 0) out.duration = dur / timescale;
        }
      }
    }
    for (const b of moovBoxes) {
      if (b.type !== 'trak') continue;
      const trakBoxes = children(moov, b.payload, b.end);
      let isVideo = false;
      let tw = 0;
      let th = 0;
      for (const tb of trakBoxes) {
        if (tb.type === 'tkhd' && tb.end - tb.payload >= 8) {
          tw = moov.readUInt32BE(tb.end - 8) / 65536;
          th = moov.readUInt32BE(tb.end - 4) / 65536;
        } else if (tb.type === 'mdia') {
          const mdiaBoxes = children(moov, tb.payload, tb.end);
          for (const mb of mdiaBoxes) {
            if (mb.type === 'hdlr' && mb.end - mb.payload >= 12) {
              const handler = moov.toString('latin1', mb.payload + 8, mb.payload + 12);
              if (handler === 'vide') isVideo = true;
            }
          }
        }
      }
      if (isVideo && tw > 0 && th > 0) {
        out.width = Math.round(tw);
        out.height = Math.round(th);
        break;
      }
    }
  } catch (_) {
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
  return out;
}

function definitionFromHeight(h) {
  const n = Number(h) || 0;
  if (n >= 1080) return '1080p';
  if (n >= 720) return '720p';
  if (n >= 480) return '480p';
  return '360p';
}

/**
 * 准备一集可直链播放的明文 MP4。
 * 浏览器播放不允许 BVC2（黑屏无提示），下载/离线路径允许。
 */
function bvc2PlaybackError() {
  const err = new Error('本集仅提供 ByteVC2（H.266/VVC）片源，当前播放器无法解码；可下载后使用支持 VVC 的播放器观看');
  err.code = 'BVC2_ONLY';
  return err;
}

function friendlyUpstreamError(e) {
  const code = (e && e.code) || '';
  if (code === 'EMPTY_RESPONSE' || code === 'PLAYBACK_EMPTY_RESPONSE') {
    const err = new Error('上游本次没有返回片源（空响应），已自动更换线路和播放身份；请点击“重试”或稍后再试');
    err.code = 'PLAYBACK_EMPTY_RESPONSE';
    err.retryable = true;
    return err;
  }
  if (code === 'BUSINESS_REJECTED' && Number(e.businessCode) === 110001) {
    const err = new Error('上游暂时限制取流，已自动更换播放身份；请稍后点击“重试”');
    err.code = 'PLAYBACK_RATE_LIMITED';
    err.retryable = true;
    return err;
  }
  if (code === 'DEVICE_REGISTRATION_FAILED') {
    const err = new Error('播放设备注册失败，请检查网络后重试');
    err.code = 'DEVICE_REGISTRATION_FAILED';
    err.retryable = true;
    return err;
  }
  if (code === 'PLAYBACK_CIRCUIT_OPEN') {
    const err = new Error('上游暂时限流，请稍后点击“重试”');
    err.code = 'PLAYBACK_RATE_LIMITED';
    err.retryable = true;
    return err;
  }
  return null;
}

/** 后台预热播放设备身份：首次注册约 1 秒，提前与首页/详情加载并行，避免首集开播等这 1 秒。 */
async function warmPlaybackDevice() {
  const { DramaSource } = requireSdk();
  const pd = require('../../vendor/drama/playback-device');
  if (!pd || typeof pd.getPlaybackDevice !== 'function') return false;
  await pd.getPlaybackDevice(DramaSource.requestJson);
  return true;
}

const RESOLVE_INFLIGHT = new Map();
const PLAYBACK_INFLIGHT = new Map();

function normalizeQuality(quality) {
  return ['1080p', '720p', '480p', '360p'].includes(quality) ? quality : '720p';
}

/** 解析一集的可播放明文 MP4：新版取流优先，失败才退回旧 SDK 路径。 */
function resolvePlayableFile(id, q, allowBvc2) {
  const { HgStream } = requireSdk();
  const cached = HgStream.cachedPath(id, q);
  if (cached) return Promise.resolve(cached);
  const key = `${id}|${q}|${allowBvc2 ? 'bvc2' : 'std'}`;
  const pending = RESOLVE_INFLIGHT.get(key);
  if (pending) return pending;
  const task = resolvePlayableFileInner(id, q, allowBvc2);
  RESOLVE_INFLIGHT.set(key, task);
  task.then(
    () => RESOLVE_INFLIGHT.delete(key),
    () => RESOLVE_INFLIGHT.delete(key)
  );
  return task;
}

async function resolvePlayableFileInner(id, q, allowBvc2) {
  const { HgStream, AppSource, DramaSource } = requireSdk();
  const cached = HgStream.cachedPath(id, q);
  if (cached) return cached;
  const dramaQ = q === '480p' ? '540p' : q;
  let lastError = null;
  try {
    const info = await DramaSource.fetchAppPlayUrl(id, {
      quality: dramaQ,
      preferH264: true,
      allowLowerQuality: true,
      allowSdk: false,
    });
    if (info && info.codec === 'bytevc2' && !allowBvc2) throw bvc2PlaybackError();
    return await HgStream.ensureDramaDecrypted(id, q, info, { allowBvc2 });
  } catch (e) {
    if (e && (e.code === 'BVC2_ONLY' || e.code === AppSource.ERR_BVC2_ONLY)) throw bvc2PlaybackError();
    const friendly = friendlyUpstreamError(e);
    if (friendly && !allowBvc2) throw friendly;
    lastError = e;
  }
  try {
    return await HgStream.ensureDecrypted(id, q, { allowBvc2 });
  } catch (e) {
    if (e && (e.code === AppSource.ERR_BVC2_ONLY || e.code === 'BVC2_ONLY')) throw bvc2PlaybackError();
    const friendly = friendlyUpstreamError(e);
    if (friendly) throw friendly;
    throw e || lastError;
  }
}

/** 多人影院网页端片源：仅解析 App 取流元数据（URL + contentKey），不下载不解密，交给服务端后台准备。 */
const PLAY_ASSET_CACHE = new Map();
async function resolvePlayAsset(vid, quality) {
  const id = String(vid || '');
  if (!isAppVid(id)) throw new Error('无效的 App 分集编号');
  const wantQ = String(quality || '720p');
  const cacheKey = id + '|' + wantQ;
  const hit = PLAY_ASSET_CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < 150000 && hit.asset && hit.asset.url) return { ...hit.asset };
  const { DramaSource } = requireSdk();
  const qualities = wantQ === '720p' ? ['720p', '540p'] : [wantQ, '540p'];
  let lastErr = null;
  for (const q of qualities) {
    try {
      const info = await DramaSource.fetchAppPlayUrl(id, {
        quality: q,
        preferH264: true,
        allowLowerQuality: true,
        allowSdk: false,
      });
      if (!info || !info.url || !/^[a-f0-9]{32}$/i.test(String(info.contentKey || ''))) {
        throw new Error('取流结果缺少密钥');
      }
      if (String(info.codec || '').toLowerCase() === 'bytevc2') throw new Error('当前分集仅提供 bytevc2 编码，网页端暂不支持');
      const asset = {
        item_id: id,
        url: String(info.url),
        content_key: String(info.contentKey).toLowerCase(),
        codec: String(info.codec || ''),
        width: Number(info.width) || 0,
        height: Number(info.height) || 0,
        quality: String(info.quality || q),
        user_agent: String(info.userAgent || ''),
      };
      PLAY_ASSET_CACHE.set(cacheKey, { at: Date.now(), asset });
      if (PLAY_ASSET_CACHE.size > 120) {
        const firstKey = PLAY_ASSET_CACHE.keys().next().value;
        PLAY_ASSET_CACHE.delete(firstKey);
      }
      return { ...asset };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('无法解析当前分集片源');
}

function buildPlaybackMeta(filePath, q, opts = {}) {
  const allowBvc2 = !!opts.allowBvc2;
  const probe = probeMp4(filePath);
  const duration = probe.duration || Number(opts.durationHint) || 0;
  const width = probe.width || (q === '1080p' ? 1920 : q === '720p' ? 1280 : q === '480p' ? 854 : 640);
  const height = probe.height || (q === '1080p' ? 1080 : q === '720p' ? 720 : q === '480p' ? 480 : 360);
  return {
    filePath,
    definition: definitionFromHeight(height),
    requestedDefinition: q,
    width,
    height,
    duration,
    codec: allowBvc2 ? 'auto' : 'h264/hevc',
  };
}

/** 在当前进程直接执行取流/下载/解密（工作进程内使用，或工作池不可用时降级）。 */
async function preparePlaybackDirect(vid, quality, opts = {}) {
  const id = String(vid || '');
  if (!isAppVid(id)) throw new Error('无效的 App 分集编号');
  const q = normalizeQuality(quality);
  const allowBvc2 = !!opts.allowBvc2;
  const filePath = await resolvePlayableFile(id, q, allowBvc2);
  return buildPlaybackMeta(filePath, q, opts);
}

/** 统一入口：优先投递到独立视频工作进程；主进程只保留缓存命中快速路径。 */
function resolvePlaybackJob(kind, vid, quality, opts = {}) {
  const id = String(vid || '');
  if (!isAppVid(id)) return Promise.reject(new Error('无效的 App 分集编号'));
  const q = normalizeQuality(quality);
  const allowBvc2 = !!opts.allowBvc2;
  const { HgStream } = requireSdk();
  const cached = HgStream.cachedPath(id, q);
  if (cached) return Promise.resolve(buildPlaybackMeta(cached, q, opts));
  const key = `${id}|${q}|${allowBvc2 ? 'bvc2' : 'std'}`;
  const existing = PLAYBACK_INFLIGHT.get(key);
  if (existing) return existing;
  let task;
  if (process.env.HONGGUO_VIDEO_WORKER === '1') {
    task = preparePlaybackDirect(id, q, opts);
  } else {
    let pool = null;
    try { pool = require('./video-pool'); } catch (_) {}
    if (pool && typeof pool.isAvailable === 'function' && pool.isAvailable()) {
      task = pool.run(kind, {
        vid: id,
        quality: q,
        opts: { allowBvc2, durationHint: Number(opts.durationHint) || 0 },
      });
    } else {
      task = preparePlaybackDirect(id, q, opts);
    }
  }
  PLAYBACK_INFLIGHT.set(key, task);
  task.then(
    () => PLAYBACK_INFLIGHT.delete(key),
    () => PLAYBACK_INFLIGHT.delete(key)
  );
  return task;
}

async function preparePlayback(vid, quality, opts = {}) {
  return resolvePlaybackJob('prepare', vid, quality, opts || {});
}

/** 下一集预加载：只探测/解密缓存，不抛给 UI；与正在播放请求共享同一任务。 */
async function prewarm(vid, quality) {
  if (!isAppVid(vid)) return false;
  try {
    await resolvePlaybackJob('prewarm', String(vid), normalizeQuality(quality), {});
    return true;
  } catch (e) {
    // 空响应/限流时直接放弃预热，避免失败重试放大上游压力
    return false;
  }
}

/** 预加载某部剧指定集：先取分集（会写入内存缓存）再预解密首集/指定集。 */
async function prewarmSeries(seriesId, quality, index = 0) {
  const full = await getEpisodes(String(seriesId));
  const items = (full && full.items) || [];
  const ep = items[Math.max(0, Math.min(Number(index) || 0, items.length - 1))];
  if (!ep || !ep.item_id) return false;
  await prewarm(ep.item_id, quality);
  return ep.item_id;
}

/** 初始化独立视频工作进程池；工作进程启动后会自行预热播放设备身份。 */
function startVideoWorkers(dataDir, options = {}) {
  try {
    const pool = require('./video-pool');
    const log = (options && options.log) || (() => {});
    return !!pool.start(dataDir, { log });
  } catch (e) {
    if (options && options.log) options.log('[video-pool] start failed: ' + ((e && e.message) || e));
    return false;
  }
}

function stopVideoWorkers() {
  try { require('./video-pool').stop(); } catch (_) {}
}

module.exports = {
  init,
  isAppVid,
  getEpisodes,
  preparePlayback,
  preparePlaybackDirect,
  resolvePlayAsset,
  prewarm,
  prewarmSeries,
  warmPlaybackDevice,
  startVideoWorkers,
  stopVideoWorkers,
  probeMp4,
};