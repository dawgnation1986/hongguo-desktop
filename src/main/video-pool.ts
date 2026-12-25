// @ts-nocheck
'use strict';

/**
 * 视频取流/下载/解密工作池：使用 Electron utilityProcess 启动独立 Node 进程，
 * 主进程只负责调度，取流与 CENC 解密不占用主线程。
 * 两个工作进程：一个可承担预取，另一个保留给用户正在打开的播放请求。
 */
let electron = null;
try { electron = require('electron'); } catch (_) {}

let workers = [];
let queue = [];
let nextId = 1;
let dataDir = '';
let log = () => {};
let started = false;
let stopping = false;
let workerSeq = 0;
const WORKER_COUNT = 2;
let activePrewarm = 0;

function spawnWorker() {
  if (stopping) return null;
  const utilityProcess = electron && electron.utilityProcess;
  if (!utilityProcess || typeof utilityProcess.fork !== 'function') return null;
  const workerPath = require('path').join(__dirname, 'video-worker.js');
  const env = { ...process.env, HONGGUO_VIDEO_WORKER: '1', HONGGUO_WORKER_DATA_DIR: dataDir };
  const proc = utilityProcess.fork(workerPath, [], {
    env,
    stdio: 'ignore',
    serviceName: 'hongguo-video-' + (++workerSeq),
  });
  const worker = { proc, busy: false, task: null, ready: false, dead: false, seq: workerSeq };
  proc.on('spawn', () => {
    worker.ready = true;
    schedule();
  });
  proc.on('message', (msg) => onWorkerMessage(worker, msg));
  proc.on('exit', (code) => onWorkerExit(worker, code));
  return worker;
}

function start(dir, options = {}) {
  if (started) return workers.length > 0;
  dataDir = dir;
  log = options.log || (() => {});
  const utilityProcess = electron && electron.utilityProcess;
  if (!utilityProcess || typeof utilityProcess.fork !== 'function') return false;
  stopping = false;
  started = true;
  for (let i = 0; i < WORKER_COUNT; i++) {
    try {
      const w = spawnWorker();
      if (!w) break;
      workers.push(w);
    } catch (e) {
      log('[video-pool] spawn failed: ' + ((e && e.message) || e));
      break;
    }
  }
  if (!workers.length) {
    started = false;
    return false;
  }
  log(`[video-pool] started ${workers.length} worker processes`);
  return true;
}

function isAvailable() {
  return started && workers.some((w) => !w.dead);
}

function onWorkerMessage(worker, msg) {
  if (!msg || msg.type !== 'result') return;
  const task = worker.task;
  if (!task || task.id !== msg.id) return;
  if (task.kind === 'prewarm') activePrewarm = Math.max(0, activePrewarm - 1);
  worker.task = null;
  worker.busy = false;
  if (msg.ok) task.resolve(msg.result);
  else {
    const info = msg.error || {};
    const err = new Error(info.message || '视频工作线程处理失败');
    if (info.code) err.code = info.code;
    if (info.retryable) err.retryable = true;
    if (info.status) err.status = info.status;
    if (info.businessCode !== undefined) err.businessCode = info.businessCode;
    task.reject(err);
  }
  schedule();
}

function onWorkerExit(worker, code) {
  if (worker.dead) return;
  worker.dead = true;
  if (worker.task) {
    const task = worker.task;
    if (task.kind === 'prewarm') activePrewarm = Math.max(0, activePrewarm - 1);
    worker.task = null;
    worker.busy = false;
    task.reject(Object.assign(new Error('视频工作线程意外退出'), { code: 'VIDEO_WORKER_EXITED' }));
  }
  workers = workers.filter((w) => w !== worker);
  if (stopping) return;
  log(`[video-pool] worker exited (${code}), respawning`);
  setTimeout(() => {
    if (stopping || !started) return;
    try {
      const w = spawnWorker();
      if (w) workers.push(w);
      schedule();
    } catch (e) {
      log('[video-pool] respawn failed: ' + ((e && e.message) || e));
    }
  }, 600);
}

function dispatch(worker, task) {
  worker.busy = true;
  worker.task = task;
  if (task.kind === 'prewarm') activePrewarm++;
  try {
    worker.proc.postMessage({ type: 'task', id: task.id, kind: task.kind, payload: task.payload });
  } catch (e) {
    if (task.kind === 'prewarm') activePrewarm = Math.max(0, activePrewarm - 1);
    worker.busy = false;
    worker.task = null;
    task.reject(e);
  }
}

function schedule() {
  if (!started) return;
  for (const worker of workers) {
    if (!worker.ready || worker.dead || worker.busy) continue;
    // 优先把工作进程留给播放请求；预取最多只占用一个工作进程
    let idx = queue.findIndex((t) => t.kind === 'prepare');
    if (idx < 0) {
      if (activePrewarm >= 1) break;
      idx = queue.findIndex((t) => t.kind === 'prewarm');
    }
    if (idx < 0) break;
    const task = queue.splice(idx, 1)[0];
    dispatch(worker, task);
  }
}

function run(kind, payload) {
  if (!isAvailable()) {
    return Promise.reject(Object.assign(new Error('视频工作线程不可用'), { code: 'VIDEO_POOL_UNAVAILABLE' }));
  }
  return new Promise((resolve, reject) => {
    queue.push({ id: nextId++, kind: kind === 'prewarm' ? 'prewarm' : 'prepare', payload, resolve, reject });
    schedule();
  });
}

function stop() {
  stopping = true;
  for (const t of queue) t.reject(Object.assign(new Error('应用正在退出'), { code: 'VIDEO_POOL_STOPPED' }));
  queue = [];
  for (const w of workers) {
    try { w.proc.kill(); } catch (_) {}
  }
  workers = [];
  started = false;
}

module.exports = { start, stop, isAvailable, run };
