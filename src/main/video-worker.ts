// @ts-nocheck
'use strict';

/**
 * 独立视频工作进程：负责 App 取流、直链分片下载、contentKey 解密与 MP4 探测。
 * 与 Electron 主进程隔离，避免下载/解密阻塞 UI 与窗口事件。
 */
const appSdk = require('./app-sdk');

const dataDir = process.env.HONGGUO_WORKER_DATA_DIR || '';
try {
  appSdk.init(dataDir);
} catch (e) {
  console.error('[video-worker] init failed', e && e.message);
}

// 工作进程启动后立刻预热本进程的匿名播放设备身份，任务到达时无需再等注册
try { appSdk.warmPlaybackDevice().catch(() => {}); } catch (_) {}

function serializeError(e) {
  return {
    message: (e && e.message) || String(e),
    code: (e && e.code) || 'VIDEO_ERROR',
    retryable: !!(e && e.retryable),
    status: e && e.status,
    businessCode: e && e.businessCode,
  };
}

function setup() {
  if (!process.parentPort || typeof process.parentPort.on !== 'function') return;
  process.parentPort.on('message', async (event) => {
    const msg = (event && event.data) || event;
    if (!msg || msg.type !== 'task') return;
    const payload = msg.payload || {};
    try {
      // prepare 与 prewarm 走同一套解析流程，主进程共享同一个 Promise，避免重复取流
      const result = await appSdk.preparePlayback(payload.vid, payload.quality, payload.opts || {});
      process.parentPort.postMessage({ type: 'result', id: msg.id, ok: true, result });
    } catch (e) {
      process.parentPort.postMessage({ type: 'result', id: msg.id, ok: false, error: serializeError(e) });
    }
  });
}

setup();
