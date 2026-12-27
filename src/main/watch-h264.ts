// @ts-nocheck
'use strict';

/**
 * 多人影院网页端兼容片源：房主本机把当前集/后续集的 HEVC 片源用内置 ffmpeg 转成 360p H.264，
 * 再分片上传到官网临时缓存，让没有 HEVC 解码能力的浏览器也能原生播放。
 * 转码与上传都在后台串行执行，不阻塞房主播放和操作同步。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let appSdk = null;
let watchSync = null;
let appRoot = '';
let uploadDir = '';
let log = () => {};
const queue = [];
const queuedKeys = new Set();
const doneMap = new Map();
let running = false;
let activeChild = null;
let activeJob = null;

function init(opts = {}) {
  appSdk = opts.appSdk || null;
  watchSync = opts.watchSync || null;
  appRoot = opts.appRoot || '';
  log = typeof opts.log === 'function' ? opts.log : () => {};
  const dataDir = opts.dataDir || process.cwd();
  uploadDir = path.join(dataDir, 'watch-h264');
  try { fs.mkdirSync(uploadDir, { recursive: true }); } catch (_) {}
}

function findFfmpeg() {
  const isWin = process.platform === 'win32';
  const name = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  const cands = [];
  if (process.env.FFMPEG_PATH) cands.push(process.env.FFMPEG_PATH);
  if (isWin) {
    if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'bin', name));
    if (appRoot) cands.push(path.join(appRoot, 'vendor', name));
    cands.push(path.join(__dirname, '..', '..', 'vendor', name));
  } else {
    cands.push('ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg');
  }
  for (const c of cands) {
    if (!c) continue;
    if (c === 'ffmpeg' || c.startsWith('/')) {
      if (c === 'ffmpeg') return c;
      if (fs.existsSync(c)) return c;
    } else if (fs.existsSync(c)) return c;
  }
  return name;
}

function runFfmpeg(src, out, job) {
  return new Promise((resolve, reject) => {
    if (job && job.aborted) { reject(new Error('已切换到其他分集')); return; }
    const bin = findFfmpeg();
    const tmp = out.replace(/\.mp4$/i, '') + '.part.mp4';
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', src,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
      '-vf', 'scale=-2:360', '-profile:v', 'main',
      '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
      '-movflags', '+faststart', '-max_muxing_queue_size', '1024',
      '-f', 'mp4',
      tmp,
    ];
    let child;
    try { child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (e) { reject(new Error('无法启动转码组件：' + ((e && e.message) || e))); return; }
    activeChild = child;
    if (job) job.child = child;
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
      finish(new Error('片源转码超时'));
    }, 180000);
    function finish(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeChild === child) activeChild = null;
      if (job && job.child === child) job.child = null;
      if (err) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} reject(err); return; }
      try {
        fs.renameSync(tmp, out);
        resolve(out);
      } catch (e) { reject(new Error('转码结果写入失败：' + ((e && e.message) || e))); }
    }
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (e) => finish(new Error('转码组件启动失败：' + ((e && e.message) || e))));
    child.on('close', (code) => {
      if (code === 0) {
        try { if (fs.statSync(tmp).size > 20000) { finish(null); return; } } catch (_) {}
        finish(new Error('转码结果为空'));
      } else {
        finish(new Error('片源转码失败：' + (stderr || ('exit ' + code)).slice(0, 300)));
      }
    });
  });
}

const CHUNK_SIZE = 1600 * 1024;

async function uploadFile(job, file) {
  const total = fs.statSync(file).size;
  let offset = 0;
  let restarts = 0;
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    while (offset < total) {
      if (job.aborted) throw new Error('已切换到其他分集');
      const len = Math.min(CHUNK_SIZE, total - offset);
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, offset);
      const end = offset + len;
      let res;
      try {
        res = await watchSync.h264Chunk({
          room_id: job.roomId,
          token: job.token,
          item_id: job.itemId,
          offset,
          total,
          eof: end >= total,
          data: buf.toString('base64'),
        });
      } catch (e) {
        if (e && e.code === 'OFFSET_MISMATCH' && restarts < 2) {
          restarts++;
          offset = 0;
          continue;
        }
        throw e;
      }
      if (job.aborted) throw new Error('已切换到其他分集');
      const status = res && res.status;
      if (status === 'ready') return { total, chunks: restarts + 1 };
      const got = Number(res && res.offset);
      offset = Number.isFinite(got) && got > offset ? got : end;
    }
    return { total };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

// 服务端成品按 item_id 全局复用：别的房间/之前的会话已传过同一集时，本房主无需再转码上传
async function serverHasH264(job) {
  if (!watchSync || typeof watchSync.h264Status !== 'function') return false;
  try {
    const res = await watchSync.h264Status({ room_id: job.roomId, token: job.token, item_id: job.itemId });
    const inner = res && res.data ? res.data : res;
    return !!(inner && inner.ready);
  } catch (_) {
    return false;
  }
}

async function processJob(job) {
  if (!appSdk || !watchSync) throw new Error('视频转码模块未初始化');
  if (job.aborted) throw new Error('已切换到其他分集');
  if (await serverHasH264(job)) {
    if (job.aborted) throw new Error('已切换到其他分集');
    log('[watch-h264] reuse server copy ' + job.itemId);
    return { reused: true };
  }
  if (job.aborted) throw new Error('已切换到其他分集');
  const meta = await appSdk.preparePlayback(job.itemId, '720p', {});
  if (job.aborted) throw new Error('已切换到其他分集');
  const src = meta && meta.filePath;
  if (!src || !fs.existsSync(src)) throw new Error('未找到已解密的本地片源');
  const out = path.join(uploadDir, job.itemId + '.360.mp4');
  let needTranscode = true;
  try {
    const st = fs.statSync(out);
    if (st.size > 20000 && Date.now() - st.mtimeMs < 10 * 60000) needTranscode = false;
  } catch (_) {}
  if (needTranscode) {
    log('[watch-h264] transcode start ' + job.itemId);
    await runFfmpeg(src, out, job);
    log('[watch-h264] transcode done ' + job.itemId + ' ' + fs.statSync(out).size + 'B');
  }
  if (job.aborted) throw new Error('已切换到其他分集');
  const res = await uploadFile(job, out);
  log('[watch-h264] uploaded ' + job.itemId + ' ' + (res && res.total) + 'B');
  try { fs.rmSync(out, { force: true }); } catch (_) {}
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      activeJob = job;
      try {
        await processJob(job);
        doneMap.set(job.key, { at: Date.now(), ok: true });
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (job.aborted) {
          // 被当前集抢占的分集不记失败冷却，稍后回到该集可立即重新排队
          log('[watch-h264] aborted ' + job.itemId);
          doneMap.delete(job.key);
        } else {
          log('[watch-h264] failed ' + job.itemId + ': ' + msg);
          doneMap.set(job.key, { at: Date.now(), ok: false, error: msg });
        }
      } finally {
        activeJob = null;
        job.child = null;
        queuedKeys.delete(job.key);
      }
    }
  } finally {
    running = false;
    if (queue.length) setImmediate(pump);
  }
}

function enqueue(payload = {}) {
  const roomId = Number(payload.room_id) || 0;
  const token = String(payload.token || '');
  const itemId = String(payload.item_id || '');
  if (!roomId || !/^[a-f0-9]{16,64}$/i.test(token) || !/^\d{5,30}$/.test(itemId)) {
    return { queued: false, error: '参数无效' };
  }
  const key = roomId + '|' + itemId;
  const priority = !!(payload.priority || payload.current);
  if (queuedKeys.has(key)) {
    if (priority) {
      // 当前集已在排队：提到队首并丢弃同房其他等待中的非当前分集
      const idx = queue.findIndex((j) => j.key === key);
      if (idx > 0) { const [j] = queue.splice(idx, 1); j.priority = true; j.token = token; queue.unshift(j); }
      const rest = [];
      for (const j of queue) {
        if (j.key !== key && j.roomId === roomId) { queuedKeys.delete(j.key); } else rest.push(j);
      }
      queue.length = 0; queue.push(...rest);
    }
    return { queued: true, duplicate: true };
  }
  const now = Date.now();
  const prev = doneMap.get(key);
  if (prev && prev.ok && now - prev.at < 300000) return { queued: true, cached: true };
  if (prev && !prev.ok && now - prev.at < 15000) return { queued: false, retryAfter: Math.ceil((15000 - (now - prev.at)) / 1000) };
  if (priority) {
    // 丢弃同房间过期的预取任务，避免从第 1 集跳到第 30 集时排在后面等前几集转码
    for (let i = queue.length - 1; i >= 0; i--) {
      const j = queue[i];
      if (j.roomId === roomId && j.itemId !== itemId) {
        queuedKeys.delete(j.key);
        queue.splice(i, 1);
      }
    }
    // 正在转码/上传旧分集时直接中止，马上开始当前集
    if (activeJob && activeJob.roomId === roomId && activeJob.itemId !== itemId && !activeJob.aborted) {
      activeJob.aborted = true;
      if (activeJob.child) { try { activeJob.child.kill('SIGKILL'); } catch (_) {} }
    }
  }
  queuedKeys.add(key);
  const job = { key, roomId, token, itemId, addedAt: now, priority, aborted: false, child: null };
  if (priority) queue.unshift(job); else queue.push(job);
  setImmediate(pump);
  return { queued: true, waiting: queue.length, priority };
}

function stop() {
  queue.length = 0;
  queuedKeys.clear();
  if (activeJob) activeJob.aborted = true;
  if (activeChild) {
    try { activeChild.kill('SIGKILL'); } catch (_) {}
    activeChild = null;
  }
}

module.exports = { init, enqueue, stop, findFfmpeg };