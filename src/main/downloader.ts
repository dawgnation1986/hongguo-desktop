// @ts-nocheck
'use strict';

/**
 * 下载管理：分片拉取 -> WASM 解密 -> 明文 fMP4 -> ffmpeg 无损合成 MP4。
 * ffmpeg 优先使用系统或用户指定路径，找不到时首次自动下载静态版到 data/bin。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Decryptor } = require('./decryptor');
const { parseSidx, parseRange, fetchRange } = require('./stream');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ORIGIN = 'https://hongguoduanju.com';
const FFMPEG_VERSION = 'b6.0';
const FALLBACK_HOSTS = ['https://registry.npmmirror.com/-/binary/ffmpeg-static', 'https://github.com/eugeneware/ffmpeg-static/releases/download'];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sanitizeName(name, fallback = '未命名') {
  const s = String(name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return s || fallback;
}

function friendlyError(e) {
  const msg = String((e && e.message) || e || '未知错误');
  if (/protected_playback_unavailable|protected_playback|401|403/.test(msg)) return '该集暂不可下载（需登录或官方受限）';
  if (/timeout|ECONNRESET|fetch failed|network/i.test(msg)) return '网络异常，请稍后重试';
  return msg;
}

function ffmpegBinaryName() {
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

function findInPath(binName) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, binName);
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return '';
}

function ffmpegPlatformAsset() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  if (process.platform === 'win32') return `win32-${arch}`;
  if (process.platform === 'darwin') return `darwin-${arch}`;
  return `linux-${arch}`;
}

/** 下载限速令牌桶：按字节累计应等待时间，速率 0 表示不限速 */
class RateLimiter {
  constructor(bytesPerSec) {
    this.rate = Number(bytesPerSec) > 0 ? Number(bytesPerSec) : 0;
    this.nextAt = 0;
  }
  async take(bytes) {
    if (!this.rate) return;
    const n = Math.max(0, Number(bytes) || 0);
    if (!n) return;
    const now = Date.now();
    if (this.nextAt < now) this.nextAt = now;
    this.nextAt += (n / this.rate) * 1000;
    const wait = this.nextAt - now;
    if (wait > 4) await sleep(Math.min(wait, 60000));
  }
}

class DownloadManager {
  constructor({ api, appSdk, dataDir, workerPath, store, onUpdate, log = () => {} }) {
    this.api = api;
    this.appSdk = appSdk || null;
    this.dataDir = dataDir;
    this.workerPath = workerPath;
    this.store = store;
    this.onUpdate = onUpdate || (() => {});
    this.log = log;
    this.tasks = store.getDownloads().map((t) => {
      if (t && t.status === 'paused') return { ...t, status: 'paused', message: '已暂停（可继续）', error: '', _pauseRequested: false };
      if (t && (t.status === 'error' || t.error)) return { ...t, status: 'error', message: '下载失败', progress: Number(t.progress) || 0 };
      return { ...t, status: 'done', progress: 100, message: '已完成' };
    });
    this.queue = [];
    this.running = false;
  }

  list() {
    return this.tasks
      .map((t) => ({
        id: t.id,
        seriesId: t.seriesId,
        seriesName: t.seriesName,
        cover: t.cover,
        itemId: t.itemId,
        episodeNo: t.episodeNo,
        definition: t.definition,
        status: t.status,
        progress: t.progress,
        message: t.message,
        error: t.error || '',
        filePath: t.filePath || '',
        size: t.size || 0,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  _emit() {
    this.onUpdate(this.list());
  }

  _persist() {
    try {
      this.store.saveDownloads(this.tasks);
    } catch (e) {
      this.log('[download] persist failed: ' + e.message);
    }
  }

  add({ seriesId, seriesName, cover, itemId, episodeNo, definition, sessionId, entryId, playInfo }) {
    if (!seriesId || !itemId) throw new Error('缺少剧集信息');
    const active = this.tasks.find(
      (t) => t.seriesId === String(seriesId) && t.itemId === itemId && ['queued', 'fetching', 'downloading', 'muxing', 'paused'].includes(t.status)
    );
    if (active) return active.id;
    const task = {
      id: crypto.randomUUID(),
      seriesId: String(seriesId),
      seriesName: seriesName || '',
      cover: cover || '',
      itemId,
      episodeNo: Number(episodeNo) || 1,
      definition: definition || '720p',
      sessionId: sessionId || '',
      entryId: entryId || '',
      playInfo: playInfo || null,
      status: 'queued',
      progress: 0,
      message: '排队中',
      error: '',
      filePath: '',
      size: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.tasks.unshift(task);
    this.queue.push(task);
    this._emit();
    this._runNext();
    return task.id;
  }

  remove(id) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return this.list();
    if (['fetching', 'downloading', 'muxing'].includes(task.status)) {
      throw new Error('任务正在处理中，暂时无法移除');
    }
    if (task.status === 'queued') {
      this.queue = this.queue.filter((t) => t.id !== id);
    }
    try {
      fs.rmSync(this._dlTmpDir(task), { recursive: true, force: true });
    } catch (_) {}
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this._persist();
    this._emit();
    return this.list();
  }

  clearCompleted() {
    this.tasks = this.tasks.filter((t) => ['queued', 'fetching', 'downloading', 'muxing', 'paused'].includes(t.status));
    this._persist();
    this._emit();
    return this.list();
  }

  _pauseErr() {
    const e = new Error('PAUSED');
    e.code = 'PAUSED';
    return e;
  }

  /** 暂停下载：排队中直接暂停；下载中等待当前分段完成后暂停并保留断点，可随时继续 */
  pause(id) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new Error('下载任务不存在');
    if (task.status === 'paused') return this.list();
    if (task.status === 'queued') {
      this.queue = this.queue.filter((t) => t.id !== id);
      task.status = 'paused';
      task.message = '已暂停（可继续）';
      task.updatedAt = Date.now();
      this._persist();
      this._emit();
      return this.list();
    }
    if (task.status === 'muxing') throw new Error('正在合成 MP4，请稍候再暂停');
    if (['fetching', 'downloading'].includes(task.status)) {
      task._pauseRequested = true;
      task.message = '正在暂停（保存断点）…';
      task.updatedAt = Date.now();
      this._emit();
      return this.list();
    }
    throw new Error('当前任务状态无法暂停');
  }

  /** 继续已暂停的下载：按断点续传，只补未完成的分段 */
  resume(id) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new Error('下载任务不存在');
    if (task.status !== 'paused') return this.list();
    task._pauseRequested = false;
    task.status = 'queued';
    task.message = '排队中（继续下载）';
    task.error = '';
    task.updatedAt = Date.now();
    this.queue.push(task);
    this._emit();
    this._runNext();
    return this.list();
  }

  async _runNext() {
    if (this.running) return;
    const task = this.queue.shift();
    if (!task) return;
    this.running = true;
    try {
      await this._runTask(task);
    } catch (e) {
      this.log('[download] unexpected: ' + (e && e.stack ? e.stack : e));
    } finally {
      this.running = false;
      if (this.queue.length) setTimeout(() => this._runNext(), 50);
    }
  }

  _setTask(task, patch) {
    Object.assign(task, patch, { updatedAt: Date.now() });
    this._emit();
  }

  // 断点续传目录固定按「分集 + 清晰度」命名，重启客户端或重新添加同一集都能接上旧进度
  _dlTmpDir(task) {
    const safe = (s) => String(s || '').replace(/[^0-9A-Za-z_-]/g, '_').slice(0, 80);
    return path.join(this.dataDir, 'tmp', 'dl-' + safe(task.itemId) + '-' + safe(task.definition));
  }

  retry(id) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new Error('下载任务不存在');
    if (task.status !== 'error') return this.list();
    task.status = 'queued';
    task.progress = 0;
    task.message = '排队中（等待续传）';
    task.error = '';
    task.updatedAt = Date.now();
    this.queue.push(task);
    this._emit();
    this._runNext();
    return this.list();
  }

  async _runTask(task) {
    const tmpDir = this._dlTmpDir(task);
    const limitKB = Math.max(0, Number((this.store.getSettings() || {}).downloadLimitKB) || 0);
    const limiter = new RateLimiter(limitKB * 1024);
    let vDec = null;
    let aDec = null;
    let vFd = null;
    let aFd = null;
    let keepTmp = false;
    let stop = false;
    try {
      this._setTask(task, { status: 'fetching', progress: 2, message: '获取播放地址…' });

      if (this.appSdk && this.appSdk.isAppVid(task.itemId)) {
        await this._runAppTask(task, tmpDir);
        return;
      }

      let pi = task.playInfo;
      const nowSec = Date.now() / 1000;
      if (!pi || !pi.expiresAt || pi.expiresAt - nowSec < 120) {
        pi = await this.api.getPlayInfo({
          seriesId: task.seriesId,
          itemId: task.itemId,
          definition: task.definition,
          sessionId: task.sessionId,
          entryId: task.entryId,
        });
      }
      task.playInfo = pi;

      if (pi.legacy) {
        await this._runLegacyTask(task, pi, tmpDir);
        return;
      }

      const tracks = {
        video: {
          urls: [pi.mainUrl, pi.backupUrl],
          initRange: pi.initRange,
          indexRange: pi.indexRange,
          size: pi.size,
          key: pi.key,
          isVideo: true,
        },
        audio: {
          urls: [pi.audio.mainUrl, pi.audio.backupUrl],
          initRange: pi.audio.initRange,
          indexRange: pi.audio.indexRange,
          size: pi.audio.size,
          key: pi.audio.key,
          isVideo: false,
        },
      };

      vDec = new Decryptor(this.workerPath);
      aDec = new Decryptor(this.workerPath);
      await Promise.all([vDec.ready, aDec.ready]);
      await Promise.all([vDec.setKey(tracks.video.key), aDec.setKey(tracks.audio.key)]);

      const [vInitEnc, vIdx, aInitEnc, aIdx] = await Promise.all([
        fetchRange(tracks.video.urls, tracks.video.initRange),
        fetchRange(tracks.video.urls, tracks.video.indexRange),
        fetchRange(tracks.audio.urls, tracks.audio.initRange),
        fetchRange(tracks.audio.urls, tracks.audio.indexRange),
      ]);
      const [vInit, aInit] = await Promise.all([
        vDec.decryptHeader(vInitEnc, true),
        aDec.decryptHeader(aInitEnc, false),
      ]);
      const vSidx = parseSidx(vIdx);
      const aSidx = parseSidx(aIdx);
      const buildSegs = (sidx, info) => {
        let offset = parseRange(info.indexRange).end + 1;
        return sidx.refs.map((r) => {
          const s = { start: offset, end: offset + r.size - 1, size: r.size };
          offset += r.size;
          return s;
        });
      };
      const segs = {
        video: buildSegs(vSidx, tracks.video),
        audio: buildSegs(aSidx, tracks.audio),
      };
      const totalBytes = [...segs.video, ...segs.audio].reduce((a, s) => a + s.size, 0) || 1;

      fs.mkdirSync(tmpDir, { recursive: true });
      const vPath = path.join(tmpDir, 'video_clear.mp4');
      const aPath = path.join(tmpDir, 'audio_clear.m4a');
      const statePath = path.join(tmpDir, 'dl-state.json');

      // 断点续传：同一集同清晰度才认旧进度；文件尺寸与记录对不上就退回只留文件头
      let st = null;
      try {
        st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      } catch (_) {
        st = null;
      }
      const validSt =
        st && st.v === 1 && st.itemId === String(task.itemId) && st.definition === task.definition &&
        st.video && st.audio && st.vInitLen === vInit.length && st.aInitLen === aInit.length &&
        st.vTotal === segs.video.length && st.aTotal === segs.audio.length;
      if (!validSt) {
        try { fs.rmSync(vPath, { force: true }); } catch (_) {}
        try { fs.rmSync(aPath, { force: true }); } catch (_) {}
        st = {
          v: 1,
          itemId: String(task.itemId),
          definition: task.definition,
          vInitLen: vInit.length,
          aInitLen: aInit.length,
          vTotal: segs.video.length,
          aTotal: segs.audio.length,
          video: { done: 0, bytes: 0 },
          audio: { done: 0, bytes: 0 },
        };
      }
      const prepTrack = (file, trackName, initBuf, initLen) => {
        let size = -1;
        try { size = fs.statSync(file).size; } catch (_) { size = -1; }
        if (size !== initLen + st[trackName].bytes) {
          fs.writeFileSync(file, initBuf);
          st[trackName] = { done: 0, bytes: 0 };
        }
        return initLen + st[trackName].bytes;
      };
      let vPos = prepTrack(vPath, 'video', vInit, st.vInitLen);
      let aPos = prepTrack(aPath, 'audio', aInit, st.aInitLen);
      const writeState = () => {
        try {
          const tmp = statePath + '.tmp';
          fs.writeFileSync(tmp, JSON.stringify(st));
          fs.renameSync(tmp, statePath);
        } catch (_) {}
      };
      writeState();

      vFd = fs.openSync(vPath, 'r+');
      aFd = fs.openSync(aPath, 'r+');

      const resumedBytes = st.video.bytes + st.audio.bytes;
      const resumedCount = st.video.done + st.audio.done;
      const totalSegs = segs.video.length + segs.audio.length;
      let received = resumedBytes;
      let lastEmit = 0;
      const bump = (n, force = false) => {
        received += n;
        const now = Date.now();
        if (!force && now - lastEmit < 250) return;
        lastEmit = now;
        const pct = Math.min(88, Math.round(2 + (86 * Math.min(received, totalBytes)) / totalBytes));
        task.progress = pct;
        task.message = `下载并解密中 ${Math.round((100 * Math.min(received, totalBytes)) / totalBytes)}%`;
        task.updatedAt = now;
        this._emit();
      };

      this._setTask(task, {
        status: 'downloading',
        progress: resumedCount > 0 ? Math.min(88, Math.round(2 + (86 * resumedBytes) / totalBytes)) : 2,
        message: resumedCount > 0 ? `继续上次下载（已完成 ${resumedCount}/${totalSegs} 段）` : '开始下载…',
      });

      const runTrack = async (trackName, list, dec) => {
        const info = tracks[trackName];
        const fd = trackName === 'video' ? vFd : aFd;
        const track = st[trackName];
        let pos = trackName === 'video' ? vPos : aPos;
        for (let i = track.done; i < list.length; i++) {
          if (stop) throw new Error('下载已中断');
          if (task._pauseRequested) throw this._pauseErr();
          const seg = list[i];
          const enc = await fetchRange(info.urls, { start: seg.start, end: seg.end }, 30000, (n) => limiter.take(n));
          if (stop) throw new Error('下载已中断');
          if (task._pauseRequested) throw this._pauseErr();
          const clear = await dec.decryptBody(enc, info.isVideo);
          if (stop) throw new Error('下载已中断');
          if (task._pauseRequested) throw this._pauseErr();
          fs.writeSync(fd, clear, 0, clear.length, pos);
          pos += clear.length;
          track.done = i + 1;
          track.bytes += enc.length;
          if (trackName === 'video') vPos = pos; else aPos = pos;
          writeState();
          bump(enc.length);
        }
      };

      await Promise.all([
        runTrack('video', segs.video, vDec),
        runTrack('audio', segs.audio, aDec),
      ]);
      bump(0, true);
      try {
        fs.closeSync(vFd);
      } catch (_) {}
      try {
        fs.closeSync(aFd);
      } catch (_) {}
      vFd = null;
      aFd = null;

      this._setTask(task, { status: 'muxing', progress: 90, message: '合并音视频…' });

      const ffmpeg = await this._ensureFfmpeg((msg) => {
        task.message = msg;
        task.updatedAt = Date.now();
        this._emit();
      });

      const outDir = path.join(this.dataDir, 'downloads', sanitizeName(task.seriesName, task.seriesId));
      fs.mkdirSync(outDir, { recursive: true });
      const epStr = String(task.episodeNo).padStart(2, '0');
      let outPath = path.join(outDir, `${sanitizeName(task.seriesName, task.seriesId)}_第${epStr}集_${task.definition}.mp4`);
      if (fs.existsSync(outPath)) {
        outPath = outPath.replace(/\.mp4$/i, `_${Date.now() % 100000}.mp4`);
      }

      await new Promise((resolve, reject) => {
        execFile(
          ffmpeg,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            vPath,
            '-i',
            aPath,
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            outPath,
          ],
          { windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err) reject(new Error('ffmpeg 合成失败: ' + (stderr || err.message).toString().slice(0, 300)));
            else resolve();
          }
        );
      });

      const stat = fs.statSync(outPath);
      delete task._pauseRequested;
      this._setTask(task, {
        status: 'done',
        progress: 100,
        message: '已完成',
        filePath: outPath,
        size: stat.size,
        error: '',
      });
      this._persist();
    } catch (e) {
      stop = true;
      keepTmp = true; // 保留断点目录与状态文件，重试时从已完成的分段继续
      if (e && e.code === 'PAUSED') {
        delete task._pauseRequested;
        this.log('[download] paused: ' + task.id);
        this._setTask(task, { status: 'paused', message: '已暂停（可继续）', error: '' });
        this._persist();
        return;
      }
      this.log('[download] failed: ' + (e && e.stack ? e.stack : e));
      this._setTask(task, {
        status: 'error',
        message: '下载失败',
        error: friendlyError(e),
      });
      this._persist();
    } finally {
      stop = true;
      try {
        if (vFd !== null && vFd !== undefined) fs.closeSync(vFd);
      } catch (_) {}
      try {
        if (aFd !== null && aFd !== undefined) fs.closeSync(aFd);
      } catch (_) {}
      try {
        if (vDec) vDec.close();
      } catch (_) {}
      try {
        if (aDec) aDec.close();
      } catch (_) {}
      if (!keepTmp) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (_) {}
      }
    }
  }

  async _runAppTask(task, tmpDir) {
    this._setTask(task, { status: 'downloading', progress: 6, message: '获取片源并解密…' });
    const info = await this.appSdk.preparePlayback(task.itemId, task.definition, { allowBvc2: true });
    const def = info.definition || task.definition || '720p';
    this._setTask(task, {
      status: 'downloading',
      progress: 62,
      message: '已解密，正在保存文件…',
      definition: def,
    });
    const outDir = path.join(this.dataDir, 'downloads', sanitizeName(task.seriesName, task.seriesId));
    fs.mkdirSync(outDir, { recursive: true });
    const epStr = String(task.episodeNo).padStart(2, '0');
    let outPath = path.join(outDir, `${sanitizeName(task.seriesName, task.seriesId)}_第${epStr}集_${def}.mp4`);
    if (fs.existsSync(outPath)) {
      outPath = outPath.replace(/\.mp4$/i, `_${Date.now() % 100000}.mp4`);
    }
    await fs.promises.copyFile(info.filePath, outPath);
    const stat = fs.statSync(outPath);
    delete task._pauseRequested;
    this._setTask(task, {
      status: 'done',
      progress: 100,
      message: '已完成',
      filePath: outPath,
      size: stat.size,
      error: '',
    });
    this._persist();
  }

  async _runLegacyTask(task, pi, tmpDir) {
    const outDir = path.join(this.dataDir, 'downloads', sanitizeName(task.seriesName, task.seriesId));
    fs.mkdirSync(outDir, { recursive: true });
    const epStr = String(task.episodeNo).padStart(2, '0');
    const baseOut = path.join(outDir, `${sanitizeName(task.seriesName, task.seriesId)}_第${epStr}集_${task.definition}.mp4`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const partPath = path.join(tmpDir, 'legacy.mp4');
    let fd = null;
    let ok = false;
    const limitKB = Math.max(0, Number((this.store.getSettings() || {}).downloadLimitKB) || 0);
    const limiter = new RateLimiter(limitKB * 1024);
    try {
      let exist = 0;
      try { exist = fs.statSync(partPath).size; } catch (_) { exist = 0; }
      const headers = { 'User-Agent': UA, Referer: ORIGIN + '/', Origin: ORIGIN };
      if (exist > 0) headers.Range = `bytes=${exist}-`;
      this._setTask(task, {
        status: 'downloading',
        progress: exist > 0 ? 3 : 2,
        message: exist > 0 ? '继续上次下载…' : '开始下载…',
      });
      const res = await fetch(pi.mainUrl, { headers, signal: AbortSignal.timeout(600000) });
      const status = res.status;
      if (!res.ok && status !== 206) throw new Error('媒体请求 HTTP ' + status);
      if (!res.body) throw new Error('下载流为空');
      const isPartial = status === 206 && exist > 0;
      const clen = Number(res.headers.get('content-length')) || 0;
      let received = isPartial ? exist : 0;
      const total = isPartial ? exist + clen : clen;
      fd = fs.openSync(partPath, isPartial ? 'a' : 'w');
      const reader = res.body.getReader();
      let lastEmit = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (task._pauseRequested) {
          try { reader.cancel(); } catch (_) {}
          throw this._pauseErr();
        }
        const buf = Buffer.from(value);
        fs.writeSync(fd, buf);
        await limiter.take(buf.length);
        received += buf.length;
        const now = Date.now();
        if (now - lastEmit >= 250) {
          lastEmit = now;
          const pct = total > 0 ? Math.min(96, Math.round(2 + (94 * received) / total)) : Math.min(95, Math.round(2 + received / 300000));
          task.progress = pct;
          task.message = total > 0 ? `下载中 ${Math.round((100 * received) / total)}%` : `下载中 ${(received / 1048576).toFixed(1)} MB`;
          task.updatedAt = now;
          this._emit();
        }
      }
      fs.closeSync(fd);
      fd = null;
      if (total > 0) {
        const got = fs.statSync(partPath).size;
        if (got !== total) throw new Error(`文件不完整（${got}/${total}），已保留进度可重试`);
      }
      let outPath = baseOut;
      if (fs.existsSync(outPath)) outPath = outPath.replace(/\.mp4$/i, `_${Date.now() % 100000}.mp4`);
      fs.renameSync(partPath, outPath);
      ok = true;
      const stat = fs.statSync(outPath);
      delete task._pauseRequested;
      this._setTask(task, {
        status: 'done',
        progress: 100,
        message: '已完成',
        filePath: outPath,
        size: stat.size,
        error: '',
      });
      this._persist();
    } finally {
      try {
        if (fd !== null) fs.closeSync(fd);
      } catch (_) {}
      if (ok) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    }
  }

  async _ensureFfmpeg(onStatus = () => {}) {
    const bin = ffmpegBinaryName();
    const settings = this.store.getSettings();
    const candidates = [
      settings.ffmpegPath,
      path.join(this.dataDir, 'bin', bin),
      path.join(path.dirname(process.execPath), bin),
      process.resourcesPath ? path.join(process.resourcesPath, 'bin', bin) : '',
      path.join(process.cwd(), 'bin', bin),
    ].filter(Boolean);
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) return c;
      } catch (_) {}
    }
    const inPath = findInPath(bin);
    if (inPath) return inPath;

    // 首次自动下载静态版 ffmpeg（约 29 MB 压缩包）
    const asset = ffmpegPlatformAsset();
    onStatus('首次下载需要准备合并组件 ffmpeg（约 30 MB）…');
    const outPath = path.join(this.dataDir, 'bin', bin);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    let lastErr = null;
    for (const host of FALLBACK_HOSTS) {
      const url = `${host}/${FFMPEG_VERSION}/ffmpeg-${asset}.gz`;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const gz = Buffer.from(await res.arrayBuffer());
        const exe = zlib.gunzipSync(gz);
        if (exe.length < 1024 * 1024) throw new Error('下载文件异常');
        fs.writeFileSync(outPath, exe);
        if (process.platform !== 'win32') fs.chmodSync(outPath, 0o755);
        this.log(`[download] ffmpeg downloaded -> ${outPath}`);
        return outPath;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error('未找到 ffmpeg，自动下载失败: ' + (lastErr && lastErr.message));
  }
}

module.exports = { DownloadManager, sanitizeName, findInPath, RateLimiter };